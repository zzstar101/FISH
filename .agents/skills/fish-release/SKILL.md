---

name: fish-release
description: FISH 标准化发版规范与操作流程。用于准备发版、确定版本号、撰写中文 Release Notes、触发 GitHub Actions 自动化发版（体验版 rc / 纯后端正式版）、微信审核通过后正式转正（promote）以及应急回滚。
---

# FISH 发版规范（Agent SOP）

## 1. 硬红线

1. **统一走 GitHub Actions**：生产发布、体验版上传、正式转正与回滚一律通过 `.github/workflows/` 触发，**禁止**手工 SSH 上生产机直接改代码/重启服务，也**禁止**在本机绕过流水线直接上传生产体验版。
2. **先汇报、获确认再触发**：触发任何 `release.yml` / `promote-release.yml` / `rollback.yml` 前，必须先把盘点结果、推荐版本号、迁移/环境变量风险和拟好的 Release Note 发给用户，得到明确确认后再执行 `gh workflow run`。
3. **转正永不重跑部署**：微信审核通过并发布正式版后，一律用 `promote-release.yml` 基于过审的 `rc_tag` 原地转正（只打正式 Tag + 发正式 Release + 飞书播报，**不触碰线上服务**）；严禁用 `release.yml` 针对已有 `rc` 的版本再发一遍正式版。
4. **先后端、后小程序**：服务端变更必须向后兼容当前线上正式版小程序；`release.yml` 已强制服务端公网验收绿灯后才以同一 Commit SHA 上传小程序。

---

## 2. 版本号规范（SemVer）

只允许 `vX.Y.Z`（正式版）或 `vX.Y.Z-rc.N`（体验版候选，N 从 1 起递增），严格单调递增，禁止覆写历史 Tag。

| 场景                         | Tag 格式          | 微信上传 `-v`                 | 工作流                |
| ---------------------------- | ----------------- | ----------------------------- | --------------------- |
| 含小程序改动的新功能 / 改版  | `vX.Y.0-rc.N`     | `X.Y.0`（自动去后缀）         | `release.yml`         |
| 含小程序改动的修复 / 优化    | `vX.Y.Z-rc.N`     | `X.Y.Z`（自动去后缀）         | `release.yml`         |
| 同目标版本体验版返修         | `vX.Y.Z-rc.(N+1)` | `X.Y.Z`                       | `release.yml`         |
| 审核窗口期内紧急纯后端热修   | `vX.Y.Z-rc.(N+1)` | 不上传（`skip_miniapp=true`） | `release.yml`         |
| 微信过审上线后正式转正       | `vX.Y.Z`          | —（已随过审包上线）           | `promote-release.yml` |
| 非审核窗口期纯后端 / PC 热修 | `vX.Y.(Z+1)`      | 不上传                        | `release.yml`         |

- `MAJOR`（`X+1.0.0`）：重大架构/形态里程碑，需用户显式拍板。
- `MINOR`（`X.Y+1.0`）：包含新功能或页面/交互改版（`feat:`）。
- `PATCH`（`X.Y.Z+1`）：纯问题修复、性能优化、样式或文案微调（`fix:` / `perf:`）。

---

## 3. Release Note 撰写规范

- **干净中文人话**：去掉 `[robobun]`、`[P0][...]` 等内部前缀；将英文提交标题改写为自然中文；同一功能的关联 PR 合并为一条，末尾括号附全部 PR 号（如 `(#778 #780 #781)`）。
- **按性质分组 + 方括号标端**：分 `✨ 新功能` / `🐛 问题修复` / `⚡ 性能与体验优化`（无条目则省略该组）；每条开头用 `[小程序]`、`[PC]`、`[服务端]`、`[全栈]` 标明影响端。
- **工程噪音折叠**：纯 `test:`、`chore:`、`docs:`、`ci:` 等不影响业务/用户的提交，统一收进底部 `<details><summary>工程与维护（N 项，不影响功能）</summary>...</details>`。
- **一句话摘要同步供飞书播报**：`summary` 参数写 1–2 句精炼人话（工作流会自动加 `鱼小应发版：` 前缀，避免被飞书群机器人关键词规则拒收）。

### 模板 A：Pre-release 体验版（`vX.Y.Z-rc.N`）

```markdown
## 本轮摘要

（1–2 句人话，说明本轮体验版核心变化）

## 相对上一轮体验版变更（<prev>..<curr>）

### ✨ 新功能

- [小程序] ...（#PR）
### 🐛 问题修复

- [服务端] ...（#PR）
### ⚡ 性能与体验优化

- [全栈] ...（#PR）

## 体验版重点回归项

- [ ] ...
- [ ] ...

## 发布基线与运维检查

- Commit: `<short-sha>` ｜ 微信小程序上传版本: `<X.Y.Z>`（若跳过则写「本次未上传」）
- 涉及端：API · Worker · PC Web · 微信小程序
- 数据库迁移：无 / 新增 N 个迁移（说明是否非破坏性、是否兼容线上旧版小程序）
- 环境变量变更：无 / 新增 `XXX`（已确认生产机到位）

## 微信提审文案（≤100 字，提审时可直接复制）

（纯用户视角、无技术术语，不超过 100 字）
```

### 模板 B：正式 Release（`vX.Y.Z`，由 `promote-release.yml` 或纯后端正式发版使用）

```markdown
## 一句话摘要

鱼小应 <X.Y.Z> 正式上线：（1–2 句概括对用户/运营可见的核心变化）

## 更新内容

### ✨ 新功能

- [小程序 / PC] ...（#PR）

### 🐛 问题修复

- [小程序] ...（#PR）

### ⚡ 性能与体验优化

- [全栈] ...（#PR）

<details>
<summary>工程与维护（N 项，不影响功能）</summary>

- ...（#PR）
</details>

## 发布基线

- 过审 Commit: `<short-sha>`（转正自 `vX.Y.Z-rc.N`；纯后端正式版则省略括号）
- 涉及端：API · Worker · PC Web · 微信小程序 `<X.Y.Z>`

## 运维与兼容说明

- 数据库迁移：无 / 共 N 个迁移（均已完成）
- 环境变量变更：无 / 列出变量名（绝不写值）
- 兼容性：向后兼容线上旧版小程序

## 微信提审文案（≤100 字，归档）

（纯用户视角总结）
```

---

## 4. 标准执行流程（四步闭环）

### Step 1：盘点状态与风险

```bash
git fetch --all --tags
bun scripts/release-guard.ts inspect --head origin/main
gh run list --branch main --workflow CI --limit 5
```
重点核对 4 件事：
1. 目标 Commit 的 `CI`（`ci` check）已经 `completed / success`；
2. 若 `.env.example` 有变动，检查 `git diff <latest-tag>..origin/main -- .env.example`，提醒用户确认生产机 `/srv/fish/.env`、`/etc/fish/api-mail.env`、`/etc/fish/tencent-cloud.env` 已补齐；
3. 若有新增 SQL 迁移或契约文件变动，核对 `release-guard.ts inspect` 输出的 `旧正式版兼容性风险提醒`：体验版阶段遵循 Expand & Contract（不做 `DROP/RENAME`），新响应字段遵守「入严出宽」（不用 `strictObject`），新枚举或行为门控通过 `X-Fish-Capabilities` 与线上正式版解耦；
4. 若自上轮 `rc` 以来有用户确认的变更，结合 `git log <base>..origin/main` 起草对应模板的 Release Notes。

### Step 2：向用户汇报提案并等确认

列出：目标 Commit SHA、推荐版本号、是否上传小程序、迁移/env 风险提示、以及拟好的 `summary` 和完整 Release Note。**等待用户明确回复确认。**

### Step 3：触发发版并盯完结果

```bash
# 常规体验版候选（自动部署后端+PC → 验收 → 上传小程序体验版）
gh workflow run release.yml \
  -f version="v1.1.2-rc.2" \
  -f ref="<40-char-sha>" \
  -f summary="<一句话摘要>" \
  -f notes="$(cat /tmp/fish-release-notes.md)"

# 审核窗口期纯后端热修（不覆盖正在审核的小程序）
gh workflow run release.yml \
  -f version="v1.1.2-rc.3" \
  -f ref="<40-char-sha>" \
  -f skip_miniapp=true \
  -f summary="<一句话摘要>" \
  -f notes="$(cat /tmp/fish-release-notes.md)"

# 盯住最新一次 run 直到结束
gh run watch --exit-status
```
完成后向用户汇报：GitHub Release 链接、公网 `/api/health` 返回的版本号、以及（若上传）提醒去微信公众平台选为体验版并提审。

### Step 4：微信过审后转正 / 应急回滚

```bash
# 微信审核通过并发布正式版后，基于过审 rc 转正（绝不重跑部署）
gh workflow run promote-release.yml \
  -f rc_tag="v1.1.2-rc.2" \
  -f summary="<正式版一句话摘要>" \
  -f notes="$(cat /tmp/fish-formal-notes.md)"

# 应急回滚服务端与 PC Web（不回滚数据库 Schema）
gh workflow run rollback.yml \
  -f target_ref="v1.1.2-rc.1" \
  -f reason="<回滚原因>"
```
