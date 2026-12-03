import { describe, expect, test } from 'bun:test'
import type { WishCreateInput, WishStatus, WishUpdateInput } from '@fish/contracts/wishes/schema'
import { decodePublicId, PUBLIC_ID_PREFIX } from '@fish/shared/public-id'
import { createWishService, WishServiceError } from './service'
import type { EditableWishFields, PoolRow, WishRow, WishStore } from './store'

const userA = '01930000-0000-7000-8000-00000000000a'
const userB = '01930000-0000-7000-8000-00000000000b'
const internalWish = (id: string) => decodePublicId(PUBLIC_ID_PREFIX.wish, id)
const testUser = (index: number) =>
  `01930000-0000-7000-8000-${index.toString(16).padStart(12, '0')}`

class MemoryWishStore implements WishStore {
  rows: WishRow[] = []
  records: { id: string; version: number }[] = []

  async createOrGetRecent(
    row: WishRow,
    activeLimit: number,
    createdAfter: Date,
    options?: {
      moderationStatus?: 'APPROVED' | 'PENDING_REVIEW'
      enqueueJobs?: boolean
      moderation?: { decision: string }
    },
  ) {
    const duplicate = this.rows.find(
      (item) =>
        item.user_id === row.user_id &&
        item.keyword === row.keyword &&
        item.category === row.category &&
        item.status === 'ACTIVE' &&
        new Date(item.created_at) > createdAfter,
    )
    if (duplicate) return { kind: 'duplicate' as const, row: { ...duplicate } }
    if (
      this.rows.filter((item) => item.user_id === row.user_id && item.status === 'ACTIVE').length >=
      activeLimit
    ) {
      return { kind: 'active-limit' as const }
    }
    // 真实 store 的 `updated_at` 由数据库 `now()` 生成（`INSERT ... now()`，见 `store.ts` 的
    // `NewWishRow` 说明），内存替身在这里补上"数据库生成"的那一半。
    if (options?.moderation) this.records.push({ id: row.id, version: 1 })
    const created: WishRow = {
      ...row,
      moderation_status: options?.moderationStatus ?? 'APPROVED',
      content_version: 1,
      pending_keyword: null,
      pending_description: null,
      pending_version: null,
      updated_at: new Date(),
    }
    this.rows.push(created)
    return { kind: 'created' as const, row: { ...created } }
  }

  async findById(id: string) {
    const row = this.rows.find((item) => item.id === id)
    return row ? { ...row } : null
  }

  async listByUser(userId: string, filter: { status?: WishStatus; limit: number; offset: number }) {
    const matched = this.rows
      .filter((row) => row.user_id === userId && (!filter.status || row.status === filter.status))
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
    return {
      rows: matched.slice(filter.offset, filter.offset + filter.limit),
      total: matched.length,
    }
  }

  async setPending(
    id: string,
    input: { keyword: string; description: string | null; version: number },
    moderation?: { decision: string },
  ) {
    const row = this.rows.find((item) => item.id === id && item.status === 'ACTIVE')
    if (!row) return null
    // 与 SQL store 一致：被拒愿望的新提交重新进入待审；已通过的旧公开版本保持 APPROVED。
    if (row.moderation_status === 'REJECTED') row.moderation_status = 'PENDING_REVIEW'
    if (moderation) {
      const version = row.pending_version ?? (row.content_version ?? 1) + 1
      this.records = this.records.filter((record) => record.id !== id)
      this.records.push({ id, version })
      row.pending_version = version
      row.pending_keyword = input.keyword
      row.pending_description = input.description
      return { ...row }
    }
    row.pending_keyword = input.keyword
    row.pending_description = input.description
    row.pending_version = input.version
    return { ...row }
  }

  async update(
    id: string,
    fields: EditableWishFields,
    options?: {
      advanceContentVersion?: boolean
      clearPending?: boolean
      moderationStatus?: 'APPROVED'
    },
  ) {
    const row = this.rows.find((item) => item.id === id && item.status === 'ACTIVE')
    if (!row) return null
    if (options?.advanceContentVersion) row.content_version = (row.content_version ?? 1) + 1
    if (options?.moderationStatus !== undefined) row.moderation_status = options.moderationStatus
    if (options?.clearPending) {
      row.pending_keyword = null
      row.pending_description = null
      row.pending_version = null
      this.records = this.records.filter((record) => record.id !== id)
    }
    Object.assign(row, {
      ...(fields.keyword === undefined ? {} : { keyword: fields.keyword }),
      ...(fields.category === undefined ? {} : { category: fields.category }),
      ...(fields.budgetMinCents === undefined ? {} : { budget_min_cents: fields.budgetMinCents }),
      ...(fields.budgetMaxCents === undefined ? {} : { budget_max_cents: fields.budgetMaxCents }),
      ...(fields.description === undefined ? {} : { description: fields.description }),
      ...(fields.acceptSimilar === undefined ? {} : { accept_similar: fields.acceptSimilar }),
      // 真实 store 的 `updated_at` 由数据库 `now()` 写（`$onUpdate`，见 packages/db/src/schema/common.ts），
      // 内存替身只要求"推进"这个语义。
      updated_at: new Date(),
    })
    return { ...row }
  }

  async updateStatusIfActive(id: string, status: 'CLOSED' | 'FULFILLED') {
    const row = this.rows.find((item) => item.id === id && item.status === 'ACTIVE')
    if (!row) return null
    row.status = status
    row.updated_at = new Date()
    return { ...row }
  }

  async aggregatePool(minCount: number, limit: number): Promise<PoolRow[]> {
    const groups = new Map<string, WishRow[]>()
    for (const row of this.rows.filter(
      (item) => item.status === 'ACTIVE' && item.moderation_status === 'APPROVED',
    )) {
      const key = `${row.keyword}:${row.category}`
      groups.set(key, [...(groups.get(key) ?? []), row])
    }
    return [...groups.values()]
      .filter((rows) => rows.length >= minCount)
      .map((rows) => ({
        keyword: rows[0]?.keyword ?? '',
        category: rows[0]?.category ?? 'other',
        want_count: rows.length,
        median_budget_cents:
          rows.map((row) => row.budget_max_cents).sort((a, b) => a - b)[
            Math.floor(rows.length / 2)
          ] ?? 0,
      }))
      .slice(0, limit)
  }
}

const createInput: WishCreateInput = {
  keyword: '机械键盘',
  category: 'DIGITAL',
  budgetMinCents: 10000,
  budgetMaxCents: 20000,
  acceptSimilar: true,
}

function setup(enqueue: (id: string) => Promise<void> = async () => undefined) {
  const store = new MemoryWishStore()
  const queued: string[] = []
  const service = createWishService({
    store,
    matchQueue: {
      enqueue: async (id) => {
        queued.push(id)
        await enqueue(id)
      },
    },
  })
  return { store, queued, service }
}

describe('wish service', () => {
  test('creates a wish and retries match enqueue when a duplicate submission is replayed', async () => {
    const { queued, service } = setup()
    const first = await service.createWish(userA, createInput)
    const second = await service.createWish(userA, createInput)

    expect(internalWish(first.id)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    )
    expect(second.id).toBe(first.id)
    expect(queued).toEqual([internalWish(first.id), internalWish(first.id)])
  })

  test('allows a retry to re-enqueue a record after a prior enqueue failure', async () => {
    let attempts = 0
    const { queued, service } = setup(async () => {
      attempts += 1
      if (attempts === 1) throw new Error('queue unavailable')
    })

    await expect(service.createWish(userA, createInput)).rejects.toThrow('queue unavailable')
    await expect(service.createWish(userA, createInput)).resolves.toMatchObject({
      keyword: '机械键盘',
    })
    expect(queued).toHaveLength(2)
  })

  test('enforces the ten ACTIVE wish limit', async () => {
    const { service } = setup()
    for (let i = 0; i < 10; i += 1) {
      await service.createWish(userA, { ...createInput, keyword: `键盘${i}` })
    }
    await expect(
      service.createWish(userA, { ...createInput, keyword: '鼠标' }),
    ).rejects.toMatchObject(new WishServiceError(409, 'ACTIVE 愿望最多 10 条'))
  })

  test('prevents other users from viewing or changing a wish', async () => {
    const { service } = setup()
    const wish = await service.createWish(userA, createInput)
    await expect(service.getWish(userB, internalWish(wish.id))).rejects.toMatchObject(
      new WishServiceError(403, '无权查看该愿望'),
    )
    await expect(service.closeWish(userB, internalWish(wish.id))).rejects.toMatchObject(
      new WishServiceError(403, '无权操作该愿望'),
    )
  })

  test('allows ACTIVE to CLOSED/FULFILLED and makes repeated transitions idempotent', async () => {
    const { service } = setup()
    const closed = await service.createWish(userA, createInput)
    expect((await service.closeWish(userA, internalWish(closed.id))).status).toBe('CLOSED')
    expect((await service.closeWish(userA, internalWish(closed.id))).status).toBe('CLOSED')

    const fulfilled = await service.createWish(userA, { ...createInput, keyword: '耳机' })
    expect((await service.fulfillWish(userA, internalWish(fulfilled.id))).status).toBe('FULFILLED')
    await expect(service.closeWish(userA, internalWish(fulfilled.id))).rejects.toMatchObject(
      new WishServiceError(409, '愿望已经处于终态'),
    )
  })

  test('关闭/完成愿望时补投向量刷新：状态流转推进实体版本后，向量行不得被判过期', async () => {
    const { service, queued } = setup()
    const closed = await service.createWish(userA, createInput)
    const fulfilled = await service.createWish(userA, { ...createInput, keyword: '耳机' })
    queued.length = 0

    await service.closeWish(userA, internalWish(closed.id))
    // 重复关闭不写状态，但仍须补投：上一次状态写入的投递可能失败（状态已提交、客户端重试）。
    await service.closeWish(userA, internalWish(closed.id))
    await service.fulfillWish(userA, internalWish(fulfilled.id))

    expect(queued).toEqual([
      internalWish(closed.id),
      internalWish(closed.id),
      internalWish(fulfilled.id),
    ])
    // 没有状态流转（下面这条已处于终态且与目标不同）不得凭空补投。
    await expect(service.closeWish(userA, internalWish(fulfilled.id))).rejects.toMatchObject(
      new WishServiceError(409, '愿望已经处于终态'),
    )
    expect(queued).toHaveLength(3)
  })

  test('并发竞态输家返回目标态时同样补投：这是一次成功返回，客户端不会重试', async () => {
    // 模拟竞态：另一个连接（或同一次提交的重试）先把状态写成目标态，本次条件更新因此落空。
    class RacingWishStore extends MemoryWishStore {
      override async updateStatusIfActive(id: string, status: 'CLOSED' | 'FULFILLED') {
        const row = this.rows.find((item) => item.id === id)
        if (!row) return null
        row.status = status
        row.updated_at = new Date()
        return null
      }
    }
    const store = new RacingWishStore()
    const queued: string[] = []
    const service = createWishService({
      store,
      matchQueue: {
        enqueue: async (id) => {
          queued.push(id)
        },
      },
    })
    const wish = await service.createWish(userA, createInput)
    queued.length = 0

    expect((await service.closeWish(userA, internalWish(wish.id))).status).toBe('CLOSED')
    expect(queued).toEqual([internalWish(wish.id)])
  })

  test('validates a partial update against the existing budget range', async () => {
    const { service } = setup()
    const wish = await service.createWish(userA, createInput)
    await expect(
      service.updateWish(userA, internalWish(wish.id), { budgetMinCents: 30000 }),
    ).rejects.toThrow('budgetMaxCents 必须 ≥ budgetMinCents')
    const updated = await service.updateWish(userA, internalWish(wish.id), {
      keyword: '  蓝牙耳机  ',
      description: null,
    } as WishUpdateInput)
    expect(updated.keyword).toBe('蓝牙耳机')
    expect(updated.description).toBeNull()
  })

  test('invalidates the pool cache even when match enqueue fails', async () => {
    let failEnqueue = false
    const { service } = setup(async () => {
      if (failEnqueue) throw new Error('queue unavailable')
    })
    for (let i = 0; i < 3; i += 1) await service.createWish(testUser(i), createInput)
    expect((await service.getPool()).items[0]?.wantCount).toBe(3)

    failEnqueue = true
    await expect(service.createWish(testUser(4), createInput)).rejects.toThrow('queue unavailable')

    expect((await service.getPool()).items[0]?.wantCount).toBe(4)
  })

  test('returns only k-anonymous active groups and caches the pool', async () => {
    const { store, service } = setup()
    for (let i = 0; i < 3; i += 1) await service.createWish(testUser(i), createInput)
    await service.createWish(testUser(9), { ...createInput, keyword: '独有商品' })

    expect((await service.getPool()).items).toHaveLength(1)
    const original = store.aggregatePool.bind(store)
    let calls = 0
    store.aggregatePool = async (...args: Parameters<WishStore['aggregatePool']>) => {
      calls += 1
      return original(...args)
    }
    await service.getPool()
    expect(calls).toBe(0)
  })

  test('invalidatePoolCache 后下一次 getPool 重新聚合', async () => {
    const { store, service } = setup()
    for (let i = 0; i < 3; i += 1) await service.createWish(testUser(i), createInput)
    await service.getPool()
    const original = store.aggregatePool.bind(store)
    let calls = 0
    store.aggregatePool = async (...args: Parameters<WishStore['aggregatePool']>) => {
      calls += 1
      return original(...args)
    }
    service.invalidatePoolCache()
    await service.getPool()
    expect(calls).toBe(1)
  })
})

describe('wish moderation (#694 M5)', () => {
  const allow = {
    decision: 'ALLOW' as const,
    provider: 'LOCAL' as const,
    policyVersion: 'test',
    providerRequestId: null,
    suggestion: 'Pass' as const,
    label: null,
    subLabel: null,
    score: null,
    matchedRules: [],
    matchedTermsMasked: [],
  }
  const review = { ...allow, decision: 'REVIEW' as const, suggestion: 'Review' as const }
  const block = { ...allow, decision: 'BLOCK' as const, suggestion: 'Block' as const }
  const policyOf = (results: unknown[]) => ({
    calls: 0,
    async moderateWish() {
      const result = results[Math.min(this.calls, results.length - 1)]
      this.calls += 1
      if (result instanceof Error) throw result
      return result as typeof allow
    },
  })
  const setupWith = (policy: { moderateWish: () => Promise<typeof allow> }) => {
    const store = new MemoryWishStore()
    const queued: string[] = []
    const service = createWishService({
      store,
      matchQueue: { enqueue: async (id) => void queued.push(id) },
      moderation: policy,
    })
    return { store, queued, service }
  }

  test('REVIEW 新建：落待审愿望与记录，不投递匹配', async () => {
    const { store, queued, service } = setupWith(policyOf([review]))
    const wish = await service.createWish(userA, createInput)
    expect(wish.moderationStatus).toBe('PENDING_REVIEW')
    expect(store.records).toEqual([{ id: internalWish(wish.id), version: 1 }])
    expect(queued).toEqual([])
  })

  test('BLOCK 新建：422 且不落库、不投递', async () => {
    const { store, queued, service } = setupWith(policyOf([block]))
    await expect(service.createWish(userA, createInput)).rejects.toMatchObject({
      status: 422,
      code: 'WISH_CONTENT_BLOCKED',
    })
    expect(store.rows).toHaveLength(0)
    expect(queued).toEqual([])
  })

  test('审核上游故障 fail-closed：503 不落库', async () => {
    const failure = Object.assign(new Error('timeout'), {
      name: 'ContentModerationError',
      reason: 'timeout',
    })
    const { store, service } = setupWith(policyOf([failure]))
    await expect(service.createWish(userA, createInput)).rejects.toMatchObject({
      status: 503,
      code: 'CONTENT_MODERATION_UNAVAILABLE',
    })
    expect(store.rows).toHaveLength(0)
  })

  test('REVIEW 编辑：公开内容不变，只写 pending 与版本记录', async () => {
    const policy = policyOf([allow, review])
    const { store, queued, service } = setupWith(policy)
    const created = await service.createWish(userA, createInput)
    queued.length = 0
    const updated = await service.updateWish(userA, internalWish(created.id), {
      keyword: '静音键盘',
    })
    expect(updated.keyword).toBe(createInput.keyword)
    expect(updated.pendingReview).toBe(true)
    expect(store.rows[0]?.pending_keyword).toBe('静音键盘')
    expect(store.records).toHaveLength(1)
    expect(store.records[0]?.version).toBe(2)
    expect(queued).toEqual([])
  })

  test('PENDING_REVIEW 新建：只改预算不清审核记录，愿望仍可被管理端审批', async () => {
    const { store, queued, service } = setupWith(policyOf([review]))
    const created = await service.createWish(userA, createInput)
    expect(store.records).toHaveLength(1)
    expect(queued).toEqual([])

    const updated = await service.updateWish(userA, internalWish(created.id), {
      budgetMaxCents: 25_000,
    })
    expect(updated.moderationStatus).toBe('PENDING_REVIEW')
    expect(updated.pendingReview).toBe(false)
    expect(store.records).toHaveLength(1)
    expect(store.rows[0]?.content_version).toBe(1)
    // 待审愿望的非文本编辑不得投递 MATCH_WISH，否则 pending keyword 会暴露给卖家。
    expect(queued).toEqual([])
  })

  test('全字段快照只改预算：不误判为文本编辑，保留在途待审文本', async () => {
    const policy = policyOf([allow, review])
    const { store, queued, service } = setupWith(policy)
    const created = await service.createWish(userA, createInput)
    await service.updateWish(userA, internalWish(created.id), { keyword: '静音键盘' })
    queued.length = 0

    const updated = await service.updateWish(userA, internalWish(created.id), {
      keyword: createInput.keyword,
      category: createInput.category,
      budgetMinCents: createInput.budgetMinCents,
      budgetMaxCents: 25_000,
      description: null,
      acceptSimilar: true,
    })
    expect(updated.pendingReview).toBe(true)
    expect(store.rows[0]?.pending_keyword).toBe('静音键盘')
    expect(store.rows[0]?.content_version).toBe(1)
    expect(store.records).toHaveLength(1)
  })

  test('重复提交与 pending 相同的文本且只改预算：不得绕过审核公开', async () => {
    const policy = policyOf([allow, review])
    const { store, service } = setupWith(policy)
    const created = await service.createWish(userA, createInput)
    await service.updateWish(userA, internalWish(created.id), { keyword: '静音键盘' })

    const updated = await service.updateWish(userA, internalWish(created.id), {
      keyword: '静音键盘',
      budgetMaxCents: 25_000,
    })
    expect(updated.keyword).toBe(createInput.keyword)
    expect(updated.pendingReview).toBe(true)
    expect(store.rows[0]?.pending_keyword).toBe('静音键盘')
    expect(store.rows[0]?.content_version).toBe(1)
    expect(store.records).toHaveLength(1)
  })

  test('第二次部分文本编辑：保留另一项在途待审文本', async () => {
    const policy = policyOf([allow, review, review])
    const { store, service } = setupWith(policy)
    const created = await service.createWish(userA, createInput)

    await service.updateWish(userA, internalWish(created.id), { keyword: '静音键盘' })
    await service.updateWish(userA, internalWish(created.id), { description: '需要静音轴体' })
    expect(store.rows[0]?.pending_keyword).toBe('静音键盘')
    expect(store.rows[0]?.pending_description).toBe('需要静音轴体')
  })

  test('第二次部分文本编辑通过审核：两项 pending 文本都写回公开内容', async () => {
    const policy = policyOf([allow, review, allow])
    const { store, service } = setupWith(policy)
    const created = await service.createWish(userA, createInput)

    await service.updateWish(userA, internalWish(created.id), { keyword: '静音键盘' })
    const updated = await service.updateWish(userA, internalWish(created.id), {
      description: '需要静音轴体',
    })
    expect(updated.keyword).toBe('静音键盘')
    expect(updated.description).toBe('需要静音轴体')
    expect(updated.pendingReview).toBe(false)
    expect(store.rows[0]?.content_version).toBe(2)
    expect(store.records).toHaveLength(0)
  })

  test('REJECTED：提交需复核文本后重新进入 PENDING_REVIEW', async () => {
    const policy = policyOf([allow, review])
    const { store, service } = setupWith(policy)
    const created = await service.createWish(userA, createInput)
    if (store.rows[0]) store.rows[0].moderation_status = 'REJECTED'

    const updated = await service.updateWish(userA, internalWish(created.id), {
      keyword: '加微信新名字',
    })
    expect(updated.moderationStatus).toBe('PENDING_REVIEW')
    expect(updated.pendingReview).toBe(true)
    expect(store.rows[0]?.pending_version).toBe(2)
    expect(store.records).toHaveLength(1)
  })

  test('PENDING_REVIEW 新建：文本改成合规内容并 ALLOW 后转 APPROVED，清掉待审记录', async () => {
    const policy = policyOf([review, allow])
    const { store, service } = setupWith(policy)
    const created = await service.createWish(userA, createInput)

    const updated = await service.updateWish(userA, internalWish(created.id), {
      keyword: '静音键盘',
    })
    expect(updated.keyword).toBe('静音键盘')
    expect(updated.moderationStatus).toBe('APPROVED')
    expect(updated.pendingReview).toBe(false)
    expect(store.records).toHaveLength(0)
    expect(store.rows[0]?.content_version).toBe(2)
  })

  test('REJECTED：文本改成合规内容并 ALLOW 后恢复 APPROVED', async () => {
    const policy = policyOf([allow, allow])
    const { store, service } = setupWith(policy)
    const created = await service.createWish(userA, createInput)
    if (store.rows[0]) store.rows[0].moderation_status = 'REJECTED'

    const updated = await service.updateWish(userA, internalWish(created.id), {
      keyword: '合规键盘',
    })
    expect(updated.moderationStatus).toBe('APPROVED')
    expect(store.rows[0]?.content_version).toBe(2)
  })

  test('BLOCK 编辑：旧公开内容保留且不写 pending', async () => {
    const policy = policyOf([allow, block])
    const { store, service } = setupWith(policy)
    const created = await service.createWish(userA, createInput)
    await expect(
      service.updateWish(userA, internalWish(created.id), { keyword: '赌博' }),
    ).rejects.toMatchObject({ status: 422, code: 'WISH_CONTENT_BLOCKED' })
    expect(store.rows[0]?.keyword).toBe(createInput.keyword)
    expect(store.rows[0]?.pending_keyword).toBeNull()
  })
})
