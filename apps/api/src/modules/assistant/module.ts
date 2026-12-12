import type { Db } from '@fish/db/client'
import type { AiAssistantEnv } from '@fish/shared/env'
import type { MiddlewareHandler } from 'hono'
import type { AuthVariables } from '../auth/middleware'
import type { RestrictionGuard } from '../governance/guard'
import { createAssistantProvider } from './provider'
import { createAssistantRouter } from './router'
import { createAssistantService } from './service'
import { createSqlAssistantStore } from './store'

/**
 * AI 助手模块装配入口：`app.ts` 只负责接线。
 *
 * `env` 为 null = 进程未注入助手上游配置（`AI_ASSISTANT_*`）：模块照常挂载，
 * 发消息返回 503 `ASSISTANT_NOT_CONFIGURED`，会话的增删查不受影响。这样新功能
 * 可以先随主干上线、再由部署侧配上游打开，不让未配环境的环境连不上服务；
 * 进程入口（index.ts）仍用 `loadAiAssistantEnv()` 做显式校验，配了就必须配对。
 */
export function createAssistantModule(options: {
  db: Db
  requireAuth: MiddlewareHandler<{ Variables: AuthVariables }>
  env: AiAssistantEnv | null
  guard: RestrictionGuard
}) {
  const router = createAssistantRouter({
    service: createAssistantService({
      store: createSqlAssistantStore(options.db),
      provider: options.env ? createAssistantProvider(options.env) : null,
    }),
    requireAuth: options.requireAuth,
    guard: options.guard,
  })
  return { router }
}
