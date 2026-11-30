import type { Db } from '@fish/db/client'
import type { AiPolishEnv } from '@fish/shared/env'
import type { MiddlewareHandler } from 'hono'
import type { AuthVariables } from '../auth/middleware'
import type { RestrictionGuard } from '../governance/guard'
import type { ConfirmedImageLookup } from '../uploads/media-objects'
import type { MediaStorage } from '../uploads/storage'
import { createDraftProvider } from './draft-provider'
import { createAiListingDraftService } from './draft-service'
import { createPolishProvider } from './provider'
import { createAiPolishRouter } from './router'
import { createAiPolishService } from './service'
import { createSqlAiPolishStore } from './store'

/**
 * AI 模块装配入口（#141 润色 / #735 图片识别草稿）：`app.ts` 只负责接线，
 * provider / store / service 的拼装在这里。两个功能共用同一个 store 实例——配额三桶按
 * `user_id` 共用，分两个实例也不会错，但没必要让“同一张表”出现两条装配路径。
 *
 * `env` 由进程入口用 `loadAiPolishEnv()` 校验后传入（transport 无默认值、缺配置启动即失败），
 * 所以这里不需要再兜一层配置检查——service 里的 503 只是运行期兜底。
 */
export function createAiPolishModule(options: {
  db: Db
  requireAuth: MiddlewareHandler<{ Variables: AuthVariables }>
  env: AiPolishEnv
  guard: RestrictionGuard
  images: ConfirmedImageLookup
  storage: MediaStorage
}) {
  const store = createSqlAiPolishStore(options.db)
  const router = createAiPolishRouter({
    service: createAiPolishService({
      store,
      provider: createPolishProvider(options.env),
      env: options.env,
    }),
    draftService: createAiListingDraftService({
      store,
      provider: createDraftProvider(options.env),
      env: options.env,
      images: options.images,
      storage: options.storage,
    }),
    requireAuth: options.requireAuth,
    guard: options.guard,
  })
  return { router }
}
