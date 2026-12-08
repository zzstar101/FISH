# 协作说明（CONTRIBUTING）

本项目为 Bun monorepo（`apps/api`、`apps/worker`、`apps/miniapp`、`apps/web-pc` 与 `packages/*`）。

## 开发与提交流程

1. 按需开分支开发并提交 PR。
2. 常用本地命令：
   - `bun install`：安装依赖
   - `bun run db:up && bun run db:migrate`：启动本地依赖并应用迁移
   - `bun run db:generate`：改动 `packages/db/src/schema` 后生成 Drizzle 迁移
   - `bun run typecheck` / `bun run lint` / `bun test --isolate`：按需运行类型检查、格式化检查与测试
3. 不要提交真实密钥、Token 或生产连接串；环境变量模板维护在 `.env.example`。
