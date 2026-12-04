# AGENTS.md（apps/miniapp）

根 [AGENTS.md](../../AGENTS.md) 与 [CONTRIBUTING.md](../../CONTRIBUTING.md) 全部有效；本文件只写小程序端特有的判断。

- **端上门禁**：本目录的任何改动，合并前必须在微信开发者工具里逐页演示并经 Owner 认可。工具不可用就是阻塞，不得用 H5 预览或"代码看起来没问题"充当验证。完整流程见 [docs/miniapp-dev-workflow.md](../../docs/miniapp-dev-workflow.md)。
- **一批页面 = 一条分支 = 一个 PR**：样式、组件、交互一起提，不按页面拆碎。
- 静态检查：`bun run --filter '@fish/miniapp' typecheck` 与 `bun run lint` 必须通过。
- 本门禁**只约束 `apps/miniapp`**；`apps/web-pc` 按根 `AGENTS.md` 的通用纪律走。
