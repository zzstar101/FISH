#!/usr/bin/env bun
/**
 * 校验并追加 migration 历史锁。
 *
 * 锁是**只追加**的：journal 前 N 条必须与锁里已有条目逐字节一致，只有第 N+1 条起的新迁移
 * 才会被追加。已合入迁移被改掉后再跑本脚本会直接失败，不会把新哈希写回去。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface JournalEntry {
  tag: string
  when: number
  breakpoints: boolean
}

export interface LockEntry {
  tag: string
  when: number
  breakpoints: boolean
  sqlSha256: string
  snapshotSha256: string
}

export interface HistoryLock {
  version: 1
  note: string
  entries: LockEntry[]
}

export const LOCK_NOTE =
  '历史 migration 的 tag/when/SQL/snapshot 内容哈希锁；只追加新条目，已有条目永不改写。'

function sha256(path: string): string {
  return new Bun.CryptoHasher('sha256').update(readFileSync(path)).digest('hex')
}

export function buildLockEntry(entry: JournalEntry, migrationsDir: string): LockEntry {
  const prefix = entry.tag.split('_')[0]
  return {
    tag: entry.tag,
    when: entry.when,
    breakpoints: entry.breakpoints,
    sqlSha256: sha256(join(migrationsDir, `${entry.tag}.sql`)),
    snapshotSha256: sha256(join(migrationsDir, 'meta', `${prefix}_snapshot.json`)),
  }
}

/** 读取现有锁；文件不存在时返回 null（首次生成）。 */
export function readHistoryLock(srcDir: string): HistoryLock | null {
  try {
    return JSON.parse(
      readFileSync(join(srcDir, 'migrations-history.lock.json'), 'utf8'),
    ) as HistoryLock
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null
    throw error
  }
}

/**
 * 把 journal 中尚未入锁的新迁移追加到锁；已有条目的任何字段变化都会抛错。
 */
export function appendHistoryLock(
  existing: HistoryLock | null,
  journalEntries: readonly JournalEntry[],
  migrationsDir: string,
): HistoryLock {
  const computed = journalEntries.map((entry) => buildLockEntry(entry, migrationsDir))

  if (existing === null) {
    return { version: 1, note: LOCK_NOTE, entries: computed }
  }
  if (existing.version !== 1) {
    throw new Error(`不支持的 migration 历史锁版本：${String(existing.version)}`)
  }
  if (existing.entries.length > computed.length) {
    throw new Error(
      `migration 历史锁比 journal 多 ${existing.entries.length - computed.length} 条：历史条目被删除或 journal 被回退`,
    )
  }

  for (let index = 0; index < existing.entries.length; index += 1) {
    const oldEntry = existing.entries[index]
    const newEntry = computed[index]
    if (oldEntry === undefined || newEntry === undefined) {
      throw new Error(`migration 历史锁与 journal 在索引 ${index} 处无法对齐`)
    }
    for (const field of ['tag', 'when', 'breakpoints', 'sqlSha256', 'snapshotSha256'] as const) {
      if (oldEntry[field] !== newEntry[field]) {
        throw new Error(
          `历史 migration 被修改：${oldEntry.tag} 的 ${field} 与锁不一致（锁 ${String(oldEntry[field])}，当前 ${String(newEntry[field])}）`,
        )
      }
    }
  }

  return { version: 1, note: LOCK_NOTE, entries: computed }
}

function main(): void {
  const srcDir = join(import.meta.dir, '..', 'src')
  const migrationsDir = join(srcDir, 'migrations')
  const journal = JSON.parse(
    readFileSync(join(migrationsDir, 'meta', '_journal.json'), 'utf8'),
  ) as {
    entries: JournalEntry[]
  }
  const existing = readHistoryLock(srcDir)
  const lock = appendHistoryLock(existing, journal.entries, migrationsDir)
  writeFileSync(join(srcDir, 'migrations-history.lock.json'), `${JSON.stringify(lock, null, 2)}\n`)
  const added = lock.entries.length - (existing?.entries.length ?? 0)
  console.log(`[migrations] 历史锁 ${lock.entries.length} 条（本次追加 ${added} 条）`)
}

if (import.meta.main) {
  try {
    main()
  } catch (error) {
    console.error(`[migrations] ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}
