# AGENTS.md

FISH：微信小程序 + PC Web 的 Bun monorepo。只用 Bun（`preinstall` 拒绝 npm/pnpm/yarn）；完成前跑 `bun run verify`（先 `bun run db:up && bun run db:migrate`，或让 `DATABASE_URL` 指向已迁移库）。

- 只做当前 Issue 验收范围内的最小改动；需求外问题只报告，不顺手修。
- 开工先 `git fetch origin --prune`，代码现状只认 `origin/main`；并行任务用独立 worktree。
- 不提交真实密钥；只维护 `.env.example`。
- `apps/miniapp` 的页面/运行时改动合并前必须在微信开发者工具逐页演示并经 Owner 认可；纯文档/配置/类型变更按[流程](docs/miniapp-dev-workflow.md)豁免。工具不可用即阻塞，不得用 H5 预览替代。
- 涉及运行时行为时，按 README 的最小启动路径实际跑受影响路径；`bun run verify` 不能替代。
- 不自行合入 PR；AI 协助的 PR、Issue 评论与正文注明 agent 与模型。
