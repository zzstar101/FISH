import { describe, expect, test } from 'bun:test'
import { newId } from '@fish/db/ids'
import type { users } from '@fish/db/schema/users'
import { createAuthService } from './service'
import type { Sessions } from './session'

function makeUserRow(
  id: string,
  overrides: Partial<typeof users.$inferSelect> = {},
): typeof users.$inferSelect {
  const now = new Date()
  return {
    id,
    uid: '1234567890',
    nickname: '小鱼',
    avatarUrl: null,
    signature: null,
    authStatus: 'VERIFIED',
    verifiedAt: now,
    campusEmail: 'test@gku.edu.cn',
    phone: null,
    role: 'USER',
    accountStatus: 'ACTIVE',
    deletionRequestedAt: null,
    purgeScheduledAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  }
}

describe('createAuthService viewer cache & single-JOIN resolveWithUser', () => {
  test('开启缓存后 TTL 内命中内存、logout 与 invalidateUser 立即失效、过期后重查', async () => {
    const userId = newId()
    let nowMs = 10_000
    let resolveCalls = 0
    let currentRow = makeUserRow(userId)

    const sessions = {
      resolve: async () => {
        throw new Error('should use resolveWithUser')
      },
      resolveWithUser: async () => {
        resolveCalls += 1
        return { user: currentRow, expiresAt: new Date(nowMs + 60_000) }
      },
      revoke: async () => {},
      create: async () => {
        throw new Error('unused')
      },
      createWith: async () => {
        throw new Error('unused')
      },
    } as unknown as Sessions

    const service = createAuthService({
      db: {} as never,
      sessions,
      viewerCacheTtlMs: 3_000,
      now: () => nowMs,
    })

    const v1 = await service.loadViewer('tok-a')
    const v2 = await service.loadViewer('tok-a')
    expect(resolveCalls).toBe(1)
    expect(v1?.me.nickname).toBe('小鱼')
    expect(v2).toBe(v1)

    // invalidateUser 立即失效
    currentRow = makeUserRow(userId, { nickname: '大鱼' })
    service.invalidateUser(userId)
    const v3 = await service.loadViewer('tok-a')
    expect(resolveCalls).toBe(2)
    expect(v3?.me.nickname).toBe('大鱼')

    // logout 立即失效
    await service.logout('tok-a')
    await service.loadViewer('tok-a')
    expect(resolveCalls).toBe(3)

    // TTL 过期后重新查库
    nowMs += 3_001
    await service.loadViewer('tok-a')
    expect(resolveCalls).toBe(4)
  })

  test('并发失效竞态：在途 loadViewer 在 invalidateUser 或 logout 之后返回时不会把陈旧结果写回缓存', async () => {
    const userId = newId()
    const nowMs = 20_000
    let resolveCalls = 0
    let currentRow: typeof users.$inferSelect | null = makeUserRow(userId, { nickname: '旧昵称' })
    let releaseStaleLookup: (() => void) | null = null

    const sessions = {
      resolve: async () => {
        throw new Error('should use resolveWithUser')
      },
      resolveWithUser: async () => {
        resolveCalls += 1
        const snapshot = currentRow
        if (releaseStaleLookup !== null) {
          await new Promise<void>((resolve) => {
            const prev = releaseStaleLookup
            releaseStaleLookup = () => {
              prev?.()
              resolve()
            }
          })
        }
        return snapshot ? { user: snapshot, expiresAt: new Date(nowMs + 60_000) } : null
      },
      revoke: async () => {
        currentRow = null
      },
      create: async () => {
        throw new Error('unused')
      },
      createWith: async () => {
        throw new Error('unused')
      },
    } as unknown as Sessions

    const service = createAuthService({
      db: {} as never,
      sessions,
      viewerCacheTtlMs: 3_000,
      now: () => nowMs,
    })

    // 场景 1：loadViewer 读库途中发生资料变更并触发 invalidateUser
    releaseStaleLookup = () => {}
    const inFlightProfile = service.loadViewer('tok-race')
    currentRow = makeUserRow(userId, { nickname: '新昵称' })
    service.invalidateUser(userId)

    releaseStaleLookup?.()
    releaseStaleLookup = null
    const staleResult = await inFlightProfile
    expect(staleResult?.me.nickname).toBe('旧昵称')

    // 后续请求必须重查拿到新昵称，而非命中被旧结果污染的缓存
    const freshResult = await service.loadViewer('tok-race')
    expect(resolveCalls).toBe(2)
    expect(freshResult?.me.nickname).toBe('新昵称')

    // 场景 2：loadViewer 读库途中发生 logout，旧结果返回后不得让已撤销会话复活进缓存
    service.invalidateAll()
    releaseStaleLookup = () => {}
    const inFlightLogout = service.loadViewer('tok-race')
    await service.logout('tok-race')

    releaseStaleLookup?.()
    releaseStaleLookup = null
    await inFlightLogout

    const afterLogout = await service.loadViewer('tok-race')
    expect(afterLogout).toBeNull()
    expect(resolveCalls).toBe(4)
  })
})
