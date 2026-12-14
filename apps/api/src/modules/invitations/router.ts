import { INVITATION_ROUTES } from '@fish/contracts/invitations/routes'
import {
  InviteAcceptInputSchema,
  MyInviteRecordsQuerySchema,
} from '@fish/contracts/invitations/schema'
import { errorBody, validationDetails } from '@fish/contracts/system/error'
import type { Context, MiddlewareHandler } from 'hono'
import { Hono } from 'hono'
import type { AuthVariables } from '../auth/middleware'
import type { RestrictionGuard } from '../governance/guard'
import { createTokenBucketLimiter } from '../recommendation/rate-limit'
import { type InvitationService, InvitationServiceError } from './service'

export type InvitationsRouterOptions = {
  service: InvitationService
  requireAuth: MiddlewareHandler<{ Variables: AuthVariables }>
  guard: RestrictionGuard
  resolveClientIp?: (c: Context) => string | null
}

function toErrorResponse(c: Context, error: unknown): Response {
  if (error instanceof InvitationServiceError) {
    return c.json(errorBody(error.code, error.message), error.status)
  }
  throw error
}

const RESOLVE_PATH = INVITATION_ROUTES.resolve(':code')
const ACCEPT_PATH = INVITATION_ROUTES.accept
const MY_SUMMARY_PATH = INVITATION_ROUTES.mySummary
const MY_RECORDS_PATH = INVITATION_ROUTES.myRecords

export function createInvitationsRouter(options: InvitationsRouterOptions) {
  const router = new Hono<{ Variables: AuthVariables }>()
  // 防暴力枚举 8 位邀请码：匿名预览与接受邀请各自独立令牌桶
  const resolveLimiter = createTokenBucketLimiter({
    capacity: 30,
    refillPerSecond: 1,
    maxSubjects: 10_000,
  })
  const acceptLimiter = createTokenBucketLimiter({
    capacity: 10,
    refillPerSecond: 0.2,
    maxSubjects: 10_000,
  })

  // 1. 匿名预览邀请码（邀请链接落地页使用）
  router.get(RESOLVE_PATH, async (c) => {
    const ip = options.resolveClientIp?.(c) ?? 'unattributed'
    if (!resolveLimiter.take(`resolve:${ip}`).allowed) {
      return c.json(errorBody('RATE_LIMITED', '请求过于频繁，请稍后再试'), 429)
    }
    try {
      return c.json(await options.service.resolveCode(c.req.param('code') ?? ''), 200)
    } catch (error) {
      return toErrorResponse(c, error)
    }
  })

  // 2. 获取我的邀请码、链接与双口径统计
  router.get(MY_SUMMARY_PATH, options.requireAuth, async (c) => {
    try {
      const me = c.get('me')
      return c.json(await options.service.getMySummary(c.get('userId'), me.authStatus), 200)
    } catch (error) {
      return toErrorResponse(c, error)
    }
  })

  // 3. 分页查询我邀请的好友列表
  router.get(MY_RECORDS_PATH, options.requireAuth, async (c) => {
    const parsed = MyInviteRecordsQuerySchema.safeParse(c.req.query())
    if (!parsed.success) {
      return c.json(
        errorBody('VALIDATION_FAILED', '请求参数不合法', validationDetails(parsed.error.issues)),
        422,
      )
    }
    try {
      return c.json(await options.service.listMyRecords(c.get('userId'), parsed.data), 200)
    } catch (error) {
      return toErrorResponse(c, error)
    }
  })

  // 4. 填写邀请码或通过链接登录后绑定邀请关系
  router.post(ACCEPT_PATH, options.requireAuth, options.guard.write, async (c) => {
    const userId = c.get('userId')
    if (!acceptLimiter.take(`accept:${userId}`).allowed) {
      return c.json(errorBody('RATE_LIMITED', '尝试次数过多，请稍后再试'), 429)
    }
    const parsed = InviteAcceptInputSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) {
      return c.json(
        errorBody('VALIDATION_FAILED', '请求参数不合法', validationDetails(parsed.error.issues)),
        422,
      )
    }
    try {
      const result = await options.service.accept(userId, parsed.data)
      return c.json(result, result.created ? 201 : 200)
    } catch (error) {
      return toErrorResponse(c, error)
    }
  })

  return router
}
