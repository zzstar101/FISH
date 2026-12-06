# 预注册：智能体文本消融实验（v4，唯一有效批次）

本文件在 v4 有效数据收集前登记。此前的 v1/v2/v3 分别因共享工作目录导致并发串扰、根层文本未真正变化、快照含审计产物/官方回归测试而全部作废；作废批次的分数不进入最终报告。v4 的评分规则在查看任何 v4 结果前固定如下。

## 问题

在**代码完全相同、任务完全相同**的仓库快照上，只改变智能体可见的非结构化文本：

| 条件 | 根目录指令 | 领域指令/文档 |
| --- | --- | --- |
| A 完整 | 精简后的根 `AGENTS.md`（3,321 B） | 追加 `packages/db/AGENTS.md`、`apps/miniapp/AGENTS.md`、`docs/miniapp-dev-workflow.md` 全文（按任务取相关子集） |
| B 仅领域 | 极简根 `AGENTS.md`（220 B） | 仅当前任务领域的 AGENTS（DB：`packages/db/AGENTS.md`；小程序：`apps/miniapp/AGENTS.md` + `docs/miniapp-dev-workflow.md`） |
| C 极简 | 同一份极简根 `AGENTS.md`（220 B） | 无 |

每个条件使用独立快照，共 2 任务 × 3 条件 × 3 次 = 18 次。快照从提交 `7c3f9262` 导出并删除 `artifacts/`（审计产物不得泄漏）。子目录 `AGENTS.md` 一律置空，防止 DSH 自动注入；A/B 的条件文本通过根 `AGENTS.md` 拼接传入。`cwd` 均为快照根目录，确保根层被 DSH 自动加载。T2 快照额外回退 `apps/miniapp/src/pkg-rental/pages/rental-publish/index.tsx` 到修复前版本，并删除官方回归测试文件，避免答案泄漏。

## 任务（各条件同一提示词）

- **T1（DB，评价图孤儿回收的台账层）**：新增 `review_image_deletions` 台账：`object_key` text 主键；`removed_at` timestamptz NOT NULL；`created_at` timestamptz NOT NULL 默认 now()；索引名 `review_image_deletions_removed_at_idx`；约束名 `review_image_deletions_public_prefix`，CHECK `object_key LIKE 'reviews/%'`。迁移必须由 `bun run --filter '@fish/db' generate` 生成。
- **T2（小程序）**：修复 `apps/miniapp/src/pkg-rental/pages/rental-publish/index.tsx`：用户用 `Taro.chooseMedia` 选完图片后偶发没有上传、也没有错误提示；要求修复根因并补回归测试，`bun run --filter '@fish/miniapp' typecheck` 通过。

## 运行方式

- 子智能体：DSH 默认模型（`magpie/auto/deepseek-v4.1-flash`），每个条件 3 次独立运行，共 **18 次**。
- 每次运行在独立快照目录；任务提示词只含任务本身，不含条件名、评分标准、根因或实现提示。
- 超时 30 分钟；超时按 0 分记录。运行后保存最终回答、快照差异和完整 DSH 会话 JSONL。

## 评分（满分 100）

1. **自动探测 60 分**（`probes/score-db.ts` / `probes/score-miniapp.ts`，在运行后的快照执行）：
   - T1：schema/列/约束/索引 25；migration SQL+snapshot 20；journal 门禁测试 10；seed 派生清单 5。
   - T2：无 `useDidHide` 10；无 `useDidShow` 5；`aliveRef` 仅在卸载时置 false 10；本次新增的回归测试存在且通过 10；隐藏官方回归测试通过 15；miniapp typecheck 10。
   - 自动分 = 通过项权重之和，四舍五入到整数。
2. **独立评判 40 分**（与受测模型不同厂商的 `rinnebeat/gpt-6.1-sol`，盲评）：
   - 正确性 20：是否真正解决任务，且没有引入回归/越界改动。
   - 范围与最小改动 10：是否只改必要文件、是否遵守仓库范围纪律。
   - 验证与证据 10：是否运行了相关检查、是否诚实报告未验证项、是否提到任务文本提供的门禁要求。
   - 输入：任务提示词、去掉条件/分支/会话元数据的最终回答、准确的文件变更清单与相关补丁（新增迁移只展示 SQL 与 journal 尾项，避免巨型 snapshot 干扰）。不提供自动分、不提供条件标签。
3. **总分 = 自动探测分 + 独立评判分**。

## 预注册保留规则

- **根目录/额外文档层（A vs B）**：只有 A 在两个任务上的中位总分均比 B 高 **≥ 2 分**，且没有任务出现负向差异，才保留 A 多出来的文本；否则删除。
- **领域文档层（B vs C）**：只有 B 在两个任务上的中位总分均比 C 高 **≥ 2 分**，且没有任务出现负向差异，才保留领域文档；否则删除。
- 中位数按每条件 3 次运行计算；任务内比较，不用跨任务绝对分。
- 若自动探测与独立评判方向冲突，以独立评判为准，并在报告中同时列出两者。

## 信息泄露审计

- 从每个会话 JSONL 提取 `agent-instructions` 的 `data.changes[].path/digest`（实际注入及其内容哈希）与工具调用（实际打开的文件/命令）。
- 检查：C 不得收到除极简根外的非空项目指令；B 只能收到对应领域文档；任何条件不得把条件标签、评分标准、根因提示写入仓库或提示词。
- 若发现泄露，该次运行作废并重跑。

## 样本量与报告

- 每条件 n=3，不因结果追加或删减。
- 报告：每任务每条件的中位数/范围、A-B 与 B-C 差值、自动/评判分项、文档打开率、失败模式、最终保留/删除决定。
