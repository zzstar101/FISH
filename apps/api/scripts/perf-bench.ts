import { INTEREST_STRATEGY_VERSION } from '@fish/contracts/recommendation/interest'
import { createDb } from '@fish/db/client'
import { findSemanticRecallCandidates } from '@fish/db/recall-store'
import { topKSimilarListingsByVisual } from '@fish/db/visual-embedding-store'
import { STUB_EMBEDDING_MODEL } from '@fish/shared/env'
import { SQL } from 'bun'
import { sql } from 'drizzle-orm'
import { createJobQueue } from '../../worker/src/jobs/queue'
import { drainQueueBatch } from '../../worker/src/jobs/runner'
import { createAuthService } from '../src/modules/auth/service'
import { createSessions } from '../src/modules/auth/session'
import { createListingService } from '../src/modules/listings/service'
import { createSqlListingStore } from '../src/modules/listings/store'
import { createRecommendationRecall } from '../src/modules/recommendation/recall/service'
import { createRecommendationService } from '../src/modules/recommendation/service'
import { createSqlRecommendationStore } from '../src/modules/recommendation/store'

const DEV_DB_NAME_RE = /^fish_dev_[a-z0-9][a-z0-9-]{0,39}_[0-9a-f]{8}$/

function assertIsolatedDevDatabaseUrl(raw: string | undefined): string {
  if (!raw) {
    throw new Error(
      'Safety guard: DATABASE_URL is required and must point to an isolated fish_dev_* database',
    )
  }
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error('Safety guard: DATABASE_URL is not a valid URL')
  }
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error('Safety guard: DATABASE_URL must use postgres:// or postgresql://')
  }
  const dbName = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''))
  if (!DEV_DB_NAME_RE.test(dbName)) {
    throw new Error(
      `Safety guard: target database "${dbName}" does not match isolated fish_dev_<slug>_<hash> whitelist`,
    )
  }
  return raw
}

const DATABASE_URL: string = assertIsolatedDevDatabaseUrl(process.env.DATABASE_URL)

const MODE = process.argv.includes('--seed')
  ? 'seed'
  : process.argv.includes('--run-only')
    ? 'run'
    : 'all'
const LABEL = process.argv.find((a) => a.startsWith('--label='))?.slice('--label='.length) ?? 'run'

const VISUAL_MODEL = 'stub-visual-v1'
const NUM_USERS = 200
const NUM_LISTINGS = 5000
const NUM_EVENTS = 50_000
const NUM_FAVORITES = 3000
const NUM_CONVERSATIONS = 1500

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))
  return sorted[idx] ?? 0
}

async function bench(
  name: string,
  fn: () => Promise<unknown>,
  opts: { warmup?: number; iters?: number } = {},
) {
  const warmup = opts.warmup ?? 3
  const iters = opts.iters ?? 20
  for (let i = 0; i < warmup; i++) await fn()
  const samples: number[] = []
  for (let i = 0; i < iters; i++) {
    const t0 = performance.now()
    await fn()
    samples.push(performance.now() - t0)
  }
  samples.sort((a, b) => a - b)
  const avg = samples.reduce((a, b) => a + b, 0) / samples.length
  return {
    name,
    iters,
    minMs: Number((samples[0] ?? 0).toFixed(2)),
    p50Ms: Number(percentile(samples, 50).toFixed(2)),
    p95Ms: Number(percentile(samples, 95).toFixed(2)),
    avgMs: Number(avg.toFixed(2)),
  }
}

function unitVec(dims: number, seed: number): string {
  const vals = new Float32Array(dims)
  let norm = 0
  let x = (seed * 2654435761) >>> 0
  for (let i = 0; i < dims; i++) {
    x = (Math.imul(x ^ (x >>> 15), 2246822519) + 3266489917) >>> 0
    const v = (x & 0xffff) / 0x8000 - 1
    vals[i] = v
    norm += v * v
  }
  const inv = 1 / Math.sqrt(norm)
  const parts = new Array<string>(dims)
  for (let i = 0; i < dims; i++) parts[i] = ((vals[i] ?? 0) * inv).toFixed(4)
  return `[${parts.join(',')}]`
}

function unitVecArray(dims: number, seed: number): number[] {
  const vals = new Array<number>(dims)
  let norm = 0
  let x = (seed * 2654435761) >>> 0
  for (let i = 0; i < dims; i++) {
    x = (Math.imul(x ^ (x >>> 15), 2246822519) + 3266489917) >>> 0
    const v = (x & 0xffff) / 0x8000 - 1
    vals[i] = v
    norm += v * v
  }
  const inv = 1 / Math.sqrt(norm)
  for (let i = 0; i < dims; i++) vals[i] = (vals[i] ?? 0) * inv
  return vals
}

async function seedDataset(pg: SQL) {
  console.log(`[seed] Resetting & seeding ${NUM_LISTINGS} listings, ${NUM_EVENTS} events...`)
  const t0 = performance.now()

  await pg.unsafe(`
    TRUNCATE TABLE
      recommendation_events,
      recommendation_request_items,
      recommendation_requests,
      user_interest_profiles,
      listing_visual_embeddings,
      embeddings,
      favorites,
      conversations,
      listing_images,
      listings,
      listing_numbers,
      sessions,
      jobs,
      users
    CASCADE
  `)

  await pg.unsafe(`
    INSERT INTO users (id, uid, campus_email, nickname, role, auth_status, account_status)
    SELECT
      uuidv7(),
      (1000000000 + g)::text,
      'perf' || g || '@gku.edu.cn',
      '广应科同学' || g,
      'USER',
      'VERIFIED',
      'ACTIVE'
    FROM generate_series(1, ${NUM_USERS}) AS g
  `)

  const categories = [
    'DIGITAL',
    'BOOKS',
    'BEAUTY',
    'DAILY',
    'SPORTS',
    'APPAREL',
    'TRANSPORT',
    'OTHER',
  ]
  const conditions = ['NEW', 'LIKE_NEW', 'GOOD', 'FAIR']

  await pg.unsafe(`
    WITH u AS (
      SELECT id, row_number() OVER () - 1 AS idx FROM users
    ),
    gen AS (
      SELECT
        g,
        uuidv7() AS listing_id,
        (100000000000 + g)::bigint AS listing_no,
        (SELECT id FROM u WHERE idx = (g % ${NUM_USERS})) AS seller_id,
        CASE
          WHEN g % 100 = 0 THEN '出九成新 iPad Pro 11寸 256G 深空灰 #' || g
          WHEN g % 100 = 1 THEN '高等数学同济第七版上下册 几乎全新 #' || g
          WHEN g % 5 = 0 THEN '广应科宿舍闲置机械键盘青轴 95新 #' || g
          WHEN g % 5 = 1 THEN '大学英语四六级真题词汇书打包出 #' || g
          WHEN g % 5 = 2 THEN '捷安特校园代步自行车 刹车灵敏 #' || g
          WHEN g % 5 = 3 THEN '宿舍静音小台灯护眼充电款 #' || g
          ELSE '个人闲置日用品低价转让 校园面交 #' || g
        END AS title,
        CASE
          WHEN g % 100 = 0 THEN '自用 iPad Pro 保护很好，带原装充电器与磁吸壳，肇庆校区图书馆面交。'
          WHEN g % 100 = 1 THEN '考完高数出书，笔记工整无缺页，附送期末重点资料。'
          ELSE '毕业清仓甩卖，功能完好无拆修，广应科校内自提当面验货，欢迎私聊议价 #' || g
        END AS description,
        ((g % 500) + 10) * 100 AS price_cents,
        (ARRAY[${categories.map((c) => `'${c}'`).join(',')}]::listing_category[])[(g % 8) + 1] AS category,
        (ARRAY[${conditions.map((c) => `'${c}'`).join(',')}]::listing_condition[])[(g % 4) + 1] AS condition,
        now() - ((g * 3) || ' minutes')::interval AS ts
      FROM generate_series(1, ${NUM_LISTINGS}) AS g
    ),
    ins_no AS (
      INSERT INTO listing_numbers (listing_no, listing_id)
      SELECT listing_no, listing_id FROM gen
      RETURNING listing_id
    ),
    ins_listings AS (
      INSERT INTO listings (
        id, listing_no, seller_id, title, description, price_cents,
        listing_type, category, condition, status, moderation_status,
        created_at, updated_at
      )
      SELECT
        listing_id, listing_no, seller_id, title, description, price_cents,
        'SALE', category, condition, 'ACTIVE', 'APPROVED',
        ts, ts
      FROM gen
      RETURNING id, created_at
    )
    INSERT INTO listing_images (id, listing_id, object_key, sort_order, created_at)
    SELECT
      uuidv7(),
      id,
      'listings/seed-perf/' || id::text || '.jpg',
      0,
      created_at
    FROM ins_listings
  `)

  const listingRows = await pg<{ id: string; updated_at: Date; object_key: string }[]>`
    SELECT l.id, l.updated_at, i.object_key
    FROM listings l
    JOIN listing_images i ON i.listing_id = l.id AND i.sort_order = 0
    ORDER BY l.created_at DESC
  `

  const textPool = Array.from({ length: 500 }, (_, i) => unitVec(1536, i + 1))
  const visualPool = Array.from({ length: 500 }, (_, i) => unitVec(1024, i + 1001))

  const CHUNK = 200
  for (let start = 0; start < listingRows.length; start += CHUNK) {
    const slice = listingRows.slice(start, start + CHUNK)
    const textVals = slice
      .map((row, idx) => {
        const vec = textPool[(start + idx) % textPool.length]
        const iso = new Date(row.updated_at).toISOString()
        return `(uuidv7(), '${row.id}'::uuid, '${STUB_EMBEDDING_MODEL}', 1536, 'perf-hash-${start + idx}', '${vec}'::vector(1536), '${iso}'::timestamptz)`
      })
      .join(',')
    await pg.unsafe(`
      INSERT INTO embeddings (id, listing_id, model, dimensions, content_hash, embedding, source_updated_at)
      VALUES ${textVals}
    `)

    const visVals = slice
      .map((row, idx) => {
        const vec = visualPool[(start + idx) % visualPool.length]
        const iso = new Date(row.updated_at).toISOString()
        return `(uuidv7(), '${row.id}'::uuid, '${VISUAL_MODEL}', 1024, '${row.object_key}', '${iso}'::timestamptz, '${vec}'::vector(1024))`
      })
      .join(',')
    await pg.unsafe(`
      INSERT INTO listing_visual_embeddings (id, listing_id, model, dimensions, source_object_key, source_updated_at, embedding)
      VALUES ${visVals}
    `)
  }

  await pg.unsafe(`
    WITH u AS (SELECT id, row_number() OVER () - 1 AS idx FROM users),
         l AS (SELECT id, seller_id, row_number() OVER (ORDER BY created_at DESC) - 1 AS idx FROM listings)
    INSERT INTO favorites (id, user_id, listing_id, created_at)
    SELECT
      uuidv7(),
      (SELECT id FROM u WHERE idx = ((g * 7) % ${NUM_USERS})),
      (SELECT id FROM l WHERE idx = ((g * 13) % ${NUM_LISTINGS})),
      now() - ((g % 25) || ' days')::interval
    FROM generate_series(1, ${NUM_FAVORITES}) AS g
    ON CONFLICT DO NOTHING
  `)

  await pg.unsafe(`
    WITH u AS (SELECT id, row_number() OVER () - 1 AS idx FROM users),
         l AS (SELECT id, seller_id, row_number() OVER (ORDER BY created_at DESC) - 1 AS idx FROM listings)
    INSERT INTO conversations (id, listing_id, buyer_id, seller_id, created_at, updated_at)
    SELECT
      uuidv7(),
      l.id,
      u.id,
      l.seller_id,
      now() - ((g % 20) || ' days')::interval,
      now() - ((g % 20) || ' days')::interval
    FROM generate_series(1, ${NUM_CONVERSATIONS}) AS g
    JOIN l ON l.idx = ((g * 11) % ${NUM_LISTINGS})
    JOIN u ON u.idx = ((g * 3) % ${NUM_USERS})
    WHERE u.id <> l.seller_id
    ON CONFLICT DO NOTHING
  `)

  await pg.unsafe(`
    WITH u AS (SELECT id, row_number() OVER () - 1 AS idx FROM users)
    INSERT INTO recommendation_requests (id, user_id, anonymous_session_id, strategy_version, requested_at)
    SELECT
      uuidv7(),
      CASE WHEN g <= 150 THEN (SELECT id FROM u WHERE idx = (g % ${NUM_USERS})) ELSE NULL END,
      uuidv7(),
      'rec-v1',
      now() - ((g % 14) || ' days')::interval
    FROM generate_series(1, 200) AS g
  `)

  await pg.unsafe(`
    WITH r AS (SELECT id, user_id, anonymous_session_id, row_number() OVER () - 1 AS idx FROM recommendation_requests),
         l AS (SELECT id, row_number() OVER (ORDER BY created_at DESC) - 1 AS idx FROM listings)
    INSERT INTO recommendation_request_items (
      id, request_id, listing_id, position, primary_source, sources, rank_score, rank_breakdown, created_at
    )
    SELECT
      uuidv7(),
      r.id,
      l.id,
      p,
      'popular'::recommendation_source,
      ARRAY['popular']::recommendation_source[],
      0.5,
      '{}'::jsonb,
      now() - '1 day'::interval
    FROM r
    CROSS JOIN generate_series(0, 39) AS p
    JOIN l ON l.idx = ((r.idx * 37 + p * 7) % ${NUM_LISTINGS})
    ON CONFLICT DO NOTHING
  `)

  await pg.unsafe(`
    WITH u AS (SELECT id, row_number() OVER () - 1 AS idx FROM users),
         l AS (SELECT id, row_number() OVER (ORDER BY created_at DESC) - 1 AS idx FROM listings),
         r AS (SELECT id, anonymous_session_id, row_number() OVER () - 1 AS idx FROM recommendation_requests)
    INSERT INTO recommendation_events (
      id, event_id, event_type, user_id, anonymous_session_id, listing_id, request_id,
      position, source, occurred_at, created_at
    )
    SELECT
      uuidv7(),
      uuidv7(),
      CASE
        WHEN g % 20 = 0 THEN 'HIDE'::recommendation_event_type
        WHEN g % 10 IN (1, 2) THEN 'DETAIL_VIEW'::recommendation_event_type
        WHEN g % 10 IN (3, 4) THEN 'LONG_VIEW'::recommendation_event_type
        ELSE 'IMPRESSION'::recommendation_event_type
      END,
      CASE WHEN g % 5 = 0 THEN NULL ELSE (SELECT id FROM u WHERE idx = (g % ${NUM_USERS})) END,
      CASE WHEN g % 5 = 0 THEN (SELECT anonymous_session_id FROM r WHERE idx = (150 + (g % 50))) ELSE NULL END,
      (SELECT id FROM l WHERE idx = (
        CASE WHEN g % 4 = 0 THEN (g % 200) ELSE ((g * 17) % ${NUM_LISTINGS}) END
      )),
      CASE WHEN g % 10 IN (1, 2) THEN NULL ELSE (SELECT id FROM r WHERE idx = (g % 200)) END,
      CASE WHEN g % 10 IN (1, 2) THEN NULL ELSE (g % 40) END,
      'popular'::recommendation_source,
      now() - ((g % 25000) || ' minutes')::interval,
      now() - ((g % 25000) || ' minutes')::interval
    FROM generate_series(1, ${NUM_EVENTS}) AS g
    ON CONFLICT DO NOTHING
  `)

  const [viewer] = await pg<
    { id: string }[]
  >`SELECT id FROM users ORDER BY campus_email ASC LIMIT 1`
  if (!viewer) throw new Error('Expected seeded viewer')
  const profileVec = unitVec(1536, 42)
  await pg.unsafe(`
    INSERT INTO user_interest_profiles (
      id, user_id, model, dimensions, strategy_version, embedding,
      action_count, window_started_at, computed_at
    ) VALUES (
      uuidv7(), '${viewer.id}'::uuid, '${STUB_EMBEDDING_MODEL}', 1536,
      '${INTEREST_STRATEGY_VERSION}', '${profileVec}'::vector(1536),
      25, now() - interval '180 days', now()
    )
  `)

  await pg.unsafe(`
    WITH l AS (SELECT id, row_number() OVER (ORDER BY created_at DESC) - 1 AS idx FROM listings)
    INSERT INTO recommendation_events (
      event_id, event_type, user_id, listing_id, occurred_at, created_at
    )
    SELECT
      uuidv7(),
      CASE WHEN g <= 10 THEN 'DETAIL_VIEW'::recommendation_event_type ELSE 'LONG_VIEW'::recommendation_event_type END,
      '${viewer.id}'::uuid,
      (SELECT id FROM l WHERE idx = (g * 5)),
      now() - (g || ' minutes')::interval,
      now() - (g || ' minutes')::interval
    FROM generate_series(1, 15) AS g
  `)

  await pg.unsafe('ANALYZE')
  console.log(`[seed] Completed in ${((performance.now() - t0) / 1000).toFixed(2)}s`)
}

async function runBenchmarks() {
  const pg = new SQL(DATABASE_URL)
  const db = createDb(DATABASE_URL)

  if (MODE === 'seed' || MODE === 'all') {
    await seedDataset(pg)
    if (MODE === 'seed') {
      await pg.close()
      return
    }
  }

  const [viewer] = await pg<
    { id: string }[]
  >`SELECT id FROM users ORDER BY campus_email ASC LIMIT 1`
  if (!viewer) throw new Error('No seeded users; run with --seed first')
  const viewerId = viewer.id

  const sessions = createSessions(db)
  const { token } = await sessions.create(viewerId)
  const authServiceUncached = createAuthService({ db, sessions })
  const authServiceCached = createAuthService({ db, sessions, viewerCacheTtlMs: 3_000 })

  const listingStore = createSqlListingStore(db)
  const listingService = createListingService({
    store: listingStore,
    storage: { publicUrl: (k: string) => `https://cdn.example.com/${k}` } as never,
  })

  const recStore = createSqlRecommendationStore(db)
  const recServiceUncached = createRecommendationService({
    store: recStore,
    listings: listingService,
    recall: createRecommendationRecall({ db, embeddingModel: STUB_EMBEDDING_MODEL }),
    interest: { enqueue: async () => {} },
  })
  const recServiceCached = createRecommendationService({
    store: recStore,
    listings: listingService,
    recall: createRecommendationRecall({
      db,
      embeddingModel: STUB_EMBEDDING_MODEL,
      globalCacheTtlMs: 30_000,
    }),
    interest: { enqueue: async () => {} },
  })

  const queryVec1536 = unitVecArray(1536, 42)
  const queryVec1024 = unitVecArray(1024, 1042)

  const results = []

  results.push(
    await bench(
      'B1a. GET /recommendations/feed (uncached, parallel + idx)',
      () => recServiceUncached.startFeed({ viewerId, anonymousSessionId: null, limit: 20 }),
      { warmup: 2, iters: 15 },
    ),
  )

  results.push(
    await bench(
      'B1b. GET /recommendations/feed (prod globalCache 30s)',
      () => recServiceCached.startFeed({ viewerId, anonymousSessionId: null, limit: 20 }),
      { warmup: 2, iters: 15 },
    ),
  )

  results.push(
    await bench(
      'B2. pgvector semantic recall (1536d HNSW, 5k rows)',
      () =>
        findSemanticRecallCandidates(db, {
          vector: queryVec1536,
          model: STUB_EMBEDDING_MODEL,
          limit: 40,
          viewerUserId: viewerId,
        }),
      { warmup: 3, iters: 20 },
    ),
  )

  results.push(
    await bench(
      'B3. pgvector visual recall (1024d HNSW, 5k rows)',
      () =>
        topKSimilarListingsByVisual(db, {
          vector: queryVec1024,
          model: VISUAL_MODEL,
          limit: 40,
          filter: sql`true`,
        }),
      { warmup: 3, iters: 20 },
    ),
  )

  results.push(
    await bench(
      'B4a. GET /listings?q=iPad (common keyword)',
      () =>
        listingStore.listFeed({
          status: 'ACTIVE',
          search: 'iPad',
          sort: 'newest',
          limit: 20,
          cursor: null,
        }),
      { warmup: 3, iters: 20 },
    ),
  )

  results.push(
    await bench(
      'B4b. GET /listings?q=MacBook Pro M4 (rare keyword, trgm GIN)',
      () =>
        listingStore.listFeed({
          status: 'ACTIVE',
          search: 'MacBook Pro M4',
          sort: 'newest',
          limit: 20,
          cursor: null,
        }),
      { warmup: 3, iters: 20 },
    ),
  )

  results.push(
    await bench(
      'B5. GET /listings?limit=20 (feed + views/wants)',
      () =>
        listingStore.listFeed({
          status: 'ACTIVE',
          sort: 'newest',
          limit: 20,
          cursor: null,
        }),
      { warmup: 3, iters: 20 },
    ),
  )

  results.push(
    await bench(
      'B6a. Auth loadViewer (single INNER JOIN, uncached)',
      () => authServiceUncached.loadViewer(token),
      { warmup: 5, iters: 50 },
    ),
  )

  results.push(
    await bench('B6b. Auth loadViewer (prod 3s cache)', () => authServiceCached.loadViewer(token), {
      warmup: 5,
      iters: 50,
    }),
  )

  const WORKER_JOBS = 40
  await pg.unsafe(`DELETE FROM jobs WHERE type = 'MATCH_LISTING'`)
  for (let i = 0; i < WORKER_JOBS; i++) {
    await pg.unsafe(`
      INSERT INTO jobs (id, type, status, payload, run_at)
      VALUES (uuidv7(), 'MATCH_LISTING', 'PENDING', '{"listingId":"bench-${i}"}'::jsonb, now())
    `)
  }
  const queue = createJobQueue(db, {
    handlers: {
      MATCH_LISTING: async () => {
        await Bun.sleep(15)
        return { ok: true }
      },
    },
  })
  const w0 = performance.now()
  const drained = await drainQueueBatch(queue, { concurrency: 8 })
  const workerElapsedMs = performance.now() - w0
  const workerJobsPerSec = Number(((drained * 1000) / workerElapsedMs).toFixed(2))

  console.log(`\n=== BENCHMARK RESULTS (${LABEL}) ===`)
  console.table(results)
  console.log(
    `B7. Worker drain (${drained} jobs @ 15ms I/O, concurrency=8): ${workerElapsedMs.toFixed(1)}ms (${workerJobsPerSec} jobs/sec)`,
  )

  await pg.unsafe(`DELETE FROM jobs WHERE payload->>'listingId' LIKE 'bench-%'`)
  await pg.close()
}

await runBenchmarks()
