# 广应科校园通行证与成长信用体系 · 后端工程技术方案（AI Spec）

> **文档定位**：面向 AI coding agent 的后端工程实施规格书（只定义契约、表结构、算法、挂钩点与验收标准，按分期 Issue/PR 逐步落地）。
> **代码基线**：`origin/main = e201eaee`（2026-11-30）
> **关联真源**：
> - 小程序 V3.1 UI 规范：[apps/miniapp/docs/campus-pass-ui-spec.md](../apps/miniapp/docs/campus-pass-ui-spec.md)
> - 一期纯函数映射：[apps/miniapp/src/features/profile/campus-pass.ts](../apps/miniapp/src/features/profile/campus-pass.ts)
> - 后期全链路视觉草案：`output/design-c-plus/DESIGN.md`（本地归档，未入库）
> - 仓库工程纪律：[AGENTS.md](../AGENTS.md)、[packages/db/AGENTS.md](../packages/db/AGENTS.md)

---

## 1. 工程与业务红线（实现期严禁违背）

1. **隐私红线（`#86`）**：严禁采集、落库或通过任何 DTO 暴露学院、校区、学号、宿舍区号。`output/design-c-plus/DESIGN.md` 中的「计算机学院」「东区宿舍」为历史视觉占位，**禁止做对应后端字段**。公开读模型延续 [users/store.ts](../apps/api/src/modules/users/store.ts#L14-L19) 的「不泄漏靠没查」原则，按列显式投影，绝不输出 `totalExp`、违约明细、扣分流水。
2. **租赁资金红线（`#704 M0`）**：严守 [RENTAL_DEPOSIT_NOTICE](../packages/contracts/src/rentals/schema.ts#L24-L32)——平台不代收、不托管、不垫付、不赔付押金。租赁详情页的信用提示条仅展示信用档位/履约率供双方线下协商，不得引入平台免押担保逻辑。
3. **技术栈铁律**：
   - 运行时仅使用 Bun 原生 API + `drizzle-orm/bun-sql` + PostgreSQL；**不引入 Redis / Kafka / 独立微服务**。
   - TypeScript 严格模式（禁 `any` / `@ts-ignore`）；Biome 负责 lint/format。
   - **禁止大型 barrel `index.ts`**，新增契约必须通过 [packages/contracts/package.json](../packages/contracts/package.json) 的 subpath exports 暴露。
4. **迁移与兼容纪律**：
   - 迁移仅通过 `bun run --filter '@fish/db' generate` 追加，不手改历史迁移；不破坏既有 CHECK 约束。
   - 新增读模型字段全部声明 `.optional()` 或 `.default(...)`，严格遵循**先部署 `apps/api`、再发小程序/PC 端**。
5. **TypeID 规范（[public-id.ts](../packages/shared/src/public-id.ts#L4-L40)）**：
   - 数据库主键统一 UUIDv7，HTTP/WS 边界走 3 字符前缀 TypeID；
   - 本方案新增前缀：`expLedger: 'exp'`、`nativeAdSlot: 'nad'`，同步在 [packages/contracts/src/system/public-id.ts](../packages/contracts/src/system/public-id.ts) 导出 `ExpLedgerIdSchema` / `NativeAdSlotIdSchema`。

---

## 2. 已冻结产品口径（全项定案）

| 决策项                     | 冻结口径                                                                                                                                                                                                                                            |
| :------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **EXP 权重**               | 校园认证 `+100`；买卖成交双方各 `+40`；租赁归还双方各 `+30`；交易评价 `+15`；每日签到 `+5`（每连续满 7 天额外 `+15`）。**发布/上架商品不发放 EXP**（防删帖重发刷分）。                                                                              |
| **六阶阈值**               | `LV.1`（未认证恒锁定）；`LV.2`（已认证，总 EXP `0..249`，完成认证即得 `+100` 自动进入）；`LV.3`（`≥ 250`）；`LV.4`（`≥ 600`）；`LV.5`（`≥ 1300`）；`LV.6`（`≥ 2500`）。未认证期间获得的签到 EXP 正常记账，认证通过瞬间按累计 EXP 自动跃升对应阶位。 |
| **履约率与好评率**         | 最小样本门槛 **`≥ 3`**（低于 3 笔返回 `null`，绝不伪造 `100%`）。公开读模型输出 `creditLevel` 与 `fulfillmentRate`；`goodRate` 同样要求收到有效评价 `≥ 3` 条才返回整数百分比，且不暴露单笔私密评价内容。                                            |
| **「LV.5+ 名仕严选」准入** | 同时满足：`tier >= 5` **AND** `creditLevel IN ('HIGH', 'EXCELLENT')` **AND** 当前无生效中的 `user_restrictions`（`BAN` / `PUBLISH_RESTRICT`）。                                                                                                     |
| **装扮馆自由度**           | 高阶用户可自由切换佩戴所有已解锁的低阶默认款及活动/成就限定款；穿戴值置 `null` 表示恢复跟随当前 `tier` 默认款。服务端强校验未解锁装扮，违者 `403 COSMETIC_NOT_UNLOCKED`。                                                                           |
| **后期运营扩展**           | `NativeGlassAdSlot` 原生琉璃广告位与「广应科热门求购池」气泡云纳入本轮后期 **Phase 4**。                                                                                                                                                            |

---

## 3. 数据库 Schema 设计（Drizzle / PostgreSQL）

### 3.1 存量表最小增量：`packages/db/src/schema/transactions.ts`

在现有 `transactions` 表（[transactions.ts](../packages/db/src/schema/transactions.ts#L33-L81)）新增 1 列及 1 条 CHECK：

```ts
/** 取消发起方（买方或卖方）；存量已取消历史行为 NULL，新取消路径必填。 */
cancelledBy: uuid('cancelled_by').references(() => users.id),
```

- 新增 CHECK：`transactions_cancelled_by_requires_cancelled`

  ```sql
  cancelled_by IS NULL OR status = 'CANCELLED'
  ```
- 规则说明：不强求 `status = 'CANCELLED' => cancelled_by IS NOT NULL`，避免破坏存量已取消数据；历史 `cancelled_by IS NULL` 的取消记录**不计入**任何一方的 `fault_cancel_count`。
- 租赁侧取消人可直接取自现有 `rental_order_events(type = 'CANCELLED', actor_id)`（[rental-orders.ts](../packages/db/src/schema/rental-orders.ts#L145-L159)），无需改租赁表。

### 3.2 新建成长与信用域表：`packages/db/src/schema/growth.ts`

#### 表 1：`user_growth_profiles`（1:1 对应 `users`，热路径 O(1) 物化读模型）

| 列名                        | SQL / Drizzle 类型        | 约束与默认值                                           | 说明                                                                        |
| :-------------------------- | :------------------------ | :----------------------------------------------------- | :-------------------------------------------------------------------------- |
| `user_id`                   | `uuid`                    | `PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE`   | 延迟建行；无行时读侧按 `auth_status` 兜底 LV.1/LV.2                         |
| `total_exp`                 | `integer`                 | `NOT NULL DEFAULT 0 CHECK (total_exp >= 0)`            | 累计经验值                                                                  |
| `tier`                      | `smallint`                | `NOT NULL DEFAULT 1 CHECK (tier BETWEEN 1 AND 6)`      | 物化生效阶位；未认证时恒为 `1`                                              |
| `checkin_streak`            | `integer`                 | `NOT NULL DEFAULT 0 CHECK (checkin_streak >= 0)`       | 当前连续签到天数（上海自然日）                                              |
| `last_checkin_date`         | `date` (`mode: 'string'`) | `NULL`                                                 | 最近签到日 `YYYY-MM-DD`（`Asia/Shanghai`）                                  |
| `equipped_card_skin`        | `text`                    | `NULL`                                                 | 当前穿戴卡面 code；`NULL` = 跟随阶位默认                                    |
| `equipped_avatar_frame`     | `text`                    | `NULL`                                                 | 当前穿戴头像框 code；`NULL` = 跟随阶位默认                                  |
| `equipped_title`            | `text`                    | `NULL`                                                 | 当前穿戴称号 code；`NULL` = 跟随阶位默认                                    |
| `completed_trade_count`     | `integer`                 | `NOT NULL DEFAULT 0 CHECK (>= 0)`                      | 已完成买卖 + 租赁笔数                                                       |
| `fault_cancel_count`        | `integer`                 | `NOT NULL DEFAULT 0 CHECK (>= 0)`                      | 本人主动取消买卖 + 接单后主动取消租赁次数                                   |
| `upheld_dispute_count`      | `integer`                 | `NOT NULL DEFAULT 0 CHECK (>= 0)`                      | 被诉方且裁定 `UPHELD` 的买卖 + 租赁争议数                                   |
| `positive_review_count`     | `integer`                 | `NOT NULL DEFAULT 0 CHECK (>= 0)`                      | 收到的有效好评数（`POSITIVE` 且未删/未隐藏）                                |
| `total_review_count`        | `integer`                 | `NOT NULL DEFAULT 0 CHECK (>= 0)`                      | 收到的有效评价总数（`positive_review_count <= total_review_count`）         |
| `fulfillment_rate_bp`       | `integer`                 | `NULL CHECK (fulfillment_rate_bp BETWEEN 0 AND 10000)` | 履约率万分比；样本 `< 3` 时为 `NULL`                                        |
| `credit_level`              | `text`                    | `NOT NULL DEFAULT 'NEW'`                               | 值域 TS 收窄 + CHECK：`NEW / NORMAL / GOOD / HIGH / EXCELLENT / RESTRICTED` |
| `created_at` / `updated_at` | `timestamptz`             | `NOT NULL`                                             | 复用 `timestamps()`                                                         |

- 额外 CHECK：
  - `user_growth_profiles_reviews_consistent`: `positive_review_count <= total_review_count`
  - `user_growth_profiles_checkin_consistent`: `(checkin_streak = 0) = (last_checkin_date IS NULL)`

#### 表 2：`user_exp_ledger`（不可变 EXP 流水账本，唯一事实源）

| 列名                   | SQL / Drizzle 类型 | 约束与默认值                                      | 说明                                                                                                                                   |
| :--------------------- | :----------------- | :------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                   | `uuid`             | `PRIMARY KEY`（`...primaryKey()`）                | 公开 ID 前缀 `exp_`                                                                                                                    |
| `user_id`              | `uuid`             | `NOT NULL REFERENCES users(id) ON DELETE CASCADE` | 所属用户                                                                                                                               |
| `source_type`          | `text`             | `NOT NULL`                                        | `CAMPUS_VERIFY / TX_COMPLETED / RENTAL_COMPLETED / TX_REVIEW_CREATED / DAILY_CHECKIN / CHECKIN_STREAK_BONUS / ADMIN_ADJUST / BACKFILL` |
| `delta_exp`            | `integer`          | `NOT NULL CHECK (delta_exp <> 0)`                 | 本次经验变动                                                                                                                           |
| `balance_after`        | `integer`          | `NOT NULL CHECK (balance_after >= 0)`             | 变动后余额                                                                                                                             |
| `idempotency_key`      | `text`             | `NOT NULL`                                        | **全局唯一幂等键**（防重放、防并发双发、防删评刷分）                                                                                   |
| `counterparty_user_id` | `uuid`             | `NULL REFERENCES users(id)`                       | 仅成交/租赁完结写入，供同对手方月度防对敲计数                                                                                          |
| `ref_type`             | `text`             | `NULL`                                            | `transaction / rental_order / review / checkin / admin`                                                                                |
| `ref_id`               | `uuid`             | `NULL`                                            | 业务关联 ID                                                                                                                            |
| `created_at`           | `timestamptz`      | `NOT NULL DEFAULT now()`                          | 不可变账本，无 `updated_at`                                                                                                            |

- 索引：
  - `uniqueIndex('user_exp_ledger_idempotency_uq').on(table.idempotencyKey)`
  - `index('user_exp_ledger_user_created_idx').on(table.userId, table.createdAt.desc(), table.id.desc())`（账本游标分页）
  - `index('user_exp_ledger_pair_month_idx').on(table.userId, table.counterpartyUserId, table.sourceType, table.createdAt)`（仅 `WHERE counterparty_user_id IS NOT NULL`，防对敲频控查询）

#### 表 3：`user_cosmetic_unlocks`（额外装扮解锁台账）

| 列名            | SQL / Drizzle 类型 | 约束与默认值                                      | 说明                                                      |
| :-------------- | :----------------- | :------------------------------------------------ | :-------------------------------------------------------- |
| `id`            | `uuid`             | `PRIMARY KEY`                                     | —                                                         |
| `user_id`       | `uuid`             | `NOT NULL REFERENCES users(id) ON DELETE CASCADE` | —                                                         |
| `cosmetic_code` | `text`             | `NOT NULL`                                        | 对应静态目录中 `unlockMode = 'GRANT'` 的限定装扮码        |
| `unlock_source` | `text`             | `NOT NULL`                                        | 如 `EVENT_GRADUATION_2026`、`FIRST_RENTAL`、`ADMIN_GRANT` |
| `unlocked_at`   | `timestamptz`      | `NOT NULL DEFAULT now()`                          | —                                                         |

- 唯一索引：`uniqueIndex('user_cosmetic_unlocks_user_code_uq').on(table.userId, table.cosmeticCode)`

### 3.3 Phase 4 扩展表：`packages/db/src/schema/ads.ts`

#### 表 4：`native_ad_slots`（模板锁定原生琉璃广告位）

- 列：`id`（公开 ID `nad_`）、`placement`（CHECK `IN ('feed_card','hero_slide','intent_strip','pc_sidebar')`）、`image_object_key`（`text NOT NULL`，须经现有图片审核固化前缀）、`title`（`text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 14)`）、`subtitle`（`text NOT NULL CHECK (char_length(subtitle) BETWEEN 1 AND 18)`）、`benefit_text`（`text NOT NULL CHECK (char_length(benefit_text) BETWEEN 1 AND 12)`）、`sponsor_label`（CHECK `IN ('校内合作 · 推广','品牌合作','合作商家','推广')`）、`target_url`（`text NOT NULL`）、`dismissible`（`boolean NOT NULL DEFAULT true`）、`status`（CHECK `IN ('DRAFT','ACTIVE','PAUSED','ARCHIVED')`）、`priority`（`integer NOT NULL DEFAULT 0`）、`starts_at`（`timestamptz`）、`ends_at`（`timestamptz`）、`created_by`（`uuid NOT NULL REFERENCES users(id)`）、`timestamps()`。
- CHECK：`ends_at IS NULL OR starts_at IS NULL OR ends_at > starts_at`。
- 索引：`index('native_ad_slots_active_placement_idx').on(table.placement, table.priority.desc()).where(sql\`status = 'ACTIVE'\`)`。

#### 表 5：`user_ad_dismissals`（登录用户广告关闭记录）

- 列：`user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE`、`ad_id uuid NOT NULL REFERENCES native_ad_slots(id) ON DELETE CASCADE`、`dismissed_at timestamptz NOT NULL DEFAULT now()`。
- 复合主键：`(user_id, ad_id)`。

### 3.4 通知扩展：`packages/db/src/schema/notifications.ts`

在现有 [notifications.ts](../packages/db/src/schema/notifications.ts#L9-L39) 扩展（`type` 是 `text`，无需迁移）：
- `NotificationType` 追加 `'GROWTH'`；
- `NotificationPayload` 追加：`growthEvent?: 'TIER_UP'`、`fromTier?: number`、`toTier?: number`。

---

## 4. 核心算法、写事务挂钩点与防刷规格

### 4.1 统一原子记账原语 `grantExp(tx, input)`

所有 EXP 发放**必须在业务主事务 `tx` 内调用**，避免「业务成功但经验漏发」或「并发双发」：

1. **前置频控（仅交易/租赁成交）**：若传入 `counterpartyUserId`，查询 `user_exp_ledger` 中同一 `(user_id, counterparty_user_id, source_type)` 在当前 `Asia/Shanghai` 自然月内的记录数；若 `>= 2`，静默跳过发放（返回 `{ awardedExp: 0, skippedReason: 'PAIR_MONTHLY_CAP' }`），**不阻断交易/租赁主流程**。
2. **锁定用户行并确保 `user_growth_profiles` 存在**：
   - 先 `INSERT INTO user_growth_profiles (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`；
   - 再 `SELECT total_exp, tier FROM user_growth_profiles WHERE user_id = $1 FOR UPDATE`（统一锁序：先业务表 → 再 `users` → 再 `user_growth_profiles`，避免双向死锁；双人同时发奖时按 `userId` 字典序升序加锁）。
3. **幂等写账本**：
   - 读取 `users.auth_status`（同事务内最新值）；
   - 计算 `nextExp = Math.max(0, currentExp + deltaExp)`；
   - 执行 `INSERT INTO user_exp_ledger (...) ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`；
   - 若未返回行，说明已发放过，直接返回 `{ awardedExp: 0, duplicate: true }`。
4. **更新物化阶位并写升阶通知**：
   - 调用纯函数 `computeTier(authStatus, nextExp)` 得出 `nextTier`；
   - `UPDATE user_growth_profiles SET total_exp = nextExp, tier = nextTier, updated_at = now() WHERE user_id = $1`；
   - 若 `nextTier > prevTier`，同事务调用现有 `writeNotification` 写入一条 `type = 'GROWTH'`、`payload = { growthEvent: 'TIER_UP', fromTier: prevTier, toTier: nextTier }`。

### 4.2 全仓 7 处精确业务写挂钩点

| 序号 | 挂钩文件                                                                                                                      | 触发时机                                                                                              | 动作与幂等键                                                                                                                                                                                                                           |
| :--: | :---------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|  1   | [verification-store.ts](../apps/api/src/modules/auth/verification-store.ts)                                                   | 邮箱验证码校验事务返回 `'BOUND'`（`auth_status → 'VERIFIED'`）                                        | 同事务 `grantExp`: `CAMPUS_VERIFY` (`+100`)，`key = verify:{userId}`；重算 `tier`（释放认证前累计签到 EXP）与 `credit_level`                                                                                                           |
|  2   | [transactions/store.ts](../apps/api/src/modules/transactions/store.ts)                                                        | 双方确认或面交核销将交易推进到 `COMPLETED`（**仅状态真实从未完成转为完成时**，幂等重放不触发）        | 按 `userId` 升序对买卖双方分别：① `grantExp`: `TX_COMPLETED` (`+40`)，`key = tx_complete:{txId}:{userId}`（受同对手方月限 2 笔约束）；② 递增 `completed_trade_count` 并重算信用                                                        |
|  3   | [transactions/store.ts](../apps/api/src/modules/transactions/store.ts)                                                        | `cancel` 将交易从 `PENDING_MEETUP → CANCELLED`（幂等重复 cancel 不触发）                              | 写入 `transactions.cancelled_by = actorId`；对 `actorId` 递增 `fault_cancel_count` 并重算信用                                                                                                                                          |
|  4   | [rentals/handover.ts](../apps/api/src/modules/rentals/handover.ts)                                                            | 归还确认将租赁单推进到 `COMPLETED`                                                                    | 按 `userId` 升序对出租/承租双方：① `grantExp`: `RENTAL_COMPLETED` (`+30`)，`key = rental_complete:{orderId}:{userId}`（同对手方月限 2 单）；② 递增 `completed_trade_count` 并重算信用                                                  |
|  5   | [rentals/order-store.ts](../apps/api/src/modules/rentals/order-store.ts)                                                      | **仅** `ACCEPTED → CANCELLED`（已接单爽约取消；`REQUESTED` 态的 `WITHDRAWN / REJECTED` **不算违约**） | 对取消方 `actorId` 递增 `fault_cancel_count` 并重算信用                                                                                                                                                                                |
|  6   | [transaction-reviews/store.ts](../apps/api/src/modules/transaction-reviews/store.ts)                                          | 创建评价成功 / 本人物理删除评价                                                                       | ① 创建：`grantExp`: `TX_REVIEW_CREATED` (`+15`)，**`key = tx_review:{txId}:{authorId}`**（锁定交易+作者，删评重评永不再给）；同时刷新被评方 `positive_review_count / total_review_count`；② 删除：**不扣回 EXP**，但重算被评方好评统计 |
|  7   | `apps/api/src/modules/disputes/`、`rentals/`（争议结案）与 [governance/store.ts](../apps/api/src/modules/governance/store.ts) | 争议结案 `resolution = 'UPHELD'`；施加/解除 `user_restrictions`                                       | ① `UPHELD` 结案：对 `respondentId` 递增 `upheld_dispute_count` 并重算信用；② 施加/解除限制：刷新目标用户 `credit_level`（确保封禁瞬间失去 `LV.5+ 名仕严选`）                                                                           |

> **每日签到**（`apps/api/src/modules/growth/service.ts`）：
> - 以 `Asia/Shanghai` 自然日字符串 `today = YYYY-MM-DD` 计算（复用与 `rental_order_reminders` 相同的上海日历日口径）；
> - `last_checkin_date === today` → 幂等返回 `{ alreadyCheckedIn: true, awardedExp: 0 }`；
> - `last_checkin_date === yesterday` → `nextStreak = checkin_streak + 1`，否则 `nextStreak = 1`；
> - 写入 `DAILY_CHECKIN` (`+5`, `key = checkin:{userId}:{today}`)；若 `nextStreak > 0 && nextStreak % 7 === 0`，同事务追加 `CHECKIN_STREAK_BONUS` (`+15`, `key = checkin_streak:{userId}:{today}`)。

### 4.3 履约率与信用等级纯函数规格（`apps/api/src/modules/growth/credit.ts`）

```ts
export type CreditLevel = 'RESTRICTED' | 'NEW' | 'NORMAL' | 'GOOD' | 'HIGH' | 'EXCELLENT'

// 1. 履约率万分比（0..10000）
const denominator = completedTradeCount + faultCancelCount + upheldDisputeCount
const fulfillmentRateBp =
  denominator < 3 ? null : Math.round((completedTradeCount * 10000) / denominator)
const fulfillmentRatePercent =
  fulfillmentRateBp === null ? null : Math.round(fulfillmentRateBp / 100) // 对外展示 0..100

// 2. 好评率百分比（0..100）
const goodRatePercent =
  totalReviewCount < 3 ? null : Math.round((positiveReviewCount * 100) / totalReviewCount)

// 3. 信用档位判定（按优先级从高到低，状态空间完备无空洞）
function deriveCreditLevel(input: {
  hasActiveRestriction: boolean
  authStatus: 'UNVERIFIED' | 'VERIFIED'
  denominator: number
  fulfillmentRateBp: number | null
  upheldDisputeCount: number
}): CreditLevel {
  if (input.hasActiveRestriction) return 'RESTRICTED'
  if (input.denominator < 3 || input.fulfillmentRateBp === null) return 'NEW'
  if (
    input.denominator >= 10 &&
    input.fulfillmentRateBp >= 9800 &&
    input.upheldDisputeCount === 0
  ) {
    return 'EXCELLENT'
  }
  if (input.denominator >= 5 && input.fulfillmentRateBp >= 9500) {
    return 'HIGH'
  }
  if (input.authStatus === 'VERIFIED' && input.fulfillmentRateBp >= 8500) {
    return 'GOOD'
  }
  return 'NORMAL'
}

// 4. LV.5+ 名仕严选资格
const featuredSeller = tier >= 5 && (creditLevel === 'HIGH' || creditLevel === 'EXCELLENT')
```

### 4.4 装扮静态目录（`packages/contracts/src/growth/cosmetics.ts`）

- 6 阶默认装扮由静态常量声明，不入库：
  - 卡面皮肤：`skin_lv1`（晴空初遇白瓷卡）… `skin_lv6`（全息棱镜白金卡），每项声明 `slot: 'cardSkin'`, `unlockMode: 'TIER'`, `requiredTier: 1..6`；
  - 头像框：`frame_lv1` … `frame_lv6`，`slot: 'avatarFrame'`, `unlockMode: 'TIER'`, `requiredTier: 1..6`；
  - 称号：`title_lv1`（小鱼苗）… `title_lv6`（星海龙鱼），`slot: 'title'`, `unlockMode: 'TIER'`, `requiredTier: 1..6`；
- 活动/成就限定装扮同样注册在该静态目录，标记 `unlockMode: 'GRANT'`，解锁态查 `user_cosmetic_unlocks`。三期目录包含晴空纪念卡、纪念头像框和纪念称号，按授权台账解锁。
- **穿戴校验规则**：
  - `code === null` → 合法（恢复跟随当前 `tier` 默认）；
  - `code` 不在目录或 `item.slot` 不匹配 → `422 INVALID_COSMETIC_CODE`；
  - `unlockMode === 'TIER'` 时需 `user.tier >= item.requiredTier`，否则 `403 COSMETIC_NOT_UNLOCKED`；
  - `unlockMode === 'GRANT'` 时需存在 `user_cosmetic_unlocks(userId, code)`，否则 `403 COSMETIC_NOT_UNLOCKED`。

---

## 5. 契约包与 HTTP API 完整规格

### 5.1 `packages/contracts/package.json` 新增 Subpath Exports

- Phase 2/3：
  - `./growth/routes`
  - `./growth/schema`
  - `./growth/cosmetics`
- Phase 4：
  - `./ads/routes`
  - `./ads/schema`

### 5.2 新增 `growth` 域端点（均需 `requireAuth`，冷静期账号写操作被 `requireAuth` 拦截）

| Method & Path                 | 用途                       | 关键请求 / 响应与错误码                                                                                                                                                                                                                                                                                                                                                                      |
| :---------------------------- | :------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /me/growth`              | 成长中心与校园通行证完整态 | 返回 `GrowthOverviewSchema`：`tier`、`totalExp`、`currentTierMinExp`、`nextTierMinExp`、`progressPercent`、`lockedByVerification`、`credit: { level, fulfillmentRate, goodRate, completedCount, sampleSufficient }`、`checkin: { checkedInToday, streakDays, todayRewardExp }`、`appearance: { equippedCardSkin, equippedAvatarFrame, equippedTitle, unlockedExtraCodes }`、`featuredSeller` |
| `POST /me/growth/checkin`     | 每日签到                   | 请求体 `{}`（`strictObject`）；返回 `{ alreadyCheckedIn, awardedExp, streakBonusExp, streakDays, totalExp, tier, leveledUp }`，三期追加可选 `progress`（本次回执对应的等级区间、进度与认证锁定态）；当天重复调用幂等返回 `200`                                                                                                                                                               |
| `GET /me/growth/ledger`       | EXP 账本明细               | Query：`limit`（1..50，默认 20）、`cursor`（不透明 `(created_at, id)`）；返回 `{ items: ExpLedgerItem[], nextCursor: string \| null }`                                                                                                                                                                                                                                                       |
| `GET /me/growth/cosmetics`    | 装扮馆目录与解锁态         | 返回 `{ tier, equipped, items: Array<CosmeticCatalogItem & { unlocked: boolean, unlockedAt: string \| null }> }`                                                                                                                                                                                                                                                                             |
| `PATCH /me/growth/appearance` | 切换穿戴装扮               | Body（`strictObject`，至少提供一项）：`{ cardSkin?: string \| null, avatarFrame?: string \| null, title?: string \| null }`；返回更新后的 `appearance`；错误码：`403 COSMETIC_NOT_UNLOCKED`、`422 INVALID_COSMETIC_CODE`                                                                                                                                                                     |

### 5.3 现有端点向后兼容增量（零破坏老客户端）

1. **共享轻量投影 `PublicPassSummarySchema`**（定义在 `@fish/contracts/growth/schema`）：
   - 完整公开投影（用于 `PublicUserProfile`）：`{ tier, avatarFrame, cardSkin, title, creditLevel, fulfillmentRate, goodRate, featuredSeller }`；
   - 列表卡片极简投影 `CompactPassSummarySchema`（用于 `ListingCard.seller`、`RentalCard.owner`、关注/想要名单）：`{ tier, avatarFrame, featuredSeller }`（**仅 3 个标量**，走 `LEFT JOIN user_growth_profiles` 点查）。
2. **各现有端点扩展点**：
   - `GET /profile`（[profile/schema.ts](../packages/contracts/src/profile/schema.ts#L120-L142)）：
     - 新增可选 `growth: GrowthOverviewSchema.optional()`（避免「我的」页首屏多一次 RTT；前端 [campus-pass.ts](../apps/miniapp/src/features/profile/campus-pass.ts) 优先读 `profile.growth`，缺省时降级旧推演）；
     - Phase 4 新增可选 `rentalSummary: { activeOrderCount: number, upcomingHandoverCount: number }.optional()`（支撑二期 Bento「我的租赁档期」）。
   - `GET /users/:userId/public`（[users/schema.ts](../packages/contracts/src/users/schema.ts#L94-L142)）：新增 `pass: PublicPassSummarySchema.optional()`。
   - `ListingCardSchema.seller`（[listings/schema.ts](../packages/contracts/src/listings/schema.ts#L197-L201)）& `RentalCardSchema.owner`（[rentals/schema.ts](../packages/contracts/src/rentals/schema.ts#L147-L152)）：新增 `pass: CompactPassSummarySchema.optional()`。
   - `POST /transactions/:id/review`（[transaction-reviews/schema.ts](../packages/contracts/src/transaction-reviews/schema.ts#L177)）：响应追加可选 `expAwarded: z.number().int().nonnegative().optional()`；`GET /transactions/:id/reviews` 追加可选 `canEarnReviewExp: z.boolean().optional()`（查询是否存在 `idempotency_key = tx_review:{txId}:{viewerId}`）。

### 5.4 Phase 4 扩展端点规格

#### A. 原生琉璃广告位（`ads` 域）

- `GET /ads/slots?placements=feed_card,hero_slide`（匿名可读；登录态自动过滤 `user_ad_dismissals`）：
  - 只返回 `status = 'ACTIVE'` 且当前时刻在 `[starts_at, ends_at]` 内的槽位，按 `priority DESC, updated_at DESC` 排序；
  - `hero_slide` 客户端契约明确第 1 帧永远保留本校内容，服务端返回按 placement 分组的槽位列表，附 `imageUrl`（服务端拼接公开 URL，不出 `objectKey`）。
- `POST /ads/:id/dismiss`（`requireAuth`，幂等 `INSERT ... ON CONFLICT DO NOTHING`）：记录用户隐藏该广告，仅对 `dismissible = true` 生效。
- 管理端 `/admin/ads`（挂现有 `requireAdmin`）：`GET /admin/ads`、`POST /admin/ads`、`PATCH /admin/ads/:id`、`POST /admin/ads/:id/status`（状态切换 + 写审计日志）。

#### B. 广应科热门求购池（`wishes` 域扩展）

- `GET /wishes/trending?limit=12`（匿名可读，缓存 10 分钟或由 `apps/worker` 每 15 分钟刷新物化结果）：
  - 聚合近 14 天 `wishes.status = 'ACTIVE'` 的归一化关键词；
  - **隐私与合规硬门槛**：仅返回去重许愿用户数 **`≥ 3`** 且通过敏感词过滤的词条，输出 `{ items: Array<{ keyword: string, wisherCount: number, category: ListingCategory }>, updatedAt: string }`。

---

## 6. 存量回填与一致性运维

1. **幂等回填脚本：`packages/db/src/backfill-growth.ts`**（参照既有 [backfill-ids.ts](../packages/db/src/backfill-ids.ts) 风格，可重复执行）：
   - 扫描全部 `account_status <> 'DELETED'` 用户：
     - `auth_status = 'VERIFIED'` → 补插 `verify:{userId}`（`+100`）；
     - 历史 `transactions(status = 'COMPLETED')` → 为买卖双方补插 `tx_complete:{txId}:{userId}`（`+40`，回填直接按历史真实成交补齐，不回溯对敲）；
     - 历史 `rental_orders(status = 'COMPLETED')` → 为双方补插 `rental_complete:{orderId}:{userId}`（`+30`）；
     - 历史 `transaction_reviews` → 补插 `tx_review:{txId}:{authorId}`（`+15`）；
     - 汇总写入 `user_growth_profiles` 的 `total_exp / tier / completed_trade_count / upheld_dispute_count / positive_review_count / total_review_count / fulfillment_rate_bp / credit_level`（`fault_cancel_count` 仅计历史 `rental_order_events` 接单后取消与上线后的 `transactions.cancelled_by`）。
   - 确保存量老用户切换真后端时**只升不降**，与一期 `deriveCampusPass` 无缝衔接。
2. **单用户校准能力**：`recomputeGrowthProfile(db, userId)` 纯重算函数，供运维排查或集成测试断言「账本求和 === 物化总分、源表统计 === 信用计数」。

二期上线时，沿用[停写发布流程](deployment.md)，先停止旧 API 的相关业务写入，等已开始的事务结束，再用数据库的 `clock_timestamp()` 记录切换时刻。应用迁移后执行 `bun run db:backfill-growth <成长写入切换时间>`，完成后用新版 API 恢复写入。时间采用带时区的 ISO 格式，保留微秒。可用 `SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')` 取值。重跑沿用同一切换时刻，避免补发上线后被月限跳过的 EXP。历史买卖和租赁以 `BACKFILL` 入账，月限从新版 API 发放的 EXP 开始计数。

一期 UI 按买卖成交数展示等级。历史账本低于该等级的 EXP 门槛时，回填会补足差额。小程序切换到 `profile.growth` 时可用原切换时刻重跑，并在第二个参数传入一期等级保底的截止时刻。第二个时刻只影响保底等级，历史 EXP 补发范围仍由第一个时刻决定。

---

## 7. 分阶段 Issue / PR 拆分与验证矩阵

### Phase 1（当前分支 `feat/miniapp-campus-pass-ui`）

- 零后端依赖，按 [miniapp-dev-workflow.md](./miniapp-dev-workflow.md) 完成开发者工具逐页验收即可合入。

### Phase 2（Core Growth + Credit + Backfill · 建议独立 Issue/PR）

- **文件范围**：
  - `packages/shared/src/public-id.ts`、`packages/contracts/src/system/public-id.ts`
  - `packages/db/src/schema/transactions.ts`、`packages/db/src/schema/growth.ts`、`packages/db/src/schema/notifications.ts`、`packages/db/src/backfill-growth.ts` + 生成迁移
  - `packages/contracts/src/growth/{routes,schema,cosmetics}.ts`、`packages/contracts/src/profile/schema.ts`、`packages/contracts/package.json`
  - `apps/api/src/modules/growth/{store,service,credit,router}.ts` + 挂钩 `auth/verification-store.ts`、`transactions/store.ts`、`rentals/{handover,order-store}.ts`、`transaction-reviews/store.ts`、`disputes/`、`governance/store.ts`、`profile/{store,service}.ts`、`app.ts`
- **必写测试**：
  - 纯函数单测：六阶阈值边界、未认证锁 LV.1 认证后自动跃升、样本 `< 3` 返回 `null`、6 档 `creditLevel` 全分支、`featuredSeller` 资格判定；
  - 集成与并发测试：并发双签到只加 1 次 EXP、重复 confirm/cancel 幂等不双发不双扣、**删评后重评绝不再领 `+15 EXP`**、同对手方月内第 3 笔成交不发 EXP、封禁瞬间 `credit_level` 切 `RESTRICTED`、回填脚本重跑两次结果完全一致。

### Phase 3（Cosmetics + Public Projections + Review EXP · 建议独立 Issue/PR）

- **文件范围**：
  - 后端：`GET /me/growth/cosmetics`、`PATCH /me/growth/appearance`；扩展 `users/store.ts`、`listings/store.ts`、`rentals/store.ts`、`follows/store.ts`、`conversations/watchers` 与 `transaction-reviews` 响应；
  - 小程序：新增独立分包（成长中心 / EXP 账本 / 装扮馆，严守主包 `< 1984KB` 红线），[campus-pass.ts](../apps/miniapp/src/features/profile/campus-pass.ts) 单文件切至 `profile.growth` 真源；全端组件 `user-avatar` / `product-card` / `review-dialog` / `rental-detail` 按 [campus-pass-ui-spec.md](../apps/miniapp/docs/campus-pass-ui-spec.md#L103-L108) 接线。
- **必写测试**：
  - 穿戴未解锁装扮返回 `403 COSMETIC_NOT_UNLOCKED`；
  - 公开 DTO 隐私边界测试（验证 `/users/:id/public` 与 `ListingCard.seller` 不含 `totalExp / faultCancelCount / campusEmail / phone`）；
  - 老客户端缺字段向后兼容解析测试。

### Phase 4（Bento 租赁摘要 + `NativeGlassAdSlot` + 热门求购池 · 后期独立 Issue/PR）

- **文件范围**：
  - `packages/db/src/schema/ads.ts` + 迁移、`packages/contracts/src/ads/{routes,schema}.ts`、`apps/api/src/modules/ads/*`、`apps/api/src/modules/admin/`、`apps/api/src/modules/wishes/`、`apps/api/src/modules/profile/`、`apps/worker/src/jobs/`（热门求购定时聚合）。
- **必写测试**：
  - 广告文案超长 / 非法 placement / 时间窗失效过滤 / `dismiss` 幂等；
  - 热门求购人数 `< 3` 过滤与敏感词屏蔽测试。

### 通用合并前门禁（每个 PR 必跑）

1. 针对性模块测试 → `bun run typecheck` → `bun run lint` → `bun test --isolate`
2. 派全新子代理执行独立对抗性审查（遵循 [AGENTS.md](../AGENTS.md) 第 7 节）
3. 若涉及 `apps/miniapp` 改动，须按 [miniapp-dev-workflow.md](./miniapp-dev-workflow.md) 在微信开发者工具逐页演示并经 Owner 认可。
