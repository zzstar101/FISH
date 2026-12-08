#!/usr/bin/env bash
# FISH 生产机原子发布与小程序上传执行脚本。
# 安装位置：/usr/local/sbin/fish-release-exec（root:root 0755）
#
# 目录布局（由 setup-prod-releases.sh 初始化）：
#   /srv/fish/.env                       跨版本持久化配置（fish:fish 0600，与 fish-backup.sh 兼容）
#   /srv/fish/repo/                      Git 仓库（fetch + git archive）
#   /srv/fish/releases/<ts>-<shortsha>/  不可变发布目录（自动保留最近 5 份）
#   /srv/fish/current                    原子软链，指向当前生效 release
#   /var/www/fish-pc/                    PC Web 静态产物根目录
#   /var/backups/fish/pre-release/       含新迁移时的发版前轻量 pg_dump（保留最近 5 份）
#   /opt/fish-miniprogram-ci/            独立的 miniprogram-ci 上传工具目录
#   /etc/fish/miniapp-upload.key         微信上传私钥（root:root 0600）
set -euo pipefail

FISH_ROOT="/srv/fish"
REPO_DIR="${FISH_ROOT}/repo"
SHARED_ENV="${FISH_ROOT}/.env"
RELEASES_DIR="${FISH_ROOT}/releases"
CURRENT_LINK="${FISH_ROOT}/current"
WEB_PC_ROOT="/var/www/fish-pc"
STAGE_ROOT="/var/tmp/fish-deploy-stage"
BACKUP_DIR="/var/backups/fish/pre-release"
GROWTH_STATE="/var/lib/fish/deploy"
LOCK_FILE="/var/lock/fish-release.lock"

API_ENV="/etc/fish/api-mail.env"
TENCENT_ENV="/etc/fish/tencent-cloud.env"
MINIAPP_CI_DIR="/opt/fish-miniprogram-ci"
MINIAPP_KEY="/etc/fish/miniapp-upload.key"
MINIAPP_APPID="${FISH_MINIAPP_APPID:-wx61b67a115826647e}"

BUN_BIN="/usr/local/bin/bun"
KEEP_RELEASES=5
KEEP_BACKUPS=5

if [ "$(id -u)" -ne 0 ]; then
  echo "[release-exec] 必须以 root 身份执行" >&2
  exit 1
fi

log() {
  printf '[release-exec %s] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"
}

validate_tarball_paths() {
  local tarball="$1"
  local entries
  entries="$(tar -tzf "$tarball")"
  if [ -z "$entries" ]; then
    echo "[release-exec] 压缩包为空：$tarball" >&2
    return 1
  fi
  while IFS= read -r entry; do
    if [[ "$entry" == /* || "$entry" =~ (^|/)\.\.(/|$) ]]; then
      echo "[release-exec] 拒绝含危险路径的压缩包条目：$entry" >&2
      return 1
    fi
  done <<< "$entries"
}

cmd_status() {
  local current_target=""
  local meta="{}"
  local api_active="inactive"
  local worker_active="inactive"
  local health=""

  if [ -L "$CURRENT_LINK" ]; then
    current_target="$(readlink -f "$CURRENT_LINK" || true)"
  fi
  if [ -r "${CURRENT_LINK}/.release-meta.json" ]; then
    meta="$(cat "${CURRENT_LINK}/.release-meta.json")"
  fi
  if systemctl is-active --quiet fish-api; then
    api_active="active"
  fi
  if systemctl is-active --quiet fish-worker; then
    worker_active="active"
  fi
  health="$(curl -fsS --max-time 3 http://127.0.0.1:3000/health 2>/dev/null || echo '{}')"

  "$BUN_BIN" -e '
    const [target, metaRaw, apiActive, workerActive, healthRaw] = process.argv.slice(1)
    let meta = null
    let health = null
    try { meta = JSON.parse(metaRaw) } catch {}
    try { health = JSON.parse(healthRaw) } catch {}
    console.log(JSON.stringify({ currentTarget: target || null, meta, apiActive, workerActive, health }, null, 2))
  ' "$current_target" "$meta" "$api_active" "$worker_active" "$health"
}

read_current_commit() {
  if [ ! -r "${CURRENT_LINK}/.release-meta.json" ]; then
    return 0
  fi
  "$BUN_BIN" -e '
    const fs = require("node:fs")
    try {
      const parsed = JSON.parse(fs.readFileSync(process.argv[1], "utf8"))
      if (typeof parsed.commit === "string" && /^[0-9a-f]{40}$/.test(parsed.commit)) {
        process.stdout.write(parsed.commit)
      }
    } catch {}
  ' "${CURRENT_LINK}/.release-meta.json"
}

prune_old_releases() {
  local active_path
  active_path="$(readlink -f "$CURRENT_LINK" || true)"
  mapfile -t dirs < <(find "$RELEASES_DIR" -mindepth 1 -maxdepth 1 -type d | sort -r)
  local kept=0
  for dir in "${dirs[@]}"; do
    local resolved
    resolved="$(readlink -f "$dir" || true)"
    if [ "$resolved" = "$active_path" ]; then
      kept=$((kept + 1))
      continue
    fi
    if [ "$kept" -lt "$KEEP_RELEASES" ]; then
      kept=$((kept + 1))
      continue
    fi
    log "清理历史 release：$dir"
    rm -rf "$dir"
  done
}

prune_old_backups() {
  if [ ! -d "$BACKUP_DIR" ]; then
    return 0
  fi
  mapfile -t dumps < <(find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type f -name '*.dump' | sort -r)
  local idx=0
  for dump in "${dumps[@]}"; do
    idx=$((idx + 1))
    if [ "$idx" -gt "$KEEP_BACKUPS" ]; then
      rm -f "$dump"
    fi
  done
}

cmd_deploy() {
  local sha="$1"
  local version="$2"
  local release_id="$3"
  shift 3

  local backup_db="false"
  local thumbnail_backfill="false"
  local growth_cutover_arg=""

  for kv in "$@"; do
    case "$kv" in
      backup_db=*) backup_db="${kv#backup_db=}" ;;
      thumbnail_backfill=*) thumbnail_backfill="${kv#thumbnail_backfill=}" ;;
      growth_cutover=*) growth_cutover_arg="${kv#growth_cutover=}" ;;
      *)
        echo "[release-exec] 未知参数：$kv" >&2
        exit 1
        ;;
    esac
  done

  if [ ! -d "$REPO_DIR" ] || [ ! -r "$SHARED_ENV" ]; then
    echo "[release-exec] 生产机尚未完成原子发布目录初始化，请先运行 setup-prod-releases.sh" >&2
    exit 1
  fi

  local web_pc_tar="${STAGE_ROOT}/${release_id}/web-pc.tar.gz"
  local source_tar="${STAGE_ROOT}/${release_id}/source.tar.gz"
  if [ ! -f "$web_pc_tar" ]; then
    echo "[release-exec] 缺少预构建的 web-pc 产物：$web_pc_tar" >&2
    exit 1
  fi
  validate_tarball_paths "$web_pc_tar"
  if [ -f "$source_tar" ]; then
    validate_tarball_paths "$source_tar"
  fi

  local short_sha="${sha:0:8}"
  local ts
  ts="$(date -u +%Y%m%d%H%M%S)"
  local new_release="${RELEASES_DIR}/${ts}-${short_sha}"
  if [ -e "$new_release" ]; then
    new_release="${new_release}-$$"
  fi

  DEPLOY_SWITCHED="false"
  DEPLOY_NEW_RELEASE="$new_release"
  cleanup_on_failure() {
    local exit_code=$?
    if [ "$exit_code" -ne 0 ] && [ "${DEPLOY_SWITCHED:-false}" = "false" ] && [ -n "${DEPLOY_NEW_RELEASE:-}" ] && [ -d "$DEPLOY_NEW_RELEASE" ]; then
      log "部署在切换前失败，清理半成品目录：$DEPLOY_NEW_RELEASE（线上老版本未受影响）"
      rm -rf "$DEPLOY_NEW_RELEASE"
    fi
  }
  trap cleanup_on_failure EXIT

  local prev_sha
  prev_sha="$(read_current_commit)"

  if [ -f "$source_tar" ]; then
    log "1/7 使用 CI 推送的干净源码包展开 ${short_sha}（生产机零 GitHub 外网依赖）"
    log "2/7 展开干净发布目录：$new_release"
    install -d -m 755 -o fish -g fish "$new_release"
    tar -xzf "$source_tar" -C "$new_release"
    chown -R fish:fish "$new_release"
  else
    log "1/7 拉取代码并校验 Commit ${short_sha}"
    if ! sudo -u fish -H git -C "$REPO_DIR" cat-file -e "${sha}^{commit}" 2>/dev/null; then
      sudo -u fish -H git -C "$REPO_DIR" fetch --no-tags origin "$sha" \
        || sudo -u fish -H git -C "$REPO_DIR" fetch --no-tags origin main
    fi
    if ! sudo -u fish -H git -C "$REPO_DIR" cat-file -e "${sha}^{commit}" 2>/dev/null; then
      echo "[release-exec] 仓库中找不到目标提交：$sha" >&2
      exit 1
    fi

    log "2/7 展开干净发布目录：$new_release"
    install -d -m 755 -o fish -g fish "$new_release"
    sudo -u fish -H bash -o pipefail -c \
      "git -C '$REPO_DIR' archive '$sha' | tar -xf - -C '$new_release'"
  fi

  # 检查一次性校园成长回填切流约束（与历史部署手册口径一致，放在停服之前拦截）
  local growth_backfill_rel="packages/db/src/backfill-growth.ts"
  local growth_cutoff_file="${GROWTH_STATE}/growth-cutover"
  local growth_done_file="${GROWTH_STATE}/growth-backfilled"
  local growth_cutover=""
  if [ -f "${new_release}/${growth_backfill_rel}" ]; then
    if [ -f "$growth_done_file" ]; then
      :
    elif [ -f "$growth_cutoff_file" ]; then
      IFS= read -r growth_cutover < "$growth_cutoff_file"
      if [ -n "$growth_cutover_arg" ] && [ "$growth_cutover_arg" != "$growth_cutover" ]; then
        echo "[release-exec] growth_cutover 与已保存值不一致，请使用原值" >&2
        exit 1
      fi
    elif [ -n "$growth_cutover_arg" ]; then
      growth_cutover="$growth_cutover_arg"
      install -d -m 700 "$GROWTH_STATE"
      local tmp_cutoff
      tmp_cutoff="$(mktemp "${GROWTH_STATE}/.growth-cutover.XXXXXX")"
      printf '%s\n' "$growth_cutover" > "$tmp_cutoff"
      mv "$tmp_cutoff" "$growth_cutoff_file"
    elif [ ! -f "${CURRENT_LINK}/${growth_backfill_rel}" ]; then
      echo "[release-exec] 首次启用校园成长记账，请先停写获取数据库时间并传入 growth_cutover" >&2
      exit 1
    fi
  fi

  ln -sfn "$SHARED_ENV" "${new_release}/.env"

  # 写入运行时版本元信息（供 API GET /health 注入真实 version+sha）
  "$BUN_BIN" -e '
    const fs = require("node:fs")
    const [dest, version, commit, releaseId] = process.argv.slice(1)
    const cleanVersion = version.replace(/^v(?=\d)/, "")
    fs.writeFileSync(dest, JSON.stringify({
      version: cleanVersion,
      commit,
      releaseId,
      deployedAt: new Date().toISOString(),
    }, null, 2) + "\n")
  ' "${new_release}/.release-meta.json" "$version" "$sha" "$release_id"
  chown fish:fish "${new_release}/.release-meta.json"

  # 停服前预先解压 web-pc 产物，避免停服后发现损坏
  install -d -m 755 "${new_release}/.web-pc-dist"
  tar -xzf "$web_pc_tar" -C "${new_release}/.web-pc-dist"
  if [ ! -f "${new_release}/.web-pc-dist/index.html" ]; then
    echo "[release-exec] web-pc 产物缺少 index.html" >&2
    exit 1
  fi

  log "3/7 停服前安装依赖（保留 devDependencies 供 db:migrate）"
  sudo -u fish -H bash -lc "cd '$new_release' && '$BUN_BIN' install --frozen-lockfile"

  log "4/7 停服前全量生产配置预检"
  if [ -f "${new_release}/scripts/check-prod-env.ts" ]; then
    "$BUN_BIN" "${new_release}/scripts/check-prod-env.ts" \
      --shared "$SHARED_ENV" \
      --api-env "$API_ENV" \
      --tencent-env "$TENCENT_ENV"
  elif [ -f "${CURRENT_LINK}/scripts/check-prod-env.ts" ]; then
    "$BUN_BIN" "${CURRENT_LINK}/scripts/check-prod-env.ts" \
      --shared "$SHARED_ENV" \
      --api-env "$API_ENV" \
      --tencent-env "$TENCENT_ENV"
  else
    test -r "$API_ENV" || { echo "[release-exec] 读不到 $API_ENV" >&2; exit 1; }
  fi

  # 检测相对线上当前版本是否有新 SQL 迁移，如有则自动做发版前本地备份
  local need_backup="$backup_db"
  if [ "$need_backup" != "true" ] && [ -n "$prev_sha" ] && [ "$prev_sha" != "$sha" ] \
    && sudo -u fish -H git -C "$REPO_DIR" cat-file -e "${prev_sha}^{commit}" 2>/dev/null \
    && sudo -u fish -H git -C "$REPO_DIR" cat-file -e "${sha}^{commit}" 2>/dev/null; then
    local migration_diff
    migration_diff="$(sudo -u fish -H git -C "$REPO_DIR" diff --name-only "$prev_sha" "$sha" -- 'packages/db/src/migrations/*.sql' || true)"
    if [ -n "$migration_diff" ]; then
      log "检测到新增数据库迁移，自动触发发版前本地快照"
      need_backup="true"
    fi
  fi

  if [ "$need_backup" = "true" ]; then
    log "5/7 执行发版前轻量数据库备份（pg_dump -Fc）"
    install -d -m 700 "$BACKUP_DIR"
    local dump_path="${BACKUP_DIR}/${ts}-${short_sha}.dump"
    runuser -u postgres -- pg_dump -d fish -Fc > "$dump_path"
    chmod 600 "$dump_path"
    if [ ! -s "$dump_path" ]; then
      rm -f "$dump_path"
      echo "[release-exec] 发版前数据库备份为空，中止发布" >&2
      exit 1
    fi
    log "备份完成：$dump_path ($(du -h "$dump_path" | awk '{print $1}'))"
    prune_old_backups
  else
    log "5/7 本次无新增迁移，跳过发版前额外备份（每日 03:30 加密备份照常生效）"
  fi

  log "6/7 进入停服切换窗口：停服 → 迁移 → 原子切软链 → 同步 PC Web → 起服"
  systemctl stop fish-worker fish-api

  sudo -u fish -H bash -lc "cd '$new_release' && '$BUN_BIN' run db:migrate"

  if [ -n "$growth_cutover" ] && [ ! -f "$growth_done_file" ]; then
    log "执行一次性校园成长历史回填（cutover=$growth_cutover）"
    sudo -u fish -H bash -lc "cd '$new_release' && '$BUN_BIN' run db:backfill-growth '$growth_cutover'"
    touch "$growth_done_file"
  fi

  if [ "$thumbnail_backfill" = "true" ] && [ -f "${new_release}/apps/api/scripts/backfill-listing-thumbnails.ts" ]; then
    log "执行按需列表缩略图回填"
    sudo -u fish -H bash -lc \
      "cd '$new_release' && '$BUN_BIN' --env-file='$SHARED_ENV' apps/api/scripts/backfill-listing-thumbnails.ts"
  fi

  ln -sfn "$new_release" "$CURRENT_LINK"
  DEPLOY_SWITCHED="true"

  install -d -m 755 "$WEB_PC_ROOT"
  rsync -a --delete "${new_release}/.web-pc-dist/" "${WEB_PC_ROOT}/"
  if id -u caddy >/dev/null 2>&1; then
    chown -R caddy:caddy "$WEB_PC_ROOT"
  elif id -u www-data >/dev/null 2>&1; then
    chown -R www-data:www-data "$WEB_PC_ROOT"
  fi
  rm -rf "${new_release}/.web-pc-dist"

  systemctl start fish-api
  systemctl start fish-worker

  log "7/7 执行本机健康验收与防 crash-loop 检查"
  local health_json=""
  local ready="false"
  for _ in $(seq 1 20); do
    if health_json="$(curl -fsS --max-time 3 http://127.0.0.1:3000/health 2>/dev/null)"; then
      ready="true"
      break
    fi
    sleep 1
  done
  if [ "$ready" != "true" ]; then
    echo "[release-exec] API 启动后 20s 内未通过 /health" >&2
    journalctl -u fish-api -n 50 --no-pager >&2 || true
    exit 1
  fi
  log "/health 响应：$health_json"

  local expect_sha_in_version="false"
  if grep -q 'resolveApiVersion' "${new_release}/apps/api/src/version.ts" 2>/dev/null; then
    expect_sha_in_version="true"
  fi
  "$BUN_BIN" -e '
    const [raw, shortSha, mustMatchSha] = process.argv.slice(1)
    const body = JSON.parse(raw)
    if (body.status !== "ok" || body.db?.status !== "up") {
      console.error("[release-exec] /health 状态异常：", raw)
      process.exit(1)
    }
    if (mustMatchSha === "true" && (!body.version || !String(body.version).includes(shortSha))) {
      console.error(`[release-exec] /health version(${body.version}) 未包含目标 SHA(${shortSha})`)
      process.exit(1)
    }
  ' "$health_json" "$short_sha" "$expect_sha_in_version"

  # 越过 RestartSec=5 周期再复查，确保没有掉进 crash loop
  sleep 6
  if ! systemctl is-active --quiet fish-api; then
    echo "[release-exec] fish-api 在 6 秒复查时未处于 active" >&2
    journalctl -u fish-api -n 50 --no-pager >&2 || true
    exit 1
  fi
  if ! systemctl is-active --quiet fish-worker; then
    echo "[release-exec] fish-worker 在 6 秒复查时未处于 active" >&2
    journalctl -u fish-worker -n 50 --no-pager >&2 || true
    exit 1
  fi
  if journalctl -u fish-api -u fish-worker --since "-2 minutes" --no-pager \
    | grep '环境变量校验失败' \
    | grep -vq '存量图补审已启用但审核配置不可用'; then
    echo "[release-exec] 最近日志出现致命「环境变量校验失败」" >&2
    journalctl -u fish-api -u fish-worker --since "-2 minutes" --no-pager | tail -n 30 >&2 || true
    exit 1
  fi

  rm -f "$web_pc_tar" "$source_tar"
  rmdir "${STAGE_ROOT}/${release_id}" 2>/dev/null || true
  prune_old_releases
  trap - EXIT
  log "部署完成：${version} (${short_sha})"
}

cmd_upload_miniapp() {
  local release_id="$1"
  local wx_version="$2"
  local desc_b64="$3"

  local miniapp_tar="${STAGE_ROOT}/${release_id}/miniapp.tar.gz"
  if [ ! -f "$miniapp_tar" ]; then
    echo "[release-exec] 缺少预构建的小程序产物：$miniapp_tar" >&2
    exit 1
  fi
  if [ ! -r "$MINIAPP_KEY" ]; then
    echo "[release-exec] 找不到微信代码上传私钥：$MINIAPP_KEY" >&2
    exit 1
  fi
  if [ ! -f "${MINIAPP_CI_DIR}/upload.mjs" ]; then
    echo "[release-exec] 找不到小程序上传脚本：${MINIAPP_CI_DIR}/upload.mjs，请先运行 setup-prod-releases.sh" >&2
    exit 1
  fi

  validate_tarball_paths "$miniapp_tar"

  UPLOAD_TMP_PROJECT="$(mktemp -d /tmp/fish-miniapp-upload.XXXXXX)"
  UPLOAD_MINIAPP_TAR="$miniapp_tar"
  UPLOAD_STAGE_DIR="${STAGE_ROOT}/${release_id}"
  cleanup_upload() {
    rm -rf "${UPLOAD_TMP_PROJECT:-}" "${UPLOAD_MINIAPP_TAR:-}"
    rmdir "${UPLOAD_STAGE_DIR:-}" 2>/dev/null || true
  }
  trap cleanup_upload EXIT

  tar -xzf "$miniapp_tar" -C "$UPLOAD_TMP_PROJECT"
  if [ ! -f "${UPLOAD_TMP_PROJECT}/app.json" ]; then
    echo "[release-exec] 小程序产物缺少 app.json，拒绝上传" >&2
    exit 1
  fi

  local desc
  desc="$(printf '%s' "$desc_b64" | base64 -d)"
  log "开始通过 miniprogram-ci 上传小程序（appid=${MINIAPP_APPID}, version=${wx_version}）"
  node "${MINIAPP_CI_DIR}/upload.mjs" \
    --appid "$MINIAPP_APPID" \
    --project "$UPLOAD_TMP_PROJECT" \
    --key "$MINIAPP_KEY" \
    --version "$wx_version" \
    --desc "$desc"
  log "小程序上传完成：${wx_version}"
}

# 串行互斥锁：防止任何并发部署或手动操作撞车
exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  echo "[release-exec] 已有另一场发版正在执行（锁文件：$LOCK_FILE），请等待结束后重试" >&2
  exit 1
fi

subcmd="${1:-}"
shift || true

case "$subcmd" in
  status)
    cmd_status
    ;;
  deploy)
    cmd_deploy "$@"
    ;;
  upload-miniapp)
    cmd_upload_miniapp "$@"
    ;;
  *)
    echo "[release-exec] 未知子命令：$subcmd" >&2
    exit 1
    ;;
esac
