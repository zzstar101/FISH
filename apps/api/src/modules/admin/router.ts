import { RecommendationMetricsQuerySchema } from '@fish/contracts/admin/recommendation-metrics'
import { ADMIN_AD_AUDIT_HEADER } from '@fish/contracts/admin/routes'
import {
  AdminAuditLogsQuerySchema,
  AdminListingsQuerySchema,
  AdminModerationQueueQuerySchema,
  AdminModerationRecordsQuerySchema,
  AdminTransactionQuerySchema,
  AdminUsersQuerySchema,
} from '@fish/contracts/admin/schema'
import {
  AdminDisputeQueueQuerySchema,
  AdminDisputeResolveInputSchema,
} from '@fish/contracts/disputes/schema'
import {
  AdminFeedbackHandleInputSchema,
  AdminFeedbackQueueQuerySchema,
} from '@fish/contracts/feedback/schema'
import {
  GovernanceLiftRestrictionInputSchema,
  GovernanceListingDelistInputSchema,
  GovernanceListingRestoreInputSchema,
  GovernanceRestrictInputSchema,
} from '@fish/contracts/governance/schema'
import { ModerationDecisionInputSchema } from '@fish/contracts/moderation/schema'
import {
  AdminRentalDisputeQueueQuerySchema,
  AdminRentalDisputeResolveInputSchema,
} from '@fish/contracts/rentals/disputes'
import {
  AdminReportHandleInputSchema,
  AdminReportQueueQuerySchema,
} from '@fish/contracts/reports/schema'
import {
  CLIENT_CAPABILITIES,
  CLIENT_HEADERS,
  hasClientCapability,
} from '@fish/contracts/system/client'
import { errorBody, validationDetails } from '@fish/contracts/system/error'
import { decodePublicId, isPublicId, PUBLIC_ID_PREFIX } from '@fish/shared/public-id'
import type { Context, MiddlewareHandler } from 'hono'
import { Hono } from 'hono'
import type { AuthVariables } from '../auth/middleware'
import type { DisputeService } from '../disputes/service'
import { DisputeServiceError } from '../disputes/service'
import type { FeedbackService } from '../feedback/service'
import { FeedbackServiceError } from '../feedback/service'
import type { GovernanceService } from '../governance/service'
import { GovernanceServiceError } from '../governance/service'
import type { RentalDisputeService } from '../rentals/disputes-service'
import { RentalDisputeServiceError } from '../rentals/disputes-service'
import type { ReportService } from '../reports/service'
import { ReportServiceError } from '../reports/service'
import { readRequestClientContext } from '../system/client-context'
import type { MediaStorage } from '../uploads/storage'
import { AdminError } from './errors'
import type { AdminService } from './service'

export type AdminRouterOptions = {
  service: AdminService
  /**
   * 举报服务（#73）：Admin 侧的举报队列 / 详情 / 处理只经过它。
   * 用户端 POST /reports 走独立的 reports router，不经过本文件的两道守卫。
   */
  reportsService: ReportService
  /**
   * 交易争议服务（#465）：管理端的争议队列 / 详情 / 处理只经过它，与用户端
   * `POST /disputes` 共用同一个实例（可见性口径只有一套）。
   *
   * 处理争议只写争议行 + 审计行，**绝不**改 `transactions` / `listings`，
   * 也绝不调 governance：争议结论不改变成交事实、不执行处罚。
   */
  disputesService: DisputeService
  /**
   * 租赁争议服务（#710）：管理端的租赁争议队列 / 详情 / 处理只经过它，与用户端
   * `/rental-disputes` 共用同一个实例（可见性口径只有一套）。
   *
   * 与 `disputesService` 同一边界：只写争议行 + 审计行，绝不改 `rental_orders`，也不调治理。
   */
  rentalDisputesService: RentalDisputeService
  /**
   * 意见反馈服务（#463）：管理端的反馈队列 / 详情 / 处理只经过它，与用户端
   * `POST /feedback` 共用同一个实例。处理反馈只写反馈行 + 审计行，不触发任何治理动作。
   */
  feedbackService: FeedbackService
  /**
   * 认证守卫（`auth` 模块提供）：所有 `/admin/*` 先过它（401 `UNAUTHENTICATED`）。
   * 在 router 内 `use('*')` 应用，配合 `requireAdmin` 组成双层守卫——
   * 普通用户被拦在 `FORBIDDEN`，不能靠修改前端状态绕过后台。
   */
  requireAuth: MiddlewareHandler<{ Variables: AuthVariables }>
  /** Admin 守卫（本模块 `middleware.ts`）：已登录但非 Admin → 403 `FORBIDDEN`。 */
  requireAdmin: MiddlewareHandler<{ Variables: AuthVariables }>
  /**
   * 治理服务（#73 治理半场 PR3）：五个高风险动作（下架 / 恢复 / 限制发布 / 封禁 / 解除限制）。
   * 与用户端写守卫 `createRestrictionGuard` 共享同一个 store，否则「限制」的生效范围
   * 会有两套真相。
   */
  governance: GovernanceService
  /**
   * 聊天待审子路由（#694 M2）。由 admin module 在 requireAdmin 之后创建并注入；必须
   * 注册在 `all('*')` catch-all 之前，否则路径会被吞成 404。
   */
  chatModerationRouter?: Hono<{ Variables: AuthVariables }>
  adsRouter?: Hono<{ Variables: AuthVariables }>
  /** 许愿墙待审子路由（#694 M5），同样必须在 catch-all 之前挂载。 */
  wishModerationRouter?: Hono<{ Variables: AuthVariables }>
  /** 用户资料待审子路由（#694 M5），同样必须在 catch-all 之前挂载。 */
  profileModerationRouter?: Hono<{ Variables: AuthVariables }>
  /** 评价图片待审子路由（#694 M5c），同样必须在 catch-all 之前挂载。 */
  reviewModerationRouter?: Hono<{ Variables: AuthVariables }>
  /** 存量图片补审子路由（#694 M8），同样必须在 catch-all 之前挂载。 */
  legacyMediaRouter?: Hono<{ Variables: AuthVariables }>
  /**
   * 私有存储（#694 M2）：管理端读取「消息举报」的证据快照字节。取证对象是服务端在举报
   * 创建时固化的快照，不是用户可以随时覆盖的 staging key。
   */
  storage: MediaStorage
}

function zodValidationFailure(
  c: Context,
  issues: readonly { path: readonly PropertyKey[]; message: string }[],
) {
  return c.json(errorBody('VALIDATION_FAILED', '请求参数不合法', validationDetails(issues)), 422)
}

/**
 * 管理端路径只接受资源类型匹配的规范 TypeID；裸 UUID、错误前缀及非规范编码
 * 均在进入 service / DB 前返回 404。内部查询仍使用解码后的 UUIDv7。
 */
function requireTargetId(c: Context, name: 'listingId' | 'userId' | 'recordId'): string {
  const raw = c.req.param(name)
  const prefix = {
    listingId: PUBLIC_ID_PREFIX.listing,
    userId: PUBLIC_ID_PREFIX.user,
    recordId: PUBLIC_ID_PREFIX.moderationRecord,
  }[name]
  if (!isPublicId(prefix, raw)) throw new AdminError('ADMIN_NOT_FOUND', 404, '目标不存在')
  return decodePublicId(prefix, raw)
}

function requireReportId(c: Context): string {
  const raw = c.req.param('reportId')
  if (!isPublicId(PUBLIC_ID_PREFIX.report, raw)) {
    throw new ReportServiceError('REPORT_NOT_FOUND', 404, '举报不存在')
  }
  return decodePublicId(PUBLIC_ID_PREFIX.report, raw)
}

function requireDisputeId(c: Context): string {
  const raw = c.req.param('disputeId')
  if (!isPublicId(PUBLIC_ID_PREFIX.dispute, raw)) {
    throw new DisputeServiceError('DISPUTE_NOT_FOUND', 404, '争议不存在')
  }
  return decodePublicId(PUBLIC_ID_PREFIX.dispute, raw)
}

function requireRentalDisputeId(c: Context): string {
  const raw = c.req.param('disputeId')
  if (!isPublicId(PUBLIC_ID_PREFIX.rentalDispute, raw)) {
    throw new RentalDisputeServiceError('RENTAL_DISPUTE_NOT_FOUND', 404, '租赁争议不存在')
  }
  return decodePublicId(PUBLIC_ID_PREFIX.rentalDispute, raw)
}

function requireFeedbackId(c: Context): string {
  const raw = c.req.param('feedbackId')
  if (!isPublicId(PUBLIC_ID_PREFIX.feedback, raw)) {
    throw new FeedbackServiceError('FEEDBACK_NOT_FOUND', 404, '反馈不存在')
  }
  return decodePublicId(PUBLIC_ID_PREFIX.feedback, raw)
}

function internalGovernanceInput<T extends { sourceReportId?: string }>(
  input: T,
): Omit<T, 'sourceReportId'> & { sourceReportId?: string } {
  return {
    ...input,
    sourceReportId: input.sourceReportId
      ? decodePublicId(PUBLIC_ID_PREFIX.report, input.sourceReportId)
      : undefined,
  }
}

/** 业务异常 → 契约错误信封；其它异常继续上抛给 `app.onError`。 */
function toErrorResponse(c: Context, error: unknown): Response {
  if (error instanceof AdminError) {
    return c.json(errorBody(error.code, error.message), error.status)
  }
  throw error
}

/**
 * 举报 service 异常 → 契约错误信封（与 AdminError 同形状：`{ code, message }`）。
 *
 * 同时认 `AdminError`：`requireTargetId`（非法 TypeID → 404）写在 try 内最自然，
 * 只认 ReportServiceError 会让 AdminError 一路逃到 app.onError 变成 500。
 */
function toReportErrorResponse(c: Context, error: unknown): Response {
  if (error instanceof ReportServiceError) {
    return c.json(errorBody(error.code, error.message), error.status)
  }
  if (error instanceof AdminError) {
    return c.json(errorBody(error.code, error.message), error.status)
  }
  throw error
}

/**
 * 争议 service 异常 → 契约错误信封。
 *
 * 与举报端点同样的理由也要认 `AdminError`：非法 TypeID 的 404 写在 try 内最自然，
 * 只认 DisputeServiceError 会让 AdminError 逃到 app.onError 变成 500。
 */
function toDisputeErrorResponse(c: Context, error: unknown): Response {
  if (error instanceof DisputeServiceError) {
    return c.json(errorBody(error.code, error.message), error.status)
  }
  if (error instanceof RentalDisputeServiceError) {
    return c.json(errorBody(error.code, error.message), error.status)
  }
  if (error instanceof AdminError) {
    return c.json(errorBody(error.code, error.message), error.status)
  }
  throw error
}

/** 反馈 service 异常 → 契约错误信封（与争议同理也认 `AdminError`）。 */
function toFeedbackErrorResponse(c: Context, error: unknown): Response {
  if (error instanceof FeedbackServiceError) {
    return c.json(errorBody(error.code, error.message), error.status)
  }
  if (error instanceof AdminError) {
    return c.json(errorBody(error.code, error.message), error.status)
  }
  throw error
}

/**
 * 治理 service 异常 → 契约错误信封。
 *
 * 与举报端点同样的理由也要认 `AdminError`：`requireTargetId`（非法 TypeID → 404）写在 try 内，
 * 只认 GovernanceServiceError 会让 AdminError 逃到 app.onError 变成 500。
 */
function toGovernanceErrorResponse(c: Context, error: unknown): Response {
  if (error instanceof GovernanceServiceError) {
    return c.json(errorBody(error.code, error.message), error.status)
  }
  if (error instanceof AdminError) {
    return c.json(errorBody(error.code, error.message), error.status)
  }
  throw error
}

/** Reject an invalid public path ID before parsing an action body or touching the DB. */
function validatedTargetId(
  c: Context,
  name: 'listingId' | 'userId' | 'recordId',
): string | Response {
  try {
    return requireTargetId(c, name)
  } catch (error) {
    return toErrorResponse(c, error)
  }
}

/**
 * Admin router。挂载点在 `apps/api/src/app.ts` 的 `/admin`（根级），router 内部用 `/me` 等。
 *
 * `router.use('*')` 两道守卫覆盖**全部** `/admin/*` 入口（“每个 Admin API 入口
 * 额外执行 requireAdmin”），新加端点不会忘挂。
 */
export function createAdminRouter(options: AdminRouterOptions) {
  const {
    service,
    reportsService,
    disputesService,
    rentalDisputesService,
    feedbackService,
    governance,
  } = options
  const router = new Hono<{ Variables: AuthVariables }>()

  router.use('*', options.requireAuth)
  router.use('*', options.requireAdmin)

  router.get('/me', async (c) => {
    try {
      return c.json(await service.getMe(c.get('me')), 200)
    } catch (error) {
      return toErrorResponse(c, error)
    }
  })

  router.get('/users', async (c) => {
    const parsed = AdminUsersQuerySchema.safeParse(c.req.query())
    if (!parsed.success) return zodValidationFailure(c, parsed.error.issues)

    try {
      return c.json(await service.listUsers(parsed.data), 200)
    } catch (error) {
      return toErrorResponse(c, error)
    }
  })

  router.get('/users/:userId', async (c) => {
    try {
      const userId = requireTargetId(c, 'userId')
      return c.json(await service.getUserDetail(userId), 200)
    } catch (error) {
      return toErrorResponse(c, error)
    }
  })

  router.get('/listings', async (c) => {
    const parsed = AdminListingsQuerySchema.safeParse(c.req.query())
    if (!parsed.success) return zodValidationFailure(c, parsed.error.issues)

    try {
      return c.json(
        await service.listListings({
          ...parsed.data,
          sellerId: parsed.data.sellerId
            ? decodePublicId(PUBLIC_ID_PREFIX.user, parsed.data.sellerId)
            : undefined,
        }),
        200,
      )
    } catch (error) {
      return toErrorResponse(c, error)
    }
  })

  router.get('/listings/:listingId', async (c) => {
    try {
      const listingId = requireTargetId(c, 'listingId')
      return c.json(await service.getListingDetail(listingId), 200)
    } catch (error) {
      return toErrorResponse(c, error)
    }
  })

  router.get('/overview', async (c) => {
    try {
      return c.json(await service.getOverview(), 200)
    } catch (error) {
      return toErrorResponse(c, error)
    }
  })

  // 推荐指标（#323 R6）：只读聚合端点，窗口是白名单枚举（非法值 → 422）。
  // 注册位置与 `/overview` 相邻；路径不含参数段，与任何 `:id` 路由都不冲突。
  router.get('/recommendations/metrics', async (c) => {
    const parsed = RecommendationMetricsQuerySchema.safeParse(c.req.query())
    if (!parsed.success) return zodValidationFailure(c, parsed.error.issues)

    try {
      return c.json(await service.getRecommendationMetrics(parsed.data), 200)
    } catch (error) {
      return toErrorResponse(c, error)
    }
  })

  router.get('/moderation/queue', async (c) => {
    const parsed = AdminModerationQueueQuerySchema.safeParse(c.req.query())
    if (!parsed.success) return zodValidationFailure(c, parsed.error.issues)
    try {
      return c.json(await service.listModerationQueue(parsed.data), 200)
    } catch (error) {
      return toErrorResponse(c, error)
    }
  })

  // 审核记录检索（#73 治理半场 PR4）：必须注册在 `/moderation/:recordId` **之前**。
  // 否则字符串 "records" 会被 `:recordId` 吃掉，`requireTargetId` 判非 TypeID → 404，
  // 检索入口就成了死路（与 `/moderation/queue` 同一约束，见 ADMIN_ROUTES.moderationRecords）。
  router.get('/moderation/records', async (c) => {
    const parsed = AdminModerationRecordsQuerySchema.safeParse(c.req.query())
    if (!parsed.success) return zodValidationFailure(c, parsed.error.issues)
    try {
      return c.json(
        await service.listModerationRecords({
          ...parsed.data,
          listingId: parsed.data.listingId
            ? decodePublicId(PUBLIC_ID_PREFIX.listing, parsed.data.listingId)
            : undefined,
        }),
        200,
      )
    } catch (error) {
      return toErrorResponse(c, error)
    }
  })

  router.get('/moderation/:recordId', async (c) => {
    try {
      return c.json(await service.getModerationDetail(requireTargetId(c, 'recordId')), 200)
    } catch (error) {
      return toErrorResponse(c, error)
    }
  })

  router.post('/moderation/:recordId/decision', async (c) => {
    const recordId = validatedTargetId(c, 'recordId')
    if (recordId instanceof Response) return recordId
    const input = ModerationDecisionInputSchema.safeParse(await c.req.json().catch(() => null))
    if (!input.success) return zodValidationFailure(c, input.error.issues)
    const requestId = c.req.header('Idempotency-Key')?.trim()
    if (!requestId || requestId.length > 128) {
      return c.json(errorBody('VALIDATION_FAILED', '缺少有效的 Idempotency-Key'), 422)
    }
    try {
      return c.json(
        await service.decideModeration({
          recordId,
          actorUserId: c.get('userId'),
          decision: input.data.decision,
          reason: input.data.reason,
          requestId,
        }),
        200,
      )
    } catch (error) {
      return toErrorResponse(c, error)
    }
  })

  router.get('/transactions', async (c) => {
    const parsed = AdminTransactionQuerySchema.safeParse(c.req.query())
    if (!parsed.success) return zodValidationFailure(c, parsed.error.issues)
    try {
      return c.json(
        await service.listAdminTransactions({
          ...parsed.data,
          buyerId: parsed.data.buyerId
            ? decodePublicId(PUBLIC_ID_PREFIX.user, parsed.data.buyerId)
            : undefined,
          sellerId: parsed.data.sellerId
            ? decodePublicId(PUBLIC_ID_PREFIX.user, parsed.data.sellerId)
            : undefined,
          listingId: parsed.data.listingId
            ? decodePublicId(PUBLIC_ID_PREFIX.listing, parsed.data.listingId)
            : undefined,
        }),
        200,
      )
    } catch (error) {
      return toErrorResponse(c, error)
    }
  })

  router.get('/audit-logs', async (c) => {
    c.header('Cache-Control', 'private, no-store')
    c.header('Vary', ADMIN_AD_AUDIT_HEADER, { append: true })
    c.header('Vary', CLIENT_HEADERS.capabilities, { append: true })
    const parsed = AdminAuditLogsQuerySchema.safeParse(c.req.query())
    if (!parsed.success) return zodValidationFailure(c, parsed.error.issues)

    const client = readRequestClientContext(c)
    try {
      return c.json(
        await service.listAuditLogs({
          ...parsed.data,
          includeAdEvents:
            c.req.header(ADMIN_AD_AUDIT_HEADER) === '1' ||
            hasClientCapability(client, CLIENT_CAPABILITIES.adminAdAudit)
              ? '1'
              : parsed.data.includeAdEvents,
        }),
        200,
      )
    } catch (error) {
      return toErrorResponse(c, error)
    }
  })

  // --- 举报（#73）：队列 / 详情 / 处理 -------------------------------------
  // 只调 reports service，**不碰商品或用户状态**：处理举报 ≠ 处罚用户（grill Q9）。
  // 治理动作（下架 / 恢复 / 限制 / 封禁 / 解除限制）是本文件末尾的五个独立端点。
  //
  // 注意：本文件全部注册「相对路径」（`/reports` 而不是 ADMIN_ROUTES.reports）——app.ts 用
  // `app.route('/admin', router)` 挂载，绝对路径会变成 /admin/admin/reports。ADMIN_ROUTES
  // 是客户端契约口径（web 请求用），controller 侧沿用 moderation 先例手写相对路径。

  router.get('/reports', async (c) => {
    const parsed = AdminReportQueueQuerySchema.safeParse(c.req.query())
    if (!parsed.success) return zodValidationFailure(c, parsed.error.issues)

    try {
      return c.json(await reportsService.listAdminReports(parsed.data), 200)
    } catch (error) {
      return toReportErrorResponse(c, error)
    }
  })

  // 注册在详情之前：`/reports/:reportId/handle` 比 `/reports/:reportId` 多一段
  // 静态段，放在前面可以让任何路由实现都优先匹配它，不依赖 Hono 的静态段优先语义。
  router.post('/reports/:reportId/handle', async (c) => {
    const input = AdminReportHandleInputSchema.safeParse(await c.req.json().catch(() => null))
    if (!input.success) return zodValidationFailure(c, input.error.issues)

    try {
      await reportsService.handleReport({
        reportId: requireReportId(c),
        actorUserId: c.get('userId'),
        result: input.data.result,
        reason: input.data.reason,
      })
      // 204：web 的 useHandleAdminReport 成功后不读 body，只失效队列 query。
      return c.body(null, 204)
    } catch (error) {
      return toReportErrorResponse(c, error)
    }
  })

  // 证据媒体必须注册在 `/reports/:reportId` 之前的独立路径段：详情页不把私有 key
  // 暴露给浏览器，只有这一条经 admin 守卫的流式读取。
  router.get('/reports/:reportId/evidence-media', async (c) => {
    try {
      // M7：评价最多带多张配图，`index` 选择第几张（默认 0）；非法下标按「快照不存在」处理。
      const indexParam = c.req.query('index')
      const index = indexParam === undefined ? 0 : Number(indexParam)
      if (!Number.isInteger(index) || index < 0) {
        c.status(404)
        return c.json(errorBody('REPORT_NOT_FOUND', '举报证据快照不存在'))
      }
      const media = await reportsService.getEvidenceMedia(requireReportId(c), index)
      const object = media?.objectKey ? options.storage.getObject?.(media.objectKey) : null
      if (!object) {
        c.status(404)
        return c.json(errorBody('REPORT_NOT_FOUND', '举报证据快照不存在'))
      }
      c.header('Content-Type', media?.mimeType ?? object.contentType)
      c.header('Cache-Control', 'private, no-store')
      c.header('X-Content-Type-Options', 'nosniff')
      return c.body(object.stream)
    } catch (error) {
      return toReportErrorResponse(c, error)
    }
  })

  router.get('/reports/:reportId', async (c) => {
    try {
      return c.json(await reportsService.getAdminReport(requireReportId(c)), 200)
    } catch (error) {
      return toReportErrorResponse(c, error)
    }
  })

  // --- 交易争议（#465）：队列 / 详情 / 处理 --------------------------------
  // 与举报段同一条边界：处理争议只写争议行与审计行，**不动交易状态、不动商品状态、
  // 不调 governance**。票面验收第 6 条要求「处理争议与封禁/下架保持不同动作，不自动改变
  // 成交事实或执行处罚」——需要处罚时管理员去调本文件末尾的治理端点，两步分开走。

  router.get('/disputes', async (c) => {
    const parsed = AdminDisputeQueueQuerySchema.safeParse(c.req.query())
    if (!parsed.success) return zodValidationFailure(c, parsed.error.issues)

    try {
      return c.json(await disputesService.listAdminDisputes(parsed.data), 200)
    } catch (error) {
      return toDisputeErrorResponse(c, error)
    }
  })

  // 与举报同样把动作段注册在详情之前，不依赖 Hono 的静态段优先语义。
  router.post('/disputes/:disputeId/resolve', async (c) => {
    const input = AdminDisputeResolveInputSchema.safeParse(await c.req.json().catch(() => null))
    if (!input.success) return zodValidationFailure(c, input.error.issues)

    try {
      await disputesService.resolveDispute({
        disputeId: requireDisputeId(c),
        actorUserId: c.get('userId'),
        resolution: input.data.resolution,
        reason: input.data.reason,
      })
      // 204：与 POST /admin/reports/:reportId/handle 一致，客户端成功后只失效队列 query。
      return c.body(null, 204)
    } catch (error) {
      return toDisputeErrorResponse(c, error)
    }
  })

  router.get('/disputes/:disputeId', async (c) => {
    try {
      return c.json(await disputesService.getAdminDispute(requireDisputeId(c)), 200)
    } catch (error) {
      return toDisputeErrorResponse(c, error)
    }
  })

  // --- 租赁争议（#710 RNT-06）：队列 / 详情 / 处理 ----------------------------
  // 与交易争议同一套取舍：处理只写争议行 + 审计行，不动订单、不触发治理。
  // 详情额外做一次「证据查看」首次审计（`RENTAL_EVIDENCE_VIEWED`，见 service）。

  router.get('/rental-disputes', async (c) => {
    const parsed = AdminRentalDisputeQueueQuerySchema.safeParse(c.req.query())
    if (!parsed.success) return zodValidationFailure(c, parsed.error.issues)

    try {
      return c.json(await rentalDisputesService.listAdminDisputes(parsed.data), 200)
    } catch (error) {
      return toDisputeErrorResponse(c, error)
    }
  })

  // 动作段注册在详情之前，不依赖 Hono 的静态段优先语义。
  router.post('/rental-disputes/:disputeId/resolve', async (c) => {
    const input = AdminRentalDisputeResolveInputSchema.safeParse(
      await c.req.json().catch(() => null),
    )
    if (!input.success) return zodValidationFailure(c, input.error.issues)

    try {
      await rentalDisputesService.resolveDispute({
        disputeId: requireRentalDisputeId(c),
        actorUserId: c.get('userId'),
        resolution: input.data.resolution,
        reason: input.data.reason,
      })
      return c.body(null, 204)
    } catch (error) {
      return toDisputeErrorResponse(c, error)
    }
  })

  router.get('/rental-disputes/:disputeId', async (c) => {
    try {
      return c.json(
        await rentalDisputesService.getAdminDispute(c.get('userId'), requireRentalDisputeId(c)),
        200,
      )
    } catch (error) {
      return toDisputeErrorResponse(c, error)
    }
  })

  // --- 意见反馈（#463）：队列 / 详情 / 处理 --------------------------------
  // 与举报段同一条边界：处理反馈只写反馈行与审计行，不动任何商品 / 用户状态。

  router.get('/feedback', async (c) => {
    const parsed = AdminFeedbackQueueQuerySchema.safeParse(c.req.query())
    if (!parsed.success) return zodValidationFailure(c, parsed.error.issues)
    try {
      return c.json(await feedbackService.listAdmin(parsed.data), 200)
    } catch (error) {
      return toFeedbackErrorResponse(c, error)
    }
  })

  // 动作段注册在详情之前，不依赖 Hono 的静态段优先语义（与举报 / 争议同理）。
  router.post('/feedback/:feedbackId/handle', async (c) => {
    const input = AdminFeedbackHandleInputSchema.safeParse(await c.req.json().catch(() => null))
    if (!input.success) return zodValidationFailure(c, input.error.issues)
    try {
      await feedbackService.handleFeedback({
        feedbackId: requireFeedbackId(c),
        actorUserId: c.get('userId'),
        result: input.data.result,
        reply: input.data.reply ?? null,
        note: input.data.note,
      })
      return c.body(null, 204)
    } catch (error) {
      return toFeedbackErrorResponse(c, error)
    }
  })

  router.get('/feedback/:feedbackId', async (c) => {
    try {
      return c.json(await feedbackService.getAdmin(requireFeedbackId(c)), 200)
    } catch (error) {
      return toFeedbackErrorResponse(c, error)
    }
  })

  // --- 治理（#73 治理半场 PR3）-------------------------------------------
  // 五个端点都是「改商品或用户状态」的高风险动作，与举报处理（只写处理结果）分开：
  // 处理举报不必然等于处罚用户（grill Q9）。
  //
  // 没有 Idempotency-Key：并发的确定性由 service 里的 `SELECT ... FOR UPDATE` +
  // 条件 UPDATE 保证（先到者成功，后到者拿到 409 GOVERNANCE_CONFLICT），
  // 而不是靠客户端重放同一个 key。原因见 governance/service.ts 的注释。
  //
  // `actorUserId` 取守卫写入的可信 context（`c.get('userId')`），不读任何请求头。

  router.post('/listings/:listingId/delist', async (c) => {
    const listingId = validatedTargetId(c, 'listingId')
    if (listingId instanceof Response) return listingId
    const input = GovernanceListingDelistInputSchema.safeParse(await c.req.json().catch(() => null))
    if (!input.success) return zodValidationFailure(c, input.error.issues)

    try {
      return c.json(
        await governance.delistListing(
          c.get('userId'),
          listingId,
          internalGovernanceInput(input.data),
        ),
        200,
      )
    } catch (error) {
      return toGovernanceErrorResponse(c, error)
    }
  })

  router.post('/listings/:listingId/restore', async (c) => {
    const listingId = validatedTargetId(c, 'listingId')
    if (listingId instanceof Response) return listingId
    const input = GovernanceListingRestoreInputSchema.safeParse(
      await c.req.json().catch(() => null),
    )
    if (!input.success) return zodValidationFailure(c, input.error.issues)

    try {
      return c.json(
        await governance.restoreListing(
          c.get('userId'),
          listingId,
          internalGovernanceInput(input.data),
        ),
        200,
      )
    } catch (error) {
      return toGovernanceErrorResponse(c, error)
    }
  })

  router.post('/users/:userId/restrict-publish', async (c) => {
    const userId = validatedTargetId(c, 'userId')
    if (userId instanceof Response) return userId
    const input = GovernanceRestrictInputSchema.safeParse(await c.req.json().catch(() => null))
    if (!input.success) return zodValidationFailure(c, input.error.issues)

    try {
      return c.json(
        await governance.restrictPublish(
          c.get('userId'),
          userId,
          internalGovernanceInput(input.data),
        ),
        200,
      )
    } catch (error) {
      return toGovernanceErrorResponse(c, error)
    }
  })

  router.post('/users/:userId/ban', async (c) => {
    const userId = validatedTargetId(c, 'userId')
    if (userId instanceof Response) return userId
    const input = GovernanceRestrictInputSchema.safeParse(await c.req.json().catch(() => null))
    if (!input.success) return zodValidationFailure(c, input.error.issues)

    try {
      return c.json(
        await governance.ban(c.get('userId'), userId, internalGovernanceInput(input.data)),
        200,
      )
    } catch (error) {
      return toGovernanceErrorResponse(c, error)
    }
  })

  router.post('/users/:userId/lift-restriction', async (c) => {
    const userId = validatedTargetId(c, 'userId')
    if (userId instanceof Response) return userId
    const input = GovernanceLiftRestrictionInputSchema.safeParse(
      await c.req.json().catch(() => null),
    )
    if (!input.success) return zodValidationFailure(c, input.error.issues)

    try {
      return c.json(
        await governance.liftRestriction(
          c.get('userId'),
          userId,
          internalGovernanceInput(input.data),
        ),
        200,
      )
    } catch (error) {
      return toGovernanceErrorResponse(c, error)
    }
  })

  // 未匹配的 `/admin/*` 也走契约错误信封：Hono 默认返回 `text/plain` 的
  // `404 Not Found`，web 的 api-client 会把它归一成 `INTERNAL_ERROR`，客户端拿不到稳定错误码。
  //
  // 不用 `router.notFound(...)`：子应用的 notFound 不会经 `app.route('/admin', router)` 生效
  // （实测 unmatched 路径仍是 text/plain），所以用注册在最后、匹配任意方法任意路径的 catch-all。
  // 守卫在 `use('*')` 里先执行，因此该兜底只对「已过 requireAuth + requireAdmin」的请求生效。
  //
  // 代价：路径存在但方法不匹配（如 `POST /admin/users`）也落到这里拿 404。Hono 在本项目里本来
  // 也不会返回 405（改动前实测 `POST /admin/me` 同样是 404），因此这是既有语义，不是本次引入的回归。
  // #694 M2：聊天待审子路由必须注册在 catch-all 之前，否则会被 `all('*')` 吞成 404。
  if (options.chatModerationRouter) {
    router.route('/chat-moderation', options.chatModerationRouter)
  }
  if (options.adsRouter) router.route('/ads', options.adsRouter)
  if (options.wishModerationRouter) {
    router.route('/wishes/moderation', options.wishModerationRouter)
  }
  if (options.profileModerationRouter) {
    router.route('/profile/moderation', options.profileModerationRouter)
  }
  if (options.reviewModerationRouter) {
    router.route('/reviews/moderation', options.reviewModerationRouter)
  }
  if (options.legacyMediaRouter) {
    router.route('/legacy-media/audit', options.legacyMediaRouter)
  }
  router.all('*', (c) => c.json(errorBody('ADMIN_NOT_FOUND', '目标不存在'), 404))

  return router
}
