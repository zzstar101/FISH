import type { ListingCard } from '@fish/contracts/listings/schema'
import { type RentalSummary, rentalSummarySchema } from '@fish/contracts/profile/schema'
import type { Db } from '@fish/db/client'
import { listingViewsCount } from '@fish/db/listing-views'
import { listingWantsCount } from '@fish/db/listing-wants'
import { profileModerationRecords } from '@fish/db/schema/profile-moderation'
import { users } from '@fish/db/schema/users'
import { and, eq, sql } from 'drizzle-orm'
import type { UserRow } from '../auth/me'
import { compactPassSelect, parseCompactPass } from '../growth/public-pass'
import type { ListingCardSeller } from '../listings/card'
import {
  insertProfileModerationRecord,
  type ProfileChange,
  type ProfileModerationRecordInput,
  profileChangeFields,
} from './moderation-store'

/** 我发布的商品行（含封面 objectKey；URL 由共享映射 listings/card 拼）。 */
export interface ProfileListingRow {
  id: string
  listingNo: bigint
  title: string
  priceCents: number
  category: ListingCard['category']
  condition: ListingCard['condition']
  status: ListingCard['status']
  /** #705：卡片契约必填。`/profile` 的「我发布的」只查 SALE，字段直接来自行。 */
  listingType: ListingCard['listingType']
  urgent: boolean
  negotiable: boolean
  free: boolean
  createdAt: Date
  coverObjectKey: string | null
  /** 卖家公开投影源列（#191）：本人视角的卖家恒是查看者自己，join users 同源带出。 */
  seller: ListingCardSeller
  /** 想要数（= 已建会话的买家数，见 `@fish/db/listing-wants`）：卡片契约的必填字段。 */
  wants: number
  /** 浏览量（近 30 天去重浏览人数，见 `@fish/db/listing-views`）：与「想要数」并排画，同样必填。 */
  views: number
}

/** 我的愿望行：形状对齐 wishes 模块的 WishRow（复用其导出的 toWishDto，避免映射漂移）。 */
export interface ProfileWishRow {
  id: string
  user_id: string
  keyword: string
  category: string
  budget_min_cents: number
  budget_max_cents: number
  description: string | null
  accept_similar: boolean
  status: string
  match_count: number
  created_at: Date | string
  updated_at: Date | string
}

export interface ProfileTransactionRow {
  id: string
  listingId: string
  buyerId: string
  amountCents: number
  status: string
  createdAt: Date | string
  /** 订单卡内嵌的商品摘要（join listings + 封面子查询）；脏数据行为 null 时由 service 跳过。 */
  listing: {
    title: string
    priceCents: number
    status: string
    coverObjectKey: string | null
  } | null
  /** 交易对方（查看者视角解析）；users 行缺失视为脏数据，由 service 跳过。 */
  counterpart: {
    id: string
    nickname: string
    avatarUrl: string | null
  } | null
}

export interface ProfileStatsRow {
  activeListings: number
  activeWishes: number
  completedTransactions: number
  /** 我关注的人数（#188）：与 /me/following 的 `total` 同表同向。 */
  followingCount: number
}

/** 一条待审资料变更（#694 M5）。公开值仍在 `users`，这里只是「还没生效的新值」。 */
export interface ProfilePendingRow {
  /** 只含本次变化的列，见 `ProfileChange`。 */
  payload: unknown
  submittedAt: Date
}

export interface ProfileStore {
  rentalSummary?(userId: string): Promise<RentalSummary>
  stats(userId: string): Promise<ProfileStatsRow>
  ownListings(userId: string, limit: number): Promise<ProfileListingRow[]>
  ownWishes(userId: string, limit: number): Promise<ProfileWishRow[]>
  ownTransactions(userId: string, limit: number): Promise<ProfileTransactionRow[]>
  /**
   * 当前的待审资料变更（没有则 `null`）。一个用户同时最多一条（部分唯一索引）。
   * 只有本人视角会读它：待审值不进任何公开投射。
   */
  findPendingProfileChange(userId: string): Promise<ProfilePendingRow | null>
  /**
   * #86 B：本域的直接写操作——只改传入的列（昵称 / 头像 URL / 签名），一次 UPDATE 落地。
   *
   * 在一个事务里先 `SELECT ... FOR UPDATE` 锁住 users 行：与管理端放行同一个锁顺序，
   * 保证「用户提交」与「管理员放行」不会交错成两份不同的公开值。
   *
   * `supersedePending`：本次提交的文本已经过审并直接生效，更早的待审记录被取代
   * （否则队列里会留下一条永远不会生效的旧值）。只改头像时传 false：
   * 头像不构成「文本已过审」，不能顺手替用户撤回他的待审昵称。
   *
   * 回整行而不是只回 `Me`：对外映射统一走认证域的 `toMe`（头像脏值降级、
   * 手机号只出派生态都在那里），本域不复制第二份。
   * 行不存在（认证与写入之间账号被删）回 `null`，由 service 决定怎么报。
   * #179：`signature` 传 `null` 即清空（service 已做 trim 与空串归一化）。
   */
  applyProfileChange(
    userId: string,
    change: ProfileChange,
    options: { supersedePending: boolean },
  ): Promise<UserRow | null>
  /**
   * 机审判定 `REVIEW`：把本次改动挂起为待审记录，**不动 `users`**（旧公开值继续对外可见）。
   *
   * 新提交整体替换旧待审：同一个用户同时只保留一份待审资料，避免「两份待审谁先放行谁生效」。
   * 行不存在回 `null`。
   */
  queuePendingProfileChange(
    userId: string,
    change: ProfileChange,
    record: ProfileModerationRecordInput,
  ): Promise<ProfilePendingRow | null>
}

function rowsOf(result: unknown): Record<string, unknown>[] {
  if (Array.isArray(result)) return result as Record<string, unknown>[]
  if (result && typeof result === 'object' && Array.isArray((result as { rows?: unknown }).rows)) {
    return (result as { rows: Record<string, unknown>[] }).rows
  }
  return []
}

export function createSqlProfileStore(db: Db): ProfileStore {
  return {
    async rentalSummary(userId) {
      const [summary] = await db.execute<RentalSummary>(sql`
        SELECT count(*)::int AS "activeOrderCount",
          count(*) FILTER (WHERE
            (status = 'ACCEPTED' AND (first_pickup_confirmed_at IS NOT NULL OR end_date_exclusive > (statement_timestamp() AT TIME ZONE 'Asia/Shanghai')::date))
            OR (status = 'IN_USE' AND returned_at IS NULL)
          )::int AS "upcomingHandoverCount"
        FROM rental_orders
        WHERE (owner_id = ${userId} OR renter_id = ${userId})
          AND (status IN ('ACCEPTED', 'IN_USE') OR (status = 'REQUESTED' AND expires_at > statement_timestamp()))
      `)
      if (!summary) throw new Error('租赁档期统计缺失')
      return rentalSummarySchema.parse(summary)
    },
    async stats(userId) {
      // 统计口径必须与列表口径一致，否则个人中心会出现「统计 N 条、列表 M 条」的自相矛盾。
      // 只跟着 ownWishes 的**可表示性**过滤（category 非空）走：预算为 NULL 的愿望是真实
      // 存在的 shape（seed 的 wishKeyboard 就是），把它一并排除会让演示账号「小北」的愿望
      // 在统计与列表里双双消失，而 #7 的 /wishes 明明看得见它。
      const result = await db.execute(sql`
        SELECT
          (SELECT count(*)::int FROM listings
            WHERE seller_id = ${userId} AND status = 'ACTIVE'
              AND listing_type = 'SALE') AS active_listings,
          (SELECT count(*)::int FROM wishes
            WHERE user_id = ${userId} AND status = 'ACTIVE'
              AND category IS NOT NULL) AS active_wishes,
          (SELECT count(*)::int FROM transactions
            WHERE (buyer_id = ${userId} OR seller_id = ${userId}) AND status = 'COMPLETED')
            AS completed_transactions,
          (SELECT count(*)::int FROM follows
            WHERE follower_id = ${userId}) AS following_count
      `)
      const row = rowsOf(result)[0]
      if (!row) throw new Error('Profile 统计查询未返回行')
      return {
        activeListings: Number(row.active_listings),
        activeWishes: Number(row.active_wishes),
        completedTransactions: Number(row.completed_transactions),
        followingCount: Number(row.following_count),
      }
    },

    async ownListings(userId, limit) {
      // 本人视角：不筛 status（OFFLINE/RESERVED/SOLD 都是自己可见的）。
      // #705：但**筛类型** —— 这是 `/profile` 的「我发布的」买卖卡片段，与上面的
      // `stats.activeListings` 同条件只算 SALE；出租商品由租赁域自己的「我的出租」承接。
      // 封面只认 `sort_order = 0`（#6 契约 §1：下标即 sortOrder，0 才是封面），与 listings
      // feed / matching / 本文件其它查询同一口径（#40/F3）。
      // INNER JOIN users（#191）：卡片要带卖家公开子集（本人视角的卖家就是查看者自己），
      // 与 feed / matching / 他人主页在售同一来源，不另造第二份投影。
      const result = await db.execute(sql`
        SELECT l.id, l.listing_no, l.title, l.price_cents, l.category::text AS category,
               l.condition::text AS condition, l.status::text AS status,
               l.listing_type::text AS listing_type,
               l.urgent, l.negotiable, l.free, l.created_at,
               (SELECT li.object_key FROM listing_images li
                 WHERE li.listing_id = l.id AND li.sort_order = 0 LIMIT 1)
                 AS cover_object_key,
               ${listingWantsCount(sql.raw('l.id'))} AS wants,
               ${listingViewsCount(sql.raw('l.id'))} AS views,
               u.id AS seller_id, u.nickname AS seller_nickname,
               u.avatar_url AS seller_avatar_url, u.auth_status::text AS seller_auth_status,
               ${compactPassSelect('u')} AS seller_pass
        FROM listings l
        INNER JOIN users u ON u.id = l.seller_id
        LEFT JOIN user_growth_profiles ON user_growth_profiles.user_id = u.id
        WHERE l.seller_id = ${userId} AND l.listing_type = 'SALE'
        ORDER BY l.created_at DESC, l.id DESC
        LIMIT ${limit}
      `)
      return rowsOf(result).map((row) => ({
        id: row.id as string,
        listingNo: BigInt(String(row.listing_no)),
        title: row.title as string,
        priceCents: row.price_cents as number,
        category: row.category as ProfileListingRow['category'],
        condition: row.condition as ProfileListingRow['condition'],
        status: row.status as ProfileListingRow['status'],
        listingType: row.listing_type as ProfileListingRow['listingType'],
        urgent: Boolean(row.urgent),
        negotiable: Boolean(row.negotiable),
        free: Boolean(row.free),
        // 裸 SQL 的时间戳按仓库统一口径写成 `Date | string` 再归一：不靠驱动的返回类型假设。
        createdAt: new Date(row.created_at as string | Date),
        coverObjectKey: (row.cover_object_key as string | null) ?? null,
        wants: Number(row.wants),
        views: Number(row.views),
        seller: {
          id: row.seller_id as string,
          nickname: row.seller_nickname as string,
          avatarUrl: (row.seller_avatar_url as string | null) ?? null,
          authStatus: row.seller_auth_status as ProfileListingRow['seller']['authStatus'],
          pass: parseCompactPass(row.seller_pass),
        },
      }))
    },

    async ownWishes(userId, limit) {
      // 与 #7 的「我的愿望」读模型（wishes/store.ts 的 listForUser）同口径：category / budget
      // 在 DB 里可空（#2 为 #8 预留「不限分类 / 不限预算」），而契约的 WishDto 三者皆非空。
      // 预算为 NULL 是**真实存在**的 shape —— seed 的 wishKeyboard 就只给了 budget_max，
      // 因此把 NULL 归一为 0（与 #7 的 `Number(row.budget_min_cents)` 完全一致），
      // 而不是把用户自己的愿望整行藏起来（那会让同一个用户在 /wishes 看得到、在 /profile
      // 看不到）。只有 category 为 NULL 的行无法表示成 WishDto 的枚举才继续过滤，
      // 而创建接口里 category 必填，该 shape 经 API 不可达。
      const result = await db.execute(sql`
        SELECT w.id, w.user_id, w.keyword, w.category::text AS category,
               w.budget_min_cents, w.budget_max_cents, w.description,
               w.accept_similar, w.status::text AS status, w.created_at, w.updated_at,
               (SELECT count(*)::int FROM matches m WHERE m.wish_id = w.id) AS match_count
        FROM wishes w
        WHERE w.user_id = ${userId}
          AND w.category IS NOT NULL
        ORDER BY w.created_at DESC, w.id DESC
        LIMIT ${limit}
      `)
      return rowsOf(result).map((row) => ({
        id: row.id as string,
        user_id: row.user_id as string,
        keyword: row.keyword as string,
        category: row.category as string,
        // Number(null) === 0：与 #7 读模型的归一方式逐字一致，两接口给出同一个数。
        budget_min_cents: Number(row.budget_min_cents),
        budget_max_cents: Number(row.budget_max_cents),
        description: (row.description as string | null) ?? null,
        accept_similar: Boolean(row.accept_similar),
        status: row.status as string,
        match_count: Number(row.match_count),
        created_at: row.created_at as Date | string,
        updated_at: row.updated_at as Date | string,
      }))
    },

    async ownTransactions(userId, limit) {
      // 买入 + 卖出合并；role 与 counterpart 都由查看者（profile owner）视角判定
      // （buyer_id = me 即买入，对方是 seller，反之亦然——会话/交易的严格双人不变量）。
      // 内嵌摘要直接 join 已冻结的 listings/users 表（本域只读，不调用其他 Domain API）。
      // 封面口径与 ownListings / #6 契约 §1 一致：只有 `sort_order = 0` 才是封面；
      // 取不到 0 号图就返回 null，不能用序号更大的图片顶替。
      const result = await db.execute(sql`
        SELECT t.id, t.listing_id, t.buyer_id, t.amount_cents, t.status::text AS status,
               t.created_at,
               l.title AS listing_title, l.price_cents AS listing_price_cents,
               l.status::text AS listing_status,
               (SELECT li.object_key FROM listing_images li
                 WHERE li.listing_id = t.listing_id AND li.sort_order = 0 LIMIT 1)
                 AS listing_cover_key,
               u.id AS counterpart_id, u.nickname AS counterpart_nickname,
               u.avatar_url AS counterpart_avatar_url
        FROM transactions t
        JOIN listings l ON l.id = t.listing_id
        LEFT JOIN users u ON u.id = (CASE WHEN t.buyer_id = ${userId} THEN t.seller_id ELSE t.buyer_id END)
        WHERE t.buyer_id = ${userId} OR t.seller_id = ${userId}
        ORDER BY t.created_at DESC, t.id DESC
        LIMIT ${limit}
      `)
      return rowsOf(result).map((row) => ({
        id: row.id as string,
        listingId: row.listing_id as string,
        buyerId: row.buyer_id as string,
        amountCents: row.amount_cents as number,
        status: row.status as string,
        createdAt: row.created_at as Date | string,
        listing:
          row.listing_title != null
            ? {
                title: row.listing_title as string,
                priceCents: row.listing_price_cents as number,
                status: row.listing_status as string,
                coverObjectKey: (row.listing_cover_key as string | null) ?? null,
              }
            : null,
        counterpart:
          row.counterpart_id != null
            ? {
                id: row.counterpart_id as string,
                nickname: row.counterpart_nickname as string,
                avatarUrl: (row.counterpart_avatar_url as string | null) ?? null,
              }
            : null,
      }))
    },

    async findPendingProfileChange(userId) {
      const rows = await db
        .select({
          payload: profileModerationRecords.payload,
          submittedAt: profileModerationRecords.createdAt,
        })
        .from(profileModerationRecords)
        .where(
          and(
            eq(profileModerationRecords.userId, userId),
            eq(profileModerationRecords.status, 'PENDING'),
          ),
        )
        .limit(1)
      return rows[0] ?? null
    },

    async applyProfileChange(userId, change, { supersedePending }) {
      return db.transaction(async (tx) => {
        const locked = await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.id, userId))
          .for('update')
        if (locked.length === 0) return null

        if (profileChangeFields(change).length > 0) {
          // 一次 UPDATE 写全部列：昵称与签名要么一起生效、要么都不生效。
          await tx.update(users).set(change).where(eq(users.id, userId))
        }
        if (supersedePending) {
          await tx
            .delete(profileModerationRecords)
            .where(
              and(
                eq(profileModerationRecords.userId, userId),
                eq(profileModerationRecords.status, 'PENDING'),
              ),
            )
        }

        const rows = await tx.select().from(users).where(eq(users.id, userId)).limit(1)
        return rows[0] ?? null
      })
    },

    async queuePendingProfileChange(userId, change, record) {
      return db.transaction(async (tx) => {
        const locked = await tx
          .select({
            id: users.id,
            nickname: users.nickname,
            signature: users.signature,
            avatarUrl: users.avatarUrl,
          })
          .from(users)
          .where(eq(users.id, userId))
          .for('update')
        if (locked.length === 0) return null
        const current = locked[0]
        if (!current) return null

        await tx
          .delete(profileModerationRecords)
          .where(
            and(
              eq(profileModerationRecords.userId, userId),
              eq(profileModerationRecords.status, 'PENDING'),
            ),
          )
        const inserted = await insertProfileModerationRecord(tx, userId, change, record, {
          nickname: current.nickname,
          signature: current.signature,
          avatarUrl: current.avatarUrl,
        })
        return { payload: change, submittedAt: inserted.createdAt }
      })
    },
  }
}
