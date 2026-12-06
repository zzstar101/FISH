# AI 能力配置与迁移指南（AI 助手 / AI 点评 / AI 润色）

> 覆盖三块 AI 能力的**配置位置**与**迁移到新版 UI 的清单**。真实密钥一律只放服务端 `.env`（gitignored），文档与代码里都不出现真实 Key。

## 1. 三块 AI 能力与配置前缀

| 能力                                             | 位置                               | 服务端配置前缀   | 说明                                        |
| ------------------------------------------------ | ---------------------------------- | ---------------- | ------------------------------------------- |
| AI 助手聊天（小应）+ AI 点评（商品详情伴随导购） | `apps/api/src/modules/assistant/*` | `AI_ASSISTANT_*` | 新模块；聊天与点评**共用同一上游 provider** |
| AI 润色 / 智能草稿（原「出物」发布页）           | `apps/api/src/modules/ai/*`        | `AI_POLISH_*`    | 原功能；与助手相互独立，可配不同上游/模型   |

> 二者都是**服务端 API 的能力**：小程序端只调后端 `/assistant/*`、`/ai/*`，**不持有任何 Key**。

## 2. 配置在哪里（不是网页）

- 配置在**服务端 API 进程的环境变量**里：仓库根 `.env`（**gitignored、不进版本库**）或部署时的 systemd `Environment=` / `EnvironmentFile=`。
- **管理后台（`/admin`）没有配置 AI 上游的入口**，不要去找网页开关。
- 读取/校验见 `apps/api/src/index.ts` 与 `packages/shared/src/env.ts` 的 `loadAiAssistantEnv` / `loadAiPolishEnv`；上游请求在 `apps/api/src/modules/assistant/provider.ts`、`apps/api/src/modules/ai/provider.ts`。
- 加载方式：`bun --env-file=../../.env`（见 `apps/api/package.json` 的 `start`/`dev` 脚本）。

## 3. 生产环境变量模板（占位，不含真实 Key）

```ini
# ===== AI 助手 + AI 点评（新增模块）=====
AI_ASSISTANT_TRANSPORT=live            # live=真实上游（生产必须 live；stub 仅本地）
AI_ASSISTANT_BASE_URL=https://<上游域名>/v1
AI_ASSISTANT_API_KEY=<替换为正式 Key>
AI_ASSISTANT_MODEL=<模型名>

# ===== AI 润色 / 智能草稿（原发布页）=====
AI_POLISH_TRANSPORT=live
AI_POLISH_BASE_URL=https://<上游域名>/v1
AI_POLISH_API_KEY=<替换为正式 Key>
AI_POLISH_MODEL=<模型名>
```

规则：

- `transport` 都**没有默认值**，必须显式设置；`live` 时 `BASE_URL / API_KEY / MODEL` 缺一即**启动失败**（不静默回退）。
- `stub` 不是进程内假实现：它要求 `AI_POLISH_BASE_URL` 指向本地 stub 服务 `apps/api/scripts/ai-polish-stub.ts`。
- **生产请一律 `live`**；当前 `loadAiAssistantEnv` 对 `stub` 没有“生产禁 stub”护栏，部署时务必确认不是 stub（启动日志出现 `AI_ASSISTANT_TRANSPORT=stub` 告警即为演示模式）。

## 4. 迁移到新版 UI：要带什么 / 不带什么

### 4.1 后端（与 UI 无关，原样迁）

- `apps/api/src/modules/assistant/*`（`provider/service/store/router/module/guide/prompt/retrieval` + `*.test.ts`，含 `comment-listing.test.ts`）
- `packages/contracts/src/assistant/{schema,routes}.ts`
- `packages/db/src/schema/assistant.ts` + 迁移（**在新分支用 `drizzle-kit generate` 重新生成**，不要手抄 tag/journal）
- `packages/db/src/seed.ts`：**无需手改 TRUNCATE 清单**——新版仓库由 `packages/db/src/seed-tables.ts` 从最新 migration snapshot 自动派生；确认最新 snapshot 含 `assistant_sessions` / `assistant_messages` 即可
- `.env.example` 的 `AI_ASSISTANT_*` 段
- `apps/api/src/app.ts` / `apps/api/src/index.ts` 里 assistant 的接线（只搬相关几行，别整文件覆盖）

### 4.2 前端（要按新版页面重新接线 + 按新版 Token 重新上色）

- `apps/miniapp/src/features/assistant/{api.ts,format.ts,sse.ts}`
- `apps/miniapp/src/components/assistant-entry`、`assistant-panel`、`assistant-avatar`、`assistant-companion`（tsx + scss）
- 在**新版**的首页 / 商品详情页里重新插入 `AssistantEntry`/`AssistantPanel`/`AssistantCompanion` 及其 state/回调（**不要整份覆盖 `pages/home/index.tsx`、`pkg-browse/pages/listing-detail/index.tsx`**）
- 依赖的 `@/lib/request`（`apiRequest`/`ApiError`）、`@/lib/api-base`（`API_BASE`）、`@/lib/session`（`sessionCookieHeader`）需与新版保持一致

### 4.3 绝对不要带（临时测试，含临时 Key）

- `apps/miniapp/src/features/assistant/local-ai.temp.ts`
- `apps/api/src/temp-local-env.ts`
- `assistant-panel` 里 `id.startsWith('mock-')` 的演示卡片分支
- `.gitignore` 中为上述临时文件加的两行
- 迁移/上线前删除这些并**吊销临时 Key**

## 5. 迁移步骤（新分支 / 新目录通用）

1. **先迁后端**：移植 `modules/assistant`、contracts、db schema；在新分支 `bun run --filter '@fish/db' generate` 生成迁移，再 `db:migrate`。
2. 跑后端验证：`bun run --filter '@fish/api' typecheck`、`bun test apps/api/src/modules/assistant`。
3. **再迁前端组件**：移植 `features/assistant/*` 与 `components/assistant-*`，在新版页面上接线。
4. **按新版设计 Token 重新落样式**：颜色/字号/圆角/玻璃一律用新版 `--brand/--fs-*/--r-*/--glass-*`（当前样式是按旧版 Token 化的，不能盲抄）。
5. **登记守门测试**：`glass-surfaces`（玻璃白名单）、`font-size-scale`（字号阶梯/债务基线）按新版基线重新登记/归位。
6. 回归：`typecheck` / `lint` / `test` / `build` + `apps/miniapp` 微信开发者工具逐页演示 + Owner 认可。

## 6. 迁移风险清单

- **设计 Token 变化**：新版换 Token 名/值或 DESIGN 规则时，直接搬旧 scss 会样式错乱 → 只搬结构逻辑，样式重落。
- **页面接线冲突**：首页/详情页新版改动大，整页覆盖会冲掉新版改动 → 只搬 AI 相关片段。
- **id 体系**：卡片/点评必须用**公开 id `lst_…`**（`encodePublicId('lst', uuid)`），详情/点评接口只认它；用裸 DB uuid 会 404。
- **数据库迁移**：时间戳 tag 由生成器写，不手改 `meta/_journal.json`；seed TRUNCATE 清单由最新 snapshot 自动派生（见 `seed-tables.ts`）。
- **依赖版本**：SSE 依赖 `hono/streaming`、微信 `wx.request` 的 `enableChunked`；确认新版 Hono/Taro 版本仍支持。
- **小程序端上门禁**：见 `docs/miniapp-dev-workflow.md`（`apps/miniapp/AGENTS.md` 在新版仓库已移除）。

## 7. 上线前清理临时测试配置

1. 删除 `apps/miniapp/src/features/assistant/local-ai.temp.ts`，并移除 `features/assistant/api.ts` 里 `TEMP LOCAL AI` 整段（恢复为纯后端实现）。
2. 删除 `apps/api/src/temp-local-env.ts`，并移除 `apps/api/src/index.ts` 顶部的 `import './temp-local-env'`。
3. 移除 `assistant-panel` 里的 mock 卡片分支与 `.gitignore` 的临时行。
4. 到上游服务商后台**吊销并重新生成 Key**；确认构建产物不含 `sk-` 明文。

## 8. 验证 Checklist（后端联调）

- `GET /health` → `{"status":"ok","db":{"status":"up"}}`。
- 登录（`WECHAT_TRANSPORT=stub` 时用演示账号）后：
  - `POST /assistant/sessions` → 建会话；
  - `POST /assistant/sessions/:id/messages` → 找商品出**商品卡片**、没货出 `action.type='create_wish'`；
  - `GET /assistant/listings/:id/comments`（公开 id `lst_…`）→ 2~4 句点评；
  - `POST /assistant/sessions/:id/messages/stream` → `event: delta` 逐 token、`event: done`。
- 用 AI 卡片返回的 `id` 打开 `GET /listings/:id` 应 **200**（这正是曾经的 uuid/公开 id 坑）。

## 9. 代码定位速查

| 关注点                 | 位置                                                                                     |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| 助手上游读取/校验      | `packages/shared/src/env.ts`（`loadAiAssistantEnv`）                                     |
| 助手上游请求（含 SSE） | `apps/api/src/modules/assistant/provider.ts`                                             |
| 助手路由               | `apps/api/src/modules/assistant/router.ts`                                               |
| 点评生成               | `apps/api/src/modules/assistant/service.ts`（`commentListing`）                          |
| 平台规则/政策          | `apps/api/src/modules/assistant/guide.ts`                                                |
| 润色配置/请求          | `packages/shared/src/env.ts`（`loadAiPolishEnv`）、`apps/api/src/modules/ai/provider.ts` |
| 小程序助手客户端       | `apps/miniapp/src/features/assistant/api.ts`                                             |
| 助手组件               | `apps/miniapp/src/components/assistant-{entry,panel,avatar,companion}`                   |
