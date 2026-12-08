import { elapsedMs, errorMessage, logErrorEvent } from '../log'
import type { JobQueue, RunOutcome } from './queue'

export const DEFAULT_WORKER_CONCURRENCY = 8
export const MIN_WORKER_CONCURRENCY = 1
export const MAX_WORKER_CONCURRENCY = 32
export const DEFAULT_DRAIN_MAX_JOBS = 64
export const IDLE_MIN_POLL_MS = 100
export const IDLE_MAX_POLL_MS = 1000

/**
 * 解析并钳制 Worker 单进程并发度（`WORKER_CONCURRENCY`）。
 * 非法/未配置回退默认值，不阻断启动；上限 32 避免打满单实例 Postgres 连接池。
 */
export function parseWorkerConcurrency(raw: string | undefined): number {
  if (!raw) return DEFAULT_WORKER_CONCURRENCY
  const parsed = Number(raw)
  if (!Number.isInteger(parsed)) return DEFAULT_WORKER_CONCURRENCY
  return Math.max(MIN_WORKER_CONCURRENCY, Math.min(MAX_WORKER_CONCURRENCY, parsed))
}

/** 队列空转时的指数退避：空闲延迟从 100ms 逐步回落到 1000ms，有活后立刻归位。 */
export function nextIdleDelayMs(
  previousDelayMs: number,
  bounds: { minMs?: number; maxMs?: number } = {},
): number {
  const minMs = bounds.minMs ?? IDLE_MIN_POLL_MS
  const maxMs = bounds.maxMs ?? IDLE_MAX_POLL_MS
  if (previousDelayMs < minMs) return minMs
  return Math.min(maxMs, previousDelayMs * 2)
}

export type DrainQueueOptions = {
  concurrency: number
  /**
   * 单轮最多排空的 job 数量上限（默认 `DEFAULT_DRAIN_MAX_JOBS = 64`）。
   * 持续高负载下每满一轮即把控制权交回外层主循环以触发 `scheduleDispatcher.tick()`，
   * 外层看到 `drained > 0` 会 0ms 立即进入下一轮，不增加空转延迟也不饿死周期杂务。
   */
  maxJobs?: number
  onSettled?: (outcome: RunOutcome, durationMs: number) => Promise<void> | void
  signal?: AbortSignal
}

/**
 * 以有界并发连续排空就绪 job（零间隔不 sleep），直到所有槽位都拿到 `null` 或达到 `maxJobs` 上限。
 *
 * 依赖 `queue.claimNext()` 的 `FOR UPDATE SKIP LOCKED`：多个并发槽位不会领到同一行。
 * 返回本轮共完成的 job 条数；调用方据此决定立即进入下一轮（先 tick 周期杂务）还是按空闲退避休眠。
 */
export async function drainQueueBatch(
  queue: Pick<JobQueue, 'runOnce'>,
  options: DrainQueueOptions,
): Promise<number> {
  const slots = Math.max(1, Math.floor(options.concurrency))
  const rawMax = options.maxJobs ?? DEFAULT_DRAIN_MAX_JOBS
  const maxJobs = Number.isFinite(rawMax)
    ? Math.max(1, Math.floor(rawMax))
    : Number.POSITIVE_INFINITY
  let reserved = 0
  let processed = 0

  const runSlot = async (): Promise<void> => {
    while (!options.signal?.aborted) {
      if (reserved >= maxJobs) return
      reserved += 1
      const startedAt = Bun.nanoseconds()
      const outcome = await queue.runOnce()
      if (!outcome) return
      processed += 1
      if (options.onSettled) {
        await options.onSettled(outcome, elapsedMs(startedAt))
      }
    }
  }

  await Promise.all(Array.from({ length: slots }, () => runSlot()))
  return processed
}

export type PeriodicSchedule = {
  intervalMs: number
  lastRunAt: number
  run: (now: Date) => Promise<void>
}

/**
 * 周期杂务调度器：与主任务队列解耦，按各自间隔异步触发且单任务防重入，
 * 避免小时级清理/回填任务阻塞实时 `MATCH_*` / `EMBED_*` / 审核队列。
 */
export function createScheduleDispatcher(
  schedules: readonly PeriodicSchedule[],
  nowMs: () => number = () => performance.now(),
  wallClock: () => Date = () => new Date(),
) {
  const running = new Set<PeriodicSchedule>()

  return {
    tick(): Promise<void>[] {
      const now = nowMs()
      const launched: Promise<void>[] = []
      for (const schedule of schedules) {
        if (running.has(schedule)) continue
        if (now - schedule.lastRunAt < schedule.intervalMs) continue
        schedule.lastRunAt = now
        running.add(schedule)
        const task = schedule
          .run(wallClock())
          .catch((error) => {
            logErrorEvent({
              event: 'worker.schedule_failed',
              intervalMs: schedule.intervalMs,
              error: errorMessage(error),
            })
          })
          .finally(() => {
            running.delete(schedule)
          })
        launched.push(task)
      }
      return launched
    },
    inFlightCount(): number {
      return running.size
    },
  }
}
