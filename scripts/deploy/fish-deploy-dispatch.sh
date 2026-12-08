#!/usr/bin/env bash
# FISH 生产机受限 SSH ForceCommand 路由脚本。
# 安装位置：/usr/local/sbin/fish-deploy-dispatch（root:root 0755）
# 绑定在 ~fish-deploy/.ssh/authorized_keys：
#   restrict,command="/usr/local/sbin/fish-deploy-dispatch" ssh-ed25519 <PUBKEY>
#
# 安全目标：即使 GitHub Actions 部署私钥泄露，攻击者也无法获取交互式 Shell、
# 无法读写任意文件或窥探 /etc/fish/*.env；仅放行 4 个白名单动作与严格正则参数。
set -euo pipefail

STAGE_ROOT="/var/tmp/fish-deploy-stage"
MAX_ARTIFACT_BYTES=$((50 * 1024 * 1024)) # 50 MiB 上限，足够容纳 web-pc / miniapp dist

orig="${SSH_ORIGINAL_COMMAND:-}"
if [ -z "$orig" ]; then
  echo "[dispatch] 拒绝交互式登录：仅接受自动化发版白名单命令" >&2
  exit 1
fi

# 拒绝换行与任何 Shell 元字符，仅接受单行 ASCII 安全字符。
if [[ "$orig" == *$'\n'* || "$orig" == *$'\r'* ]]; then
  echo "[dispatch] 拒绝多行命令" >&2
  exit 1
fi
if ! [[ "$orig" =~ ^[A-Za-z0-9._:/+=-]+([ ]+[A-Za-z0-9._:/+=-]+)*$ ]]; then
  echo "[dispatch] 命令包含非法字符" >&2
  exit 1
fi
if [[ "$orig" == *".."* ]]; then
  echo "[dispatch] 拒绝路径穿越片段" >&2
  exit 1
fi

read -r -a args <<< "$orig"
cmd="${args[0]:-}"

is_safe_release_id() {
  [[ "${1:-}" =~ ^[A-Za-z0-9._-]{4,80}$ ]]
}

case "$cmd" in
  status)
    if [ "${#args[@]}" -ne 1 ]; then
      echo "[dispatch] status 不接受额外参数" >&2
      exit 1
    fi
    exec sudo -n /usr/local/sbin/fish-release-exec status
    ;;

  stage-artifact)
    if [ "${#args[@]}" -ne 3 ]; then
      echo "[dispatch] 用法：stage-artifact <source|web-pc|miniapp> <release-id>" >&2
      exit 1
    fi
    kind="${args[1]}"
    release_id="${args[2]}"
    if [[ "$kind" != "source" && "$kind" != "web-pc" && "$kind" != "miniapp" ]]; then
      echo "[dispatch] 非法产物类型：$kind" >&2
      exit 1
    fi
    if ! is_safe_release_id "$release_id"; then
      echo "[dispatch] 非法 release-id：$release_id" >&2
      exit 1
    fi

    umask 077
    target_dir="$STAGE_ROOT/$release_id"
    mkdir -p "$target_dir"
    tmp_file="$(mktemp "$target_dir/.${kind}.XXXXXX")"
    trap 'rm -f "$tmp_file"' EXIT

    # 读取上限为 MAX_ARTIFACT_BYTES + 1 字节；超过上限直接拒绝。
    head -c $((MAX_ARTIFACT_BYTES + 1)) > "$tmp_file"
    actual_size="$(wc -c < "$tmp_file" | tr -d ' ')"
    if [ "$actual_size" -eq 0 ]; then
      echo "[dispatch] 产物为空：$kind" >&2
      exit 1
    fi
    if [ "$actual_size" -gt "$MAX_ARTIFACT_BYTES" ]; then
      echo "[dispatch] 产物超过 50 MiB 上限：$kind" >&2
      exit 1
    fi

    mv -f "$tmp_file" "$target_dir/${kind}.tar.gz"
    trap - EXIT
    echo "[dispatch] staged $kind (${actual_size} bytes) -> $release_id"
    ;;

  deploy)
    if [ "${#args[@]}" -lt 4 ]; then
      echo "[dispatch] 用法：deploy <sha40> <version> <release-id> [key=value ...]" >&2
      exit 1
    fi
    sha="${args[1]}"
    version="${args[2]}"
    release_id="${args[3]}"
    if ! [[ "$sha" =~ ^[0-9a-f]{40}$ ]]; then
      echo "[dispatch] sha 必须是 40 位小写十六进制" >&2
      exit 1
    fi
    if ! [[ "$version" =~ ^(v?(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-rc\.[1-9][0-9]*)?|rollback-[0-9a-f]{7,40})$ ]]; then
      echo "[dispatch] 非法版本号：$version" >&2
      exit 1
    fi
    if ! is_safe_release_id "$release_id"; then
      echo "[dispatch] 非法 release-id：$release_id" >&2
      exit 1
    fi

    extra_flags=()
    for kv in "${args[@]:4}"; do
      case "$kv" in
        backup_db=true | backup_db=false | thumbnail_backfill=true | thumbnail_backfill=false)
          extra_flags+=("$kv")
          ;;
        growth_cutover=*)
          val="${kv#growth_cutover=}"
          if ! [[ "$val" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?(Z|[+-][0-9]{2}:[0-9]{2})$ ]]; then
            echo "[dispatch] 非法 growth_cutover 时间戳" >&2
            exit 1
          fi
          extra_flags+=("$kv")
          ;;
        *)
          echo "[dispatch] 不支持的 deploy 选项：$kv" >&2
          exit 1
          ;;
      esac
    done

    exec sudo -n /usr/local/sbin/fish-release-exec deploy "$sha" "$version" "$release_id" "${extra_flags[@]}"
    ;;

  upload-miniapp)
    if [ "${#args[@]}" -ne 4 ]; then
      echo "[dispatch] 用法：upload-miniapp <release-id> <wx-version> <desc-b64>" >&2
      exit 1
    fi
    release_id="${args[1]}"
    wx_version="${args[2]}"
    desc_b64="${args[3]}"
    if ! is_safe_release_id "$release_id"; then
      echo "[dispatch] 非法 release-id：$release_id" >&2
      exit 1
    fi
    if ! [[ "$wx_version" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]; then
      echo "[dispatch] 微信版本号必须是 X.Y.Z：$wx_version" >&2
      exit 1
    fi
    if ! [[ "$desc_b64" =~ ^[A-Za-z0-9+/=]{1,400}$ ]]; then
      echo "[dispatch] 非法 desc_b64 参数" >&2
      exit 1
    fi
    exec sudo -n /usr/local/sbin/fish-release-exec upload-miniapp "$release_id" "$wx_version" "$desc_b64"
    ;;

  *)
    echo "[dispatch] 未授权的命令：$cmd" >&2
    exit 1
    ;;
esac
