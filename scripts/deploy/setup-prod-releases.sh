#!/usr/bin/env bash
# FISH 生产机一次性自动化发版初始化脚本（幂等，可重复执行更新脚本）。
#
# 做的事情：
#   1. 把现有原地 /srv/fish 迁移到原子发布目录布局（/srv/fish/{.env,repo,releases,current}）
#      并更新 fish-api.service / fish-worker.service 指向 /srv/fish/current 与 /srv/fish/.env
#   2. 创建专用无密码部署账号 fish-deploy，绑定受限 ForceCommand 与最小 sudoers
#   3. 安装 /usr/local/sbin/fish-deploy-dispatch 与 /usr/local/sbin/fish-release-exec
#   4. 确保 Node.js 22 LTS 可用，初始化独立的 /opt/fish-miniprogram-ci 目录
#
# 用法：
#   sudo DEPLOY_SSH_PUBKEY="ssh-ed25519 AAAA..." bash scripts/deploy/setup-prod-releases.sh
#   # 仅升级宿主机脚本（不改 SSH 公钥）：
#   sudo bash scripts/deploy/setup-prod-releases.sh
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "请用 sudo / root 执行本脚本" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FISH_ROOT="/srv/fish"
BUN_BIN="/usr/local/bin/bun"
MINIAPP_CI_DIR="/opt/fish-miniprogram-ci"
MINIPROGRAM_CI_VERSION="${MINIPROGRAM_CI_VERSION:-2.1.31}"
NODE_VERSION="${NODE_VERSION:-22.14.0}"
NODE_MIRROR="${NODE_MIRROR:-https://mirrors.cloud.tencent.com/nodejs-release}"
NPM_REGISTRY="${NPM_REGISTRY:-https://mirrors.cloud.tencent.com/npm/}"

log() {
  printf '[setup-prod %s] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"
}

# ---------------------------------------------------------------------------
# 1) 安装 / 更新受限部署路由与执行脚本
# ---------------------------------------------------------------------------
log "安装 /usr/local/sbin/fish-deploy-dispatch 与 fish-release-exec"
install -m 0755 -o root -g root "${SCRIPT_DIR}/fish-deploy-dispatch.sh" /usr/local/sbin/fish-deploy-dispatch
install -m 0755 -o root -g root "${SCRIPT_DIR}/fish-release-exec.sh" /usr/local/sbin/fish-release-exec

# ---------------------------------------------------------------------------
# 2) 创建 fish-deploy 专用部署用户与最小权限隔离
# ---------------------------------------------------------------------------
if ! id -u fish-deploy >/dev/null 2>&1; then
  log "创建专用部署系统用户 fish-deploy"
  useradd --system --create-home --home-dir /home/fish-deploy --shell /bin/bash fish-deploy
  passwd -l fish-deploy >/dev/null 2>&1 || true
fi

install -d -m 0700 -o fish-deploy -g fish-deploy /var/tmp/fish-deploy-stage
install -d -m 0700 -o root -g root /var/backups/fish/pre-release

if [ -n "${DEPLOY_SSH_PUBKEY:-}" ]; then
  log "写入 fish-deploy 受限 authorized_keys（ForceCommand）"
  install -d -m 0700 -o fish-deploy -g fish-deploy /home/fish-deploy/.ssh
  pubkey_trimmed="$(printf '%s' "$DEPLOY_SSH_PUBKEY" | tr -d '\r\n')"
  printf 'restrict,command="/usr/local/sbin/fish-deploy-dispatch" %s\n' "$pubkey_trimmed" \
    > /home/fish-deploy/.ssh/authorized_keys
  chown fish-deploy:fish-deploy /home/fish-deploy/.ssh/authorized_keys
  chmod 0600 /home/fish-deploy/.ssh/authorized_keys
elif [ ! -f /home/fish-deploy/.ssh/authorized_keys ]; then
  log "提示：未提供 DEPLOY_SSH_PUBKEY，跳过 authorized_keys 写入（首次上线前请传入该变量再跑一次）"
fi

log "配置最小权限 /etc/sudoers.d/fish-deploy"
sudoers_tmp="$(mktemp /tmp/fish-deploy-sudoers.XXXXXX)"
cat > "$sudoers_tmp" <<'SUDOERS'
Defaults:fish-deploy !requiretty
fish-deploy ALL=(root) NOPASSWD: /usr/local/sbin/fish-release-exec
SUDOERS
visudo -cf "$sudoers_tmp"
install -m 0440 -o root -g root "$sudoers_tmp" /etc/sudoers.d/fish-deploy
rm -f "$sudoers_tmp"

# ---------------------------------------------------------------------------
# 3) 将 /srv/fish 原地结构迁移为原子发布目录结构（已迁移则跳过）
# ---------------------------------------------------------------------------
if [ -L "${FISH_ROOT}/current" ] && [ -d "${FISH_ROOT}/repo" ] && [ -r "${FISH_ROOT}/.env" ]; then
  log "检测到 ${FISH_ROOT} 已是原子发布目录结构，跳过迁移"
else
  if [ ! -d "${FISH_ROOT}/.git" ] || [ ! -r "${FISH_ROOT}/.env" ]; then
    echo "错误：${FISH_ROOT} 既不是原子布局，也不包含原 .git / .env，无法安全迁移" >&2
    exit 1
  fi

  ts="$(date -u +%Y%m%d%H%M%S)"
  head_sha="$(sudo -u fish -H git -C "$FISH_ROOT" rev-parse HEAD)"
  short_sha="${head_sha:0:8}"
  staging_root="/srv/fish.atomic-init-${ts}"
  initial_rel="${staging_root}/releases/${ts}-${short_sha}"

  log "准备原子目录结构（当前 HEAD=${short_sha}，停服前先构建依赖）"
  install -d -m 0755 -o fish -g fish "$staging_root" "${staging_root}/releases"
  install -m 0600 -o fish -g fish "${FISH_ROOT}/.env" "${staging_root}/.env"

  # 复制一份原 git 仓库到 repo/（不拉远端全量包，停服前先按本地当前 HEAD 建初始 release）
  sudo -u fish -H git clone --no-local "$FISH_ROOT" "${staging_root}/repo"
  orig_remote="$(sudo -u fish -H git -C "$FISH_ROOT" remote get-url origin)"
  sudo -u fish -H git -C "${staging_root}/repo" remote set-url origin "$orig_remote"
  sudo -u fish -H git -C "${staging_root}/repo" cat-file -e "${head_sha}^{commit}" 2>/dev/null \
    || sudo -u fish -H git -C "${staging_root}/repo" fetch "$FISH_ROOT" "$head_sha"

  install -d -m 0755 -o fish -g fish "$initial_rel"
  sudo -u fish -H bash -o pipefail -c \
    "git -C '${staging_root}/repo' archive '$head_sha' | tar -xf - -C '$initial_rel'"
  ln -sfn "${FISH_ROOT}/.env" "${initial_rel}/.env"

  "$BUN_BIN" -e '
    const fs = require("node:fs")
    const [dest, commit] = process.argv.slice(1)
    fs.writeFileSync(dest, JSON.stringify({
      version: "1.0.0",
      commit,
      releaseId: "initial-migration",
      deployedAt: new Date().toISOString(),
    }, null, 2) + "\n")
  ' "${initial_rel}/.release-meta.json" "$head_sha"
  chown fish:fish "${initial_rel}/.release-meta.json"

  log "在初始 release 目录预安装依赖（尚未停服）"
  sudo -u fish -H bash -lc "cd '$initial_rel' && '$BUN_BIN' install --frozen-lockfile"

  log "短暂停服并切换 /srv/fish → 原子布局"
  systemctl stop fish-worker fish-api

  mv "$FISH_ROOT" "/srv/fish.legacy-${ts}"
  mv "$staging_root" "$FISH_ROOT"
  ln -sfn "${FISH_ROOT}/releases/${ts}-${short_sha}" "${FISH_ROOT}/current"

  log "更新 systemd unit 指向 /srv/fish/current 与 /srv/fish/.env"
  cat > /etc/systemd/system/fish-api.service <<'UNIT'
[Unit]
Description=FISH API (Hono on Bun)
After=network-online.target postgresql.service
Wants=network-online.target

[Service]
Type=simple
User=fish
Group=fish
WorkingDirectory=/srv/fish/current/apps/api
EnvironmentFile=/etc/fish/api-mail.env
EnvironmentFile=-/etc/fish/tencent-cloud.env
ExecStart=/usr/local/bin/bun --env-file=/srv/fish/.env /srv/fish/current/apps/api/src/index.ts
Restart=always
RestartSec=5
LimitNOFILE=65535
NoNewPrivileges=yes
PrivateTmp=yes

[Install]
WantedBy=multi-user.target
UNIT

  cat > /etc/systemd/system/fish-worker.service <<'UNIT'
[Unit]
Description=FISH Worker (job polling)
After=network-online.target postgresql.service
Wants=network-online.target

[Service]
Type=simple
User=fish
Group=fish
WorkingDirectory=/srv/fish/current/apps/worker
EnvironmentFile=-/etc/fish/tencent-cloud.env
ExecStart=/usr/local/bin/bun --env-file=/srv/fish/.env /srv/fish/current/apps/worker/src/index.ts
Restart=always
RestartSec=5
LimitNOFILE=65535
NoNewPrivileges=yes
PrivateTmp=yes

[Install]
WantedBy=multi-user.target
UNIT

  systemctl daemon-reload
  systemctl start fish-api
  systemctl start fish-worker

  for _ in $(seq 1 15); do
    if curl -fsS --max-time 3 http://127.0.0.1:3000/health >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
  curl -fsS http://127.0.0.1:3000/health
  echo
  log "原子目录切换成功！旧目录已保留在 /srv/fish.legacy-${ts}，确认稳定后可手动删除"
fi

# ---------------------------------------------------------------------------
# 4) 安装 Node.js 22 LTS（如未装，优先走国内镜像二进制包）并初始化 /opt/fish-miniprogram-ci
# ---------------------------------------------------------------------------
if ! command -v node >/dev/null 2>&1; then
  arch="$(uname -m)"
  case "$arch" in
    x86_64) node_arch="x64" ;;
    aarch64 | arm64) node_arch="arm64" ;;
    *)
      echo "不支持的 CPU 架构：$arch" >&2
      exit 1
      ;;
  esac
  node_tar="node-v${NODE_VERSION}-linux-${node_arch}.tar.xz"
  node_tmp="$(mktemp /tmp/fish-node.XXXXXX.tar.xz)"
  log "未检测到 node，安装 Node.js v${NODE_VERSION} (${node_arch})"
  if ! curl -fsSL --retry 2 "${NODE_MIRROR}/v${NODE_VERSION}/${node_tar}" -o "$node_tmp"; then
    curl -fsSL --retry 2 "https://nodejs.org/dist/v${NODE_VERSION}/${node_tar}" -o "$node_tmp"
  fi
  install -d -m 0755 /usr/local/lib/nodejs
  tar -xJf "$node_tmp" -C /usr/local/lib/nodejs
  rm -f "$node_tmp"
  ln -sfn "/usr/local/lib/nodejs/node-v${NODE_VERSION}-linux-${node_arch}/bin/node" /usr/local/bin/node
  ln -sfn "/usr/local/lib/nodejs/node-v${NODE_VERSION}-linux-${node_arch}/bin/npm" /usr/local/bin/npm
  ln -sfn "/usr/local/lib/nodejs/node-v${NODE_VERSION}-linux-${node_arch}/bin/npx" /usr/local/bin/npx
fi
log "当前 Node 版本：$(node -v)"

install -d -m 0755 -o root -g root "$MINIAPP_CI_DIR"
cat > "${MINIAPP_CI_DIR}/package.json" <<JSON
{
  "name": "fish-miniprogram-ci",
  "private": true,
  "type": "module",
  "dependencies": {
    "miniprogram-ci": "${MINIPROGRAM_CI_VERSION}"
  }
}
JSON
install -m 0755 -o root -g root "${SCRIPT_DIR}/miniapp-upload.mjs" "${MINIAPP_CI_DIR}/upload.mjs"
log "安装 miniprogram-ci@${MINIPROGRAM_CI_VERSION} 到 ${MINIAPP_CI_DIR}"
npm --prefix "$MINIAPP_CI_DIR" --registry="$NPM_REGISTRY" install --omit=dev --no-audit --no-fund

cat <<'DONE'

======================================================================
生产机初始化完成！最后确认 2 件事即可启用自动化发版：
  1. 将微信公众平台下载的「小程序代码上传密钥」放到：
     /etc/fish/miniapp-upload.key（chown root:root && chmod 600）
     并把生产机公网 IP（<PROD_HOST>）加入微信公众平台「开发设置 → 小程序代码上传 → IP 白名单」。
  2. 在 GitHub 仓库 Settings → Environments → production（仅允许 main 分支）配置 4 个 Secrets：
     - PROD_SSH_HOST        (<PROD_HOST>，生产机公网 IP 或域名)
     - PROD_SSH_PRIVATE_KEY (对应 DEPLOY_SSH_PUBKEY 的私钥)
     - PROD_SSH_KNOWN_HOSTS (ssh-keyscan -H <PROD_HOST> 输出)
     - FEISHU_WEBHOOK_URL   (飞书群机器人 webhook，含「鱼小应」关键词)
======================================================================
DONE
