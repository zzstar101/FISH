import { GROWTH_ROUTES } from '@fish/contracts/growth/routes'
import {
  GrowthCheckinRequestSchema,
  GrowthLedgerQuerySchema,
  UpdateGrowthAppearanceSchema,
} from '@fish/contracts/growth/schema'
import { errorBody, validationDetails } from '@fish/contracts/system/error'
import { Hono, type MiddlewareHandler } from 'hono'
import type { AuthVariables } from '../auth/middleware'
import type { RestrictionGuard } from '../governance/guard'
import { CosmeticError } from './appearance'
import { GrowthAccountUnavailable } from './errors'
import { type createGrowthService, decodeGrowthLedgerCursor } from './service'

export function createGrowthRouter({
  service,
  requireAuth,
  guard,
}: {
  service: ReturnType<typeof createGrowthService>
  requireAuth: MiddlewareHandler<{ Variables: AuthVariables }>
  guard: RestrictionGuard
}) {
  const app = new Hono<{ Variables: AuthVariables }>()

  app.get(GROWTH_ROUTES.overview, requireAuth, async (c) =>
    c.json(await service.overview(c.get('userId')), 200),
  )
  app.post(GROWTH_ROUTES.checkin, requireAuth, guard.write, async (c) => {
    const parsed = GrowthCheckinRequestSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) {
      return c.json(
        errorBody('VALIDATION_FAILED', '请求参数不合法', validationDetails(parsed.error.issues)),
        422,
      )
    }
    try {
      return c.json(await service.checkin(c.get('userId')), 200)
    } catch (error) {
      if (error instanceof GrowthAccountUnavailable) {
        return c.json(errorBody('ACCOUNT_DELETION_PENDING', error.message), 403)
      }
      throw error
    }
  })
  app.get(GROWTH_ROUTES.ledger, requireAuth, async (c) => {
    const parsed = GrowthLedgerQuerySchema.safeParse(c.req.query())
    if (!parsed.success) {
      return c.json(
        errorBody('VALIDATION_FAILED', '请求参数不合法', validationDetails(parsed.error.issues)),
        422,
      )
    }
    const { limit, cursor } = parsed.data
    const decoded = cursor === undefined ? null : decodeGrowthLedgerCursor(cursor)
    if (cursor !== undefined && decoded === null) {
      return c.json(
        errorBody('VALIDATION_FAILED', '游标不合法', [{ field: 'cursor', message: '游标不合法' }]),
        422,
      )
    }
    return c.json(await service.ledger(c.get('userId'), limit, decoded), 200)
  })

  app.get(GROWTH_ROUTES.cosmetics, requireAuth, async (c) =>
    c.json(await service.cosmetics(c.get('userId')), 200),
  )
  app.patch(GROWTH_ROUTES.appearance, requireAuth, guard.write, async (c) => {
    const parsed = UpdateGrowthAppearanceSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) {
      return c.json(
        errorBody('VALIDATION_FAILED', '请求参数不合法', validationDetails(parsed.error.issues)),
        422,
      )
    }
    try {
      return c.json(await service.updateAppearance(c.get('userId'), parsed.data), 200)
    } catch (error) {
      if (error instanceof CosmeticError)
        return c.json(errorBody(error.code, error.message), error.status)
      if (error instanceof GrowthAccountUnavailable) {
        return c.json(errorBody('ACCOUNT_DELETION_PENDING', error.message), 403)
      }
      throw error
    }
  })

  return app
}
