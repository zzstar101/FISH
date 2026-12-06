# 架构说明

## 系统形态

FISH 是广应科校内二手交易平台，入口为**微信小程序**（`apps/miniapp`，移动端视口基线 390×844）和独立的 **PC Web**（`apps/web-pc`，Vite，basepath `/pc/`）。原移动端 PWA `apps/web` 已移除（[#325](https://github.com/zzstar101/FISH/issues/325)）。

## 技术基线

| 层                | 选型                                                            |
| ----------------- | --------------------------------------------------------------- |
| Runtime / 包管理  | Bun `1.4.4`（`engines.bun >= 1.4.4`）                           |
| 前端              | Taro 4 + React（miniapp）· React + Vite + TypeScript（web-pc）  |
| 路由 / 服务端状态 | TanStack Router（file-based）+ TanStack Query                   |
| UI                | Tailwind CSS v4 + `@fish/ui`                                    |
| 后端              | Hono on Bun（`Bun.serve`）                                      |
| 校验              | Zod（`@fish/contracts`）                                        |
| 数据库            | PostgreSQL 18 + pgvector + Drizzle ORM（`drizzle-orm/bun-sql`） |
| 异步              | PostgreSQL `jobs` 表 + 独立 Bun Worker 轮询                     |
| 实时              | Hono / Bun 原生 WebSocket                                       |
| 对象存储          | S3 兼容（本地 MinIO）                                           |
| 质量              | Biome · TypeScript 7 · `bun test` · GitHub Actions              |

V1 明确不引入 Redis、Kafka、OpenSearch、K8s、微服务、平台支付、物流、购物车、结构化报价/反价、地图。

## Monorepo 结构

```text
apps/api       Hono HTTP + WebSocket
apps/worker    jobs 表轮询与异步任务
apps/miniapp   Taro 4 + React 微信小程序
apps/web-pc    React + Vite PC Web（/pc/）
packages/db    Drizzle schema、migration、seed
packages/contracts  前后端共享 Zod 协议
packages/ui         共享 UI 组件
packages/shared     环境变量校验等基础能力
packages/visual-embedding  视觉向量
```

包引用只走 `workspace:*` 和 package `exports` 的 subpath，不使用大型 barrel `index.ts`。跨包 import 的合法性由 `scripts/repo-guards.test.ts` 检查。

## 运行时拓扑

本地 Docker 只托管依赖（Postgres / MinIO），应用由宿主机 Bun 直接运行。

```mermaid
graph LR
  MINIAPP["apps/miniapp"] -->|"根级路由（绝对地址）"| API["apps/api<br/>Hono on Bun :3000"]
  PC["PC 浏览器"] -->|"GET /pc/"| WEB["apps/web-pc<br/>Vite :5174"]
  PC -->|"/api/* 去前缀代理"| API
  PC -->|"/ws 代理"| API
  API -->|"bun:sql"| PG[("PostgreSQL 18 + pgvector<br/>:5432")]
  WORKER["apps/worker"] -->|"bun:sql"| PG
  API -.->|"S3"| MINIO[("MinIO<br/>:9000 / :9001")]
```

- PC Web 写相对路径 `/api/...`，开发时 Vite 代理到 API 并去掉 `/api`；生产同源部署行为一致。小程序没有代理层，直接写 API 根级路由的绝对地址（`apps/miniapp/src/lib/api-base.ts`）。
- `GET /health` 同时反映进程与数据库状态，schema 在 `@fish/contracts/system/health`。
- `GET /ws` 是最小 echo 冒烟入口；业务实时通道在 `apps/api/src/modules/realtime`。
- 异步任务由 worker 轮询 `jobs` 表；领取、重试、重启恢复的实现与约束见 `apps/worker/src/jobs/queue.ts`。同一数据库同时只允许一个 worker 进程。

## 端口与环境变量

| 服务                | 端口                         |
| ------------------- | ---------------------------- |
| web-pc              | 5174（页面 basepath `/pc/`） |
| api                 | 3000                         |
| worker              | 不监听端口                   |
| MinIO API / Console | 9000 / 9001                  |
| PostgreSQL          | 5432                         |

环境变量统一维护在 [`.env.example`](../.env.example)，本地复制为 `.env`。服务端（api / worker）启动时由 `@fish/shared/env` 的 Zod schema 统一校验，缺项直接失败。根脚本用 `bun run --filter` 会切到各包目录，因此 api / worker / db 的脚本显式使用 `bun --env-file=../../.env`。

## 已知边界

- 后端 domain 与 Worker 异步主链已交付；站内通知前端列表仍读 fixture。
- PC Web 按 Issue 逐项接入，其余能力尚未覆盖。
- 商品搜索当前基于 `ILIKE`，PostgreSQL FTS / `pg_trgm` 尚未落地。
- 删除商品/图片、愿望编辑入口尚未完成。
