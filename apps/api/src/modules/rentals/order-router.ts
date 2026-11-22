import { RENTAL_HANDOVER_MAX_EVIDENCE_BYTES } from '@fish/contracts/rentals/handover'
import {
  RentalOrderListQuerySchema,
  RentalOrderTermsVersionInputSchema,
} from '@fish/contracts/rentals/orders'
import { errorBody, validationDetails } from '@fish/contracts/system/error'
import { MediaIdSchema, RentalOrderIdSchema } from '@fish/contracts/system/public-id'
import { decodePublicId, PUBLIC_ID_PREFIX } from '@fish/shared/public-id'
import { type Context, Hono, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { AuthVariables } from '../auth/middleware'
import type { RentalHandoverStore } from './handover'
import { RentalOrderError, type RentalOrderStore } from './order-store'

export function rentalOrderErrorResponse(c: Context, error: unknown) {
  if (error instanceof RentalOrderError) {
    if (error.status === 503) c.header('Retry-After', '1')
    if (
      error.status === 409 &&
      (c.req.path.includes('/handover/') || error.code === 'RENTAL_PICKUP_STARTED')
    ) {
      console.info('[rental-handover] conflict', { code: error.code })
    }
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
  handover: RentalHandoverStore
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

  router.get('/:id/handover', async (c) =>
    c.json(await options.handover.get(c.get('userId'), requireOrderId(c)), 200),
  )

  for (const [path, action] of [
    ['pickup', 'pickup'],
    ['return/start', 'startReturn'],
    ['return/confirm', 'confirmReturn'],
  ] as const) {
    router.post(`/:id/handover/${path}`, async (c) =>
      c.json(
        await options.handover.act(c.get('userId'), requireOrderId(c), action, c.req.raw.signal),
        200,
      ),
    )
  }

  const limitEvidenceBody = bodyLimit({
    maxSize: RENTAL_HANDOVER_MAX_EVIDENCE_BYTES,
    onError: (c) => c.json(errorBody('RENTAL_EVIDENCE_TOO_LARGE', '证据照片不能超过 5 MB'), 413),
  })
  for (const [path, phase] of [
    ['pickup', 'PICKUP'],
    ['return', 'RETURN'],
  ] as const) {
    router.post(`/:id/handover/${path}/evidence`, limitEvidenceBody, async (c) => {
      const id = requireOrderId(c)
      const evidence = await options.handover.uploadEvidence(
        c.get('userId'),
        id,
        phase,
        new Uint8Array(await c.req.arrayBuffer()),
        c.req.raw.signal,
      )
      return c.json(evidence, 200)
    })
  }

  router.get('/:id/handover/evidence/:evidenceId', async (c) => {
    const id = requireOrderId(c)
    const evidenceId = MediaIdSchema.safeParse(c.req.param('evidenceId'))
    if (!evidenceId.success) {
      return c.json(errorBody('RENTAL_EVIDENCE_NOT_FOUND', '证据不存在或不可见'), 404)
    }
    const evidence = await options.handover.readEvidence(
      c.get('userId'),
      id,
      decodePublicId(PUBLIC_ID_PREFIX.media, evidenceId.data),
    )
    return new Response(Uint8Array.from(evidence.bytes), {
      headers: {
        'Content-Type': evidence.mimeType,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  })

  return router
}
