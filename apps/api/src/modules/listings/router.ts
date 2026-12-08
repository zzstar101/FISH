import {
  ListingCreateInputSchema,
  ListingFeedQuerySchema,
  ListingIdSchema,
  ListingNoSchema,
  ListingRelistInputSchema,
  ListingUpdateInputSchema,
} from '@fish/contracts/listings/schema'
import { errorBody, validationDetails } from '@fish/contracts/system/error'
import { decodePublicId, PUBLIC_ID_PREFIX } from '@fish/shared/public-id'
import type { Context, MiddlewareHandler } from 'hono'
import { Hono } from 'hono'
import type { AuthVariables } from '../auth/middleware'
import type { RestrictionGuard } from '../governance/guard'
import { type ListingNumberLookup, ListingNumberLookupError } from './number-lookup'
import { type ListingService, ListingServiceError } from './service'

export type ListingsRouterOptions = {
  service: ListingService
  /**
   * 写接口的登录守卫，由 `auth` 模块提供（#6 契约 §0.2：读公开、写必须登录）。
   *
   * 不能用 `router.use('*', requireAuth)`：那会把 `GET /listings` 也变成 401，
   * 直接违背契约里"匿名可浏览与搜索"的约定。
   */
  requireAuth: MiddlewareHandler<{ Variables: AuthVariables }>
  /** 读接口的**可选**身份：匿名返回 null。用于 `isOwner`、`sellerId` 过滤与 OFFLINE 可见性。 */
  resolveViewerId: (c: Context) => Promise<string | null>
  resolveClientIp: (c: Context) => string | null
  numberLookup: ListingNumberLookup
  guard: RestrictionGuard
  /**
   * #514「必须已绑定手机号」门禁（`auth/require-phone.ts`）：只挂新建、重新上架（online）与再次上架
   * （relist）三处，顺序 `requireAuth → requirePhone → guard.publish`。编辑 / 下架 / 删除不挂。
   */
  requirePhone: MiddlewareHandler<{ Variables: AuthVariables }>
}

/** JSON 解析失败（空体 / 非 JSON）按参数不合法处理，而不是让 Hono 抛 500。 */
async function readJson(c: Context): Promise<unknown> {
  try {
    return await c.req.json()
  } catch {
    return null
  }
}

function zodValidationFailure(
  c: Context,
  issues: readonly { path: readonly PropertyKey[]; message: string }[],
) {
  return c.json(errorBody('VALIDATION_FAILED', '请求参数不合法', validationDetails(issues)), 422)
}

/**
 * 路径参数 `:id` 必须是合法 UUID。
 *
 * 不校验的话，非 UUID 会被绑到 `listings.id`（uuid 列）上，PostgreSQL 直接报
 * `invalid input syntax for type uuid` → 500；而契约 §3 要求"id 不存在"是 404。
 * 这条路径**任何匿名请求都能稳定触发**，所以必须显式校验，不能靠 SQL 兜底。
 */
function requireListingId(c: Context): string {
  const raw = c.req.param('id') ?? ''
  if (!ListingIdSchema.safeParse(raw).success) {
    throw new ListingServiceError(404, 'LISTING_NOT_FOUND', '商品不存在或不可见')
  }
  return decodePublicId(PUBLIC_ID_PREFIX.listing, raw)
}

/** 业务异常 → 契约错误信封；其它异常继续上抛给 `app.onError`。 */
function toErrorResponse(c: Context, error: unknown): Response {
  if (error instanceof ListingServiceError) {
    return c.json(errorBody(error.code, error.message, error.details), error.status)
  }
  if (error instanceof ListingNumberLookupError) {
    // 429 的剩余秒数走结构化字段（契约 §4.2 / #141），header 只是给中间层的兜底提示。
    if (error.retryAfterSeconds !== undefined) {
      c.header('Retry-After', String(error.retryAfterSeconds))
    }
    return c.json(
      errorBody(error.code, error.message, undefined, error.retryAfterSeconds),
      error.status,
    )
  }
  throw error
}

export function createListingsRouter(options: ListingsRouterOptions) {
  const { service } = options
  const router = new Hono<{ Variables: AuthVariables }>()

  // —— 读接口：匿名可用（契约 §0.2 / §2.1 / §2.2）——

  router.get('/', async (c) => {
    const parsed = ListingFeedQuerySchema.safeParse(c.req.query())
    if (!parsed.success) return zodValidationFailure(c, parsed.error.issues)

    try {
      const viewerId = await options.resolveViewerId(c)
      const clientIp = viewerId ? null : options.resolveClientIp(c)
      return c.json(
        await service.listFeed(
          viewerId,
          {
            ...parsed.data,
            sellerId: parsed.data.sellerId
              ? decodePublicId(PUBLIC_ID_PREFIX.user, parsed.data.sellerId)
              : undefined,
          },
          { clientIp },
        ),
        200,
      )
    } catch (error) {
      return toErrorResponse(c, error)
    }
  })

  router.get('/by-number/:listingNo', async (c) => {
    const parsed = ListingNoSchema.safeParse(c.req.param('listingNo'))
    if (!parsed.success) return zodValidationFailure(c, parsed.error.issues)
    try {
      const viewerId = await options.resolveViewerId(c)
      return c.json(
        await options.numberLookup.lookup(
          parsed.data,
          viewerId,
          viewerId ? null : options.resolveClientIp(c),
        ),
        200,
      )
    } catch (error) {
      return toErrorResponse(c, error)
    }
  })

  router.get('/:id', async (c) => {
    try {
      const id = requireListingId(c)
      const viewerId = await options.resolveViewerId(c)
      return c.json(await service.getDetail(viewerId, id), 200)
    } catch (error) {
      return toErrorResponse(c, error)
    }
  })

  // —— 写接口：全部要求登录 ——

  router.post('/', options.requireAuth, options.requirePhone, options.guard.publish, async (c) => {
    const parsed = ListingCreateInputSchema.safeParse(await readJson(c))
    if (!parsed.success) return zodValidationFailure(c, parsed.error.issues)

    try {
      const result = await service.createListing(c.get('userId'), parsed.data)
      // 命中 5 秒去重窗口时返回 200（同一个商品），首次创建才是 201（契约 §2.3）。
      return c.json(result.detail, result.created ? 201 : 200)
    } catch (error) {
      return toErrorResponse(c, error)
    }
  })

  router.patch('/:id', options.requireAuth, options.guard.publish, async (c) => {
    const parsed = ListingUpdateInputSchema.safeParse(await readJson(c))
    if (!parsed.success) return zodValidationFailure(c, parsed.error.issues)

    try {
      const id = requireListingId(c)
      return c.json(await service.updateListing(c.get('userId'), id, parsed.data), 200)
    } catch (error) {
      return toErrorResponse(c, error)
    }
  })

  router.post('/:id/offline', options.requireAuth, options.guard.publish, async (c) => {
    try {
      const id = requireListingId(c)
      return c.json(await service.transition(c.get('userId'), id, 'OFFLINE'), 200)
    } catch (error) {
      return toErrorResponse(c, error)
    }
  })

  router.post(
    '/:id/online',
    options.requireAuth,
    options.requirePhone,
    options.guard.publish,
    async (c) => {
      try {
        const id = requireListingId(c)
        return c.json(await service.transition(c.get('userId'), id, 'ACTIVE'), 200)
      } catch (error) {
        return toErrorResponse(c, error)
      }
    },
  )

  router.post(
    '/:id/relist',
    options.requireAuth,
    options.requirePhone,
    options.guard.publish,
    async (c) => {
      // 空体或 `{}` 都合法；任何多余字段（尤其 objectKeys）按 422 拒绝。
      // 注意不能把「非法 JSON」和「空体」都当成 {}，否则坏请求会被静默接受。
      const raw = await c.req.text()
      let body: unknown = {}
      if (raw.trim() !== '') {
        try {
          body = JSON.parse(raw)
        } catch {
          return zodValidationFailure(c, [{ path: [], message: '请求体不是合法 JSON' }])
        }
      }
      const parsed = ListingRelistInputSchema.safeParse(body)
      if (!parsed.success) return zodValidationFailure(c, parsed.error.issues)

      try {
        const id = requireListingId(c)
        const result = await service.relistListing(c.get('userId'), id)
        return c.json(result.detail, result.created ? 201 : 200)
      } catch (error) {
        return toErrorResponse(c, error)
      }
    },
  )

  // 物理删除（Owner 2026-09-28 拍板）：只对「不过审」且无交易记录的商品开放，口径见
  // `service.deleteListing` / `store.deleteListingAtomic`。204 无响应体 —— 客户端成功后
  // 本地移除该卡片，没有需要回读的状态。
  router.delete('/:id', options.requireAuth, options.guard.publish, async (c) => {
    try {
      const id = requireListingId(c)
      await service.deleteListing(c.get('userId'), id)
      return c.body(null, 204)
    } catch (error) {
      return toErrorResponse(c, error)
    }
  })

  return router
}

export type ListingsRouter = ReturnType<typeof createListingsRouter>
