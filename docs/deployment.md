# FISH 生产部署手册（Ubuntu + Bun 直跑）

> 目标：把 `apps/web-pc`、`apps/api`、`apps/worker` 直接跑在 Ubuntu 上，**不使用 Docker**。
> 依赖（PostgreSQL、MinIO）同样装成宿主服务。
>
> **`apps/web`（移动端 PWA）已随 [#325](https://github.com/zzstar101/FISH/issues/325) 移除**：本手册不再有它的构建与同步步骤，站点根 `/` 不再提供静态站点（不设重定向）。移动端入口是微信小程序 `apps/miniapp`（不走本手册的静态站点部署）。
>
> 本手册只描述部署，不改变任何业务/契约行为。生产形态与 [architecture.md](architecture.md) §4 的
> 本地拓扑**同构**，区别只是应用由 systemd 托管、前面多一个反向代理提供 HTTPS。

> ⚠️ **小程序端与 API 必须同一提交基线**。小程序是独立发布通道（微信审核 + 灰度），端上构建一旦发出去就
> 收不回来；使用 `z.strictObject` 的查询 schema 会把未知查询键拒为 422，端上多带一个参数、服务端还是旧构建，链路就可能失败。
> 非 strict schema 也可能静默剥离未知键，不能据此认为新参数已生效。
> 实测案例：[#599](https://github.com/zzstar101/FISH/issues/599) —— 端上 `GET /users/:id/listings?status=SOLD`
> 先发、API 仍是不含 #592 的旧构建，每次切段都 422，端上只表现为「刷新不出来」。
>
> 因此：**涉及契约的变更必须先部署 API、再发小程序**；每次部署后核对「线上 API 提交」与「当前小程序构建所依赖的契约」一致。
> 端上排查清单见 [miniapp-dev-workflow.md](miniapp-dev-workflow.md) §4 第 5 条。

## 0. 拓扑与不变量

```text
                 Internet
                    │  80 / 443
              ┌─────▼──────┐
              │  Caddy     │  TLS + PC 静态产物 + 反代
              └──┬──┬───┬──┘
     fish.example.com      s3.fish.example.com
        │        │                │
        │        │ /api/* /ws*    │（原样透传，保留 Host）
        │        ▼                ▼
        │   ┌─────────┐     ┌──────────┐
        │   │ api     │     │ MinIO    │
        │   │ :3000   │     │ :9000    │
        │   └────┬────┘     └────┬─────┘
        │        │               │
        │   ┌────▼────┐          │
        │   │ worker  │          │
        │   └────┬────┘          │
        │        │               │
        └────────┴───────┬───────┘
                    ┌────▼────┐
                    │Postgres │
                    │ :5432   │
                    └─────────┘
```

静态客户端路径：

- `/pc/` → `/var/www/fish-pc`（`apps/web-pc` PC Web）
- `/` → **不提供静态站点**（原 `apps/web` 移动端 PWA 已随 [#325](https://github.com/zzstar101/FISH/issues/325) 移除；反代里显式兜底 404 —— Caddy `handle { respond 404 }`、nginx `location / { return 404; }`，不做重定向、不留落地页）

必须一直成立的四条不变量（违反任何一条都会出数据问题，见 §9）：

1. **同一数据库同时只跑一个 worker 进程**。
2. **`/api` 前缀在反代层剥掉**，API 自身路由是根级的。
3. **`S3_ENDPOINT` / `S3_PUBLIC_URL` 必须是浏览器可达的地址**，且反代必须保留 `Host`。
4. **`WEB_ORIGIN` 必须是 `https://<域名>`**（决定会话 cookie 带不带 `Secure`）。

## 1. 前置条件

| 项         | 要求                                                                                                                  | 依据                                                                                                                                      |
| ---------- | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| 系统       | Ubuntu 24.04 LTS；安装 PostgreSQL 18 前按 [PGDG 官方指南](https://www.postgresql.org/download/linux/ubuntu/) 配置仓库 | Ubuntu 24.04 自带的旧版 PostgreSQL 不支持 `uuidv7()`                                                                                      |
| PostgreSQL | **18 + pgvector**；应用迁移用 `uuidv7()` DB default；本期不提前创建向量表                                             | 本地 `pgvector/pgvector:pg18`（PostgreSQL 18.6、pgvector 0.8.6）实测 `uuidv7()` 与 `CREATE EXTENSION vector` 可用；宿主机部署仍需单独验证 |
| Bun        | `>= 1.4.4`（本手册钉 `1.4.4`）                                                                                        | 根 `package.json` 的 `engines.bun` / `packageManager`                                                                                     |
| Node.js    | **不需要**。`db:migrate` 由 Bun + Drizzle ORM migrator 执行                                                           | `packages/db/src/migrate.ts`                                                                                                              |
| 域名       | 两个 A 记录：主域名 + 对象存储子域（`s3.<域名>`）                                                                     | §6 的 SigV4 约束                                                                                                                          |
| 端口       | 只对外开放 80 / 443                                                                                                   | 下面 ufw 那一步（目标环境只给一个端口时见 §11）                                                                                           |

一次装好：

```bash
# rsync 是 §7 发布/回滚流程要用的（最小化镜像里没有）
sudo apt update && sudo apt install -y curl git unzip ca-certificates ufw rsync

# Bun 系统级安装（不要装进某个用户的 ~/.bun，systemd 的 service 用户读不到）。
# 注意安装脚本读的是 **bash 进程**的 BUN_INSTALL（`install_dir=${!install_env:-$HOME/.bun}`），
# 所以变量要写在 bash 那一侧，不能写在 curl 前面。
curl -fsSL https://bun.sh/install | sudo BUN_INSTALL=/usr/local bash -s "bun-v1.4.4"
/usr/local/bin/bun --version    # 期望 1.4.4

# 运行用户与代码目录
sudo useradd --system --create-home --shell /usr/sbin/nologin fish
sudo mkdir -p /srv/fish /var/www/fish-pc /var/backups/fish
sudo chown fish:fish /srv/fish /var/backups/fish

# 防火墙：只放 80/443，3000 / 5432 / 9000 / 9001 一律不对外
sudo ufw allow 22/tcp && sudo ufw allow 80/tcp && sudo ufw allow 443/tcp && sudo ufw enable
```

> ⚠️ API 由 `Bun.serve({ port })` 启动，**默认监听 `0.0.0.0:3000`**（`apps/api/src/index.ts`）。
> 代码里没有 `hostname` 选项，所以「只监听回环」这件事目前只能靠 ufw 保证。要让 API 本身只绑
> 127.0.0.1 需要改 `apps/api/src/index.ts`（Owner 独占，另开 Issue）。

## 2. PostgreSQL 18 + pgvector

先按上方 PGDG 官方指南配置 Ubuntu 软件源，并在目标服务器确认 `postgresql-18-pgvector` 包可用，再运行：

```bash
sudo apt install -y postgresql-18 postgresql-client-18 postgresql-18-pgvector

# 业务库与账号（密码换成真实的，后面 .env 里要用同一份）
sudo -u postgres psql -v ON_ERROR_STOP=1 <<'SQL'
CREATE ROLE fish LOGIN PASSWORD 'REPLACE_ME_DB_PASSWORD';
CREATE DATABASE fish OWNER fish;
SQL
```

Ubuntu 的默认配置 `listen_addresses = 'localhost'`、`password_encryption = scram-sha-256`，
即已满足「只允许本机 + 密码校验」，无需改动 `pg_hba.conf`。

pgvector 是后续许愿功能的环境前提；本 Issue 只安装并验证可用，不提前创建向量表或索引。生产宿主机应在非业务测试库里执行 `CREATE EXTENSION vector; SELECT extversion FROM pg_extension WHERE extname = 'vector';` 验证扩展，业务库何时启用由许愿功能的迁移决定。`bun run db:migrate` 会先跑可空编号迁移、可重入旧数据回填（含历史 UUIDv4 愿望及引用）、再跑非空/UUIDv7 default 迁移。迁移期间须停止 API 与 Worker 的写入。

验证：

```bash
PGPASSWORD='REPLACE_ME_DB_PASSWORD' psql -h 127.0.0.1 -U fish -d fish -c 'select version(), uuidv7()'
```

### 本地 Compose 从 PG16 升级（保留原始数据卷）

在暂停本地 API / Worker 写入后，从**旧 PG16 容器仍运行时**导出，备份放在仓库外；
先确认备份文件非空，绝不能直接把旧 `fish_postgres-data` 卷挂到 PG18 上：

```bash
BACKUP="$HOME/fish-pg16-$(date +%Y%m%d%H%M%S).dump"
docker exec fish-postgres-1 pg_dump -U fish -d fish -Fc > "$BACKUP"
test -s "$BACKUP" || { echo '数据库备份为空，停止升级'; exit 1; }
docker compose stop postgres
# 新版 compose 的 postgres18-data 是新卷；旧 fish_postgres-data 不删除。
docker compose up -d postgres
# 等 postgres 的 healthcheck healthy 后，再恢复旧库。
docker exec -i fish-postgres-1 pg_restore -U fish -d fish --no-owner --no-privileges < "$BACKUP"
bun run db:migrate
```

恢复后对照备份前的核心表行数、`listing_numbers` 占号数及 `listings.listing_no` 非空数，
运行 seed **之前**先核对真实开发数据（seed 会清空业务表）；确认新旧引用、API/Worker 回归后
才考虑处置旧卷和备份。pg18 镜像的 `PGDATA` 为 `/var/lib/postgresql/18/docker`，
Compose 必须把**新卷挂到 `/var/lib/postgresql`**。不要 `docker compose down -v`。

## 3. MinIO（对象存储）

> ⚠️ **MinIO 的开源版已于 2025 年归档，官方不再提供二进制。**
> `https://dl.min.io/server/minio/release/linux-*/minio` 与对应的 `mc` 现在一律返回
> **410 Gone**（全平台，不只是 arm64）。官方容器镜像也已下架：Docker Hub 的 `minio/minio`
> 仓库已删除、`quay.io/minio/minio` 匿名拉取返回 401。实测确认：从社区重建的
> `pgsty/minio` / `pgsty/mc`（Pigsty 作者维护；`mc` 的自称改成了「Silo」，但二进制名仍是
> `mc`、命令不变）里取二进制仍然可行——两者的多架构清单里都有 `linux/arm64` 与
> `linux/amd64`（正是本仓 CI 与 `docker-compose.yml` 用的那个来源）。见 #216。
>
> 对课程/内部部署这仍然是最省事的路线（契约与 compose 都按 MinIO 写）；但要清楚：
> **上游已归档、官方不再有安全修复**，`pgsty` 只是社区重建（不保证跟进修补）。长期跑的
> 部署应考虑换成仍在维护的 S3 实现（SeaweedFS / Garage / 云厂商对象存储），那需要同步验证
> `presign` 直传与匿名读这两条链路。

也可以换成任何 S3 兼容服务（Cloudflare R2 / 阿里云 OSS）：换掉 `.env` 的 `S3_*` **六**项
（含 `S3_PUBLIC_URL`，它决定读接口拼出的图片直链；腾讯云 COS 另需第七项 `S3_VIRTUAL_HOSTED_STYLE`，见下文）即可，其它步骤不变，并且可以跳过 §6 的
`s3.<域名>` 反代。

**不要用 `curl` 从 `dl.min.io` 下载**。从上面那个社区镜像里取二进制（`skopeo` 不需要 docker 守护进程）：

```bash
# 需要 skopeo（以及下方解压用的 tar）
sudo apt install -y skopeo

# 按目标机器架构覆盖：https://<宿主> 上是 amd64 就用 amd64
ARCH=arm64   # 或 amd64
for img in minio mc; do
  rm -rf /tmp/$img-img && skopeo copy --override-os linux --override-arch "$ARCH" \
    docker://pgsty/$img:latest dir:/tmp/$img-img
  for layer in /tmp/$img-img/*; do
    tar -tzf "$layer" >/dev/null 2>&1 || continue
    tar -tzf "$layer" | grep -qE "usr/bin/$img\$" || continue
    sudo tar -xzf "$layer" -C /tmp --strip-components=2 "usr/bin/$img"
  done
  sudo install -m 755 /tmp/$img /usr/local/bin/$img
  rm -rf /tmp/$img-img /tmp/$img
  /usr/local/bin/$img --version | head -1
 done

sudo useradd --system --no-create-home --shell /usr/sbin/nologin minio-user
sudo mkdir -p /var/lib/minio && sudo chown minio-user:minio-user /var/lib/minio
```

（实测环境为 aarch64，取出的 `minio` 为 `RELEASE.2026-08-04T00-00-00Z`（commit-id
`d88f46cc`）、`Runtime: go1.26.5 linux/arm64`；`mc` 为 `RELEASE.2026-09-16T00-00-00Z`
（commit-id `e952aa78`）、`Runtime: go1.27.1 linux/arm64`，均可直接执行。注意 `pgsty`
的 tag 用全零时间戳，与上游 `RELEASE.<日期>T<时刻>Z` 的命名习惯不同，不是笔误。）

`/etc/default/minio`（`chmod 600`，含口令）：

```bash
MINIO_ROOT_USER=fish
MINIO_ROOT_PASSWORD=REPLACE_ME_MINIO_PASSWORD
MINIO_VOLUMES=/var/lib/minio
# 只监听回环：外网访问一律经 §6 的 s3.<域名>
MINIO_OPTS="--address 127.0.0.1:9000 --console-address 127.0.0.1:9001"
```

`/etc/systemd/system/minio.service`：

```ini
[Unit]
Description=MinIO
After=network-online.target
Wants=network-online.target

[Service]
User=minio-user
Group=minio-user
EnvironmentFile=/etc/default/minio
ExecStart=/usr/local/bin/minio server $MINIO_VOLUMES $MINIO_OPTS
Restart=always
RestartSec=5
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
```

启动并建桶 + 仅公开商品图片（聊天媒体必须私有）：

```bash
sudo chmod 600 /etc/default/minio
sudo systemctl daemon-reload && sudo systemctl enable --now minio

# 桶名必须与 .env 的 S3_BUCKET 一致
export MC_HOST_local="http://fish:REPLACE_ME_MINIO_PASSWORD@127.0.0.1:9000"
mc mb --ignore-existing local/fish
# 从本仓库复制 infra/minio-public-policy.json 到 /etc/fish-public-policy.json。
# 若桶名不是 fish，先替换该 JSON 的 Resource 中的桶名。
mc anonymous set-json /etc/fish-public-policy.json local/fish

# 应用**不要**直接用 root 凭据：root 能建用户、删桶、改策略。给应用单开一个只作用于该桶的账号。
cat > /etc/minio-app-policy.json <<'JSON'
{
  "Version": "2012-10-17",
  "Statement": [
    { "Effect": "Allow", "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"],
      "Resource": ["arn:aws:s3:::fish/*"] },
    { "Effect": "Allow", "Action": ["s3:ListBucket", "s3:GetBucketLocation"],
      "Resource": ["arn:aws:s3:::fish"] }
  ]
}
JSON
mc admin user add local fish-app REPLACE_ME_MINIO_APP_SECRET
mc admin policy create local fish-app-rw /etc/minio-app-policy.json
mc admin policy attach local fish-app-rw --user fish-app
```

（桶名出现在策略 JSON 的两处 `arn:aws:s3:::fish`，改 `S3_BUCKET` 时要一起改。）

升级已有部署也必须重新应用上述匿名策略，替换原整桶 download 策略。仅 `listings/usr_*/*` 与
`listings/seed-*/*` 允许匿名 GetObject（#694 M8 起历史 raw-UUID 键 `listings/{uuid}/*` 撤出匿名直读，
只走 `/api/uploads/legacy/:token` 加密代理）；`reviews/*`（#475 交易评价配图的已确认固化前缀，#483 审查响应起**撤出**
匿名直读）、`chat-media/*`、`chat-media-final/*`、`listing-media/*`（#286 的上传 staging 前缀）、
`listing-review-media/*`（#286 的**审核中**固化前缀）与 `transaction-review-media/*`
（#475 的评价配图 staging 前缀）不能匿名读或列举。
上传时 presign 只签 `listing-media/{userId}/{id}.{ext}`，审核固化后才把字节写到服务端生成的
`listings/{userId}/{id}.{ext}`——机器判 REVIEW 的图先固化到
`listing-review-media/{userId}/{id}.{ext}`，人工放行时再复制到 `listings/*`——因此"未审核图片不进
公开 read model"依赖这条策略：**staging 与 review 前缀一旦被放开匿名读，未审核的图就能凭 presign
返回的键（或据此推出来的固化键）直接被外部访问**。审核中的图与评价配图对外只经
`GET /api/uploads/media/:token` 的短期签名代理（由 `MEETUP_TOKEN_SECRET` 派生、TTL 900s、
`Cache-Control: private, max-age=300`）暴露给有权查看的一方：小程序原生 `<Image>` 不带 cookie，
会话鉴权代理在端上根本显示不出来，所以这里用不可猜、会过期、且不泄露对象键的 capability URL，
而不是把它放进匿名直链——评价读 API 只对交易参与者开放，评价配图若匿名直读就是绕过参与者
边界的永久旁路（#483 审查响应），删除评价后亦然。`api` 进程本身对该桶读写，用上面那个只作用于桶的 `fish-app` 账号即可。

**对象存储兼容性要求（#475）**：交易评价配图 confirm 通过服务端 `PUT If-None-Match: *` 原子创建 final 对象，
对象存储必须支持 S3 条件写并正确返回 `412 Precondition Failed`（或并发冲突 `409 ConditionalRequestConflict`）；
不支持的存储（如下文的腾讯云 COS）只能靠单 API 进程内的排队兜底。
上线前必须在目标存储实测并发条件 PUT；不能仅凭 S3 API 兼容声明推定兼容。阿里云 OSS 的 S3 兼容接口
对该条件写头的支持存在差异/不保证，未验证前视为不兼容；这类部署可能覆盖已固化评价图片，需使用支持条件写的存储或另行实现服务端互斥。

**腾讯云 COS（含轻量对象存储）实测结论**：
- 只接受虚拟主机风格：设 `S3_VIRTUAL_HOSTED_STYLE=true`，且 `S3_ENDPOINT` 写**桶域名本身**
  （`https://<bucket>.cos.<region>.myqcloud.com`），`S3_REGION` 写桶地域（如 `ap-guangzhou`）。
  路径风格下读写与列举都会被拒（列举失败会让上传配额统计 fail-open）。
- 忽略 `If-None-Match: *`；条件写同时附带 COS 自有的 `x-cos-forbid-overwrite: true`，先后覆盖会被
  409/304 拦下。但它**不仲裁并发**（实测 8 个并发 PUT 全部 200），所以 API 在进程内按对象键串行化条件写
  （`apps/api/src/modules/uploads/storage.ts` 的 `writeMediaBytesIfAbsent`）。这只在**单个 API 进程**
  写桶时成立：COS 部署不要横向扩多个 API 实例。PUT 没拿到响应（网络错误 / 30s 超时）时，该键再隔离
  30s 才放行下一个写，避免与仍在途的前一个 PUT 重叠。
- 客户端直传的预签名 URL 指向桶域名：小程序后台的 request 合法域名要加上
  `https://<bucket>.cos.<region>.myqcloud.com`；PC 站浏览器直传要在桶的 CORS 里放行站点源的 `PUT`。
- 匿名读与生命周期规则不走本仓的 `infra/minio-*.json`：在 COS 控制台配置（轻量对象存储为 role mode，
  桶策略 / CORS / 生命周期 API 均返回 `AccessDenied`），或保持桶私有、由反代只放行 `listings/*` 的 GET。

**腾讯云 EdgeOne 加速与缓存刷新（#509）**：生产把 `s3.yuxiaoyingai.com` 接在 EdgeOne 后面，源站是
COS 桶 `yxy-1495664377`（站点 ID `zone-3wwbkh30yyhh`），节点缓存 **1 小时**且**忽略 URL 参数**。
对象键被换掉或删掉后，旧 URL 仍可能命中节点上的旧图，所以 worker 在删除公开商品图对象后要主动刷新缓存。

- 接入：加速域名 `s3.yuxiaoyingai.com` 的 CNAME 指向 EdgeOne 分配的接入地址；回源就是上面那个 COS 桶
  （虚拟主机风格、`S3_ENDPOINT` 写桶域名等结论同样适用）。
- 缓存规则：`listings/*` 按 1 小时缓存、忽略 URL 参数；`listing-media/*`、`listing-review-media/*`、
  `transaction-review-media/*` 等私有前缀不要缓存（它们本来就不在匿名读白名单里，见上文）。
- 生产 `S3_PUBLIC_URL` 写 `https://s3.yuxiaoyingai.com`（不带 `/fish` 前缀；通用示例里的 `/fish` 是
  自建 MinIO 的公共前缀）。刷新 URL 就是 `S3_PUBLIC_URL/<key>`，与上面的 `listings/*` 缓存规则对得上。
- 证书：改用 EdgeOne 的免费证书（在控制台为加速域名申请/托管），不要再让 §6 的 `certbot` 给这个域名续期；
  若不再需要自建 MinIO 的 `s3.<域名>` 反代，可删除 §6 对应的 s3 server 块（主站证书配置不要删）。
- worker 的刷新开关（`CDN_PURGE_TRANSPORT` / `EDGEONE_ZONE_ID` 写进 `/srv/fish/.env`；腾讯云密钥与内容
  审核共用同一把，按 §4 放 `/etc/fish/tencent-cloud.env`，由 API 与 worker 两个 unit 的
  `EnvironmentFile` 注入——不要写进 `/srv/fish/.env`）：

```bash
# /srv/fish/.env
CDN_PURGE_TRANSPORT=edgeone
EDGEONE_ZONE_ID=zone-3wwbkh30yyhh

# /etc/fish/tencent-cloud.env（root:root、chmod 600；需具备 EdgeOne 刷新权限）
TENCENT_CLOUD_SECRET_ID=...
TENCENT_CLOUD_SECRET_KEY=...
```

默认 `none`：不发任何外部请求，本地 / CI 与未接 EdgeOne 的部署行为不变。`edgeone` 时每轮清理把本批
成功删除的公开键合并成**一次** `CreatePurgeTask`（`Type=purge_url`，URL 为 `S3_PUBLIC_URL/<key>`；
同一轮还会单独补刷到期重试键，最坏情况是两次请求，同一批 URL 仍只发一次）；
刷新失败只写日志、不回滚对象删除：失败键从对象删除队列移到**独立的刷新重试队列**
（`listing_image_deletions.next_attempt_at`），到期只补刷新、不再重删对象，因此不会占住后续对象删除的批次头部
（节点缓存最多 1 小时后自然过期；`FailedList` 部分失败也只把失败 URL 对应的键移入重试队列，其余行照常删台账）。

**staging 前缀要配生命周期过期（#483 审查响应）**：confirm 刻意不删 staging 源对象（保守
选择，非重试安全的必要条件——final 键已存在时 confirm 幂等成功、不依赖 staging 存活），
presign 直传也无法在签名层强制声明大小（Bun 的 presign 只签 host，
超大对象会先落进 staging、由 confirm 拒绝引用），所以 staging 垃圾靠桶的生命周期规则兜底。
`docker compose run --rm minio-init`（与 CI 同路径）会用 `infra/minio-ilm.json` 做
`mc ilm rule import`——**整体替换**桶的生命周期配置（期望态语义，与匿名策略 JSON 一致，
重复运行收敛到同一份）；生产环境若额外配过其它生命周期规则，需先把它们并进这份 JSON：

```bash
mc ilm rule import local/fish < infra/minio-ilm.json
```

`listing-media/`（#286 的 listing staging 前缀）有同样的垃圾留存形态，但属对象回收的整体
口径（#476），不在 #475 范围内处理。

上线前执行 `MEETUP_TOKEN_SECRET=$(openssl rand -hex 32) bun --env-file=.env apps/api/scripts/media-smoke.ts`，
验证聊天直链返回 403、鉴权代理仍能读取及 Range 播放。那个变量是因为脚本会**自己拉起一个 API 进程**
（`apps/api/scripts/media-smoke.ts:52`），而 API 启动时会校验面交码密钥（§4）；这里给的是只活在这条
命令里的一次性值，**不要**写进 `.env`——生产的密钥归 §4 的 `/etc/fish/api-mail.env`。#141 起 API 还
强制要求 AI 润色配置，脚本会自己注入 stub 的两个变量（不会出网），不必再手工传。

## 4. 代码与环境变量

```bash
sudo -u fish git clone <仓库地址> /srv/fish
cd /srv/fish
sudo -u fish -H /usr/local/bin/bun install --frozen-lockfile
```

> **不要裁剪 devDependencies**（不要用 `--production`）：`bun run db:migrate` 走 `drizzle-kit`，
> 而 `drizzle-kit` 需要一个 Node 语义的 Postgres 驱动，即 `packages/db` 的 devDependency `postgres`。
> 这是刻意例外，见 [architecture.md](architecture.md)「一个已知的驱动例外」。

`/srv/fish/.env`（`chown fish:fish`、`chmod 600`，**绝不提交**）：

```bash
# 库：host 必须是 localhost / 127.0.0.1（同机部署）
DATABASE_URL=postgres://fish:REPLACE_ME_DB_PASSWORD@127.0.0.1:5432/fish

# API
API_PORT=3000
# ⚠️ 必须是 https 且与浏览器地址**逐字符一致**（无尾斜杠）。
# 它同时是 CORS 白名单与会话 cookie 的 Secure 开关：
# apps/api/src/app.ts 用 WEB_ORIGIN.startsWith('https://') 推导 secureCookie，
# 写成 http:// 会话 cookie 就不会带 Secure。
WEB_ORIGIN=https://fish.example.com

# 对象存储：这两个地址必须**服务端与浏览器都能访问**（原因见 §9 第 4 条）
S3_ENDPOINT=https://s3.fish.example.com
S3_REGION=us-east-1
# 用 §3 建的最小权限账号，不是 root
S3_ACCESS_KEY_ID=fish-app
S3_SECRET_ACCESS_KEY=REPLACE_ME_MINIO_APP_SECRET
S3_BUCKET=fish
S3_PUBLIC_URL=https://s3.fish.example.com/fish
```

`@fish/shared/env` 的 Zod schema 要求 api 与 worker **都**能拿到这 9 项（`WEB_ORIGIN`、
`S3_*` 即使 worker 用不到也必须存在；其中 8 项无默认值，`API_PORT` 有默认），
缺一项进程直接启动失败——这是刻意的 fail-fast。

下面这几项**只有 API 需要**（邮件、面交码、AI 润色、订阅消息模板），统一放
`/etc/fish/api-mail.env`（`root:root`、`chmod 600`，由 §5.1 的 `EnvironmentFile` 注入）。
文件名里的 `mail` 是历史遗留：自 #70 起它承载**大部分** API 专属密钥。
**腾讯云密钥是例外**：`TENCENT_CLOUD_SECRET_ID/KEY` 由 API（内容审核）与 worker（EdgeOne 缓存
刷新）共用，单独放 `/etc/fish/tencent-cloud.env`（同样 `root:root`、600），由 §5.1 / §5.2 两个 unit
各自 `EnvironmentFile` 注入；升级时把 `api-mail.env` 里旧的 `TENCENT_CLOUD_*` 行删掉，避免两处各一份。
`tencent-cloud.env` 是**可选文件**：未接腾讯云（`CDN_PURGE_TRANSPORT=none`、`CONTENT_MODERATION_TRANSPORT=local`）
时可以不存在，unit 里用 `EnvironmentFile=-` 前缀；接入 EdgeOne / 腾讯云审核时必须存在并纳入 fish-ops 的配置备份（§10）。
以上密钥都不要写进 api/worker 共用的 `/srv/fish/.env`：那个文件在应用工作目录里，是 `git add`、镜像同步、
"随手 cat 给同事"最容易顺手带上的位置。
（这缩小的是**误提交 / 误扩散**面，不是权限边界：unit 是 `User=fish`，同 uid 的进程能从
`/proc/<pid>/environ` 读到注入后的值，所以应用代码被攻破时两种放法等价。此为 Linux 语义，
本机未实测。）

```bash
# 校园认证邮件（仅 API 加载）：飞书企业邮箱 SMTP，465 隐式 TLS
MAIL_TRANSPORT=smtp
SMTP_HOST=smtp.feishu.cn
SMTP_PORT=465
SMTP_SECURE=true
SMTP_USER=noreply@YOUR_DOMAIN
SMTP_PASS=REPLACE_ME_SMTP_PASSWORD
SMTP_FROM="鱼小应 <noreply@YOUR_DOMAIN>"

# #70 面交码的 HMAC 签名密钥（仅 API 加载；必填且不少于 32 字符）
MEETUP_TOKEN_SECRET=REPLACE_ME_64_HEX

# #141 商品描述 AI 润色的上游（仅 API 加载；transport 必填，无默认值）
# #735 自动识别复用同一模型，因此该模型必须支持图片输入（多模态）。
# 换服务商只改 BASE_URL 与 MODEL 两行；API_KEY 从服务商控制台取。
AI_POLISH_TRANSPORT=live
AI_POLISH_BASE_URL=https://api.deepseek.com
AI_POLISH_API_KEY=REPLACE_ME_UPSTREAM_KEY
AI_POLISH_MODEL=DeepSeek-V4.1-Flash

# #462 微信订阅消息（仅 API 加载；三项都可选，留空 = 该 kind 未开通）
# 值是「微信公众平台 → 功能 → 订阅消息」里的 priTmplId（43 位），不是模板标题。
WECHAT_SUBSCRIBE_TMPL_CHAT=dfuovKQoKXQJzo5t3ayKnQvW1ZunS8pwB7X0ZoZzzF8
WECHAT_SUBSCRIBE_TMPL_TX=31NYOZH2qjoGUp93gRTy3RhOON5fW_RxoOgVHyUex4M
WECHAT_SUBSCRIBE_TMPL_REVIEW=mskwaeWwNkJnu9_qG_7sBrh50Qe2pvr5URzQa2vgfVo
```

**#462 订阅消息**的三项是**可选**的：留空（或整行不写）表示该 kind 未开通，启动不受影响。
只有 `WECHAT_TRANSPORT=live` **且**对应模板 ID 非空时才真的推送；两个条件缺一个，整个功能关闭
（端上从 `GET /subscribe-messages/config` 拿到 `null`，因此不会弹授权框；写接口返回
`503 SUBSCRIBE_MESSAGES_DISABLED`）。模板 ID 形状是 20–64 位 `[A-Za-z0-9_-]`，写错（空格、引号、
中文占位符）在**启动时**就失败，错误信息只报变量名、不回显值。

模板字段必须与 `apps/api/src/modules/subscribe-messages/templates.ts` 里的键名一一对应
（CHAT：`thing4/thing2/thing28/time3`，TX：`thing6/phrase3/time8/thing5`，
REVIEW：`thing2/phrase1/date3/thing7`）；**换模板就要改代码**，运维只改 ID 是发不出去的
（字段对不上，微信回 `47003`，投递行转 `FAILED`，`last_errcode` 记 47003）。

投递循环跑在 **API 进程**里（15 秒一轮，随 `Bun.serve` 一起 `start()`；SIGINT/SIGTERM 时
`await stop()`，最多等 20 秒让在途那条落定），不占 worker 的常驻名额——它复用 API 已有的
`createWechatAccessTokenService`（那是唯一的 access_token 缓存），另起一份会互相打 `40001`。
滚动重启时最坏丢 15 秒的一轮登记，下一轮会补上（登记按「来源 × 收件人」唯一键去重，重启重扫
不会重复推送；聊天另按「会话 × 收件人」30 分钟内最多 1 条限频）。额度是**一次性订阅**：
用户在端上每「允许」一次该 kind +1（封顶 50），每发出一条 -1，为 0 时不发并把投递行标成
`SKIPPED`（`last_error=no_quota`）。

**发送前会先把该行提交成 `SENDING`**（微信调用不在数据库事务里），所以进程被强杀时留下的
`SENDING` 行下一轮会被判成 `FAILED`（`last_error=interrupted`）并**不再重发** —— 那种情况下
我们无法确定微信是否已经收到，宁可漏一条也不让用户收到两条一模一样的提醒（那一次预留的额度
也不退回）。查到 `interrupted` 只是"发送中断"，不是微信拒收。查失败原因：
`SELECT kind, status, attempts, last_errcode, last_error FROM subscribe_message_deliveries
WHERE status <> 'SENT' ORDER BY created_at DESC LIMIT 50;`（这张表只有脱敏原因，没有 openid、
token 与消息正文）。

`SMTP_PASS` 是飞书邮箱后台为该账号生成的 **SMTP 专用密码**，不是登录密码。`SMTP_PORT` /
`SMTP_SECURE` 可省略（默认 465 / true）；只支持隐式 TLS，不支持 587 STARTTLS；`SMTP_SECURE=false`
（明文）只允许 `SMTP_HOST` 为回环地址，否则启动即失败（不依赖 `NODE_ENV`）。仍可改用 Resend：`MAIL_TRANSPORT=resend` 加
`RESEND_API_KEY` / `RESEND_FROM` 两行（需先在 Resend 验证发件域名）。

`SMTP_PASS` 原样写进 systemd `EnvironmentFile`、不加引号：飞书生成的专用密码是字母数字，没有问题；
若口令含 `\`、引号、`$`、`#` 或首尾空格，要改成双引号包裹并对 `\` 和 `"` 转义，否则 systemd 读到的值
与原文不同，AUTH 会一直失败。

**只有首次部署**才用下面这段整份写入；两个密钥都从 `read` 进内存再落盘，不要直接粘在命令里——
那会永久留在 root 的 shell 历史里。`SMTP_USER` / `SMTP_FROM` 也必须问进来：`loadMailTransportEnv`
只验它们非空（`SMTP_FROM` 另验地址格式），占位域名会照样把服务起起来、直到发信时才失败。

```bash
sudo install -d -m 755 /etc/fish
read -r  -p 'SMTP 账号（如 noreply@your-domain）: ' SMTP_USER
read -rs -p 'SMTP 专用密码（不回显）: ' SMTP_PASS && echo
read -rs -p 'AI 润色上游密钥（不回显）: ' AI_POLISH_API_KEY && echo
{
  printf 'MAIL_TRANSPORT=smtp\n'
  printf 'SMTP_HOST=smtp.feishu.cn\n'
  printf 'SMTP_USER=%s\n' "$SMTP_USER"
  printf 'SMTP_PASS=%s\n' "$SMTP_PASS"
  printf 'SMTP_FROM="鱼小应 <%s>"\n' "$SMTP_USER"
  printf 'MEETUP_TOKEN_SECRET=%s\n' "$(openssl rand -hex 32)"
  printf 'AI_POLISH_TRANSPORT=live\n'
  printf 'AI_POLISH_BASE_URL=https://api.deepseek.com\n'
  printf 'AI_POLISH_API_KEY=%s\n' "$AI_POLISH_API_KEY"
  printf 'AI_POLISH_MODEL=DeepSeek-V4.1-Flash\n'
} | sudo tee /etc/fish/api-mail.env >/dev/null
sudo chown root:root /etc/fish/api-mail.env && sudo chmod 600 /etc/fish/api-mail.env
unset SMTP_USER SMTP_PASS AI_POLISH_API_KEY
```

**已经按旧版手册部署过的机器不要重跑上面那一段**：`tee` 是整文件覆写，会顺手换掉
`MEETUP_TOKEN_SECRET`，所有已签发未核销的面交码立刻失效（§9 第 12 条）。升级只需补那一行：

```bash
sudo grep -q '^MEETUP_TOKEN_SECRET=' /etc/fish/api-mail.env \
  || printf 'MEETUP_TOKEN_SECRET=%s\n' "$(openssl rand -hex 32)" | sudo tee -a /etc/fish/api-mail.env >/dev/null
```

**已经用 Resend 部署过、要切到飞书 SMTP 的机器**：同样不要重跑整份写入，只替换邮件那几行
（先删旧的 `MAIL_TRANSPORT` / `RESEND_*`，再追加 SMTP 配置，然后重启 API）：

```bash
read -r  -p 'SMTP 账号（如 noreply@your-domain）: ' SMTP_USER
read -rs -p 'SMTP 专用密码（不回显）: ' SMTP_PASS && echo
sudo sed -i '/^MAIL_TRANSPORT=/d;/^RESEND_/d;/^SMTP_/d' /etc/fish/api-mail.env
{
  printf 'MAIL_TRANSPORT=smtp\n'
  printf 'SMTP_HOST=smtp.feishu.cn\n'
  printf 'SMTP_USER=%s\n' "$SMTP_USER"
  printf 'SMTP_PASS=%s\n' "$SMTP_PASS"
  printf 'SMTP_FROM="鱼小应 <%s>"\n' "$SMTP_USER"
} | sudo tee -a /etc/fish/api-mail.env >/dev/null
unset SMTP_USER SMTP_PASS
```

**#141 起 API 还需要四个 AI 变量，且 `AI_POLISH_TRANSPORT` 无默认值**：升级后不补它，API 会**直接
启动失败**（`环境变量校验失败：AI_POLISH_TRANSPORT 必须显式设置为 stub 或 live`），配合
`Restart=always` 就是反复重启。老机器用下面这段追加（`tee -a` 不覆写已有行，不会动面交码密钥）：

```bash
read -rs -p 'AI 润色上游密钥（不回显）: ' AI_POLISH_API_KEY && echo
{
  printf 'AI_POLISH_TRANSPORT=live\n'
  printf 'AI_POLISH_BASE_URL=https://api.deepseek.com\n'
  printf 'AI_POLISH_API_KEY=%s\n' "$AI_POLISH_API_KEY"
  printf 'AI_POLISH_MODEL=DeepSeek-V4.1-Flash\n'
} | sudo tee -a /etc/fish/api-mail.env >/dev/null
unset AI_POLISH_API_KEY
```

暂时不开通这个功能也要写这四行（否则 API 起不来）：把 `AI_POLISH_TRANSPORT` 写成 `stub`、
`AI_POLISH_BASE_URL` 指向本地假服务（`apps/api/scripts/ai-polish-stub.ts`）即可，但**生产不要用
stub**——它返回的是演示文案，客户端会带"演示文案·非真实模型"角标。

- `AI_POLISH_TRANSPORT` 必填且无默认值，取值非法同样启动失败；选 `live` 时
  `AI_POLISH_BASE_URL` / `AI_POLISH_API_KEY` / `AI_POLISH_MODEL` 三项缺一即失败——与
  `MAIL_TRANSPORT` 同一 fail-fast 口径，不静默回退。选 `stub` 也要求 `AI_POLISH_BASE_URL`
  （它是真 HTTP 服务，"stub" 指模型是假的，不是指进程内有个假实现）。
- 上游密钥轮换不影响存量数据——这与 `MEETUP_TOKEN_SECRET` 不同（换后者会让未核销的面交码立刻
  失效）。但它同样会随 §10 备份的 `config-*.tar.gz` 进备份，泄漏处置按同一口径。
- 本期**不设成本上限与告警**：用量落在 `ai_polish_requests`
  （`outcome` / `prompt_tokens` / `completion_tokens` / `latency_ms`），事后查表；配额是每用户
  最小间隔 5s + 滚动 24h 30 次正常调用，另有 `EMPTY` 出口的单列 60/日桶（#173）
  ——每账号 24h 内的调用上界因此是 **89 次**（29 次非 `EMPTY` + 59 次 `EMPTY` + 1 次在飞占位）。

- 用 `openssl rand -hex 32`（64 个 `[0-9a-f]`）而不是 `base64`：systemd 的 `EnvironmentFile`
  不做 shell 展开，纯 hex 可以免掉 `$`、引号与 `#` 引发的整类解析歧义。
- **不要把 `.env.example` 里那行 `dev-only-meetup-secret-…` 抄到生产**。它在公开仓库里，
  照抄等于公开签名密钥，任何人可离线伪造任意面交码。
- `MAIL_TRANSPORT` 必填，选择 `smtp` 缺 `SMTP_HOST` / `SMTP_USER` / `SMTP_PASS` / `SMTP_FROM`
  任一项、或选择 `resend` 缺少密钥或发件人时 API 启动失败；`NODE_ENV` 不选择
  transport。`outbox` 仅供本地开发，不能投递真实邮件。若从 `.env.example` 复制了生产 `.env`，
  移除其中的 `MAIL_TRANSPORT=outbox` 与 `MEETUP_TOKEN_SECRET=dev-only-…`，避免与 API 专属配置并存。

**#228 起 API 还需要内容安全审核配置，且 `CONTENT_MODERATION_TRANSPORT` 无默认值**：升级后不补它，API
同样**直接启动失败**（`环境变量校验失败：CONTENT_MODERATION_TRANSPORT 必须显式设置为 local 或 tencent`），
配合 `Restart=always` 就是反复重启。生产必须写 `tencent`——`local` 在 `NODE_ENV=production` 下被
`loadContentModerationEnv` 直接拒绝，这是刻意的：本地词表不是内容安全审核，禁止生产兜底。

```bash
read -rs -p '腾讯云 SecretId: ' TENCENT_CLOUD_SECRET_ID
read -rs -p '腾讯云 SecretKey（不回显）: ' TENCENT_CLOUD_SECRET_KEY && echo
read -r  -p 'TMS（文本）BizType: ' TENCENT_TMS_BIZ_TYPE
read -r  -p 'IMS（图片）BizType: ' TENCENT_IMS_BIZ_TYPE
read -r  -p 'TMS（聊天文本）BizType: ' TENCENT_TMS_CHAT_BIZ_TYPE
read -r  -p 'TMS（公开 UGC）BizType: ' TENCENT_TMS_UGC_BIZ_TYPE
read -r  -p 'IMS（聊天图片）BizType: ' TENCENT_IMS_CHAT_BIZ_TYPE
read -r  -p 'IMS（公开 UGC 图片）BizType: ' TENCENT_IMS_UGC_BIZ_TYPE
{
  printf 'CONTENT_MODERATION_TRANSPORT=tencent\n'
  printf 'TENCENT_CLOUD_SECRET_ID=%s\n' "$TENCENT_CLOUD_SECRET_ID"
  printf 'TENCENT_CLOUD_SECRET_KEY=%s\n' "$TENCENT_CLOUD_SECRET_KEY"
  printf 'TENCENT_TMS_BIZ_TYPE=%s\n' "$TENCENT_TMS_BIZ_TYPE"
  printf 'TENCENT_IMS_BIZ_TYPE=%s\n' "$TENCENT_IMS_BIZ_TYPE"
  printf 'TENCENT_TMS_CHAT_BIZ_TYPE=%s\n' "$TENCENT_TMS_CHAT_BIZ_TYPE"
  printf 'TENCENT_TMS_UGC_BIZ_TYPE=%s\n' "$TENCENT_TMS_UGC_BIZ_TYPE"
  printf 'TENCENT_IMS_CHAT_BIZ_TYPE=%s\n' "$TENCENT_IMS_CHAT_BIZ_TYPE"
  printf 'TENCENT_IMS_UGC_BIZ_TYPE=%s\n' "$TENCENT_IMS_UGC_BIZ_TYPE"
} | sudo tee -a /etc/fish/tencent-cloud.env >/dev/null
sudo chown root:root /etc/fish/tencent-cloud.env && sudo chmod 600 /etc/fish/tencent-cloud.env
unset TENCENT_CLOUD_SECRET_ID TENCENT_CLOUD_SECRET_KEY
```

- 八项缺一即启动失败；SecretId / SecretKey 与其它腾讯云配置同处 `/etc/fish/tencent-cloud.env`
  （`root:root`、600；API 与 worker 共用，见 §4），轮换后重启 API 与 worker 生效，不影响存量数据。
- `TENCENT_CLOUD_REGION` 可选，默认 `ap-guangzhou`；应与存储/会话所在地域一致，跨境调用会明显变慢。
- `TENCENT_TMS_BIZ_TYPE` / `TENCENT_IMS_BIZ_TYPE` 是腾讯云控制台按业务创建的两个策略号（文本、图片
  各一），会作为审核结果的 `policyVersion` 记录，便于事后按策略回溯。
- **私聊策略号缺失时怎么补（#694 M4）**：`CONTENT_MODERATION_TRANSPORT=tencent` 下八个策略号是**一起**
  校验的（`packages/shared/src/env.ts`），所以「只补私聊」也得和另外六项同时出现在同一份 env 文件里。
  控制台按「内容安全 → 策略 → 自定义策略」分别建**私聊文本**与**私聊图片**两个策略，场景选「社交-私聊」，
  记录 BizType 后按下述步骤追加，**不要**把 BizType 或密钥写进仓库：

  ```bash
  read -r -p 'TMS（聊天文本）BizType: ' TENCENT_TMS_CHAT_BIZ_TYPE
  read -r -p 'IMS（聊天图片）BizType: ' TENCENT_IMS_CHAT_BIZ_TYPE
  {
    printf 'TENCENT_TMS_CHAT_BIZ_TYPE=%s\n' "$TENCENT_TMS_CHAT_BIZ_TYPE"
    printf 'TENCENT_IMS_CHAT_BIZ_TYPE=%s\n' "$TENCENT_IMS_CHAT_BIZ_TYPE"
  } | sudo tee -a /etc/fish/tencent-cloud.env >/dev/null
  sudo systemctl restart fish-api
  journalctl -u fish-api --since '2 minutes ago'   # 有「环境变量校验失败」就是没补齐或复用了商品策略号
  ```

  这两项必须与商品（`TENCENT_TMS_BIZ_TYPE` / `TENCENT_IMS_BIZ_TYPE`）、公开 UGC 的策略号都不同，
  复用会直接启动失败（`环境变量校验失败：TENCENT_TMS_CHAT_BIZ_TYPE 必须与 … 不同`）。
  staging 上仍可用 `CONTENT_MODERATION_TRANSPORT=local`（不需要这两项）：本地词表对私聊文本只做
  联系方式引流判定（命中即 REVIEW），图片一律 REVIEW，**它不是内容安全审核**，生产环境会被拒绝启动。

- **公开 UGC 必须使用独立策略号（#694 M5）**：许愿墙 `keyword`/`description` 与商品、聊天策略号都不同；`CONTENT_MODERATION_TRANSPORT=local` 时走本地词表，仅是开发兜底。商品留言、回复与交易评价正文（#694 M6）同样走该策略号，审核字段为 `publicContent`：联系方式类灰区规则使用公开场景专配的 `PUBLIC_EXTERNAL_CONTACT`（REVIEW），不复用商品 `EXTERNAL_CONTACT`，也不是私聊的 `content` 判定；BLOCK/REVIEW 都在落库前拒绝（`COMMENT_CONTENT_*` / `REVIEW_CONTENT_*` 错误码区分违规与待人工确认），上游故障 503 且可原样重试。无正文评价目前只校验图片结构与归属，图片内容审核见评价图片批次。许愿墙 BLOCK 直接 422 `WISH_CONTENT_BLOCKED`，REVIEW 落 `PENDING_REVIEW` 不进需求池、不投递匹配，由 `/admin/wishes/moderation` 人工放行/拒绝；编辑命中 REVIEW 只写 pending 字段，公开内容保持不变；上游故障 503 `CONTENT_MODERATION_UNAVAILABLE`（fail-closed，不落库）。

- **昵称 / 个性签名同样走公开 UGC 策略号（#694 M5）**：`PATCH /profile` 在写库**之前**把变化的文本字段送
  `TENCENT_TMS_UGC_BIZ_TYPE`（字段名 `nickname` / `signature`，命中 `PUBLIC_EXTERNAL_CONTACT` 即为
  REVIEW）。结论语义：
  - **ALLOW**：昵称、签名、头像在**一次 UPDATE** 里一起生效；同一提交里只要有一个字段非 ALLOW，整次提交都不写公开值。
  - **BLOCK**：返回 **422 `PROFILE_CONTENT_BLOCKED`**（`details` 指明是 `nickname` 还是 `signature`），
    `users` 的任何公开列都不改，端上提示修改后重试。
  - **REVIEW**：新值写入 `profile_moderation_records`（payload 只含本次变化的列），返回 200 且 `pending`
    给出待审快照；`user` 仍是**旧的已审公开值**。旧值继续对外可见，待审值只有本人（`pending` 字段）与
    管理员（`/admin/profile/moderation`）可见，**不进入任何公开投射**（列表、商品卡、聊天、评价、通知）。
  - **上游不可用**：**503 `CONTENT_MODERATION_UNAVAILABLE`**，整次提交不落库、不切换头像（fail-closed，
    不静默降级为 ALLOW）。
  - 管理员放行在一次事务里原子切换 payload 涉及的公开列（未提交的列不动），并写
    `admin_audit_logs`（action `PROFILE_MODERATION_DECISION`、target `PROFILE_MODERATION_RECORD`）；
    记录带乐观版本，重复放行不会二次切换公开值，版本过期返回 **409 `PROFILE_MODERATION_CONFLICT`**。
    头像只在 IMS 判定 ALLOW 时才会进入待审 payload 或直接生效，文字与头像不会出现「文字失败但头像换了」的部分提交。

- **交易评价配图使用独立的公开 UGC 图片策略号（#694 M5c）**：`TENCENT_IMS_UGC_BIZ_TYPE` 必须与商品、
  聊天图片策略号都不同；缺项或复用都会让 API 启动失败。confirm 时服务端读取全量字节，校验 staging 键域、
  大小、MIME、魔数与 sha256 后，把这**同一份**字节交给 IMS（不回读 staging，防 TOCTOU）；腾讯 transport
  还必须比对本地 MD5 与上游 `FileMD5`，缺失或不一致按 fail-closed 返回 503。结论：
  `ALLOW` 才写 `reviews/` 公开键并签发代理 URL；`REVIEW` 写私有 `review-moderation-media/`（仅作者本人与
  管理员可读，作者端显示待审），进入 `/admin/reviews/moderation` 队列；`BLOCK` 不产生公开 final 对象、
  删除 staging 并返回 **422 `REVIEW_IMAGE_BLOCKED`**。评价提交只接受本人台账中有效结论非 `BLOCK` 的键；
  公开评价列表隐藏含未放行图片的整条评价，管理员放行后自动恢复公开。管理端放行/拒绝写 `admin_audit_logs`
  （action `REVIEW_MODERATION_DECISION`、target `REVIEW_MODERATION_RECORD`），带乐观版本，过期或重复冲突
  返回 **409 `REVIEW_MODERATION_CONFLICT`**；放行前会重读私有对象并校验 sha256，字节被替换则拒绝放行。

- **聊天必须使用独立策略号（#694 M1）**：文本 `TENCENT_TMS_CHAT_BIZ_TYPE`、图片
  `TENCENT_IMS_CHAT_BIZ_TYPE`。聊天正文/图片是私聊内容，不能套商品策略（商品策略会把「加微信」这类
  正常商品描述话术判成引流）。任一缺失、或与 `TENCENT_TMS_BIZ_TYPE` / `TENCENT_IMS_BIZ_TYPE` 相同
  时 API 都会启动失败；聊天审核结论与 `chat_moderation_records` 的 `policyVersion` 一一对应，便于按
  策略回溯。
  文本：`ALLOW` 正常投递，`REVIEW` 落 `PENDING_REVIEW`（仅发送者可见，等待人工队列），`BLOCK` 返回
  **422 `MESSAGE_CONTENT_BLOCKED`** 且不落消息行；上游超时/失败返回 **503
  `CONTENT_MODERATION_UNAVAILABLE`** 且不落消息行（fail-closed，不推送、不计未读）。
  图片：服务端先把上传字节固化为不可覆盖的快照，再把同一份字节交给 IMS，并严格比对本地 MD5 与上游
  `FileMD5`；不一致按 fail-closed 处理（503），拒绝时清理快照、不生成可见媒体消息；待审图片只对发送者
  可见。**上线前必须验证聊天 IMS 策略号真实返回 `FileMD5`**：用授权测试环境跑
  `bun --env-file=.env apps/api/scripts/moderation-live-probe.ts --chat <样例图路径>`，确认输出的
  `contentDigest` 为 32 位 MD5；若上游不回该字段，所有聊天图片都会 503（不泄漏，但功能不可用）。语音：在接入可验证的音频审核前**显式关闭发送**，`POST /conversations/:id/media/presign` 与
  `POST …/media` 对 `VOICE` 返回 **422 `VOICE_SEND_DISABLED`**；历史语音仍可正常读取。
- **聊天限流（#694 M3）**：服务端用 `rate_limit_events` 单表做滑动窗口，跨实例共享、不依赖单进程
  内存（也未引入 Redis）。初始策略冻结在 `apps/api/src/modules/rate-limit/limits.ts`：
  单会话文本 **30 条/60 秒**、单账号全站文本 **120 条/60 秒**、单账号媒体预签名 **30 次/60 秒**、
  单账号媒体落库 **30 次/60 秒**、同一买家 **10 分钟内最多主动联系 10 个新卖家**（已有会话复用不消耗）。
  幂等重放、封禁/拉黑守卫拒绝的请求都不计数；任一桶超限整单拒绝且不写任何计数行。命中返回
  **429**（`MESSAGE_RATE_LIMITED` / `MEDIA_RATE_LIMITED` / `CONVERSATION_RATE_LIMITED`）+ `Retry-After`
  与 `error.retryAfterSeconds`，端上据此倒计时。改策略必须同时改常量、测试与本节。
- 日志只允许出现腾讯 `RequestId`：Secret 与完整私密文本（含图片字节）都不进日志。密钥随 §10 备份
  的 `config-*.tar.gz` 进备份，泄漏处置与其它 API 密钥同口径。
- **接线面（#228）**：商品**文本**（title / description）在 `POST /listings` 与 `PATCH /listings/:id`
  的**事务外**走 TMS，判定与 `listing_moderation_records` 的 provider 元数据一一对应；商品**图片**在
  `POST /uploads/confirm` 走 IMS 并先固化到不可覆盖的 final 键（#286）。`local` transport 下文本仍按
  本地词表判定、图片恒为 REVIEW（进人工队列），仅供开发/测试。
- **监控**：审核不可用时接口返回 **503 `CONTENT_MODERATION_UNAVAILABLE`** 且**不落库**（CREATE 不建商品、
  UPDATE 不改旧内容、图片 confirm 不标可引用）——这是设计上的 fail-closed，不是故障降级。按 5xx 比例
  与 `reason=timeout|network|throttled|upstream_error` 日志告警；持续 503 时先查腾讯云侧配额/密钥。
- **模型二审（worker）**：`MODERATION_MODEL_REVIEW_MODE` 缺省 `off`；`shadow` 只落记录、
  不改任何状态（后台详情页标注「影子模式」并在群里标注「模型认为」）；`enforce` 才让模型的
  `PASS` 自动上架、`BLOCK` 自动拒绝。开启前必须补齐 `MODERATION_MODEL_BASE_URL /
  MODERATION_MODEL_API_KEY / MODERATION_MODEL_MODEL`（缺一 worker 启动失败），并确认端点能看图——
  用一张 1×1 png 打一次 `/chat/completions`，响应 `usage.prompt_tokens` 明显大于纯文本即可。
  色情/低俗/违禁/暴恐/辱骂五类标签即使腾讯只给 REVIEW 也不进模型，直接人工——**文本与图片分别判**：
  文本看 `listing_moderation_records.label`，图片看 `listing_media_objects.provider_label`。
  自动放行的前提是「每一张 REVIEW 图都被模型看到」：REVIEW 图超过 6 张、任意一张读不出来、
  整包超过 8MB、引用了没有台账行的老图（#286 之前）、或者腾讯那一行**没有标签**（存量数据，
  判不了是否属于五类严重标签），都**不调模型或直接转人工**，不会出现「审了一半就上架」。
  模型置信度低于 0.8（含没给）同样转人工。自动放行只结算模型实际看过的那些图。
  新建商品与**编辑后重新进入 REVIEW** 的商品都会投这条 job；同一份内容（`input_digest`）用同一
  提示词/模型只落一行，影子期与「没把握」的旧行在重跑时会被本次结论覆盖。切 `enforce` 后要把
  影子期已经跑过、仍停在 `REVIEW` 的商品重投一次（否则它们的 job 已经消费掉了）：

  ```sql
  INSERT INTO jobs (type, payload)
  SELECT 'LISTING_MODERATION', jsonb_build_object('listingId', id)
  FROM listings WHERE moderation_status = 'REVIEW'
  ON CONFLICT DO NOTHING;
  ```

  模型失败（超时/网络/HTTP/解析）一律收敛为 `ERROR` 转人工，**不存在"模型挂了就放行"**的分支；
  影子期与转人工**不给卖家发结论通知**（只有自动放行/自动拒绝才发）。
  观察口径：`worker.started` 日志里的 `moderationReviewMode`；后台审核详情的「模型复核」区块
  （模型结论 + 实际动作 + 耗时 + 置信度）；`moderation_model_reviews` 里按 `outcome` 汇总。
  回滚只需把 `MODERATION_MODEL_REVIEW_MODE` 改回 `off` 并重启 worker——已有记录保留，审核退回
  「REVIEW 全人工」。
- **飞书审核台（群里的「通过 / 拒绝」卡片）**：可选。`MODERATION_BOT_TOKEN` 与
  `MODERATION_BOT_ACTOR_USER_ID` **必须同时给**（只给一个启动失败）：前者是静态 token（≥32 字符，
  `openssl rand -hex 32` 生成），后者是审计主体（管理员账号，不填点击人时的兜底）——机器人没有
  会话身份，`admin_audit_logs` 的 `actor_user_id` 仍记这个账号，实际点击人的昵称记在同一行的
  `after.actorLabel`（后台「人工决定」里显示「张三（飞书）」）。群里任何人都能点。两个都不配就不挂载
  `/internal/moderation`（404），部署里没有机器人时不存在这个入口。

  能力刻意只有两条，都不超出 `/admin` 已有的判定语义（共用同一个 `decideModeration` 事务：

  ```bash
  # 待审商品（默认 5 条，最多 10 条；图片是短期签名 URL）
  curl -sS -H "Authorization: Bearer $MODERATION_BOT_TOKEN" \
    "https://<api>/internal/moderation/pending?limit=5"

  # 通过 / 拒绝（recordId 来自上一条的 recordId；Idempotency-Key 必填，重试要复用同一个值）
  curl -sS -X POST -H "Authorization: Bearer $MODERATION_BOT_TOKEN" \
    -H "Content-Type: application/json" -H "Idempotency-Key: lark-card-<message_id>" \
    -d '{"decision":"ALLOW"}' \
    "https://<api>/internal/moderation/<recordId>/decision"
  ```

  token 轮换 = 改 `api-mail.env` 后 `systemctl restart fish-api`（会中断机器人几秒）；
  不改代码即可下线这个入口（删掉两个变量再重启）。机器人侧的轮询/卡片实现见 fish-ops 的
  `docs/runbook.md`。
- **回滚**：审核链路没有独立开关，回滚就是回滚 API 代码（§7.3）。注意 `CONTENT_MODERATION_TRANSPORT`
  仍必须保留为 `tencent`：回滚到只认 `local` 的旧版本会因 `NODE_ENV` 未设置而**不会**被护栏拦截，
  等于静默退回本地词表——因此回滚窗口内要么保持新版本，要么显式接受这一降级。
- `local` 的生产禁令**依赖 `NODE_ENV=production`**，而本仓库部署路径当前不设置 `NODE_ENV`（§5.1 的
  systemd 单元只有 `EnvironmentFile`）。因此生产务必按上面的脚本写 `tencent`，不要指望那道护栏兜底；
  该前提与既有的 `WECHAT_TRANSPORT=stub` 护栏相同，是否在部署侧统一补 `NODE_ENV` 由 Owner 决定。

## 5. systemd 托管

### 5.1 API

`/etc/systemd/system/fish-api.service`：

```ini
[Unit]
Description=FISH API (Hono on Bun)
After=network-online.target postgresql.service
Wants=network-online.target

[Service]
Type=simple
User=fish
Group=fish
WorkingDirectory=/srv/fish/apps/api
# 通用配置来自 .env；邮件与面交码密钥（§4）仅注入 API；腾讯云密钥 API 与 worker 共用（文件可选）。
EnvironmentFile=/etc/fish/api-mail.env
EnvironmentFile=-/etc/fish/tencent-cloud.env
ExecStart=/usr/local/bin/bun --env-file=/srv/fish/.env /srv/fish/apps/api/src/index.ts
Restart=always
RestartSec=5
LimitNOFILE=65535
NoNewPrivileges=yes
PrivateTmp=yes

[Install]
WantedBy=multi-user.target
```

### 5.2 Worker

`/etc/systemd/system/fish-worker.service`：

```ini
[Unit]
Description=FISH Worker (job polling)
After=network-online.target postgresql.service
Wants=network-online.target

[Service]
Type=simple
User=fish
Group=fish
WorkingDirectory=/srv/fish/apps/worker
# 腾讯云密钥（内容审核 + #509 EdgeOne 缓存刷新）与 API 共用同一个文件（未接腾讯云时可不建）。
EnvironmentFile=-/etc/fish/tencent-cloud.env
ExecStart=/usr/local/bin/bun --env-file=/srv/fish/.env /srv/fish/apps/worker/src/index.ts
Restart=always
RestartSec=5
LimitNOFILE=65535
NoNewPrivileges=yes
PrivateTmp=yes

[Install]
WantedBy=multi-user.target
# ⚠️ 本 unit 刻意不是模板 unit（没有 fish-worker@.service）：
#    同一数据库同时只能有一个 worker 进程，见 §9 第 1 条。
```

```bash
sudo systemctl daemon-reload
# 只 enable，不 --now：首次上线时库还没建表。worker 启动会立刻执行 recoverStaleClaims()
#（apps/worker/src/index.ts:27；具体的 `UPDATE jobs …` 在 apps/worker/src/jobs/queue.ts:297），
# 表不存在就直接抛错退出，然后每 5 秒重启一次。启动放在 §7.1 的迁移之后。
sudo systemctl enable fish-api fish-worker
```

## 6. 反向代理与 HTTPS

编号精确查询对匿名来源按 IP 持久限流。Caddy 与 API 在同一台主机时，需在 API 的
`.env` 配置 `LISTING_LOOKUP_TRUSTED_PROXY_IP=127.0.0.1`，并确保只有 Caddy 能连接
API 端口；下方代理配置会**覆盖**传入的 `X-Real-IP`。不配置受信代理时，API 忽略转发头；
代理来源不可信或无 IP 时匿名编号查询返回 503，绝不共享代理 IP 配额。IP 只作为
`MEETUP_TOKEN_SECRET` 经用途隔离的 HMAC 写入数据库，密钥轮换会重置匿名滚动额度。
扫码建票也按同一受信来源限流；来源不明时退化到共享的 `unknown` 桶，因此反代部署必须配置该值。


以 Caddy 为例（80/443 自动签发证书）。`sudo apt install -y caddy`，`/etc/caddy/Caddyfile`：

```caddyfile
fish.example.com {
	encode zstd gzip

	# 与 apps/web-pc 的 /api 代理等价：剥掉 /api 前缀转发到 API 的根级路由。
	# PC Web 只写相对路径 /api/...（src/lib/api-client.ts），生产是同源部署，
	# 因此不需要跨域，cookie 自动携带。
	handle /api/* {
		uri strip_prefix /api
		reverse_proxy 127.0.0.1:3000 {
			# 覆盖客户端伪造的头；编号精确查询只在 TCP peer 是受信代理时读取此值。
			header_up X-Real-IP {remote_host}
		}
	}

	# 业务实时通道 /ws/chat：**不做**前缀重写。
	# 只放 /ws/*，不放 `/ws`：那是开发用的 echo 冒烟入口，没有任何鉴权
	#（apps/api/src/app.ts 的 `app.get('/ws', upgradeWebSocket(...))` 只回显文本帧），
	# 不该出现在公网暴露面上；冒烟请在服务器本地打 API 端口（§8 第 3 步）。
	handle /ws/* {
		reverse_proxy 127.0.0.1:3000
	}

	# PC Web 只挂 /pc/；无尾斜杠先规范化。
	redir /pc /pc/ 308

	# PC Web（/pc/）：资源带内容哈希走长缓存，其余深链接回落到 PC 自己的 index.html
	handle /pc/assets/* {
		uri strip_prefix /pc
		root * /var/www/fish-pc
		header Cache-Control "public, max-age=31536000, immutable"
		file_server
	}

	handle /pc/* {
		uri strip_prefix /pc
		root * /var/www/fish-pc
		header Cache-Control "no-store"
		try_files {path} /index.html
		file_server
	}

	# 站点根 `/`（以及其它未匹配路径）：`apps/web` 移除后不提供静态站点，显式 404
	#（不重定向、不留落地页，见 §0 / #325）。必须显式兜底：Caddy 对站点块内没有
	# handle 命中的请求返回 **200 空响应**，不写这一条 `/` 会是 200 而不是 404。
	handle {
		respond 404
	}
}

# 对象存储单独域名，仅透传（仅自建 MinIO；生产 COS + EdgeOne 见 §3，不需要这段反代）。
# 必须原样保留 Host：预签名 URL 由 Bun.S3Client 按 S3_ENDPOINT 的 host 签名
#（apps/api/src/modules/uploads/storage.ts 的 presignPut），浏览器拿着它直传；
# Host 被改写成 127.0.0.1 会让 SigV4 校验失败（403）。
s3.fish.example.com {
	reverse_proxy 127.0.0.1:9000 {
		header_up Host {host}
	}
}
```

```bash
sudo systemctl reload caddy
```

<details>
<summary>用 nginx 时等价的两段配置</summary>

```nginx
# 主站
server {
  listen 443 ssl http2;
  server_name fish.example.com;

  location = /pc {
    return 308 /pc/;
  }
  location /pc/assets/ {
    alias /var/www/fish-pc/assets/;
    add_header Cache-Control "public, max-age=31536000, immutable";
  }
  location /pc/ {
    alias /var/www/fish-pc/;
    add_header Cache-Control "no-store";
    try_files $uri $uri/ /pc/index.html;
  }
  location /api/ {
    proxy_pass http://127.0.0.1:3000/;   # 末尾的 / 才会剥掉 /api 前缀
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
  }
  location /api/ws/ {                   # 小程序的 realtimeUrl 由 API 地址推导：wss://<域名>/api/ws/chat
    proxy_pass http://127.0.0.1:3000/ws/;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_read_timeout 1h;
  }
  location /ws {                        # /ws 与 /ws/chat 都要能 upgrade
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_read_timeout 1h;              # 客户端心跳 25s 一次（apps/web-pc/src/features/chat/realtime.ts）
  }
  # 站点根 `/`：apps/web 移除后不提供静态站点，显式 404（不重定向、不留落地页，见 #325 与 §0）。
  # 本 server 块里已无 root 指令，若不显式拒绝，`/` 会落到 nginx 编译期的默认站点目录。
  location / {
    return 404;
  }
}

# 对象存储：同样必须保留原始 Host
server {
  listen 443 ssl http2;
  server_name s3.fish.example.com;
  location / {
    proxy_pass http://127.0.0.1:9000;
    proxy_set_header Host $host;
    client_max_body_size 20m;
  }
}
```

证书用 `certbot --nginx`（仅自建 MinIO 反代；COS + EdgeOne 用 EdgeOne 免费证书，见 §3）；
`/etc/letsencrypt` 要纳入备份（续期失败会导致整站不可用）。
</details>

## 7. 迁移、构建、发布

### 7.1 首次上线

```bash
cd /srv/fish

# 1) 建表（走仓库文档化的同一条命令；它需要 §4 的 .env）
sudo -u fish -H /usr/local/bin/bun run db:migrate

# 2) 前端产物：构建并同步到静态根目录
sudo -u fish -H /usr/local/bin/bun run build
sudo rsync -a --delete /srv/fish/apps/web-pc/dist/ /var/www/fish-pc/
sudo chown -R caddy:caddy /var/www/fish-pc   # 换 nginx 时改成 www-data

# 3) 起服务（§5 里只 enable 了，这里才第一次启动）
sudo systemctl restart fish-api fish-worker
```

**不要在生产跑 `bun run db:seed`。** 它会 `TRUNCATE` 全部业务表，而它的守卫只检查连接串的
hostname（`packages/db/src/seed.ts:405-411`）——生产库正好是 `127.0.0.1`，守卫会**放行**。

### 7.2 日常发布（推荐：GitHub Actions 自动化原子发版）

生产发版已收编为仓库内脚本与 GitHub Actions 工作流（`.github/workflows/release.yml`、`promote-release.yml`、`rollback.yml`），完整发版规范与 Agent 操作流程见 [.agents/skills/fish-release/SKILL.md](../.agents/skills/fish-release/SKILL.md)。

- **一次性宿主机迁移**（将原地 `/srv/fish` 升级为 `/srv/fish/{.env,repo,releases,current}` 原子布局、配置 `fish-deploy` 受限 SSH 路由与 `/opt/fish-miniprogram-ci`）：

  ```bash
  sudo DEPLOY_SSH_PUBKEY="ssh-ed25519 AAAA..." bash /srv/fish/scripts/deploy/setup-prod-releases.sh
  ```

  随后将微信公众平台下载的「小程序代码上传密钥」放到 `/etc/fish/miniapp-upload.key`（`root:root`、`0600`），把生产机公网 IP 加入微信上传 IP 白名单，并在 GitHub `production` Environment（仅放行 `main`）配置 4 个 Secrets：`PROD_SSH_HOST`、`PROD_SSH_PRIVATE_KEY`、`PROD_SSH_KNOWN_HOSTS`、`FEISHU_WEBHOOK_URL`。
- **发版方式**：
  - 含小程序变动 → 触发 `release.yml` 发 `vX.Y.Z-rc.N`（CI 预编 `web-pc` + `miniapp` → 生产机停服前全量运行 `scripts/check-prod-env.ts` 与迁移前 `pg_dump` → 秒级切换 `current` 软链并验证 `/api/health` 真实版本号 → 绿灯后经固定 IP 生产机跑 `miniprogram-ci` 上传体验版 `-v X.Y.Z` → 飞书群播报）；
  - 微信审核通过上线后 → 触发 `promote-release.yml` 将过审 `rc` 转正为正式 `vX.Y.Z`（锁定同一 SHA，**绝不重新部署或重启线上服务**）；
  - 纯后端 / PC Web 变动 → 非审核窗口期直接用 `release.yml` 发正式 `vX.Y.Z`；审核窗口期发 `vX.Y.Z-rc.(N+1)` 且传 `skip_miniapp=true`。
- **应急回滚**：直接触发 `.github/workflows/rollback.yml`（或生产机本机应急仍可用下方旧版手工脚本作为参考）。

<details>
<summary>历史手工脚本（仅作无 GitHub Actions 时的参考；生产机迁移至原子布局后改用 `/usr/local/sbin/fish-release-exec`）</summary>

首次从旧版本升级并启用校园成长记账时，先用本节下方的脚本替换已安装的 `/usr/local/bin/fish-deploy`，再停止 API 和 Worker，等旧事务结束，从数据库读取并保存带时区、保留微秒的切换时间。按下方脚本发布，让成长回填在迁移之后、恢复写入之前执行。见[校园成长回填步骤](campus-pass-backend-spec.md#6-存量回填与一致性运维)。

将保存的时间赋给当前 shell 的 `cutover`，再运行：

```bash
sudo FISH_GROWTH_CUTOVER="$cutover" /usr/local/bin/fish-deploy
```

脚本在切换代码前保存原始时间。失败后可直接重跑，脚本会自动读取原值。日常发布继续使用 `sudo /usr/local/bin/fish-deploy`。

```bash
#!/usr/bin/env bash
# 建议存为 /usr/local/bin/fish-deploy，sudo 执行（chmod +x）
set -euo pipefail
cd /srv/fish

# 0) 预检 API 专属配置（§4）。脚本以 root 执行，所以直接读那个 600 的文件。
#    缺 MEETUP_TOKEN_SECRET（#70）或缺 AI 润色变量（#141）都会让 API 拒绝启动，
#    配合 Restart=always 就是每 5 秒一次的 crash loop —— 而那时第 3 步已经把服务
#    停了。放在最前面：预检不过就一行代码都不动、一个服务都不停。
API_ENV=/etc/fish/api-mail.env
# 先单独判可读。少了这一步，文件不存在 / 忘了 sudo 时：sed 非零 → 在 `set -o pipefail`
# 下整条管道非零 → 赋值那一行直接静默退出，运维看不到任何原因（实测 rc=1 且零输出）。
if [ ! -r "$API_ENV" ]; then
  echo "预检失败：读不到 $API_ENV。脚本要 sudo 执行；无 systemd 的容器环境见 §11。" >&2
  exit 1
fi
# 重复行按最后一行取；同文件里出现两行 MEETUP_TOKEN_SECRET 本身就该先清掉。
MEETUP_KEY=$(sed -n 's/^MEETUP_TOKEN_SECRET=//p' "$API_ENV" | tail -1 | tr -d '\r')
# 只验长度不够：仓库里那两行占位值本身就 ≥32 字符，照抄过来会带着公开密钥上线。
bad=0
case "$MEETUP_KEY" in
  '' | dev-only-* | ci-only-* | REPLACE_*) bad=1 ;;
  ?*) [ "${#MEETUP_KEY}" -ge 32 ] || bad=1 ;;
esac
if [ "${bad:-0}" -eq 1 ]; then
  echo "预检失败：$API_ENV 里的 MEETUP_TOKEN_SECRET 缺失、少于 32 字符，或还是 .env.example / CI 的占位值。" >&2
  echo "按 §4 现生成一个再发布；本次未改动代码，也未停任何服务。" >&2
  exit 1
fi
unset MEETUP_KEY

# 同一理由：#141 起 AI_POLISH_TRANSPORT 也是必填且无默认值，缺了同样在第 7 步进 crash loop。
AI_TRANSPORT=$(sed -n 's/^AI_POLISH_TRANSPORT=//p' "$API_ENV" | tail -1 | tr -d '\r')
AI_BASE_URL=$(sed -n 's/^AI_POLISH_BASE_URL=//p' "$API_ENV" | tail -1 | tr -d '\r')
AI_API_KEY=$(sed -n 's/^AI_POLISH_API_KEY=//p' "$API_ENV" | tail -1 | tr -d '\r')
AI_MODEL=$(sed -n 's/^AI_POLISH_MODEL=//p' "$API_ENV" | tail -1 | tr -d '\r')
ai_bad=0
case "$AI_TRANSPORT" in
  stub)
    # stub 也是真 HTTP 服务（apps/api/scripts/ai-polish-stub.ts），base_url 同样必填。
    [ -n "$AI_BASE_URL" ] || ai_bad=1 ;;
  live)
    { [ -n "$AI_BASE_URL" ] && [ -n "$AI_MODEL" ]; } || ai_bad=1
    case "$AI_API_KEY" in '' | REPLACE_*) ai_bad=1 ;; esac ;;
  *) ai_bad=1 ;;
esac
if [ "${ai_bad:-0}" -eq 1 ]; then
  echo "预检失败：$API_ENV 里的 AI_POLISH_* 不完整。transport 必须显式 stub 或 live；live 还要求 BASE_URL / API_KEY / MODEL 齐全，且 API_KEY 不是占位值。" >&2
  echo "按 §4 补齐后重试；本次未改动代码，也未停任何服务。" >&2
  exit 1
fi
unset AI_TRANSPORT AI_BASE_URL AI_API_KEY AI_MODEL

# 发布的就是这个 ref：默认 origin/main，回滚时传 tag 或 sha（§7.3）。
# 刻意不用 `git pull`：回滚后 HEAD 可能是 detached，裸 pull 会以
# "You are not currently on a branch" 直接失败——而那时服务已经被停掉了。
REF=${FISH_REF:-origin/main}

# 1) 取代码。放在停服务之前：这一步失败（网络/ref 打错）不该带来任何停机。
sudo -u fish -H git fetch --all --tags
GROWTH_BACKFILL=packages/db/src/backfill-growth.ts
GROWTH_STATE=/var/lib/fish/deploy
GROWTH_CUTOFF_FILE="$GROWTH_STATE/growth-cutover"
GROWTH_DONE_FILE="$GROWTH_STATE/growth-backfilled"
growth_cutover=
if sudo -u fish -H git cat-file -e "$REF:$GROWTH_BACKFILL" 2>/dev/null; then
  if [ -f "$GROWTH_CUTOFF_FILE" ]; then
    IFS= read -r growth_cutover < "$GROWTH_CUTOFF_FILE"
    if [ -n "${FISH_GROWTH_CUTOVER:-}" ] && [ "$FISH_GROWTH_CUTOVER" != "$growth_cutover" ]; then
      echo "成长回填切换时间与已保存值不一致，请使用原值。" >&2
      exit 1
    fi
  elif [ -n "${FISH_GROWTH_CUTOVER:-}" ]; then
    growth_cutover="$FISH_GROWTH_CUTOVER"
    install -d -m 700 "$GROWTH_STATE"
    growth_state_tmp="$(mktemp "$GROWTH_STATE/.growth-cutover.XXXXXX")"
    printf '%s\n' "$growth_cutover" > "$growth_state_tmp"
    mv "$growth_state_tmp" "$GROWTH_CUTOFF_FILE"
  elif ! sudo -u fish -H git cat-file -e "HEAD:$GROWTH_BACKFILL" 2>/dev/null; then
    echo "首次启用校园成长记账，请按 §7.2 停写并记录数据库切换时间，再传入 FISH_GROWTH_CUTOVER。" >&2
    exit 1
  fi
fi
sudo -u fish -H git checkout -f "$REF"

# 2) 依赖。不要裁剪 devDependencies，理由见 §4。
sudo -u fish -H /usr/local/bin/bun install --frozen-lockfile

# 3) 停服务：worker 必须先停，避免迁移期间有 job 正在执行；
#    api 顺带一起停，避免迁移出的新 schema 被旧代码读到。
systemctl stop fish-worker fish-api

# 4) 迁移（先于启动新代码）
sudo -u fish -H /usr/local/bin/bun run db:migrate

# 回填成功才写完成标记。依赖安装、迁移或回填失败后保留原始时间。
if [ -n "$growth_cutover" ] && [ ! -f "$GROWTH_DONE_FILE" ]; then
  sudo -u fish -H /usr/local/bin/bun run db:backfill-growth "$growth_cutover"
  touch "$GROWTH_DONE_FILE"
fi

# 5) 前端产物
sudo -u fish -H /usr/local/bin/bun run build
rsync -a --delete /srv/fish/apps/web-pc/dist/ /var/www/fish-pc/

# 6) 列表缩略图回填（#620）。这一步必须在起 API 之前跑完：新代码的列表/卡片封面一律指向
#    缩略图对象（listings/{usr}/{med}-thumb.webp），而这次发布之前固化的历史图片还没有它，
#    先起 API 会让老商品在列表里显示空白封面。脚本幂等、可重复执行，失败时退出码 1
#    （此时服务仍是停着的，修好原因重跑本脚本即可）。回滚到 #620 之前的 tag 时脚本不存在，
#    自动跳过 —— 旧代码不读缩略图。
if [ -f apps/api/scripts/backfill-listing-thumbnails.ts ]; then
  sudo -u fish -H /usr/local/bin/bun --env-file=.env apps/api/scripts/backfill-listing-thumbnails.ts
else
  echo "跳过列表缩略图回填：$REF 还没有该脚本（回滚到 #620 之前的版本）"
fi

# 7) 起服务
systemctl start fish-api
systemctl start fish-worker

# 8) 验收（见 §8）
curl -fsS http://127.0.0.1:3000/health
```

本脚本是**幂等**的：任何一步失败后修好原因重新执行即可，不需要额外回退动作。

成长回填状态保存在 `/var/lib/fish/deploy/`。若首次回填尚未完成就回滚并恢复旧版写入，下次启用前应归档尚未完成的切换记录，停写后重新记录新的切换时间。已完成回填后的正常回滚与再次升级继续保留状态。

第 6 步（#620 起）回填历史图片的列表缩略图：原图与缩略图是**两个独立对象**（不是给原图拼
`?imageMogr2/...` 查询参数 —— 实测当前生产 CDN 会忽略它并返回原字节），所以只有上传/人工放行时
才会生成缩略图，此前已存在的图片必须由这一步补。数据源同时包含 `listing_images` 与上传台账里
已固化的公开键：只扫前者会漏掉「部署前已 confirm、部署后才挂到商品上」的图片（`confirm` 的幂等
重放不重新渲染缩略图），它们的列表封面会永久 404。首次上线（§7.1）没有历史图片，可以跳过；
回滚到 #620 之前的 tag 时这一步自动跳过（旧代码不读缩略图，已生成的对象留着也无害）。

先用 `--check` 只看差多少、不写任何对象（有缺失时退出码 1，可放进发布前的检查清单）：

```bash
sudo -u fish -H /usr/local/bin/bun --env-file=.env \
  apps/api/scripts/backfill-listing-thumbnails.ts --check
```

代价是第 3–7 步之间数十秒停机：回填按缺失的图片逐张 GET + PUT，历史图片很多时会线性变长；
API 的 WebSocket 连接由进程内 hub 维护
（`apps/api/src/modules/realtime/hub.ts`），重启即断；worker 也只能单实例，做不了滚动发布。
当前阶段接受这个停机；要做零停机得先改代码，不在部署范畴内。

</details>

### 7.3 回滚

回滚 = 用同一个发布脚本、把 ref 换成要回退到的 tag 或 sha：

```bash
cd /srv/fish && sudo -u fish -H git log --oneline -5 origin/main   # 找到目标版本
sudo FISH_REF=<tag|sha> /usr/local/bin/fish-deploy
```

不要手工 `git checkout <sha>` 后再指望下一次发布能自己走回 `main`：那会进入 detached HEAD，
而 §7.2 的脚本用的是显式 ref（`git checkout -f "$REF"`），它**不会**跟着分支自动前进。
这正是 §7.2 放弃 `git pull`、改用显式 ref 的原因。

**回滚代码不会回滚数据库。** 本仓的迁移只有前进方向（`packages/db/src/migrations/**` 不允许
改历史）。如果某次迁移是破坏性的，回滚代码后旧代码可能对不上新 schema。

因此更准确的说法是：**服务器上的 ref 回退只用于应急**；需要长期生效的回退应该在 `main` 上
`git revert` 后重新发布一个前进版本。

**破坏性迁移发布前必须先备份**（`pg_dump --schema-only` + 目标表数据快照）。例如 `#703`
删除了 `users.student_no` / `users.password_hash`，并用随机默认值回填 `users.uid`：回填
撞号概率随用户数增长（1 万约 0.5%、5 万约 13%、10 万约 43%），而迁移在一个事务里执行，
`CREATE UNIQUE INDEX` 因撞号失败会整体回滚、重跑用新的随机值重新回填，不会留下半成品。
生产数据量接近 5 万时，建议先在备份库完整演练一次再正式发布。

## 8. 上线验收

```bash
# 1) API + DB（503/degraded 表示 API 活着但连不上库）
curl -sS http://127.0.0.1:3000/health
# 期望 200 + {"status":"ok",...,"db":{"status":"up",...}}

# 2) 经反代走一遍同样的链路（验证 /api 前缀剥离）
curl -sS https://fish.example.com/api/health

# 3) WebSocket 回显。**打 API 端口，不走反代**：/ws 是无鉴权的开发用入口，
#    公网暴露面上没有它（见 §6 与 §9 第 11 条）。
cd /srv/fish && WS_URL=ws://127.0.0.1:3000/ws /usr/local/bin/bun run ws:smoke
# 要顺带验证反代的 Upgrade 透传，就用业务通道 /ws/chat（无 cookie 时应回 401，不是 404）：
#   curl -s -o /dev/null -w '%{http_code}\n' -H 'Connection: Upgrade' -H 'Upgrade: websocket' \
#     -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' \
#     https://fish.example.com/ws/chat

# 4) 静态产物：只有 PC Web（站点根 `/` 不再有静态站点，由反代显式兜底返回 404，见 §0）
curl -sI https://fish.example.com/ | head -1                 # 404
curl -sI https://fish.example.com/pc | head -1               # 308
curl -sI https://fish.example.com/pc/ | head -1              # 200
# PC index 有 <div id="root">，必须用 PC 自己的 title 区分回落目标。
curl -s  'https://fish.example.com/pc/search?q=keyboard' | grep -q '<title>FISH · 校园二手</title>' && echo PC-SPA-fallback-ok
# curl 只能确认未知路径回落到 PC index；404 文案“页面不存在”仍需在浏览器里确认。
curl -s  https://fish.example.com/pc/no-such-route | grep -q '<title>FISH · 校园二手</title>' && echo PC-404-fallback-ok
pc_asset=$(curl -s https://fish.example.com/pc/ | grep -o '/pc/assets/[^" ]*\.js' | head -1)
curl -sI "https://fish.example.com${pc_asset}" | grep -i '^cache-control: public, max-age=31536000, immutable' >/dev/null \
  && echo PC-asset-cache-ok

# 5) 对象存储。两条都得验，因为浏览器与 API 进程走的是同一个地址：
#    ① 服务端可达（API 的 stat() 用这个）——在**服务器上**执行：
curl -s -o /dev/null -w '%{http_code}\n' https://s3.fish.example.com/fish/<objectKey>   # 200，不应是 403
#    ② 浏览器可达（图片直链）——在你自己电脑上执行同一条命令
#    任一条失败：网站能开但传图后报「图片尚未上传完成」（§9 第 4 条）

# 6) 面交码签名密钥（#70）到位。缺它时 API **根本不会 listen**，所以第 1 步的 curl 连不上
#    就是它的信号。这里再确认它没有陷在 crash loop 里（缺失/过短/占位值 → 每 5 秒重启一次），
#    要等过一个 RestartSec=5 的周期再判。窗口只取本次发布之后：`-b` 覆盖整次开机，
#    上一次失败的记录会让已经修好的发布假失败。
sleep 6
systemctl is-active fish-api        # 期望 active（不是 activating / failed）
sudo journalctl -u fish-api --since '-5 min' --no-pager | wc -l   # 必须 > 0：0 行是读不到日志，不是通过
sudo journalctl -u fish-api --since '-5 min' --no-pager | grep '环境变量校验失败' || echo '无环境变量校验失败 ✓'

# 7) 手动验收一条业务链：注册 → 登录 → 发布商品并传图 → 愿望 → 匹配 → 聊天
#    → 提案 / 接受（→ PENDING_MEETUP）→ 卖家签发面交码 → 买家核销 → 双方确认齐
#      → COMPLETED + 商品 SOLD。核销只在同一事务里盖**卖家**确认（展示码即卖家同意，
#      apps/api/src/modules/transactions/store.ts 的 consumeMeetupToken）；若买家此前没单侧
#      confirm 过，核销后仍需买家调一次 confirm 才会 COMPLETED——按响应里的 nextAction 走。
```

`bun run core:smoke` **只在开发/预发机跑**：它会自建 scratch 库、并 spawn 自己的 API 与 Worker
进程（`apps/api/scripts/core-smoke.ts` 头部注释），在生产机上等于多起一个 worker，且需要
`CREATEDB` 权限。

## 9. 硬约束与坑清单

1. **worker 单实例**。启动时的僵死 job 回收假设「看到的 `RUNNING` 必然属于已死进程」
   （[architecture.md](architecture.md) §5.3、`apps/worker/src/index.ts` 的 `recoverStaleClaims`）。
   第二台机器/第二个进程一起跑，会把对方正在执行的 job 抢回去重复执行。
   - 不要在部署机上跑 `bun test`、`bun run core:smoke` 或 `bun run dev:worker`。
   - 需要扩容时必须先把回收语义换成 `locked_at` + 续租（代码改动，另开 Issue）。
2. **`/api` 前缀只在反代层剥**。API 路由是根级的；反代若把 `/api/health` 原样转过去就是 404。
3. **`db:seed` 的守卫只看 hostname**（`packages/db/src/seed.ts:405-408`）。同机部署恒为 `127.0.0.1`，
   守卫不拦，生产禁用。
4. **`S3_ENDPOINT` / `S3_PUBLIC_URL` 必须同时对“服务端”与“浏览器”可达**：
   - 图片是**客户端直传**：`presign` 返回的 URL 由 `Bun.S3Client` 按 `S3_ENDPOINT` 的 host 签名
     （`apps/api/src/modules/uploads/storage.ts`），浏览器直接 `PUT` 它
     （`apps/web-pc/src/features/publish/api.ts`；移动端小程序对应 `apps/miniapp/src/features/upload/api.ts` 的直传 PUT。）
     写成 `http://127.0.0.1:9000` 只有服务器能访问，上传必失败。
   - **服务端也要能访问同一个地址**：上传确认时 API 会调 `storage.stat()`（`apps/api/src/modules/uploads/service.ts`），
     它走的是同一个 `S3Client`/同一个 `S3_ENDPOINT`。而 `stat()` 把**任何**失败都降级成 `null` → 接口返回 422
     `UPLOAD_OBJECT_MISSING`「图片尚未上传完成」，报错指向的原因和真实原因（服务端连不上对象存储）不一致。
     若服务器无法 hairpin 到自己的公网地址，在 `/etc/hosts` 里把该域名指回 `127.0.0.1`
     （证书按 SNI 名签发，仍然有效），并在 §8 验收里用服务端 `curl` 一个真实存在的 object key 把它验出来。
   - 新上传的商品图片使用 `usr_` / `med_` 对象键，读接口直链为 `S3_PUBLIC_URL + '/' + objectKey`，必须能从浏览器打开。历史 UUID 对象键不再放进公开 URL；读接口返回 `${WEB_ORIGIN}/api/uploads/legacy/<加密 token>`，由 Web 同源 `/api` 反代给 API 匿名读取。部署时须同时确认这个反代入口和旧图片可用；轮换 `MEETUP_TOKEN_SECRET` 会使已生成的历史图片 token 失效，客户端重新拉取商品响应即可获得新 URL。
   - 正因如此，MinIO 要有暴露面：本手册用 `s3.<域名>` 反代并**保留 Host**（§6）。SigV4 签名覆盖
     `Host`，反代改写 Host 会让 PUT/GET 变成 403。
   - **不能把 MinIO 挂在路径前缀下**（如 `https://主站/s3`）：Bun 1.4.0 的 presign 会把前缀
     一起签进 canonical URI，而 MinIO 把路径第一段当桶名。实测证据与替代方案见 §11。
5. **`WEB_ORIGIN` 必须与浏览器地址逐字符一致**（无尾斜杠），它同时是 CORS 白名单与会话 cookie
   的 `Secure` 开关（`apps/api/src/app.ts` 的 `secureCookie: env.WEB_ORIGIN.startsWith('https://')`）。
   公网部署必须 `https://`；内网明文部署只能是 `http://`（见 §11），此时 cookie 不带 `Secure`，
   仅限内网使用。
6. **依赖清单不能裁剪**（§4 的 `--frozen-lockfile` + 保留 devDependencies）。
7. **不要提交 `.env`**；只维护 `.env.example`。生产密钥不进 git、不进备份压缩包的明文目录。
8. **`GET /health` 的 `version`**：自动化发版会在发布根目录写入 `.release-meta.json`（格式 `<version>+<shortSha>`，见 `apps/api/src/version.ts`），本地开发未注入时默认 `'0.0.0'`。验收时可直接用 `/api/health` 的 `version` 核对线上运行提交（必要时也可在生产机 `cat /srv/fish/current/.release-meta.json`）。
9. **单机单点**：Postgres、MinIO、API、Worker 都在一台机器上，任何一块坏了整站不可用；§10 的备份
   是唯一的恢复手段。
10. **HTTPS 是硬需求**：会话 cookie 依赖 Secure（`WEB_ORIGIN` 必须以 `https://` 开头）。同时反代证书续期失败会直接
    让整站不可访问，需要监控。（内网明文部署是例外，见 §11。）
11. **`/ws` 是无鉴权的 echo 入口**：`apps/api/src/app.ts` 的 `app.get('/ws', upgradeWebSocket(...))`
    只回显文本帧，不做任何认证，仅供链路冒烟。反代不要暴露它（§6 只放 `/ws/*`），验收时打回环
    地址（§8 第 3 步）。业务通道是 `/ws/chat`（`packages/contracts/src/chat/routes.ts`）。

12. **`MEETUP_TOKEN_SECRET` 是签名密钥，不是普通配置项**（#70，见 §4）：
    - 缺失或短于 32 字符 → API 启动即抛 `环境变量校验失败：MEETUP_TOKEN_SECRET …`
      （`packages/shared/src/env.ts` 的 `loadMeetupTokenEnv`），配合 `Restart=always`
      表现为每 5 秒一次的 crash loop，`/health` 根本连不上。这就是 §7.2 第 0 步预检的理由。
    - **换值 = 已签发未核销的面交码立刻全部失效**：库里只存带密钥的 HMAC，比对随密钥变，
      买家拿到 422 `MEETUP_TOKEN_INVALID`，卖家重新取码即恢复（#175 起码本身也由密钥派生，
      换值后连卖家看到的码值一起变）。方向是 fail closed（不会误放行）。
      窗口约束：凭证在 `PENDING_MEETUP` 期间长期有效（#147 起没有 TTL），换值后卖家重新
      取码会拿到新派生码并同步比对列，所以只需避开"正站在原地扫码的那一对"，
      不需要等全站没有 `PENDING_MEETUP` 交易（活跃站上那种窗口几乎不存在）。
    - 顺带知道两件不影响部署但会被问到的事：面交凭证的失败计数是**累计**的，QR 与 6 位码共用
      同一个计数（`apps/api/src/modules/transactions/service.ts` 的 `consumeMeetup`）——满 5 次锁 10 分钟，
      锁定到期后计数**不**归零，再错一次立即重新锁定；只有卖家重新取码才清零
      （`store.ts` 的 `recordMeetupTokenFailure` 与 `upsertMeetupToken`）。所以现场"输对了却还说错误次数过多"
      的正解是请卖家重新出示一次（重新进面交页 / 点刷新；#175 起码值不变、只解锁），不是等一会儿。
    - 它**会**随 §10 备份脚本那条 `tar` 里已列出的 `/etc/fish/api-mail.env` 一起进
      `config-*.tar.gz`：换机恢复后未核销码仍然可用。也正因如此，**备份包与数据库同等保密**，
      拿到 config 包就等于能离线伪造任意面交码。
      ⚠️ 这与本节第 7 条"生产密钥不进备份压缩包的明文目录"字面冲突：第 7 条要防的是明文散落，
      而 §10 的 config 包是唯一的换机恢复手段，两者只能靠"备份目录权限 + 异地介质加密"同时满足。
      是否要把密钥从备份包里排除（代价：恢复时必须重生成密钥、所有未核销码作废），留给审核定。
    - 回滚到 #70 之前的 ref 时它变成多余项，无害；但 §7.2 的预检会一直要求它在，
      别因为「这次回滚用不到」就删掉文件。

## 10. 运维

### 备份（必须做，且要演练恢复）

生产备份已迁移到独立的运维仓库 `fish-ops`，**不要再使用本节旧的 cron + mc 方案**：MinIO 已停用，`mc` 对 COS 的 S3 兼容接口会报签名错误。

- 方案、密钥、对象布局与操作手册：`fish-ops/docs/backup.md`
- 备份脚本与 systemd 单元：`fish-ops/backup/`
- 关键设计：每日 03:30 用 `pg_dump -Fc` 走本地 socket，age 客户端加密后由 coscli 上传 COS；保留 7 天日备 + 4 周周备，桶生命周期负责过期删除；脚本只写 node_exporter textfile 指标，失败经 Alertmanager → feishu-relay 告警。
- 验收：连续 7 天成功、完成一次恢复演练（五张核心表行数一致、RTO ≤ 2 小时）、失败告警送达飞书群。

### 日志与健康

```bash
journalctl -u fish-api -f          # 应用用 console.* 输出纯文本行，由 systemd 收进 journald
journalctl -u fish-worker --since today
journalctl -u fish-api -p err
```

（仓库里没有 logger 模块：日志是 `console.log('[api] listening on …')` 这类手写文本，见
`apps/api/src/index.ts` 与 `apps/api/src/app.ts` 的 `console.error('[api] 未捕获异常', …)`。
要结构化日志得另外引入。）

对外监控直接探 `https://fish.example.com/api/health`：DB 断开时它返回 **503 + `status: degraded`**
（`apps/api/src/app.ts` 的 `/health`），这是唯一现成的健康信号。

### 私聊内容审核（#694）：灰度、回滚与可观测

M4 不含新的契约字段与迁移，改动全在私聊的「读/写可见性 + 双端提示」上。灰度主要是**策略号切真**与
**队列消化能力**两件事。

**灰度顺序**

1. staging 把 `CONTENT_MODERATION_TRANSPORT` 从 `local` 切到 `tencent`，补上私聊两个 BizType（见 §4），
   重启 API，按下面的「真实 TMS/IMS 联调」跑完四条样本。
2. 生产先发 API（队列、可见性、鉴权代理都在服务端），再发 PC 静态产物，最后发小程序。
   M4 **没有**新增契约必填字段（`visibility` 自 M1 起就在 DTO 里），所以顺序不强制；但仍建议 API 先行，
   否则端上刚上线的「审核中」文案没有可对的真实数据。
3. 灰度期盯两件事：待审队列有没有堆积（管理员能不能当天清空）、以及 503 比例。切真后的第一小时
   建议有人在管理端待审页（`/admin/chat-moderation`）值守。

**回滚**

- 首选：只回滚 API 二进制到上一个含 M1–M3 的版本。`chat_moderation_records` 与 `messages.visibility`
  都是 M1 起就有的结构，回滚**不需要**动数据库；已经在 `PENDING_REVIEW` 的消息继续对发送者可见、
  对接收者不可见，重新发回 M4 就能接着处理。
- 若回滚目标连 `/admin/chat-moderation` 都没有（即回到 M1 之前），必须先清空待审队列：那些行会永远
  停在 `PENDING_REVIEW`，接收者永远看不到。把队列处理完后按下面这条**应急** SQL 一次性放行（会曝光
  未经人工看过内容，只在 Owner 明确同意时执行，并先 `pg_dump` 备份）：

  ```sql
  BEGIN;
  UPDATE messages SET visibility = 'DELIVERED', delivered_at = now()
   WHERE visibility = 'PENDING_REVIEW' AND recalled_at IS NULL
   RETURNING id;
  UPDATE chat_moderation_records SET status = 'SETTLED', decision = 'ALLOW',
         reviewed_at = now(), version = version + 1
   WHERE status = 'PENDING';
  COMMIT;
  ```

  已撤回（`recalled_at IS NOT NULL`）的待审消息不在这条 SQL 里，保持隐藏即可。

**指标与告警（当前能测什么）**

本仓库**没有**为审核单独打点：provider 调用耗时既不入库也不进日志，429/503 也只是响应码。能直接量到的
只有审核台账，以及反代访问日志。下面的 SQL 建议做成只读巡检（例如每 5 分钟一次接 node_exporter
textfile，与备份指标同一条通道）：

```sql
-- 1) 队列量与该最老一条的等待时长（kind: TEXT / IMAGE；VOICE 目前不可发送）
SELECT kind, count(*) AS pending, max(now() - created_at) AS oldest
FROM chat_moderation_records WHERE status = 'PENDING' GROUP BY kind;

-- 2) 近 24h 机器结论分布：REVIEW 比例突然抬升通常意味着策略变严或有人在刷
SELECT kind, machine_decision, decision, status, count(*)
FROM chat_moderation_records
WHERE created_at > now() - interval '24 hours'
GROUP BY 1, 2, 3, 4 ORDER BY 5 DESC;

-- 3) 误杀率：人工把机器 REVIEW/BLOCK 改判 ALLOW 的比例
SELECT count(*) FILTER (WHERE decision = 'ALLOW' AND machine_decision <> 'ALLOW')::float
       / nullif(count(*), 0) AS human_allow_rate
FROM chat_moderation_records
WHERE status = 'SETTLED' AND reviewed_at > now() - interval '24 hours';

-- 4) 放行时延 p95（秒）：队列消化速度
SELECT percentile_disc(0.95) WITHIN GROUP (
         ORDER BY extract(epoch FROM reviewed_at - created_at)) AS p95_seconds
FROM chat_moderation_records
WHERE status = 'SETTLED' AND reviewed_at > now() - interval '24 hours';

-- 5) 成本量级：近 24h 送审条数，按 kind/provider 拆（腾讯账单按调用次数与 QPS 档位计费）
SELECT kind, provider, count(*) FROM chat_moderation_records
WHERE created_at > now() - interval '24 hours' GROUP BY 1, 2;
```

建议阈值（数值待 Owner 按人手与预算确认，先在低峰期观察一周再收紧）：

| 信号                                            | 阈值          | 说明                                                          |
| ----------------------------------------------- | ------------- | ------------------------------------------------------------- |
| `oldest`（待审最老一条）                        | > 30 分钟     | 队列开始堆积，接收者那边是「消息一直不出现」                  |
| `pending` 总数                                  | > 50          | 一个人一天的复核能力上限附近，需要拉人                        |
| `human_allow_rate`                              | > 0.3         | 误杀偏多，策略太严或规则误配（先看 `matched_rules`）          |
| 反代 `/api/conversations/*/messages` 的 **503** | 5 分钟内 > 1% | 审核上游不可用，用户看到「稍后再试」                          |
| 反代同上路径的 **429**                          | 5 分钟内 > 5% | 限流误伤；对照 `MESSAGE_RATE_LIMITED` 与 `MEDIA_RATE_LIMITED` |
| API 启动失败（env 校验）                        | 任意一次      | 八项策略号缺失/复用，见 §4                                    |

**已知观测盲点**（不要假装有）：文本/图片被判 BLOCK 时消息不落库、也不写审核记录，因此「机器拦了多少条」
在台账里**查不到**；provider 单次耗时与 429/503 计数也没有进程内指标。唯一能直接数的是 API 日志里的两条
`console.info`——文本 `[chat-moderation] BLOCK`（`apps/api/src/modules/messages/service.ts`）、图片
`[chat-moderation] 图片 BLOCK`（`apps/api/src/modules/messages/media-service.ts`），可临时用 journalctl
按前缀计数：

```bash
journalctl -u fish-api --since '24 hours ago' | grep -cF '[chat-moderation] BLOCK'
journalctl -u fish-api --since '24 hours ago' | grep -cF '[chat-moderation] 图片 BLOCK'
```

需要 provider 耗时、429/503 比例这类更细的数字时，仍走反代访问日志，或新开 Issue 补计数器——M4 不顺手
改观测层，别把上面两条日志当成指标。

**真实 TMS / IMS 联调（staging，禁止在生产拿真实用户试）**

前置：staging API 已 `CONTENT_MODERATION_TRANSPORT=tencent`，八项策略号齐全，两个账号 A（买家）/ B（卖家）
已有一条会话。以下每条都要留证据（命令输出 + 时间 + `provider_request_id`），贴进 #694 的评论里。

1. **文本 ALLOW**：A 发「周末下午三点老地方见」。期望 201、`visibility=DELIVERED`；`chat_moderation_records`
   一行 `decision=ALLOW`、`provider=TENCENT_TMS`、`policy_version` 等于 `TENCENT_TMS_CHAT_BIZ_TYPE`、
   `provider_request_id` 非空。B 的列表/未读/历史都能看到这条。
2. **文本 REVIEW**：A 发「加我微信 abc123」。期望 201 但 `visibility=PENDING_REVIEW`；B 的任何读侧
   （列表摘要、未读、历史、引用）都没有它，媒体 GET 也不适用；`/admin/chat-moderation` 能看到待审项，
   放行后 B 收到一次 `message.new`、未读 +1，再放行一次不重复投递（接口回 `replayed: true`）。
3. **文本 BLOCK**：用控制台语料库里的一条确定违规文本。期望 **422 `MESSAGE_CONTENT_BLOCKED`**，
   `messages` 不新增行，端上提示「修改后重新发送」且不给原地重试。
4. **图片 ALLOW**：A 上传一张正常图 → ALLOW 后 B 能通过
   `GET /api/conversations/:conversationId/media/:mediaId` 拿到字节。
5. **图片 REVIEW → 管理端 BLOCK**：A 上传一张控制台样例违规图，机器判 REVIEW、进入待审。放行前该
   `mediaId` 对 B 是 **404 `MEDIA_NOT_FOUND`**（不是 403），A 自己的历史里是「审核中」；管理员在
   `/admin/chat-moderation` 判 BLOCK 后，A 的历史保留该气泡、改标「未通过审核」，B 仍是 404。
6. **图片机器 BLOCK**：A 上传一张机器直接判 BLOCK 的违规图。期望 **422 `MESSAGE_CONTENT_BLOCKED`**，
   API 丢弃已暂存对象，`messages` / `message_media` 都不新增行——**没有 mediaId 可查**，A 的历史里也
   不会出现这一条；端上提示「内容被拦下了，请修改后重新发送」。不要拿第 5 步的表现套这一步。
7. **上游故障**：临时把 SecretKey 改错一位重启（或断网），发一条消息，期望 **503
   `CONTENT_MODERATION_UNAVAILABLE`** 且消息不落库；改回后重启恢复。这一步同时验证「fail-closed」。
8. **日志 PII**：`journalctl -u fish-api --since '10 minutes ago' | grep -F '加我微信'` 应为空；审核记录里
   `matched_terms_masked` 只有打码词，`matched_rules` 只有规则码，没有正文与对象键。

联调完成后把 `CONTENT_MODERATION_TRANSPORT` 与策略号留在 staging 的 env 文件里（600、root:root），
**不要**提交任何 BizType、SecretId/SecretKey 或截图里的密钥字段。

### 常用排查

| 现象                                | 先看哪里                                                                                                                                                                                                                                                                                                                                     |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| api 起不来，日志 `环境变量校验失败` | 看冒号后半句判断是哪一份配置：`…（参考 .env.example）` = `/srv/fish/.env` 少项（worker 也需要 `S3_*` 与 `WEB_ORIGIN`）；`… MAIL_TRANSPORT …` / `… MEETUP_TOKEN_SECRET …` / `… AI_POLISH_TRANSPORT …` = `/etc/fish/api-mail.env` 少项或还是占位值（§4）；`… TENCENT_CLOUD_ …` / `… TENCENT_TMS_ …` = `/etc/fish/tencent-cloud.env` 少项（§4） |
| 页面能开但接口 404                  | 反代没剥 `/api` 前缀（§9 第 2 条）                                                                                                                                                                                                                                                                                                           |
| 图片 403                            | bucket 没设匿名读（§3 的 `mc anonymous set download`）                                                                                                                                                                                                                                                                                       |
| 图片地址不可达 / 上传失败           | `S3_ENDPOINT` / `S3_PUBLIC_URL` 写成了**只有服务器**能访问的地址（`127.0.0.1` / 容器名），见 §9 第 4 条                                                                                                                                                                                                                                      |
| 登录后立刻变未登录                  | `WEB_ORIGIN` 与真实地址不一致，或不是 `https://`                                                                                                                                                                                                                                                                                             |
| 愿望一直不匹配                      | 看 `journalctl -u fish-worker`；再确认只有这一个 worker 在跑                                                                                                                                                                                                                                                                                 |

## 11. 附录：目标环境只给一个端口时（内网 / 已给定容器）

有些环境（课程或公司分配的容器）只把一个端口映射给你，例如宿主 `8101 → 容器 3000`，浏览器只能
访问 `http://10.223.24.16:8101`。本附录说明这种约束下怎么改，其余章节不变。

### 11.1 端口分配

| 进程       | 容器内监听           | 对外                               |
| ---------- | -------------------- | ---------------------------------- |
| Caddy      | `0.0.0.0:3000`       | 宿主 `8101`（唯一暴露面）          |
| api        | `3100`（`API_PORT`） | 不暴露                             |
| worker     | 无端口               | —                                  |
| PostgreSQL | `127.0.0.1:5432`     | 不暴露                             |
| MinIO      | `127.0.0.1:9000`     | 不暴露，经 Caddy 的 `/fish/*` 出去 |

Caddy 必须绑 `0.0.0.0:3000`：Docker 的端口映射转发到容器 eth0，绑回环收不到。

### 11.2 MinIO 不能用路径前缀挂（实测结论）

想省一个端口，最自然的做法是把 MinIO 挂在 `http://<ip>:8101/s3`。**这条路走不通。**
在本机用 Bun 1.4.0 + 真实 MinIO 逐项测过：

| 预签名 `S3_ENDPOINT`                 | 直传 PUT                                   | 说明                                    |
| ------------------------------------ | ------------------------------------------ | --------------------------------------- |
| `http://host:19000`（无路径）        | **200**                                    | 基线                                    |
| `http://host:19998/s3`，反代剥 `/s3` | **403** `SignatureDoesNotMatch`            | Bun 把 `/s3` 也算进了 canonical URI     |
| `http://host:19997/s3`，反代不剥     | **400** `InvalidBucketName`（bucket=`s3`） | 签名已通过，是 MinIO 把路径第一段当桶名 |

正确的做法是**让桶名充当路径第一段**：`S3_ENDPOINT` 填**不带任何路径**的应用地址，于是
`S3_BUCKET=fish` 天然的 URL 就是 `/fish/<key>`，反代把 `/fish/*` 原样转给 MinIO 即可。
同一次实测里这条路径的 PUT 为 200、匿名 GET 为 200（字节一致）、服务端 `stat()` 也正常。

### 11.3 `.env`（只列与主文不同的项）

```bash
API_PORT=3100                                  # 3000 让给 Caddy
LISTING_LOOKUP_TRUSTED_PROXY_IP=127.0.0.1     # 匿名编号查询必须只信任此 TCP peer
WEB_ORIGIN=http://10.223.24.16:8101            # 与浏览器地址逐字符一致（内网明文）
S3_ENDPOINT=http://10.223.24.16:8101           # ⚠️ 不带任何路径
S3_PUBLIC_URL=http://10.223.24.16:8101/fish    # 读接口拼出的前缀
S3_BUCKET=fish                                 # 桶名 = Caddy 里的 /fish/* 路由，改名要一起改
```

代价：`S3_ENDPOINT` 等于应用地址，API 进程自己的 `stat()` 会经宿主端口绕一圈（hairpin NAT）。
标准 Docker 端口映射能过；若日志里 `stat` 超时，先查这里。

### 11.4 Caddyfile

```caddyfile
# 站点地址不带主机名（:3000）：内网没有可签的域名，Caddy 不会去申请证书。
# 也不要开 encode：S3 的对象响应没必要压缩，避开动 Content-Length / Range。
:3000 {
	handle /api/* {
		uri strip_prefix /api
		reverse_proxy 127.0.0.1:3100 {
			header_up X-Real-IP {remote_host}
		}
	}

	# 业务实时通道。不放 `/ws`：那是无鉴权的 echo 冒烟入口（§9 第 11 条）
	handle /ws/* {
		reverse_proxy 127.0.0.1:3100
	}

	# PC Web 只挂 /pc/；无尾斜杠先规范化。
	redir /pc /pc/ 308

	handle /pc/assets/* {
		uri strip_prefix /pc
		root * /var/www/fish-pc
		header Cache-Control "public, max-age=31536000, immutable"
		file_server
	}

	handle /pc/* {
		uri strip_prefix /pc
		root * /var/www/fish-pc
		header Cache-Control "no-store"
		try_files {path} /index.html
		file_server
	}

	# MinIO：路径原样转发（bucket 名就是第一段），**不要改写 Host**——SigV4 覆盖 host
	handle /fish/* {
		reverse_proxy 127.0.0.1:9000
	}

	# 站点根 `/` 与其它未匹配路径：apps/web 移除后显式 404（见 §0 / #325）。
	handle {
		respond 404
	}
}
```

`handle` 按书写顺序匹配，`/fish/*` 必须在兜底之前。仓库现有前端路由（PC 的 `/pc/*` 命名空间）没有 `/fish` 前缀，不冲突。站点根 `/` 与其它未匹配路径由最后的 `handle { respond 404 }` 显式拒绝（#325：`apps/web` 移除后不提供静态站点，不做重定向、不留落地页）；Caddy 对站点块内没有 handle 命中的请求返回 200 空响应，所以这条兜底不能省。

### 11.6 容器里没有 systemd 时的代替方案

很多课程/公司分配的容器**没有 init**（PID 1 不是 systemd，`systemctl` 二进制在但 `/run/systemd/system`
不存在）。先确认：

```bash
ps -p 1 -o comm= ; ls -d /run/systemd/system 2>/dev/null || echo "无 systemd"
```

无 systemd 时 §5 的单元文件完全用不上。可行做法（按推荐顺序）：

1. **supervisor**（apt 里有）：为 `fish-api` / `fish-worker` / `caddy` 各写一个 `[program:x]`，
   用 `user=` 降权、`autostart=true` / `autorestart=true`、`stdout_logfile=` 收日志；
   `supervisord -c …` 启动，`supervisorctl status/restart` 控制。这是最接近 systemd 行为的一种。
   ⚠️ 没有 `EnvironmentFile` 可用时，**§4 列出的全部 API 专属变量**（`MAIL_TRANSPORT` 与对应的 `SMTP_*` / `RESEND_*`、#70 的
   `MEETUP_TOKEN_SECRET`、#141 的四个 `AI_POLISH_*`）必须由 `fish-api` 的 `environment=`
   注入——少任意一项 API 都起不来，带着 `autorestart=true` 反复重启，症状与 §9 第 12 条一致。
   清单以 §4 为准（这里不再逐个列，避免像本节原先那样漏掉后加的变量）。
   `environment=` 用逗号分隔且值里带空格（`SMTP_FROM` 就是 `鱼小应 <…>`），那一项要按
   supervisor 的规则加引号；`supervisord.conf` 本身收到 `root:root 600`，别放世界可读的目录。
   （supervisor 的引号细则本机未实测。）
2. `cron` + `@reboot`：能开机能拉起来，但没有崩溃自恢复，也没有依赖顺序（worker 会在迁移前先起）。

⚠️ **两者都需要有人先启动它**：容器重启后，若 entrypoint 不拉起 supervisord/cron，服务不会自己回来。
此事只能由分配环境的人（老师/平台）在容器启动命令里加一行，本文档无解；**上线时要问清楚**。

另外，无 systemd 时日志不在 journald：看 supervisor 的 `stdout_logfile`（或容器自身的日志）。§10
里 `journalctl -u …` 的几条命令相应换成看日志文件。

### 11.7 验收

```bash
curl -sS http://10.223.24.16:8101/api/health                      # 200 status ok / db up
cd /srv/fish && WS_URL=ws://127.0.0.1:3100/ws bun run ws:smoke    # /ws 只在回环验（无鉴权）
curl -s  http://10.223.24.16:8101/login | grep -q 'id="root"'
curl -sI http://10.223.24.16:8101/pc | head -1                    # 308
curl -s  http://10.223.24.16:8101/pc/ | grep -q 'id="root"'
curl -s  http://10.223.24.16:8101/pc/login | grep -q 'id="root"'
pc_asset=$(curl -s http://10.223.24.16:8101/pc/ | grep -o '/pc/assets/[^" ]*\.js' | head -1)
curl -sI "http://10.223.24.16:8101${pc_asset}" | grep -i '^cache-control: public, max-age=31536000, immutable' >/dev/null
# 图片（§11.2 已验证的路径）：发布页传一张图，再直开返回的 URL，应为 200
```

## 12. 本手册的验证边界

- 仓库侧的事实（脚本、入口、环境变量、路由前缀、`presign` 行为、seed 守卫、worker 回收语义）
  都来自本仓库源码与 `docs/`，行号已在上文给出。
- §11.2 的 MinIO 结论、§3 的镜像取二进制、以及在 aarch64 Ubuntu 上的迁移/构建均经**实测**
  （本机 Bun 1.4.0 + MinIO 四种组合逐项验证；aarch64 上 `bun install --frozen-lockfile`、
  `bun run build`、`db:migrate`、`/health`、`ws:smoke` 均已跑通），不是推论。
- **主文（§1–§10）未在真实 Ubuntu 机器上完整跑过一遍**：systemd 单元、Caddyfile、备份脚本属于
  按仓库事实推导出的配置，首次上线请按 §8 逐步验收，不要跳步。
- 生产形态确定后，应同步更新 [architecture.md](architecture.md) §4 的运行时拓扑。
