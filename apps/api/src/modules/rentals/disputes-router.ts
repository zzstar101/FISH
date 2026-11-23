import {
  RentalDisputeAttachmentConfirmRequestSchema,
  RentalDisputeAttachmentPresignRequestSchema,
  RentalDisputeCreateInputSchema,
  RentalDisputeEvidenceInputSchema,
  RentalDisputeMineQuerySchema,
} from '@fish/contracts/rentals/disputes'
import { errorBody, validationDetails } from '@fish/contracts/system/error'
import { decodePublicId, isPublicId, PUBLIC_ID_PREFIX } from '@fish/shared/public-id'
import type { Context } from 'hono'
import { Hono } from 'hono'
import type { RestrictionGuard } from '../governance/guard'
import type { RentalDisputeService } from './disputes-service'
import { RentalDisputeServiceError } from './disputes-service'

type RentalDisputesVariables = { userId: string }
type RentalDisputesContext = Context<{ Variables: RentalDisputesVariables }>

/**
 * 租赁争议路由（#710 RNT-06）：只做「解析 + 校验 + 调 service + 映射错误」。
 *
 * 管理端三条路径不在这里，在 `modules/admin/router.ts`（`/admin/rental-disputes*`），
 * 与其它管理端点共用 `requireAdmin` 守卫，共享同一个 service 实例。
 */
export type RentalDisputesRouterOptions = {
  service: RentalDisputeService
  /** 写接口先过治理守卫（封禁用户不能发起争议 / 传附件），读接口不挂。 */
  guard: RestrictionGuard
  getUserId: (context: RentalDisputesContext) => string
}

async function readJson(c: Context): Promise<unknown> {
  try {
    return await c.req.json()
  } catch {
    return null
  }
}

function fail(error: unknown, c: Context): Response | undefined {
  if (error instanceof RentalDisputeServiceError) {
    return c.json(errorBody(error.code, error.message), error.status)
  }
  return undefined
}

/**
 * 路径里的争议 id 必须是规范 `rdp_` 公开 ID；否则与「不存在」同码 404。
 * 用同一句话、同一状态码，避免外人用错误码枚举争议是否存在。
 */
function requireDisputeId(c: Context): string {
  const raw = c.req.param('disputeId')
  if (!raw || !isPublicId(PUBLIC_ID_PREFIX.rentalDispute, raw)) {
    throw new RentalDisputeServiceError('RENTAL_DISPUTE_NOT_FOUND', 404, '租赁争议不存在')
  }
  return decodePublicId(PUBLIC_ID_PREFIX.rentalDispute, raw)
}

function validationFailure(
  c: Context,
  issues: readonly { path: readonly PropertyKey[]; message: string }[],
): Response {
  return c.json(errorBody('VALIDATION_FAILED', '请求参数不合法', validationDetails(issues)), 422)
}

export function createRentalDisputesRouter(options: RentalDisputesRouterOptions) {
  const { service } = options
  const router = new Hono<{ Variables: RentalDisputesVariables }>()

  /**
   * 发起争议**不挂 `guard.write`**（#710 审查 P1-3）。
   *
   * `guard.write` 对生效中的 `BAN` 一律 403，而受控归还（`/rental-orders/:id/handover/*`）
   * 完全不挂 guard —— 结果是「封禁用户能归还物品，却不能把损坏/押金问题提成争议」，
   * 与 M0 冻结的「已有订单仍可读取并完成归还/申诉」直接冲突。
   *
   * 争议本身只写争议行与审计行、不改变履约事实、不产生新的占用，不构成新增业务风险；
   * 账号资格（`ACTIVE` + 教育邮箱）仍由 `createDispute` 内部的订单归属与履约事实判定兜住。
   */
  router.post('/', async (c) => {
    const parsed = RentalDisputeCreateInputSchema.safeParse(await readJson(c))
    if (!parsed.success) return validationFailure(c, parsed.error.issues)

    try {
      const response = await service.createDispute(options.getUserId(c), {
        orderId: decodePublicId(PUBLIC_ID_PREFIX.rentalOrder, parsed.data.orderId),
        type: parsed.data.type,
        detailText: parsed.data.detailText ?? null,
      })
      // 重复提交同方向同订单返回 200 + `created: false`（不是 409）：超时重试对客户端无感。
      return c.json(response, response.created ? 201 : 200)
    } catch (error) {
      return fail(error, c) ?? Promise.reject(error)
    }
  })

  // `mine` 必须注册在 `/:disputeId` 之前：否则会被当成一个 id 解析而 404。
  router.get('/mine', async (c) => {
    const parsed = RentalDisputeMineQuerySchema.safeParse(c.req.query())
    if (!parsed.success) return validationFailure(c, parsed.error.issues)

    try {
      return c.json(await service.listMine(options.getUserId(c), parsed.data), 200)
    } catch (error) {
      return fail(error, c) ?? Promise.reject(error)
    }
  })

  router.get('/:disputeId', async (c) => {
    try {
      return c.json(await service.getDispute(options.getUserId(c), requireDisputeId(c)), 200)
    } catch (error) {
      return fail(error, c) ?? Promise.reject(error)
    }
  })

  // 撤回同理：被限制的用户必须能撤回自己发起的争议（释放对方举证义务）。
  router.post('/:disputeId/withdraw', async (c) => {
    try {
      return c.json(await service.withdrawDispute(options.getUserId(c), requireDisputeId(c)), 200)
    } catch (error) {
      return fail(error, c) ?? Promise.reject(error)
    }
  })

  router.post('/:disputeId/attachments/presign', options.guard.write, async (c) => {
    const parsed = RentalDisputeAttachmentPresignRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) return validationFailure(c, parsed.error.issues)

    try {
      return c.json(
        await service.presignAttachment(options.getUserId(c), requireDisputeId(c), parsed.data),
        200,
      )
    } catch (error) {
      return fail(error, c) ?? Promise.reject(error)
    }
  })

  router.post('/:disputeId/attachments', options.guard.write, async (c) => {
    const parsed = RentalDisputeAttachmentConfirmRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) return validationFailure(c, parsed.error.issues)

    try {
      const response = await service.confirmAttachment(
        options.getUserId(c),
        requireDisputeId(c),
        parsed.data,
      )
      return c.json(response, response.created ? 201 : 200)
    } catch (error) {
      return fail(error, c) ?? Promise.reject(error)
    }
  })

  router.post('/:disputeId/evidence-messages', options.guard.write, async (c) => {
    const parsed = RentalDisputeEvidenceInputSchema.safeParse(await readJson(c))
    if (!parsed.success) return validationFailure(c, parsed.error.issues)

    try {
      const response = await service.addEvidence(options.getUserId(c), requireDisputeId(c), {
        messageId: decodePublicId(PUBLIC_ID_PREFIX.message, parsed.data.messageId),
      })
      return c.json(response, response.created ? 201 : 200)
    } catch (error) {
      return fail(error, c) ?? Promise.reject(error)
    }
  })

  return router
}

export type RentalDisputesRouter = ReturnType<typeof createRentalDisputesRouter>
