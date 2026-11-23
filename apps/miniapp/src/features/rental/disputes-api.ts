/**
 * 租赁争议 API 适配器（#710 RNT-06）。
 *
 * 与交易争议（`features/disputes/api.ts`）同一手法：路径只从
 * `@fish/contracts/rentals/routes` 取，响应一律过 zod 校验。
 *
 * 上传链的 Taro 部分单独放在 `./upload.ts`（本模块保持可脱离平台单测）。
 */
import {
  type RentalDisputeAttachmentConfirmResponse,
  RentalDisputeAttachmentConfirmResponseSchema,
  type RentalDisputeAttachmentPresignRequest,
  RentalDisputeAttachmentPresignRequestSchema,
  type RentalDisputeAttachmentPresignResponse,
  RentalDisputeAttachmentPresignResponseSchema,
  type RentalDisputeCreateInput,
  RentalDisputeCreateInputSchema,
  type RentalDisputeCreateResponse,
  RentalDisputeCreateResponseSchema,
  type RentalDisputeDetail,
  RentalDisputeDetailSchema,
  RentalDisputeEvidenceInputSchema,
  type RentalDisputeEvidenceResponse,
  RentalDisputeEvidenceResponseSchema,
  type RentalDisputeListResponse,
  RentalDisputeListResponseSchema,
} from '@fish/contracts/rentals/disputes'
import { RENTAL_DISPUTE_ROUTES } from '@fish/contracts/rentals/routes'
import { apiRequest } from '@/lib/request'

/** 与契约 `RentalDisputeMineQuerySchema` 的默认值一致；列表页一屏一页。 */
export const RENTAL_DISPUTE_PAGE_SIZE = 20

/** 我的租赁争议（发起的 + 被诉的）。 */
export async function fetchMyRentalDisputePage(
  cursor?: string,
): Promise<RentalDisputeListResponse> {
  return RentalDisputeListResponseSchema.parse(
    await apiRequest(RENTAL_DISPUTE_ROUTES.mine, {
      query: { limit: RENTAL_DISPUTE_PAGE_SIZE, cursor },
    }),
  )
}

/** 详情：非参与人在服务端一律 404（不泄漏存在性）。 */
export async function fetchRentalDisputeDetail(disputeId: string): Promise<RentalDisputeDetail> {
  return RentalDisputeDetailSchema.parse(await apiRequest(RENTAL_DISPUTE_ROUTES.detail(disputeId)))
}

export async function createRentalDispute(
  input: RentalDisputeCreateInput,
): Promise<RentalDisputeCreateResponse> {
  return RentalDisputeCreateResponseSchema.parse(
    await apiRequest(RENTAL_DISPUTE_ROUTES.base, {
      method: 'POST',
      body: RentalDisputeCreateInputSchema.parse(input),
    }),
  )
}

export async function withdrawRentalDispute(disputeId: string): Promise<RentalDisputeDetail> {
  return RentalDisputeDetailSchema.parse(
    await apiRequest(RENTAL_DISPUTE_ROUTES.withdraw(disputeId), { method: 'POST' }),
  )
}

export async function presignRentalDisputeAttachment(
  disputeId: string,
  input: RentalDisputeAttachmentPresignRequest,
): Promise<RentalDisputeAttachmentPresignResponse> {
  return RentalDisputeAttachmentPresignResponseSchema.parse(
    await apiRequest(RENTAL_DISPUTE_ROUTES.attachmentPresign(disputeId), {
      method: 'POST',
      body: RentalDisputeAttachmentPresignRequestSchema.parse(input),
    }),
  )
}

export async function confirmRentalDisputeAttachment(
  disputeId: string,
  objectKey: string,
): Promise<RentalDisputeAttachmentConfirmResponse> {
  return RentalDisputeAttachmentConfirmResponseSchema.parse(
    await apiRequest(RENTAL_DISPUTE_ROUTES.attachments(disputeId), {
      method: 'POST',
      body: { objectKey },
    }),
  )
}

export async function addRentalDisputeEvidence(
  disputeId: string,
  messageId: string,
): Promise<RentalDisputeEvidenceResponse> {
  return RentalDisputeEvidenceResponseSchema.parse(
    await apiRequest(RENTAL_DISPUTE_ROUTES.evidenceMessages(disputeId), {
      method: 'POST',
      body: RentalDisputeEvidenceInputSchema.parse({ messageId }),
    }),
  )
}
