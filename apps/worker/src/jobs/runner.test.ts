import { describe, expect, test } from 'bun:test'
import type { RunOutcome } from './queue'
import {
  createScheduleDispatcher,
  DEFAULT_WORKER_CONCURRENCY,
  drainQueueBatch,
  nextIdleDelayMs,
  parseWorkerConcurrency,
} from './runner'

describe('worker runner', () => {
  test('parseWorkerConcurrency 正确解析并钳制范围', () => {
    expect(parseWorkerConcurrency(undefined)).toBe(DEFAULT_WORKER_CONCURRENCY)
    expect(parseWorkerConcurrency('not-a-number')).toBe(DEFAULT_WORKER_CONCURRENCY)
    expect(parseWorkerConcurrency('0')).toBe(1)
    expect(parseWorkerConcurrency('16')).toBe(16)
    expect(parseWorkerConcurrency('999')).toBe(32)
  })

  test('nextIdleDelayMs 指数退避并在上限封顶', () => {
    expect(nextIdleDelayMs(0)).toBe(100)
    expect(nextIdleDelayMs(100)).toBe(200)
    expect(nextIdleDelayMs(200)).toBe(400)
    expect(nextIdleDelayMs(400)).toBe(800)
    expect(nextIdleDelayMs(800)).toBe(1000)
    expect(nextIdleDelayMs(1000)).toBe(1000)
  })

  test('drainQueueBatch 按有界并发无休眠排空队列，实测并发大于 1 且不超过上限', async () => {
    const totalJobs = 24
    const concurrency = 6
    let nextId = 0
    let inFlight = 0
    let maxInFlight = 0
    const settled: string[] = []

    const queue = {
      async runOnce(): Promise<RunOutcome | null> {
        if (nextId >= totalJobs) return null
        const id = `job-${nextId++}`
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        await Bun.sleep(10)
        inFlight -= 1
        return { id, type: 'MATCH_LISTING', status: 'DONE', lastError: null }
      },
    }

    const t0 = performance.now()
    const count = await drainQueueBatch(queue, {
      concurrency,
      onSettled: (outcome) => {
        settled.push(outcome.id)
      },
    })
    const elapsed = performance.now() - t0

    expect(count).toBe(totalJobs)
    expect(settled).toHaveLength(totalJobs)
    expect(maxInFlight).toBeGreaterThan(1)
    expect(maxInFlight).toBeLessThanOrEqual(concurrency)
    // 24 个 10ms 任务在 6 并发下理论 ~40ms，远低于串行 240ms
    expect(elapsed).toBeLessThan(180)
  })

  test('drainQueueBatch 遵守 maxJobs 上限，持续负载下把控制权交回调度循环而不饿死周期任务', async () => {
    let nextId = 0
    const queue = {
      async runOnce(): Promise<RunOutcome | null> {
        const id = `job-${nextId++}`
        await Bun.sleep(2)
        return { id, type: 'MATCH_LISTING', status: 'DONE', lastError: null }
      },
    }

    // 队列永不返回 null（模拟持续高负载），单轮排空必须在 maxJobs 处返回
    const firstBatch = await drainQueueBatch(queue, { concurrency: 4, maxJobs: 10 })
    expect(firstBatch).toBe(10)
    expect(nextId).toBe(10)

    const secondBatch = await drainQueueBatch(queue, { concurrency: 4, maxJobs: 6 })
    expect(secondBatch).toBe(6)
    expect(nextId).toBe(16)
  })

  test('createScheduleDispatcher 防止同一周期任务重叠执行并隔离异常', async () => {
    let clockMs = 1000
    let runs = 0
    let failingRuns = 0
    let shouldFail = true
    let release!: () => void

    const dispatcher = createScheduleDispatcher(
      [
        {
          intervalMs: 100,
          lastRunAt: 0,
          run: () => {
            runs += 1
            return new Promise<void>((resolve) => {
              release = resolve
            })
          },
        },
        {
          intervalMs: 100,
          lastRunAt: 0,
          run: async () => {
            failingRuns += 1
            if (shouldFail) throw new Error('schedule boom')
          },
        },
      ],
      () => clockMs,
    )

    const first = dispatcher.tick()
    expect(first).toHaveLength(2)

    // 间隔已过但慢任务仍在运行，慢任务不能重入
    clockMs = 2000
    // 等失败任务先结算（不会抛出未捕获拒绝），此时只剩慢任务在飞
    await first[1]
    expect(failingRuns).toBe(1)
    expect(dispatcher.inFlightCount()).toBe(1)

    // 失败任务在异常被隔离且释放运行态后，下次到达间隔可正常恢复派发；慢任务仍被防重入挡住
    shouldFail = false
    const recovery = dispatcher.tick()
    expect(recovery).toHaveLength(1)
    await Promise.all(recovery)
    expect(failingRuns).toBe(2)
    expect(runs).toBe(1)

    release()
    await Promise.all(first)
    expect(dispatcher.inFlightCount()).toBe(0)

    // 慢任务结束后再次到达间隔即可重新触发
    clockMs = 2200
    const second = dispatcher.tick()
    expect(second).toHaveLength(2)
    expect(runs).toBe(2)
    release()
    await Promise.all(second)
    expect(failingRuns).toBe(3)
  })
})
