import { ADS_ROUTES } from '@fish/contracts/ads/routes'
import {
  AdSlotsQuerySchema,
  ApprovedAdImageKeySchema,
  CreateNativeAdSchema,
  SetNativeAdStatusSchema,
  UpdateNativeAdSchema,
} from '@fish/contracts/ads/schema'
import { errorBody, validationDetails } from '@fish/contracts/system/error'
import { NativeAdSlotIdSchema } from '@fish/contracts/system/public-id'
import { type Context, Hono, type MiddlewareHandler } from 'hono'
import type { AuthVariables } from '../auth/middleware'
import { AdError, type createAdsService } from './service'

type Service = ReturnType<typeof createAdsService>

function rejectAdError(error: Error, c: Context) {
  if (error instanceof AdError) return c.json(errorBody(error.code, error.message), error.status)
  throw error
}

export function createAdsRouter(options: {
  service: Service
  resolveViewerId: (c: Context) => Promise<string | null>
  requireAuth: MiddlewareHandler<{ Variables: AuthVariables }>
}) {
  const router = new Hono<{ Variables: AuthVariables }>()
  router.onError(rejectAdError)
  router.get(ADS_ROUTES.slots, async (c) => {
    const query = AdSlotsQuerySchema.safeParse(c.req.query())
    if (!query.success)
      return c.json(
        errorBody('VALIDATION_FAILED', '广告位参数不合法', validationDetails(query.error.issues)),
        422,
      )
    c.header('Cache-Control', 'private, no-store')
    return c.json(
      await options.service.slots(query.data.placements, await options.resolveViewerId(c)),
    )
  })
  router.post(ADS_ROUTES.dismiss(':id'), options.requireAuth, async (c) => {
    const id = NativeAdSlotIdSchema.safeParse(c.req.param('id'))
    if (!id.success) return c.json(errorBody('AD_NOT_FOUND', '广告位不存在'), 404)
    await options.service.dismiss(id.data, c.get('userId'))
    return c.body(null, 204)
  })
  return router
}

// Mounted inside the existing /admin router, after requireAuth and requireAdmin.
export function createAdminAdsRouter(service: Service) {
  const router = new Hono<{ Variables: AuthVariables }>()
  router.onError(rejectAdError)
  router.get('/', async (c) => c.json(await service.listAdmin()))
  router.get('/image-preview', async (c) => {
    c.header('Cache-Control', 'private, no-store')
    const imageKey = ApprovedAdImageKeySchema.safeParse(c.req.query('imageObjectKey'))
    if (!imageKey.success) {
      return c.json(errorBody('VALIDATION_FAILED', '请填写有效的广告原图'), 422)
    }
    return c.json(await service.previewImage(imageKey.data))
  })
  router.post('/', async (c) => {
    const parsed = CreateNativeAdSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success)
      return c.json(
        errorBody('VALIDATION_FAILED', '广告参数不合法', validationDetails(parsed.error.issues)),
        422,
      )
    return c.json(await service.create(parsed.data, c.get('userId')), 201)
  })
  router.patch('/:id', async (c) => {
    const id = NativeAdSlotIdSchema.safeParse(c.req.param('id'))
    if (!id.success) return c.json(errorBody('AD_NOT_FOUND', '广告位不存在'), 404)
    const parsed = UpdateNativeAdSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success)
      return c.json(
        errorBody('VALIDATION_FAILED', '广告参数不合法', validationDetails(parsed.error.issues)),
        422,
      )
    return c.json(await service.update(id.data, parsed.data))
  })
  router.post('/:id/status', async (c) => {
    const id = NativeAdSlotIdSchema.safeParse(c.req.param('id'))
    if (!id.success) return c.json(errorBody('AD_NOT_FOUND', '广告位不存在'), 404)
    const parsed = SetNativeAdStatusSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success)
      return c.json(
        errorBody('VALIDATION_FAILED', '广告状态不合法', validationDetails(parsed.error.issues)),
        422,
      )
    return c.json(await service.changeStatus(id.data, parsed.data.status, c.get('userId')))
  })
  return router
}
