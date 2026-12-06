import {
  type WishCreateInput,
  type WishDto,
  type WishListQuery,
  type WishPoolResponse,
  type WishStatus,
  type WishUpdateInput,
  wishCreateInputSchema,
  wishPoolResponseSchema,
  wishStatusSchema,
  wishUpdateInputSchema,
} from '@fish/contracts/wishes/schema'
import { newId } from '@fish/db/ids'
import { encodePublicId, PUBLIC_ID_PREFIX } from '@fish/shared/public-id'
import { type ContentModerationError, moderationErrorResponse } from '../moderation/providers/types'
import type { WishMatchQueue } from './match-queue'
import type { WishModerationPolicy, WishTextModerationResult } from './moderation-policy'
import type {
  EditableWishFields,
  ModerationRecordDraft,
  PoolRow,
  WishRow,
  WishStore,
} from './store'

export class WishServiceError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 422 | 503,
    message: string,
    readonly code = 'WISH_INVALID',
  ) {
    super(message)
    this.name = 'WishServiceError'
  }
}

function isModerationError(error: unknown): error is ContentModerationError {
  return (
    typeof error === 'object' &&
    error !== null &&
    'reason' in error &&
    typeof (error as { reason?: unknown }).reason === 'string' &&
    (error as { name?: string }).name === 'ContentModerationError'
  )
}

function moderationDraft(
  result: WishTextModerationResult,
  decision: 'REVIEW',
): ModerationRecordDraft {
  return {
    machineDecision: result.decision,
    decision,
    provider: result.provider,
    providerRequestId: result.providerRequestId,
    policyVersion: result.policyVersion,
    suggestion: result.suggestion,
    label: result.label,
    subLabel: result.subLabel,
    score: result.score,
    matchedRules: result.matchedRules,
    matchedTermsMasked: result.matchedTermsMasked,
  }
}

const ACTIVE_WISH_LIMIT = 10
const DUPLICATE_WINDOW_MS = 5_000
const POOL_MIN_COUNT = 3
const POOL_LIMIT = 50
const POOL_CACHE_TTL_MS = 60_000

function rowStatus(row: WishRow): WishStatus {
  const parsed = wishStatusSchema.safeParse(row.status)
  if (!parsed.success) throw new Error(`数据库中的愿望状态无效: ${row.status}`)
  return parsed.data
}

function toEditableFields(input: WishUpdateInput): EditableWishFields {
  return {
    keyword: input.keyword,
    category: input.category,
    budgetMinCents: input.budgetMinCents,
    budgetMaxCents: input.budgetMaxCents,
    description: input.description,
    acceptSimilar: input.acceptSimilar,
  }
}

function toPoolResponse(rows: PoolRow[]): WishPoolResponse {
  return wishPoolResponseSchema.parse({
    items: rows.map((row) => ({
      keyword: row.keyword,
      category: row.category,
      wantCount: Number(row.want_count),
      medianBudgetCents: Math.round(Number(row.median_budget_cents)),
    })),
  })
}

export interface WishService {
  createWish(userId: string, input: WishCreateInput): Promise<WishDto>
  listWishes(userId: string, query: WishListQuery): Promise<{ items: WishDto[]; total: number }>
  getWish(userId: string, id: string): Promise<WishDto>
  updateWish(userId: string, id: string, input: WishUpdateInput): Promise<WishDto>
  closeWish(userId: string, id: string): Promise<WishDto>
  fulfillWish(userId: string, id: string): Promise<WishDto>
  getPool(): Promise<WishPoolResponse>
  /** 管理端审核放行后由同一进程的 moderation service 调用，立即丢弃 60s 池缓存。 */
  invalidatePoolCache(): void
}

export function createWishService({
  store,
  matchQueue,
  moderation,
  onPoolChanged,
}: {
  store: WishStore
  matchQueue: WishMatchQueue
  onPoolChanged?: () => void
  moderation?: WishModerationPolicy
}): WishService {
  let poolCache: { expiresAt: number; response: WishPoolResponse } | null = null

  const invalidatePoolCache = () => {
    poolCache = null
    onPoolChanged?.()
  }

  const requireOwnedActiveWish = async (userId: string, id: string) => {
    const wish = await store.findById(id)
    if (!wish) throw new WishServiceError(404, '愿望不存在')
    if (wish.user_id !== userId) throw new WishServiceError(403, '无权操作该愿望')
    if (rowStatus(wish) !== 'ACTIVE') throw new WishServiceError(409, '只有 ACTIVE 愿望可以编辑')
    return wish
  }

  /**
   * 状态流转后补投一次向量刷新（#322 M4 复审修复）。
   *
   * `updateStatusIfActive` 取 `clock_timestamp()`，即状态流转同样推进实体版本；而语义召回的
   * 新鲜度谓词要求向量行的 `source_updated_at` 与实体版本**毫秒级相等**
   * （`packages/db/src/embedding-store.ts` 的 `freshWishesEmbedding()`）。内容没变时
   * `EMBED_WISH` 走 handler 的 `unchanged` 分支，只把向量行的版本标记推进到实体当前版本，
   * **不重复调用 provider**。漏掉这一步，向量行会永久停在旧版本、掉出 `similarWishesByIds`
   * 的候选（该查询无状态谓词，`engine.ts` 商品方向的既有行补算走它），重算也只剩结构分。
   * 诚实边界：终态愿望本来就被 `creatable()` 排除在可见匹配之外，所以这不是用户可见的召回
   * 回归，而是**不变式与新鲜度可观测性的缺口**（`obs:summary` 的 fresh 计数会一直显示它不新鲜）。
   *
   * 复用 `enqueue()` 的成对投递：`MATCH_WISH` 对非 ACTIVE 愿望会 `skipped('target-not-active')`
   * （`apps/worker/src/jobs/matching/engine.ts`），不写任何匹配行，所以这里不必再造一条只投
   * EMBED 的路径。
   *
   * 投递在状态写入之后（与 `createWish`/`updateWish` 一样不假装原子）：投递失败会抛错，但状态
   * 已提交，客户端重试会走 `current === target` 分支再补投一次。并发竞态的“输家”也会走到
   * 目标态分支（见下方 `rowStatus(concurrent) === target`），那里同样要补投——否则赢家的投递
   * 若失败，就没有任何一次请求会再修它。
   */
  const refreshVectorAfterTransition = (id: string) => matchQueue.enqueue(id)

  const transition = async (userId: string, id: string, target: 'CLOSED' | 'FULFILLED') => {
    const wish = await store.findById(id)
    if (!wish) throw new WishServiceError(404, '愿望不存在')
    if (wish.user_id !== userId) throw new WishServiceError(403, '无权操作该愿望')

    const current = rowStatus(wish)
    if (current === target) {
      // 已经是目标态：不再写状态，但仍要补投——上一次状态写入的投递可能失败过（状态已提交，
      // 而客户端重试会走到这个分支），漏掉它就等于向量行永久停在旧版本。
      await refreshVectorAfterTransition(id)
      return toWishDto(wish)
    }
    if (current !== 'ACTIVE') throw new WishServiceError(409, '愿望已经处于终态')

    const updated = await store.updateStatusIfActive(id, target)
    if (updated) {
      invalidatePoolCache()
      // 先失效缓存再投递，与 `createWish`/`updateWish` 同一顺序。
      await refreshVectorAfterTransition(id)
      return toWishDto(updated)
    }

    const concurrent = await store.findById(id)
    if (!concurrent) throw new WishServiceError(404, '愿望不存在')
    if (concurrent.user_id !== userId) throw new WishServiceError(403, '无权操作该愿望')
    if (rowStatus(concurrent) === target) {
      // 并发竞态里我们输给了另一个写入者（或同一次提交的重试）：状态已是目标态、条件更新落空。
      // 这是一次成功返回，客户端不会重试，所以必须在这里补投——否则赢家的投递若失败，就没有
      // 任何后续请求会修这条向量行。
      await refreshVectorAfterTransition(id)
      return toWishDto(concurrent)
    }
    throw new WishServiceError(409, '愿望已经处于终态')
  }

  return {
    async createWish(userId, input) {
      const parsed = wishCreateInputSchema.parse(input)
      const now = new Date()
      let reviewDraft: ModerationRecordDraft | undefined
      if (moderation) {
        try {
          const verdict = await moderation.moderateWish({
            keyword: parsed.keyword,
            description: parsed.description ?? null,
          })
          if (verdict.decision === 'BLOCK') {
            throw new WishServiceError(
              422,
              '愿望内容未通过审核，请修改后重试',
              'WISH_CONTENT_BLOCKED',
            )
          }
          if (verdict.decision === 'REVIEW') reviewDraft = moderationDraft(verdict, 'REVIEW')
        } catch (error) {
          if (isModerationError(error)) {
            const mapped = moderationErrorResponse(error)
            throw new WishServiceError(
              mapped.status,
              mapped.status === 503 ? '内容审核暂不可用，请稍后重试' : '内容无法审核，请修改后重试',
              mapped.code,
            )
          }
          throw error
        }
      }
      const result = await store.createOrGetRecent(
        {
          id: newId(),
          user_id: userId,
          keyword: parsed.keyword,
          category: parsed.category,
          budget_min_cents: parsed.budgetMinCents,
          budget_max_cents: parsed.budgetMaxCents,
          description: parsed.description ?? null,
          accept_similar: parsed.acceptSimilar,
          status: 'ACTIVE',
          created_at: now,
        },
        ACTIVE_WISH_LIMIT,
        new Date(now.getTime() - DUPLICATE_WINDOW_MS),
        reviewDraft
          ? {
              moderationStatus: 'PENDING_REVIEW',
              enqueueJobs: false,
              moderation: reviewDraft,
            }
          : undefined,
      )
      if (result.kind === 'active-limit') {
        throw new WishServiceError(409, `ACTIVE 愿望最多 ${ACTIVE_WISH_LIMIT} 条`)
      }

      // 先失效缓存再投递：投递失败抛错时记录已落库，不能让需求池继续返回旧快照。
      if (result.kind === 'created') invalidatePoolCache()

      // 对重复请求重新投递，避免前一次投递失败后该愿望永久失配；匹配侧需按 wishId 幂等消费。
      // 待审内容不投递：审核通过后由管理端结算触发首次投递。
      if (!reviewDraft) await matchQueue.enqueue(result.row.id)
      return toWishDto(result.row)
    },

    async listWishes(userId, query) {
      const parsed = {
        ...query,
        status: query.status === undefined ? undefined : wishStatusSchema.parse(query.status),
      }
      const result = await store.listByUser(userId, {
        status: parsed.status,
        limit: parsed.pageSize,
        offset: (parsed.page - 1) * parsed.pageSize,
      })
      return { items: result.rows.map(toWishDto), total: result.total }
    },

    async getWish(userId, id) {
      const wish = await store.findById(id)
      if (!wish) throw new WishServiceError(404, '愿望不存在')
      if (wish.user_id !== userId) throw new WishServiceError(403, '无权查看该愿望')
      return toWishDto(wish)
    },

    async updateWish(userId, id, input) {
      const wish = await requireOwnedActiveWish(userId, id)
      const patch = wishUpdateInputSchema.parse(input)
      const hasPending = wish.pending_version !== null && wish.pending_version !== undefined
      // 合并基线必须包含在途待审文本：先改 keyword 待审、再只改 description 时，不能把
      // pending keyword 覆盖回旧公开值。没有在途版本时才退回公开行。
      const baselineKeyword = hasPending ? (wish.pending_keyword ?? wish.keyword) : wish.keyword
      const baselineDescription: string | null = hasPending
        ? (wish.pending_description ?? null)
        : wish.description
      // 只把「值真的变了」的字段当作文本编辑：PC 编辑弹窗会发全字段快照，若只看字段是否存在，
      // 只改预算也会被误判为文本编辑，清掉在途审核并推进 content_version。若字段值与当前公开
      // 值相同（全字段快照携带旧值），即使存在 pending 也不当作新的文本编辑。
      const keywordChanged =
        patch.keyword !== undefined &&
        patch.keyword !== wish.keyword &&
        (!hasPending || patch.keyword !== baselineKeyword)
      const descriptionChanged =
        patch.description !== undefined &&
        (patch.description ?? null) !== (wish.description ?? null) &&
        (!hasPending || (patch.description ?? null) !== (baselineDescription ?? null))
      const textChanged = keywordChanged || descriptionChanged
      const mergedKeyword = keywordChanged ? (patch.keyword as string) : baselineKeyword
      const mergedDescription: string | null = descriptionChanged
        ? (patch.description ?? null)
        : baselineDescription
      // 校验合并后的预算区间等字段仍合法（结果不落库）；实际只写本次提供的字段，
      // 两个并发 PATCH 各改一个字段时，避免后写方用旧快照覆盖先写方（lost update）。
      wishCreateInputSchema.parse({
        keyword: mergedKeyword,
        category: patch.category ?? wish.category,
        budgetMinCents: patch.budgetMinCents ?? wish.budget_min_cents,
        budgetMaxCents: patch.budgetMaxCents ?? wish.budget_max_cents,
        description: mergedDescription ?? undefined,
        acceptSimilar: patch.acceptSimilar ?? wish.accept_similar,
      })
      if (moderation && textChanged) {
        try {
          const verdict = await moderation.moderateWish({
            keyword: mergedKeyword,
            description: mergedDescription,
          })
          if (verdict.decision === 'BLOCK') {
            throw new WishServiceError(
              422,
              '愿望内容未通过审核，请修改后重试',
              'WISH_CONTENT_BLOCKED',
            )
          }
          if (verdict.decision === 'REVIEW') {
            const version = (wish.content_version ?? 1) + 1
            const pending = await store.setPending(
              id,
              { keyword: mergedKeyword, description: mergedDescription, version },
              moderationDraft(verdict, 'REVIEW'),
            )
            if (!pending) throw new WishServiceError(409, '只有 ACTIVE 愿望可以编辑')
            // 公开字段未变：需求池缓存与匹配结果都不需要失效。
            return toWishDto(pending)
          }
        } catch (error) {
          if (isModerationError(error)) {
            const mapped = moderationErrorResponse(error)
            throw new WishServiceError(
              mapped.status,
              mapped.status === 503 ? '内容审核暂不可用，请稍后重试' : '内容无法审核，请修改后重试',
              mapped.code,
            )
          }
          throw error
        }
      }
      // 文本编辑一旦通过审核就替换整份待审文本：只 PATCH 其中一个字段时，也要把另一个
      // pending 字段（合并后的值）一起写回，否则 clearPending 会把未提交的待审改动丢掉。
      const fields = toEditableFields(patch)
      if (textChanged) {
        fields.keyword = mergedKeyword
        fields.description = mergedDescription
      } else {
        // 非文本编辑绝不能把文本列写回：如果 patch 的值恰好等于在途 pending 文本，
        // textChanged 为 false，但直接透传会把未审核文本公开。
        delete fields.keyword
        delete fields.description
      }
      const updated = await store.update(id, fields, {
        // content_version 只描述“已公开的文本内容”；只改预算/分类不推进它，否则管理端的
        // contentVersion 会把非文本改动误当成一次新的送审版本。
        advanceContentVersion: textChanged,
        // 只有文本编辑（且已通过审核/无需审核）才取代在途的待审版本；非文本改动必须保留
        // 待审记录，否则 PENDING_REVIEW 的愿望会永久失去可审批对象。
        clearPending: textChanged,
        moderationStatus: textChanged ? 'APPROVED' : undefined,
      })
      if (updated) {
        invalidatePoolCache()
        // #322 M1：编辑愿望此前**不投递任何 job**，于是改完 keyword/description/category 既不重算
        // 匹配、也不刷新语义向量。规则与商品侧一致且刻意简单：一次成功 PATCH = 一次重算 + 一次
        // 向量刷新（重算按 wishId 幂等；向量侧还会按内容指纹跳过没变的重新生成，不重复计费）。
        // 投递放在 `store.update` 之后：wish store 的 update 本身不是事务化的（与 `createWish`
        // 的既有顺序一致），不假装它原子。
        // 待审/被拒愿望不进匹配（#694 M5）：非文本编辑不能把仍处 PENDING_REVIEW 的 keyword
        // 通过 MATCH_WISH 暴露给卖家。
        if (updated.moderation_status === 'APPROVED') await matchQueue.enqueue(id)
        return toWishDto(updated)
      }
      throw new WishServiceError(409, '只有 ACTIVE 愿望可以编辑')
    },

    closeWish(userId, id) {
      return transition(userId, id, 'CLOSED')
    },

    fulfillWish(userId, id) {
      return transition(userId, id, 'FULFILLED')
    },

    async getPool() {
      if (poolCache && poolCache.expiresAt > Date.now()) return poolCache.response
      const response = toPoolResponse(await store.aggregatePool(POOL_MIN_COUNT, POOL_LIMIT))
      poolCache = { expiresAt: Date.now() + POOL_CACHE_TTL_MS, response }
      return response
    },

    invalidatePoolCache,
  }
}

export function toWishDto(row: WishRow): WishDto {
  return {
    id: encodePublicId(PUBLIC_ID_PREFIX.wish, row.id),
    userId: encodePublicId(PUBLIC_ID_PREFIX.user, row.user_id),
    keyword: row.keyword,
    category: row.category as WishDto['category'],
    budgetMinCents: row.budget_min_cents,
    budgetMaxCents: row.budget_max_cents,
    description: row.description,
    acceptSimilar: row.accept_similar,
    status: rowStatus(row),
    moderationStatus:
      row.moderation_status === 'PENDING_REVIEW'
        ? 'PENDING_REVIEW'
        : row.moderation_status === 'REJECTED'
          ? 'REJECTED'
          : 'APPROVED',
    pendingReview: row.pending_version != null,
    matchCount: row.match_count ?? 0,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  }
}
