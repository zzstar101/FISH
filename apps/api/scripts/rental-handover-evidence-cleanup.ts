import { RentalOrderIdSchema } from '@fish/contracts/system/public-id'
import { createDb } from '@fish/db/client'
import { loadServerEnv } from '@fish/shared/env'
import { decodePublicId, PUBLIC_ID_PREFIX } from '@fish/shared/public-id'
import { sweepPendingRentalEvidence } from '../src/modules/rentals/handover-evidence-cleanup'

const id = RentalOrderIdSchema.parse(process.argv[2])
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
  const result = await sweepPendingRentalEvidence(
    db,
    storage,
    decodePublicId(PUBLIC_ID_PREFIX.rentalOrder, id),
  )
  console.log(JSON.stringify(result))
  if (result.failed > 0) process.exitCode = 1
} finally {
  await db.$client.close()
}
