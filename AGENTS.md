# AGENTS.md

FISH（广应科校内二手交易平台）是 **Bun monorepo**：`apps/api`、`apps/worker`、`apps/miniapp`、`apps/web-pc` + `packages/*`。
启动命令见 [README.md](README.md)；人看的协作规则见 [CONTRIBUTING.md](CONTRIBUTING.md)，架构见 [docs/architecture.md](docs/architecture.md)。

不要用 npm / pnpm / yarn（`preinstall` 会拒绝并提示）。完成前只跑 `bun run verify`（lint → typecheck → test）。

## 范围与实现

- 一个 Issue 就是一个模块：只实现当前被指派 Issue 的验收标准，包括它的前端与后端。
- 需求外发现的问题**只报告，不顺手修**；确有必要时新开 Issue。不提前实现后续 Issue。
- 做满足需求的最小改动；不做无关重构、改名、格式化；不回退或重写别人的改动。
- 第二个调用方出现前不抽公共层；不确定时先读代码与现有实现，不要凭记忆写 API 或命令。

## 测试

- 只为"改动的行为"加测试；修 bug 必须带一个**在修复前会失败**的用例。
- 不写凑覆盖率的多余测试：不测语言/框架本身、不测显然的 getter、不为同一分支写多个等价用例。
- 纯文档、纯配置、纯重命名不加测试。

## 完成定义

- `bun run verify` 全绿；涉及运行时行为时，按 README 最小启动路径实际跑起来验证，不能只靠静态检查下结论。
- PR 推上去后盯 CI 到全绿，逐条核实并处理 review；有红 check、未读 review 或未勾完的验收清单 = **未完成**。
- 不自行合入 PR；每个 PR 必须由 zzstar101 审核后合入。
- AI agent 协助完成的 PR 描述、Issue 评论、Issue 正文注明 agent 与模型（如 `DSH / deepseek-flash`）。

## 小程序端上门禁（只约束 `apps/miniapp`）

- 改 `apps/miniapp` 前先读 [apps/miniapp/AGENTS.md](apps/miniapp/AGENTS.md) 与 [docs/miniapp-dev-workflow.md](docs/miniapp-dev-workflow.md)。
- **合并前**必须在微信开发者工具逐页演示并经 Owner 认可；工具不可用就是阻塞，不得用 H5 预览或"代码看起来没问题"充当端上验证。

## 基线与危险

- 开工前先 `git fetch origin --prune`；代码现状只认已提交的 `origin/main`：读文件用 `git show origin/main:<path>`，搜代码用 `git grep <pat> origin/main`。本地工作区可能正被别人的在飞任务占用。
- 并行任务用独立 worktree：`git worktree add <dir> -b <branch> origin/main`；不要在别人的 checkout 里切分支或暂存文件。
- 不提交真实密钥（只维护 `.env.example`）；不对共享分支执行 `reset --hard` / `push --force`。
- 不手改生成文件：`apps/web-pc/src/routeTree.gen.ts`、`packages/db/src/migrations/**`。新迁移只由 `bun run --filter '@fish/db' generate` 追加；已合入历史由 `packages/db/src/migrations-history.test.ts` 逐字节冻结。
- 每个 PR 必须由 zzstar101 审核后合入（见 [CONTRIBUTING.md](CONTRIBUTING.md) 第 2、7、8 节）。

## 沟通

- 回答简短、具体、技术化；声称某个函数、模块、行为或命令存在，必须给出**确切的文件与行号、源码片段或可复现命令**。拿不到证据时直接说"未验证"，不要当事实陈述。
- 区分"事实"与"推测"；决策权在人类 Owner 手上。
