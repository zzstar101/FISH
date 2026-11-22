import { expect, mock, test } from 'bun:test'
import { RENTAL_HANDOVER_ROUTES } from '@fish/contracts/rentals/routes'

const order = 'rno_01j0000000e008000000000001'
const photo = {
  id: 'med_01j0000000e008000000000002',
  phase: 'RETURN',
  uploaderId: 'usr_01j0000000e008000000000003',
  mimeType: 'image/png',
  sizeBytes: 3,
  createdAt: '2026-11-22T04:00:00Z',
}
const session = 'fish_session=handover-test'
const fileBytes = new Uint8Array([1, 2, 3]).buffer
const requestSpy = mock(async (_options: unknown) => ({ statusCode: 200, data: photo }))
const downloadSpy = mock(async (_options: unknown) => ({
  statusCode: 200,
  tempFilePath: '/tmp/photo',
}))

mock.module('@tarojs/taro', () => ({
  default: {
    getStorageSync: () => session,
    request: requestSpy,
    downloadFile: downloadSpy,
  },
}))
mock.module('@/features/upload/api', () => ({
  readFileBuffer: async () => fileBytes,
  UPLOAD_TIMEOUT_MS: 60_000,
}))

const { downloadRentalEvidence, uploadRentalEvidence } = await import(
  '@/features/rental/handover-api'
)

test('阶段照片原样上传和私有下载均携带会话，离页后读完的照片不会上传', async () => {
  expect(await uploadRentalEvidence(order, 'RETURN', '/tmp/picked', () => false)).toBeNull()
  expect(requestSpy).not.toHaveBeenCalled()

  expect(await uploadRentalEvidence(order, 'RETURN', '/tmp/picked', () => true)).toEqual(photo)
  expect(requestSpy.mock.calls[0]?.[0]).toMatchObject({
    url: expect.stringContaining(RENTAL_HANDOVER_ROUTES.uploadEvidence(order, 'return')),
    method: 'POST',
    header: { Cookie: session, 'content-type': 'application/octet-stream' },
    data: fileBytes,
  })
  expect(await downloadRentalEvidence(order, photo.id)).toBe('/tmp/photo')
  expect(downloadSpy.mock.calls[0]?.[0]).toMatchObject({
    url: expect.stringContaining(RENTAL_HANDOVER_ROUTES.evidence(order, photo.id)),
    header: { Cookie: session },
  })
})
