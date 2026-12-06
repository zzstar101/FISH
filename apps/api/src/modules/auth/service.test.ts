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
})
