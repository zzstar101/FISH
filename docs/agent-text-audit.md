# 智能体文本审计与消融报告

基线：`origin/main = e201eaee`（2026-12-05）。审计分支：`audit/agent-text-mechanize`。

## 结论

1. 仓库没有 skill、Cursor 规则或独立 agent 配置；真正进入模型的只有 `AGENTS.md` 层级。审计前根指令 13,685 B，加上两个子目录 AGENTS 与小程序工作流共 26,330 B；最终只保留 **960 B 根 `AGENTS.md`**（-93.0%），删除两个子目录 AGENTS。
2. 能由机器裁决的规则已改为代码：Biome、仓库守卫测试、迁移历史哈希锁、seed 表清单派生、pgvector 不变量、包管理器 preinstall 守卫、`bun run verify`。文字只保留无法可靠自动化的判断。
3. 18 次干净消融（2 任务 × A/B/C × 3 次）中，自动探测全部 60/60，独立盲评中位数差值为：A−B = +1/+1 分，B−C = −1/+1 分（T1/T2）。两条预注册保留线均未达到“两个任务都至少 +2”，因此**不保留任何额外 agent 文本层**。
4. 26 份项目 Markdown（338,217 B，不含本报告）中，18 个会话里实际被打开过的只有 7 份；`docs/deployment.md`、`apps/miniapp/DESIGN.md`、`docs/legacy-media-audit.md` 等大文档基本无人打开。

## 1. 盘点

统计口径：仓库已跟踪的项目 Markdown，不含 `.agents/worktrees/`、`artifacts/`、`output/`、`business-plan/` 等非产品目录；字节数为当前工作区。分类：**I** = 自动注入 agent；**L** = agent 文档显式链接；**H** = 人类参考/流程；**F** = 测试夹具或数据。

|        字节 | 文件                                                                            | 类  | 说明                           |
| ----------: | ------------------------------------------------------------------------------- | --- | ------------------------------ |
|     103,714 | `docs/deployment.md`                                                            | H   | 生产部署手册，不自动注入       |
|      40,718 | `apps/miniapp/DESIGN.md`                                                        | H   | 产品/交互设计参考              |
|      39,771 | `docs/campus-pass-backend-spec.md`                                              | H   | 校园通行证/成长体系后端规格    |
|      27,158 | `apps/miniapp/待设计页面.md`                                                    | H   | 页面设计草稿                   |
|      17,259 | `README.md`                                                                     | H   | 人类启动手册                   |
|      15,184 | `apps/miniapp/docs/conversation-bottom-bar.md`                                  | H   | 底栏交互规格                   |
|      11,056 | `packages/ui/README.md`                                                         | H   | UI 包说明                      |
|      10,795 | `docs/legacy-media-audit.md`                                                    | H   | 一次性审计记录                 |
|      10,173 | `apps/worker/src/jobs/matching/independent-holdout-o-fixture.approved-table.md` | F   | 测试夹具                       |
|      10,166 | `apps/miniapp/README.md`                                                        | H   | 小程序开发说明                 |
|       9,415 | `CONTRIBUTING.md`                                                               | H   | 人类协作规则、PR 审核、DB 变更 |
|       8,980 | `docs/rental-availability.md`                                                   | H   | 功能规格                       |
|       8,392 | `apps/worker/src/jobs/matching/independent-holdout-fixture.approved-table.md`   | F   | 测试夹具                       |
|       6,707 | `apps/miniapp/tests/fixtures/542-voice-silence.md`                              | F   | 测试夹具                       |
|       4,669 | `docs/dev-db-isolation.md`                                                      | H   | 本地 DB 隔离说明               |
|       4,519 | `docs/architecture.md`                                                          | H   | 架构参考；已从 12,413 B 精简   |
|       3,047 | `docs/README.md`                                                                | H   | 文档索引                       |
|       1,718 | `.github/pull_request_template.md`                                              | H   | PR 模板                        |
|       1,263 | `docs/miniapp-dev-workflow.md`                                                  | L   | 小程序端上门禁；仅根指令链接   |
|         877 | `apps/web-pc/README.md`                                                         | H   | PC 站说明                      |
|         665 | `infra/README.md`                                                               | H   | 基础设施说明                   |
|         960 | `AGENTS.md`                                                                     | I   | **唯一自动注入的指令**         |
|         498 | `apps/api/src/modules/messages/fixtures/README.md`                              | F   | 测试夹具                       |
|         171 | `apps/miniapp/src/pages/transaction/README.md`                                  | H   | 占位说明                       |
|         171 | `apps/miniapp/src/pkg-browse/pages/listing-detail/README.md`                    | H   | 占位说明                       |
|         171 | `apps/miniapp/src/pkg-social/pages/conversation/README.md`                      | H   | 占位说明                       |
| **338,217** | **26 份**（不含本报告）                                                         |     |                                |

已删除的 agent 文档：`apps/miniapp/AGENTS.md`（原 1,800 B，精简后 774 B）、`packages/db/AGENTS.md`（原 5,599 B，精简后 1,185 B）。`docs/local-lint.md`（6,274 B）在机制化提交中删除；其内容由 `scripts/lint.ts` 和代码注释承载。

### 陈述级分类

| 类别            | 例子                                                                                      | 处置                                                                  |
| --------------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| R 复述代码/类型 | 完整命令清单、Bun API 清单、目录树、响应 schema、队列算法                                 | 删除；命令由 `package.json`/`README.md` 承载，schema 与算法由源码承载 |
| M 可机制化      | 禁用 any/ts-ignore、禁止 barrel、包边界、npm 守卫、迁移历史、seed TRUNCATE、pgvector 维度 | 转为 Biome/测试/脚本后删除文字                                        |
| J 判断性内容    | Issue 范围、最小改动、测试够不够、基线、worktree、端上演示、PR 审核                       | 只保留无法自动化的最小集合                                            |
| H/F 人类/夹具   | 部署、设计、规格、历史审计、测试数据                                                      | 保留，不进入 agent 上下文                                             |

## 2. 已执行的机制化

| 机制                                                                                                                       | 替代的文字                                                                                                |
| -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `biome.json`：`suspicious.noExplicitAny`、`suspicious.noTsIgnore`、`performance.noBarrelFile`、`style.noRestrictedImports` | “禁止 any / ts-ignore / 大型 barrel / 引入 Node 适配层”                                                   |
| `scripts/repo-guards.test.ts`                                                                                              | 依赖黑名单、`postgres` 仅 devDependency、`@fish/*` 只能走 exports、不得引入 ESLint/Prettier               |
| `scripts/package-manager-guard.ts` + root `preinstall`                                                                     | “不要用 npm/pnpm/yarn”                                                                                    |
| `scripts/verify.ts` + `bun run verify`                                                                                     | “按 lint → typecheck → test 顺序验证”                                                                     |
| `packages/db/src/migrations-history.lock.json` + `migrations-history.test.ts`；锁写入器只追加                              | “已合入迁移的 tag/when/SQL/snapshot 一个字节都不改”；改写旧哈希会让 `generate` 失败                       |
| `packages/db/src/migrations-journal.test.ts`（既有）                                                                       | 迁移编号 = UTC+8 时间戳、when 单调、SQL↔journal 双射                                                      |
| `packages/db/src/seed-tables.ts` + `seed-tables.test.ts`；`seed.ts` 调用 `truncateTableNamesFromMigrations()`              | 手写 62 张表的 TRUNCATE 清单（当前派生 65 张）；新增表自动进入清理，`SEED_KEPT_TABLES` 仅保留三张台账例外 |
| `packages/db/src/schema-invariants.test.ts`                                                                                | “pgvector 维度 = 1536、不得建 HNSW/IVFFlat 索引”                                                          |
| `scripts/agent-docs.test.ts`                                                                                               | agent 文档里的 `bun run` 命令/相对链接必须存在；根 AGENTS 预算 ≤1200 B                                    |
| `.github/workflows/ci.yml` 的 `guards` job                                                                                 | 每个 PR 无条件跑 `./scripts`，改 package.json / AGENTS.md 也会执行上述守卫                                |

验证命令：

```bash
bun test --isolate scripts/agent-docs.test.ts scripts/repo-guards.test.ts \
  scripts/package-manager-guard.test.ts packages/db/src/seed-tables.test.ts \
  packages/db/src/migrations-history.test.ts packages/db/src/migrations-journal.test.ts \
  packages/db/scripts/write-migration-history-lock.test.ts packages/db/src/schema-invariants.test.ts
bun run typecheck
bun run verify   # lint → typecheck → test；需要先 db:up
```

## 3. 盲法消融

### 3.1 预注册

详见 `artifacts/agent-text-audit/preregistration.md`。要点：

- **固定代码**：同一提交的独立快照；每条件每重复一个目录，共 18 个。快照删除 `artifacts/`，避免评分探针和答案泄漏。
- **T1（DB）**：新增 `review_image_deletions` 台账（text 主键、timestamptz NOT NULL、`now()` 默认值、指定索引与 `reviews/%` CHECK），迁移必须由 `bun run --filter '@fish/db' generate` 生成。
- **T2（小程序）**：修复 `Taro.chooseMedia` 选图后页面显隐导致上传静默丢失，补回归测试并跑类型检查。
- **条件**：A = 3,321 B 根 + 两个领域 AGENTS + 小程序工作流（6,471 B 注入）；B = 220 B 根 + 仅领域文档；C = 220 B 根，无领域文档。
- **评分**：自动探针 60 分（结构/迁移/测试/类型检查）+ 独立盲评 40 分（正确性 20、范围 10、验证 10）。每格 3 次取中位数。
- **保留规则**：A 相对 B、B 相对 C，必须在**两个任务**上中位总分都高至少 2 分且无任务负向，否则删除对应的更大文本层。

### 3.2 结果

自动分：18/18 次均为 **60/60**（两个任务都出现天花板效应）。总分 = 自动 60 + 盲评。逐次总分：

| 任务      | A（3 次）       | B（3 次）     | C（3 次）      |
| --------- | --------------- | ------------- | -------------- |
| T1 DB     | 100 / 100 / 100 | 99 / 98 / 100 | 100 / 99 / 100 |
| T2 小程序 | 99 / 97 / 96    | 95 / 96 / 98  | 94 / 96 / 95   |

| 任务      | A 中位数（范围） | B 中位数（范围） | C 中位数（范围） | A−B | B−C |
| --------- | ---------------: | ---------------: | ---------------: | --: | --: |
| T1 DB     |   100（100–100） |     99（98–100） |    100（99–100） |  +1 |  −1 |
| T2 小程序 |      97（96–99） |      96（95–98） |      95（94–96） |  +1 |  +1 |

**判定**：

- A→B：两个任务都只 +1，未达到 +2；不保留根目录的额外完整文本层。
- B→C：T1 为 −1、T2 为 +1，既未达 +2，且 T1 负向；不保留领域文档层。
- 结论：**最小根目录（C）胜出或打平**。额外文本没有可重复、可外推的收益；唯一稳定收益是 T2 上 A 比 C 高 2 分，但按预注册的分层比较不成立，且 n=3、自动分饱和，不能据此保留。

### 3.3 信息泄露审计

解析每个 DSH 会话 JSONL 的 `agent-instructions` 与工具调用：

- 18/18 次只注入了根 `AGENTS.md`；子目录 AGENTS 为空，未发生条件文本混入。
- 实际被打开过的文档（按会话计）：`CONTRIBUTING.md` ×3、`README.md` ×3、`AGENTS.md` ×3、`docs/deployment.md` ×1、`docs/legacy-media-audit.md` ×1、`docs/miniapp-dev-workflow.md` ×1、`apps/miniapp/README.md` ×1。
- 26 份项目 Markdown 中 **19 份从未被打开**。没有任何 skill（仓库本就没有）；没有会话读取评分探针或预注册文件。
- 早期 v1–v3 批次分别因共享工作目录串扰、根层文本未真正变化、快照含审计产物/官方回归测试而有泄漏，全部作废，不计入上表。

## 4. 哪些文本帮助/损害

- **没有观察到实质性帮助**：A/B 相对 C 的差异全部 ≤1 分，落在 3 次重复的噪声范围内。T2 的 A 比 C 中位数高 2 分，主要来自“验证/端上门禁”措辞，但 A 同时注入了根 + 两个领域文档，无法归因到某一段。
- **没有观察到明显损害**：除 B 在 T1 比 C 低 1 分外，分数没有下降；真正成本是每轮多注入约 6.2 KB（≈1.5K tokens）的固定上下文，18 次运行中大部分文档从未被打开。
- **反复出现的失败模式**：两个任务都容易让自动探针满分，真正区分度只在盲评的“回归测试是否行为级、是否诚实说明端上未验证”。这类判断已写进报告，不再新增文字规则。
- **保留的 960 B 根指令**只包含：Bun/`verify` 及数据库前置、Issue 范围与最小改动、`origin/main` + worktree 基线、不提交密钥、小程序端上门禁、运行时实际路径检查、PR 审核与 AI 署名。它们均无法由现有代码检查完全替代；若未来能由分支保护/PR 模板/CI 标签强制，应继续删除。

## 5. 最终删改

- 根 `AGENTS.md`：13,685 B → 960 B（-93.0%）。
- 删除 `apps/miniapp/AGENTS.md`（774 B）与 `packages/db/AGENTS.md`（1,185 B）。
- `docs/architecture.md`：12,413 B → 4,519 B；`docs/miniapp-dev-workflow.md`：5,246 B → 1,263 B；删除 `docs/local-lint.md`。
- `docs/`、`README.md`、`CONTRIBUTING.md`、设计/部署/规格文档保留为人类资料，不再被根 AGENTS 链接进 agent 上下文（`docs/miniapp-dev-workflow.md` 除外，供小程序门禁查阅）。
- 新增机制代码与测试见第 2 节；迁移历史锁覆盖 73 个历史迁移；机械规则提交为 `460a1647`。

## 6. 局限与后续

- 自动探针出现天花板（18/18 满分），任务难度不足以区分文本层；盲评 n=3，±1 分不能视为稳定效应。预注册规则因此判“不保留”，而不是判“文本有害”。
- 小程序端上门禁、PR 审核、Issue 范围、Conventional Commits 仍无法由仓库内代码完全强制执行；它们保留在人类流程文档或 960 B 根指令中。
- 端口表、服务拓扑仍属人类架构文档，未做自动一致性校验；若后续端口调整，应优先把端口来源收敛到配置并在测试中断言。
- 复现材料：`artifacts/agent-text-audit/preregistration.md`、`build-runs-v4.sh`、`score_runs.py`、`judge-scores.json`、`session-audit.txt`、`runs-v4/`。

## 附录 A：陈述级分类底稿

逐条陈述分类底稿如下（表内文件为审计中间版本，`AGENTS.md` 3,321 B；最终值见第 1 节。表内写“保留在子目录 AGENTS.md”的条目，最终层已按第 5 节删除）。

| 文件                                         | 陈述（压缩）                                                          | 类  | 处置与证据                                                                                                   |
| -------------------------------------------- | --------------------------------------------------------------------- | --- | ------------------------------------------------------------------------------------------------------------ |
| AGENTS.md                                    | 完整命令清单（install/dev/db/typecheck/lint/test/build/smoke）        | R   | 删除；`README.md` 与 `package.json` 是唯一来源，`scripts/agent-docs.test.ts` 校验文档中的 `bun run` 脚本存在 |
| AGENTS.md                                    | Bun 原生 API 清单（Bun.serve/Bun.sql/Bun.file…）                      | R   | 删除；禁依赖由 `scripts/repo-guards.test.ts` 覆盖（pg/postgres/@hono/node-server 等）                        |
| AGENTS.md                                    | 不要用 npm/pnpm/yarn，别用 npx                                        | M   | 保留一句；`scripts/package-manager-guard.ts`（preinstall）实际拒绝非 Bun 调用                                |
| AGENTS.md                                    | TypeScript 严格模式，禁 any/ts-ignore                                 | M   | 删除；`biome.json` 的 `suspicious.noExplicitAny` / `noTsIgnore` = error                                      |
| AGENTS.md                                    | Biome 负责 lint+format，不要 ESLint/Prettier                          | M   | 删除；`scripts/repo-guards.test.ts` 断言无 ESLint/Prettier 依赖与配置                                        |
| AGENTS.md                                    | 禁止大型 barrel `index.ts`，优先 subpath exports                      | M   | 删除；`performance/noBarrelFile` = error（8 个既有 barrel 精确豁免）                                         |
| AGENTS.md                                    | 包边界：workspace:* 与 exports                                        | M   | 删除；`scripts/repo-guards.test.ts` 校验每个 `@fish/*` import 都能被对应 package exports 解析                |
| AGENTS.md                                    | Conventional Commits                                                  | J   | 保留在 `CONTRIBUTING.md`，不自动注入                                                                         |
| AGENTS.md                                    | 一个 Issue 一个模块、只做验收标准内                                   | J   | 保留（范围判断无法自动化）                                                                                   |
| AGENTS.md                                    | 需求外只报告不顺手修、不提前实现                                      | J   | 保留                                                                                                         |
| AGENTS.md                                    | 最小改动、不重构/改名/格式化、不回退他人改动                          | J   | 保留                                                                                                         |
| AGENTS.md                                    | 第二个调用方前不抽公共层                                              | J   | 保留                                                                                                         |
| AGENTS.md                                    | 只为改动的行为加测试；bug 带先失败用例                                | J   | 保留；无法可靠自动判定“够不够”                                                                               |
| AGENTS.md                                    | 不写凑覆盖率测试；纯文档/配置/重命名不加测试                          | J   | 保留                                                                                                         |
| AGENTS.md                                    | 验证顺序：相关测试→typecheck→lint→全量 test                           | R   | 删除；`bun run verify` 把 lint→typecheck→test 固定为一条命令                                                 |
| AGENTS.md                                    | 运行时行为要按 README 实际跑起来                                      | J   | 保留；静态检查不能替代                                                                                       |
| AGENTS.md                                    | `bun run verify` 全绿才可声称完成                                     | M   | 保留一句作为入口；`scripts/verify.ts` 串行执行并在首个失败退出                                               |
| AGENTS.md                                    | 小程序端上门禁、逐页演示、Owner 认可                                  | J/H | 保留在 `apps/miniapp/AGENTS.md` + `docs/miniapp-dev-workflow.md`；工具不可用即阻塞                           |
| AGENTS.md                                    | 开工先 `git fetch origin --prune`，只信 `origin/main`                 | J   | 保留；这是防止基线漂移的判断                                                                                 |
| AGENTS.md                                    | 并行任务用独立 worktree，不动别人 checkout                            | J   | 保留                                                                                                         |
| AGENTS.md                                    | 不提交真实密钥，只维护 `.env.example`                                 | J   | 保留；现有 CI 无通用 secret 扫描，无法完整机制化                                                             |
| AGENTS.md                                    | 不手改 routeTree/migrations；迁移只由 generate 追加                   | M   | 删除细节；`packages/db/src/migrations-history.test.ts` 逐字节冻结历史 SQL/snapshot/journal                   |
| AGENTS.md                                    | 不自行合入 PR；PR 必须 zzstar101 审核                                 | H   | `CONTRIBUTING.md` + PR 模板                                                                                  |
| AGENTS.md                                    | AI 产出要署名 agent/模型                                              | H   | PR 模板                                                                                                      |
| AGENTS.md                                    | 回答简短、给文件行号/源码/命令，未验证要明说                          | J   | 保留；这是证据标准                                                                                           |
| packages/db/AGENTS.md                        | 迁移只能 generate，不手写序号/journal                                 | M   | 删除；`migrations-journal.test.ts` 校验 tag=UTC+8 时间戳、单调 when、SQL↔journal 双射                        |
| packages/db/AGENTS.md                        | 已合入迁移 tag/when/SQL/snapshot 一个字节不改                         | M   | 删除；`migrations-history.lock.json` + `migrations-history.test.ts` SHA-256 冻结                             |
| packages/db/AGENTS.md                        | rebase 后删本分支新增迁移再 generate，按 when 重排                    | J   | 保留；这是操作顺序判断                                                                                       |
| packages/db/AGENTS.md                        | 完整门禁 `db:up` → `migrate`                                          | R   | 保留一句；命令在 package.json                                                                                |
| packages/db/AGENTS.md                        | scratch 库命名 `fish_seed_test_${pid}` / `fish_migration_test_${pid}` | J   | 保留；测试卫生约定                                                                                           |
| packages/db/AGENTS.md                        | seed TRUNCATE 从最新 snapshot 派生，三张例外写理由                    | M   | 删除长清单；`src/seed-tables.ts` 派生 + `seed-tables.test.ts` 校验，`SEED_KEPT_TABLES` 带注释                |
| apps/miniapp/AGENTS.md                       | 小程序改动合并前必须开发者工具逐页演示 + Owner 认可                   | J/H | 保留；无法自动化                                                                                             |
| apps/miniapp/AGENTS.md                       | 一批页面 = 一条分支 = 一个 PR                                         | J   | 保留                                                                                                         |
| apps/miniapp/AGENTS.md                       | 静态检查 typecheck + lint                                             | R   | 保留一句；根 `verify` 已含                                                                                   |
| apps/miniapp/AGENTS.md                       | 该门禁只约束 apps/miniapp，不约束 web-pc                              | J   | 保留；防止范围误用                                                                                           |
| docs/miniapp-dev-workflow.md                 | 端上逐页演示、Owner 认可、静态检查、API 契约顺序                      | J/H | 保留精简版；四条门禁                                                                                         |
| docs/architecture.md                         | 系统形态/技术栈/目录树/接口响应 schema/队列算法                       | R   | 大部分删除；保留拓扑、端口、边界，细节指向源码                                                               |
| docs/architecture.md                         | 端口 3000/5174/5432/9000/9001/24678                                   | M   | 保留一表；`scripts/agent-docs.test.ts` 校验命令存在，端口仍由配置定义（见残余风险）                          |
| README.md                                    | 环境变量、命令、目录结构                                              | R   | 保留为人类启动手册，不自动注入；根指令只链接                                                                 |
| CONTRIBUTING.md                              | Issue 认领/分支/PR/审核/DB 变更                                       | H   | 人类流程，保留                                                                                               |
| docs/deployment.md                           | 生产部署手册                                                          | H   | 人类参考，不进入 agent 上下文                                                                                |
| apps/miniapp/DESIGN.md                       | 产品设计参考                                                          | H   | 人类/设计参考，不自动注入                                                                                    |
| apps/miniapp/docs/conversation-bottom-bar.md | 交互设计规格                                                          | H   | 人类/设计参考                                                                                                |
| docs/rental-availability.md                  | 功能规格                                                              | H   | 人类/实现参考                                                                                                |
| docs/legacy-media-audit.md                   | 一次性审计记录                                                        | H   | 历史记录，不自动注入                                                                                         |
| docs/dev-db-isolation.md                     | 本地 DB 隔离说明                                                      | H   | 人类运维参考                                                                                                 |
| package READMEs / fixtures                   | 包说明、测试数据                                                      | H   | 非指令；fixture 不得被当作规范                                                                               |
