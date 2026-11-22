import {
  RENTAL_HANDOVER_MAX_EVIDENCE_BYTES,
  RentalHandoverEvidenceSchema,
  type RentalHandoverPhase,
  RentalHandoverSchema,
} from '@fish/contracts/rentals/handover'
import { RENTAL_HANDOVER_ROUTES } from '@fish/contracts/rentals/routes'
import Taro from '@tarojs/taro'
import { readFileBuffer, UPLOAD_TIMEOUT_MS } from '@/features/upload/api'
import { API_BASE } from '@/lib/api-base'
import { apiRequest } from '@/lib/request'
import { sessionCookieHeader } from '@/lib/session'

export type RentalHandoverAction = 'pickup' | 'startReturn' | 'confirmReturn'

export async function fetchRentalHandover(id: string) {
  return RentalHandoverSchema.parse(await apiRequest(RENTAL_HANDOVER_ROUTES.detail(id)))
}

export async function actOnRentalHandover(id: string, action: RentalHandoverAction) {
  return RentalHandoverSchema.parse(
    await apiRequest(RENTAL_HANDOVER_ROUTES[action](id), { method: 'POST' }),
  )
}

export async function uploadRentalEvidence(
  id: string,
  phase: RentalHandoverPhase,
  filePath: string,
  isActive: () => boolean,
) {
  const bytes = await readFileBuffer(filePath)
  if (!isActive()) return null
  if (bytes.byteLength > RENTAL_HANDOVER_MAX_EVIDENCE_BYTES)
    throw new Error('证据照片不能超过 5 MB')
  return RentalHandoverEvidenceSchema.parse(
    await apiRequest(
      RENTAL_HANDOVER_ROUTES.uploadEvidence(id, phase === 'PICKUP' ? 'pickup' : 'return'),
      {
        method: 'POST',
        body: bytes,
        bodyContentType: 'application/octet-stream',
        timeout: UPLOAD_TIMEOUT_MS,
      },
    ),
  )
}

export async function downloadRentalEvidence(id: string, evidenceId: string) {
  const response = await Taro.downloadFile({
    url: API_BASE + RENTAL_HANDOVER_ROUTES.evidence(id, evidenceId),
    header: { Cookie: sessionCookieHeader() },
    timeout: 15_000,
  })
  if (response.statusCode !== 200 || !response.tempFilePath) throw new Error('无法读取这张证据照片')
  return response.tempFilePath
}
