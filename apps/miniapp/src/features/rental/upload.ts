/**
 * 租赁争议附件上传链（#749）：presign → 客户端直传对象存储 → confirm。
 *
 * 与交易争议（`features/disputes/upload.ts`）共用同一套续传/换号防护状态机，
 * 只有接口与 presign 请求体不同（租赁契约只收 contentType）。
 */
import type { RentalDisputeAttachment } from '@fish/contracts/rentals/disputes'
import {
  type AttachmentUploadAdapter,
  type DisputeUploadContext,
  uploadAttachmentWith,
} from '@/features/disputes/upload'
import type { PickedPhoto } from '@/features/upload/api'
import { confirmRentalDisputeAttachment, presignRentalDisputeAttachment } from './disputes-api'

const rentalDisputeAttachmentAdapter: AttachmentUploadAdapter<RentalDisputeAttachment> = {
  namespace: 'rental-dispute',
  presign: (disputeId, photo) =>
    presignRentalDisputeAttachment(disputeId, { contentType: photo.mime }),
  confirm: (disputeId, objectKey) => confirmRentalDisputeAttachment(disputeId, objectKey),
}

/** 上传一张租赁争议附件，返回服务端台账行。 */
export async function uploadRentalDisputeAttachment(
  disputeId: string,
  photo: PickedPhoto,
  context: DisputeUploadContext = {},
): Promise<RentalDisputeAttachment> {
  return uploadAttachmentWith(rentalDisputeAttachmentAdapter, disputeId, photo, context)
}
