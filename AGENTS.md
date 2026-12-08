# AGENTS.md

FISH：微信小程序（`apps/miniapp`）+ PC Web（`apps/web-pc`）+ API（`apps/api`）+ Worker（`apps/worker`）的 Bun monorepo。

常用命令：

```bash
bun install
bun run dev:api       # :3000
bun run dev:worker
bun run dev:web-pc    # :5174 (/pc/)
bun run dev:miniapp   # Taro weapp
bun run typecheck
bun run lint
bun test --isolate
```

质量底线：

- 优先使用 Bun 原生 API（`Bun.serve`、`Bun.sql` / `drizzle-orm/bun-sql`、`Bun.file`）。
- 保持 TypeScript 严格模式，不用 `any` 或 `@ts-ignore` 绕过类型检查。
- 改动行为时补充或更新对应的行为测试，提交前确认 `bun run lint`、`bun run typecheck` 与受影响测试通过。
- 不提交真实密钥、Token 或生产连接串；新增环境变量同步更新 `.env.example`。
- 生产发版、体验版上传、正式转正与回滚统一遵循 `.agents/skills/fish-release/SKILL.md` 并经 GitHub Actions 执行，禁止手工 SSH 绕过流水线改线上。
