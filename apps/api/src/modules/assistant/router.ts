import { ASSISTANT_ROUTES } from '@fish/contracts/assistant/routes'
import { AssistantSendMessageRequestSchema } from '@fish/contracts/assistant/schema'
import { errorBody, validationDetails } from '@fish/contracts/system/error'
import type { Context, MiddlewareHandler } from 'hono'
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import type { AuthVariables } from '../auth/middleware'
import type { RestrictionGuard } from '../governance/guard'
import { type AssistantService, AssistantServiceError } from './service'

export type AssistantRouterOptions = {
  service: AssistantService
  /** 端点整体要求登录：不能用 `router.use('*', requireAuth)`，本 router 挂在根路径会波及同进程其它路由。 */
  requireAuth: MiddlewareHandler<{ Variables: AuthVariables }>
  /** 治理守卫：发消息属写作用域（封禁用户不能烧模型额度）。 */
  guard: RestrictionGuard
}

async function readJson(c: Context): Promise<unknown> {
  try {
    return await c.req.json()
  } catch {
    return null
  }
}

function toErrorResponse(c: Context, error: unknown): Response {
  if (error instanceof AssistantServiceError) {
    return c.json(
      errorBody(error.code, error.message, undefined, error.retryAfterSeconds),
      error.status,
    )
  }
  throw error
}

/**
 * AI 助手 router。挂在根路径（`app.route('/', …)`），路径字面量只在契约的
 * `ASSISTANT_ROUTES` 里存在一处。
 */
export function createAssistantRouter(options: AssistantRouterOptions) {
  const router = new Hono<{ Variables: AuthVariables }>()

  router.post(ASSISTANT_ROUTES.sessions, options.requireAuth, async (c) => {
    const session = await options.service.createSession(c.get('userId'))
    return c.json(session, 201)
  })

  router.get(ASSISTANT_ROUTES.sessions, options.requireAuth, async (c) => {
    const sessions = await options.service.listSessions(c.get('userId'))
    return c.json({ sessions }, 200)
  })

  router.get(ASSISTANT_ROUTES.sessionMessages, options.requireAuth, async (c) => {
    try {
      const messages = await options.service.listMessages(c.get('userId'), c.req.param('id'))
      return c.json({ messages }, 200)
    } catch (error) {
      return toErrorResponse(c, error)
    }
  })

  router.post(
    ASSISTANT_ROUTES.sessionMessages,
    options.requireAuth,
    options.guard.write,
    async (c) => {
      const parsed = AssistantSendMessageRequestSchema.safeParse(await readJson(c))
      if (!parsed.success) {
        return c.json(
          errorBody('VALIDATION_FAILED', '请求参数不合法', validationDetails(parsed.error.issues)),
          422,
        )
      }
      try {
        const body = await options.service.sendMessage({
          userId: c.get('userId'),
          sessionId: c.req.param('id'),
          content: parsed.data.content,
        })
        return c.json(body, 200)
      } catch (error) {
        return toErrorResponse(c, error)
      }
    },
  )

  // 流式问答（真·SSE）：逐 token 推 delta，结束推 done（含卡片/动作），失败推 error。
  router.post(
    ASSISTANT_ROUTES.sessionMessagesStream,
    options.requireAuth,
    options.guard.write,
    async (c) => {
      const parsed = AssistantSendMessageRequestSchema.safeParse(await readJson(c))
      if (!parsed.success) {
        return c.json(
          errorBody('VALIDATION_FAILED', '请求参数不合法', validationDetails(parsed.error.issues)),
          422,
        )
      }
      const userId = c.get('userId')
      const sessionId = c.req.param('id')
      const content = parsed.data.content
      return streamSSE(c, async (stream) => {
        try {
          const body = await options.service.sendMessage(
            { userId, sessionId, content },
            (delta) => {
              void stream.writeSSE({ event: 'delta', data: JSON.stringify({ delta }) })
            },
          )
          await stream.writeSSE({ event: 'done', data: JSON.stringify(body) })
        } catch (error) {
          if (error instanceof AssistantServiceError) {
            await stream.writeSSE({
              event: 'error',
              data: JSON.stringify({
                code: error.code,
                status: error.status,
                message: error.message,
              }),
            })
          } else {
            await stream.writeSSE({
              event: 'error',
              data: JSON.stringify({ code: 'INTERNAL', status: 500, message: '服务异常' }),
            })
          }
        }
      })
    },
  )

  router.delete(ASSISTANT_ROUTES.session, options.requireAuth, async (c) => {
    try {
      await options.service.deleteSession(c.get('userId'), c.req.param('id'))
      return c.json({ ok: true }, 200)
    } catch (error) {
      return toErrorResponse(c, error)
    }
  })

  router.get(ASSISTANT_ROUTES.listingComments, options.requireAuth, async (c) => {
    try {
      const comments = await options.service.commentListing(c.req.param('id'), c.get('userId'))
      return c.json({ comments }, 200)
    } catch (error) {
      return toErrorResponse(c, error)
    }
  })

  return router
}
