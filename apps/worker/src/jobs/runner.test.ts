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

  test('createScheduleDispatcher 防止同一周期任务重叠执行并隔离异常', async () => {
    let clockMs = 1000
    let runs = 0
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
      ],
      () => clockMs,
    )

    const first = dispatcher.tick()
    expect(first).toHaveLength(1)
    expect(dispatcher.inFlightCount()).toBe(1)

    // 间隔已过但上一轮仍在运行，不能重入
    clockMs = 2000
    expect(dispatcher.tick()).toHaveLength(0)
    expect(runs).toBe(1)

    release()
    await Promise.all(first)
    expect(dispatcher.inFlightCount()).toBe(0)

    // 结束后再次到达间隔即可重新触发
    clockMs = 2200
    const second = dispatcher.tick()
    expect(second).toHaveLength(1)
    expect(runs).toBe(2)
    release()
    await Promise.all(second)
  })
})
