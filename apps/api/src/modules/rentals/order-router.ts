import {
  RentalOrderListQuerySchema,
  RentalOrderTermsVersionInputSchema,
} from '@fish/contracts/rentals/orders'
import { errorBody, validationDetails } from '@fish/contracts/system/error'
import { RentalOrderIdSchema } from '@fish/contracts/system/public-id'
import { decodePublicId, PUBLIC_ID_PREFIX } from '@fish/shared/public-id'
import { type Context, Hono, type MiddlewareHandler } from 'hono'
import type { AuthVariables } from '../auth/middleware'
import { RentalOrderError, type RentalOrderStore } from './order-store'

export function rentalOrderErrorResponse(c: Context, error: unknown) {
  if (error instanceof RentalOrderError) {
    if (error.status === 503) c.header('Retry-After', '1')
    return c.json(errorBody(error.code, error.message), error.status)
  }
  throw error
}

function requireOrderId(c: Context) {
  const parsed = RentalOrderIdSchema.safeParse(c.req.param('id'))
  if (!parsed.success) {
    throw new RentalOrderError(404, 'RENTAL_ORDER_NOT_FOUND', '租赁订单不存在或不可见')
  }
  return decodePublicId(PUBLIC_ID_PREFIX.rentalOrder, parsed.data)
}

export function createRentalOrdersRouter(options: {
  store: RentalOrderStore
  requireAuth: MiddlewareHandler<{ Variables: AuthVariables }>
}) {
  const router = new Hono<{ Variables: AuthVariables }>()
  router.use('*', options.requireAuth)
  router.onError((error, c) => rentalOrderErrorResponse(c, error))

  router.get('/', async (c) => {
    const parsed = RentalOrderListQuerySchema.safeParse(c.req.query())
    if (!parsed.success) {
      return c.json(
        errorBody('VALIDATION_FAILED', '请求参数不合法', validationDetails(parsed.error.issues)),
        422,
      )
    }
    return c.json(await options.store.list(c.get('userId'), parsed.data), 200)
  })

  router.get('/:id', async (c) =>
    c.json(await options.store.detail(c.get('userId'), requireOrderId(c)), 200),
  )

  for (const type of ['reject', 'withdraw', 'cancel'] as const) {
    router.post(`/:id/${type}`, async (c) =>
      c.json(
        await options.store.act(c.get('userId'), requireOrderId(c), { type }, c.req.raw.signal),
        200,
      ),
    )
  }

  for (const type of ['accept', 'reconfirm'] as const) {
    router.post(`/:id/${type}`, async (c) => {
      const id = requireOrderId(c)
      const payload: unknown = await c.req.json().catch(() => null)
      const parsed = RentalOrderTermsVersionInputSchema.safeParse(payload)
      if (!parsed.success) {
        return c.json(
          errorBody('VALIDATION_FAILED', '请求参数不合法', validationDetails(parsed.error.issues)),
          422,
        )
      }
      const order = await options.store.act(
        c.get('userId'),
        id,
        {
          type,
          termsVersion: parsed.data.termsVersion,
        },
        c.req.raw.signal,
      )
      return c.json(order, 200)
    })
  }

  return router
}
