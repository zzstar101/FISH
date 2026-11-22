import { RentalOrderIdSchema } from '@fish/contracts/system/public-id'
import { createDb } from '@fish/db/client'
import { loadServerEnv } from '@fish/shared/env'
import { decodePublicId, PUBLIC_ID_PREFIX } from '@fish/shared/public-id'
import {
  sweepAllPendingRentalEvidence,
  sweepPendingRentalEvidence,
} from '../src/modules/rentals/handover-evidence-cleanup'

/**
 * 清扫「已预留、但从未完成上传」的交接证据（#708）。
 *
 * 不传参 = 全库扫最早的一批（worker 周期任务与运维巡检用）；
 * 传 `rno_…` = 只扫那一单（排查某个订单为什么留着垃圾对象时用）。
 *
 * 退出码：有任一行清理失败即 1（调用方/巡检脚本据此告警），否则 0。
 */
const arg = process.argv[2]
const orderId =
  arg === undefined
    ? null
    : decodePublicId(PUBLIC_ID_PREFIX.rentalOrder, RentalOrderIdSchema.parse(arg))
const env = loadServerEnv()
const db = createDb(env.DATABASE_URL)
const storage = new Bun.S3Client({
  endpoint: env.S3_ENDPOINT,
  region: env.S3_REGION,
  accessKeyId: env.S3_ACCESS_KEY_ID,
  secretAccessKey: env.S3_SECRET_ACCESS_KEY,
  bucket: env.S3_BUCKET,
  virtualHostedStyle: env.S3_VIRTUAL_HOSTED_STYLE,
})
try {
  const result =
    orderId === null
      ? await sweepAllPendingRentalEvidence(db, storage)
      : await sweepPendingRentalEvidence(db, storage, orderId)
  console.log(JSON.stringify(result))
  if (result.failed > 0) process.exitCode = 1
} finally {
  await db.$client.close()
}
