import type { Db } from '@fish/db/client'
import type { MiddlewareHandler } from 'hono'
import type { LatencyRecorder } from '../../observability/latency'
import { createAdminAdsRouter } from '../ads/router'
import type { createAdsService } from '../ads/service'
import type { AuthVariables } from '../auth/middleware'
import { createDisputesRouter } from '../disputes/router'
import { createDisputeService } from '../disputes/service'
import { createSqlDisputeStore, type DisputeNotificationWriter } from '../disputes/store'
import { createFeedbackRouter } from '../feedback/router'
import { createFeedbackService } from '../feedback/service'
import { createSqlFeedbackStore } from '../feedback/store'
import type { RestrictionGuard } from '../governance/guard'
import type { GovernanceService } from '../governance/service'
import { createLegacyMediaAuditRouter } from '../legacy-media/moderation-router'
import { createLegacyMediaAuditService } from '../legacy-media/moderation-service'
import { createSqlLegacyMediaAuditStore } from '../legacy-media/moderation-store'
import { createChatModerationRouter } from '../moderation/chat-router'
import type { ChatModerationService } from '../moderation/chat-service'
import { createLegacyMediaAuditSettlement } from '../moderation/legacy-media-settlement'
import { createSqlModerationStore } from '../moderation/store'
import { createProfileModerationRouter } from '../profile/moderation-router'
import type { ProfileModerationService } from '../profile/moderation-service'
import { createRentalDisputesRouter } from '../rentals/disputes-router'
import { createRentalDisputeService } from '../rentals/disputes-service'
import {
  createSqlRentalDisputeStore,
  type RentalDisputeNotificationWriter,
} from '../rentals/disputes-store'
import { createReportsRouter } from '../reports/router'
import { createReportService } from '../reports/service'
import { createSqlReportStore } from '../reports/store'
import { createReviewModerationRouter } from '../transaction-reviews/moderation-router'
import type { ReviewModerationService } from '../transaction-reviews/moderation-service'
import { createListingMediaSettlement } from '../uploads/listing-media-settlement'
import type { MediaStorage } from '../uploads/storage'
import { createWishModerationRouter } from '../wishes/moderation-router'
import type { WishModerationService } from '../wishes/moderation-service'
import { createRequireAdmin } from './middleware'
import { createAdminRouter } from './router'
import { createAdminService, type RecommendationProcessMetrics } from './service'
import { createSqlAdminStore } from './store'

/**
 * Admin 模块装配入口（#73）：`app.ts` 只负责 `app.route('/admin', admin.router)`。
 *
 * - 与普通 API 同进程、同数据库；代码按模块隔离，`apps/api/src/modules/admin/**` 只依赖
 *   公开的 auth 上下文（requireAuth）与共享 storage，不直接修改其他 Domain 的内部状态。
 * - 两道守卫在 router 内 `use('*')` 应用：先 `requireAuth`（401），再 `requireAdmin`（403）。
 * - storage 复用 app.ts 创建的唯一实例，「公开 URL 怎么拼」只允许一个实现（与 #6 一致）。
 * - 举报的 Admin 端点复用一个 reports store/service 实例（用户端路由在 app.ts 独立挂载，
 *   共用同一个 service 才能保证「用户提交后立刻能在队列里看到」)。
 */
export function createAdminModule(options: {
  db: Db
  ads?: ReturnType<typeof createAdsService>
  storage: MediaStorage
  requireAuth: MiddlewareHandler<{ Variables: AuthVariables }>
  governance: GovernanceService
  guard: RestrictionGuard
  /**
   * 进程内延迟采样（#323 R6）：与推荐 router 共用 `app.ts` 创建的**同一个**实例——
   * 写侧记样本、读侧出分位数。缺省时 admin service 自建空实例（测试场景）。
   */
  latency?: LatencyRecorder
  /** 推荐埋点的进程内计数（#323 R6，PR-2 注入）：传**读取函数**（`() => recorder.snapshot()`），
   * 而不是启动时的一份快照——否则端点会永远返回 0。 */
  recommendationProcessMetrics?: () => RecommendationProcessMetrics
  /**
   * 争议进展通知（#465）。**在争议状态变更的同一事务里**写入（执行器就是那个事务），
   * 不是 best-effort 旁路：结论提交后写通知失败会让当事人永久收不到结果，而库里没有
   * outbox 可以补投（冻结口径）。接线层决定「通知怎么写」，本模块只透传。
   */
  notifyDispute?: DisputeNotificationWriter
  /** 租赁争议进展通知（#710）：与争议状态变更同事务写入。 */
  notifyRentalDispute?: RentalDisputeNotificationWriter
  /**
   * 聊天待审队列（#694 M2）。app.ts 传同一个 service 实例；未传（旧测试/裁剪部署）时
   * 不挂载 /admin/chat-moderation，其它管理端点不受影响。
   */
  chatModeration?: ChatModerationService
  /** 许愿墙待审（#694 M5）；未传时不挂载 /admin/wishes/moderation。 */
  wishModeration?: WishModerationService
  /** 用户资料（昵称/签名/头像）待审（#694 M5）；未传时不挂载 /admin/profile/moderation。 */
  profileModeration?: ProfileModerationService
  /** 交易评价图片待审（#694 M5c）；未传时不挂载 /admin/reviews/moderation。 */
  reviewModeration?: ReviewModerationService
}) {
  // #286 复审 blocker 1：管理员对 REVIEW 商品的 ALLOW/BLOCK 必须同时结算它引用的审核中图片，
  // 否则人工放行会被卖家下一次「不改图」的文本编辑重新压回人工队列。钩子从 uploads 域注入，
  // moderation 域只负责在决策事务里调用它（见 modules/moderation/store.ts 的 decideWithin）。
  const moderation = createSqlModerationStore(options.db, {
    settleListingMedia: createListingMediaSettlement({ storage: options.storage }),
    // #694 审查 P1-3：商品人工结论与存量图片补审结论同事务同步。
    settleLegacyMediaAudit: createLegacyMediaAuditSettlement(),
  })
  const store = createSqlAdminStore(options.db, moderation)
  const requireAdmin = createRequireAdmin({ store })
  const reportStore = createSqlReportStore(options.db)
  const reportsService = createReportService(reportStore)
  // 争议（#465）与举报同一姿态：用户端与管理端共用一个 store/service 实例，
  // 可见性口径与状态机只有一套真相。
  const disputesService = createDisputeService({
    store: createSqlDisputeStore(options.db, { notify: options.notifyDispute }),
    storage: options.storage,
  })
  // 租赁争议（#710）同姿态：用户端与管理端共用一个 store/service 实例。
  const rentalDisputesService = createRentalDisputeService({
    store: createSqlRentalDisputeStore(options.db, options.notifyRentalDispute),
    storage: options.storage,
  })
  // 意见反馈（#463）同一姿态：用户端与管理端共用一个 service 实例。
  const feedbackService = createFeedbackService(createSqlFeedbackStore(options.db))
  const service = createAdminService({
    store,
    storage: options.storage,
    latency: options.latency,
    recommendationProcessMetrics: options.recommendationProcessMetrics,
  })
  const router = createAdminRouter({
    service,
    reportsService,
    disputesService,
    rentalDisputesService,
    feedbackService,
    requireAuth: options.requireAuth,
    requireAdmin,
    governance: options.governance,
    // 控制器自带鉴权守卫；父 router 的 `use('*')` 也会先跑一遍，双层等价于其它 /admin 端点。
    storage: options.storage,
    chatModerationRouter: options.chatModeration
      ? createChatModerationRouter({
          service: options.chatModeration,
          storage: options.storage,
          requireAuth: options.requireAuth,
          requireAdmin,
        })
      : undefined,
    adsRouter: options.ads ? createAdminAdsRouter(options.ads) : undefined,
    wishModerationRouter: options.wishModeration
      ? createWishModerationRouter({
          service: options.wishModeration,
          requireAuth: options.requireAuth,
          requireAdmin,
        })
      : undefined,
    profileModerationRouter: options.profileModeration
      ? createProfileModerationRouter({
          service: options.profileModeration,
          requireAuth: options.requireAuth,
          requireAdmin,
        })
      : undefined,
    reviewModerationRouter: options.reviewModeration
      ? createReviewModerationRouter({
          service: options.reviewModeration,
          storage: options.storage,
          requireAuth: options.requireAuth,
          requireAdmin,
        })
      : undefined,
    // #694 审查 P1-2：存量图片补审的人工队列（商品 / 评价 / 聊天来源统一入口）。
    legacyMediaRouter: createLegacyMediaAuditRouter({
      service: createLegacyMediaAuditService({
        store: createSqlLegacyMediaAuditStore(options.db),
      }),
      storage: options.storage,
      requireAuth: options.requireAuth,
      requireAdmin,
    }),
  })
  return {
    router,
    /**
     * 审核判定入口。`app.ts` 给飞书审核台的内部路由注入**同一个** service：机器人点「通过」
     * 与管理员在后台点「通过」必须走同一条事务（图片结算 / 通知 / 幂等 / 审计），
     * 不允许出现第二套判定逻辑。
     */
    service,
    /**
     * 举报 / 争议的 admin service 实例：`app.ts` 给飞书审核台注入同一份，卡片看到的就是
     * 后台队列里的同一批待处理项（只读；处理仍在后台填理由）。
     */
    reportsService,
    disputesService,
    /** 用户端举报路由（POST /reports、GET /reports/mine），由 app.ts 挂在 requireAuth 之后。 */
    reportsRouter: createReportsRouter({
      service: reportsService,
      guard: options.guard,
      // requireAuth 保证 userId 已注入；缺失时直接报错，
      // 而不是 `String(undefined)` 把字符串 "undefined" 写进 reporter_id。
      getUserId: (c) => {
        const userId = c.get('userId')
        if (!userId) throw new Error('reports 路由被调用时 userId 缺失（requireAuth 未生效）')
        return String(userId)
      },
    }),
    /** 用户端争议路由（#465），由 app.ts 挂在 requireAuth 之后。 */
    disputesRouter: createDisputesRouter({
      service: disputesService,
      guard: options.guard,
      getUserId: (c) => {
        const userId = c.get('userId')
        if (!userId) throw new Error('disputes 路由被调用时 userId 缺失（requireAuth 未生效）')
        return String(userId)
      },
    }),
    /** 用户端租赁争议路由（#710），由 app.ts 挂在 requireAuth 之后。 */
    rentalDisputesRouter: createRentalDisputesRouter({
      service: rentalDisputesService,
      guard: options.guard,
      getUserId: (c) => {
        const userId = c.get('userId')
        if (!userId)
          throw new Error('rental-disputes 路由被调用时 userId 缺失（requireAuth 未生效）')
        return String(userId)
      },
    }),
    /** 用户端反馈路由（#463），由 app.ts 挂在 requireAuth 之后。 */
    feedbackRouter: createFeedbackRouter({
      service: feedbackService,
      getUserId: (c) => {
        const userId = c.get('userId')
        if (!userId) throw new Error('feedback 路由被调用时 userId 缺失（requireAuth 未生效）')
        return String(userId)
      },
    }),
  }
}
