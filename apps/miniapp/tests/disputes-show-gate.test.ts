import { beforeEach, describe, expect, test } from 'bun:test'

describe('纠纷 dirty 标记：语义', () => {
  beforeEach(async () => {
    const { clearDisputesDirty } = await import('@/features/disputes/refresh')
    clearDisputesDirty()
  })

  test('没人置位时消费为 false', async () => {
    const { consumeDisputesDirty } = await import('@/features/disputes/refresh')
    expect(consumeDisputesDirty()).toBe(false)
  })

  test('置位后消费一次为 true，且只触发一次', async () => {
    const { consumeDisputesDirty, markDisputesDirty } = await import('@/features/disputes/refresh')
    markDisputesDirty()
    expect(consumeDisputesDirty()).toBe(true)
    expect(consumeDisputesDirty()).toBe(false)
  })

  test('可以反复置位（每次写操作都要能触发一次重拉）', async () => {
    const { consumeDisputesDirty, markDisputesDirty } = await import('@/features/disputes/refresh')
    markDisputesDirty()
    markDisputesDirty()
    expect(consumeDisputesDirty()).toBe(true)
    expect(consumeDisputesDirty()).toBe(false)
    markDisputesDirty()
    expect(consumeDisputesDirty()).toBe(true)
  })

  test('clear 把标记丢掉：这次进页会全量读，标记要表达的事已被覆盖', async () => {
    const { clearDisputesDirty, consumeDisputesDirty, markDisputesDirty } = await import(
      '@/features/disputes/refresh'
    )
    markDisputesDirty()
    clearDisputesDirty()
    expect(consumeDisputesDirty()).toBe(false)
  })
})
