import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  appendHistoryLock,
  buildLockEntry,
  type JournalEntry,
  readHistoryLock,
} from './write-migration-history-lock'

const tempDirs: string[] = []

function fixture(tags: readonly string[]): { dir: string; journal: JournalEntry[] } {
  const dir = mkdtempSync(join(tmpdir(), 'fish-migration-lock-'))
  tempDirs.push(dir)
  mkdirSync(join(dir, 'meta'), { recursive: true })
  const journal = tags.map((tag, index) => ({
    tag,
    when: 1_800_000_000_000 + index,
    breakpoints: true,
  }))
  for (const entry of journal) {
    writeFileSync(join(dir, `${entry.tag}.sql`), `-- ${entry.tag}\n`)
    const prefix = entry.tag.split('_')[0]
    writeFileSync(join(dir, 'meta', `${prefix}_snapshot.json`), `{"tag":"${entry.tag}"}\n`)
  }
  return { dir, journal }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('migration 历史锁只追加', () => {
  test('首次生成写入全部条目，新迁移只追加尾部', () => {
    const { dir, journal } = fixture(['20260101000000_a', '20260102000000_b'])
    const first = appendHistoryLock(null, journal, dir)
    expect(first.entries).toHaveLength(2)

    const nextJournal = [
      ...journal,
      { tag: '20260103000000_c', when: 1_800_000_000_002, breakpoints: true },
    ]
    writeFileSync(join(dir, '20260103000000_c.sql'), '-- c\n')
    writeFileSync(join(dir, 'meta', '20260103000000_snapshot.json'), '{"tag":"c"}\n')
    const second = appendHistoryLock(first, nextJournal, dir)

    expect(second.entries).toHaveLength(3)
    expect(second.entries[0]).toEqual(first.entries[0])
    expect(second.entries[1]).toEqual(first.entries[1])
    expect(second.entries[2]?.tag).toBe('20260103000000_c')
  })

  test('已入锁的 SQL 被改写时拒绝更新锁', () => {
    const { dir, journal } = fixture(['20260101000000_a'])
    const lock = appendHistoryLock(null, journal, dir)
    writeFileSync(join(dir, '20260101000000_a.sql'), '-- tampered\n')

    expect(() => appendHistoryLock(lock, journal, dir)).toThrow(/历史 migration 被修改/)
  })

  test('已入锁的 when 被改写时拒绝更新锁', () => {
    const { dir, journal } = fixture(['20260101000000_a'])
    const lock = appendHistoryLock(null, journal, dir)
    const first = journal[0]
    if (first === undefined) throw new Error('fixture 缺少 journal 条目')

    expect(() => appendHistoryLock(lock, [{ ...first, when: 1_900_000_000_000 }], dir)).toThrow(
      /历史 migration 被修改/,
    )
  })

  test('已入锁的 breakpoints 被改写时拒绝更新锁', () => {
    const { dir, journal } = fixture(['20260101000000_a'])
    const lock = appendHistoryLock(null, journal, dir)
    const first = journal[0]
    if (first === undefined) throw new Error('fixture 缺少 journal 条目')

    expect(() => appendHistoryLock(lock, [{ ...first, breakpoints: false }], dir)).toThrow(
      /历史 migration 被修改/,
    )
  })

  test('journal 比锁短时拒绝（删除历史条目）', () => {
    const { dir, journal } = fixture(['20260101000000_a', '20260102000000_b'])
    const lock = appendHistoryLock(null, journal, dir)
    const first = journal[0]
    if (first === undefined) throw new Error('fixture 缺少 journal 条目')

    expect(() => appendHistoryLock(lock, [first], dir)).toThrow(/比 journal 多/)
  })

  test('锁文件不存在时返回 null，存在时读回条目', () => {
    const { dir, journal } = fixture(['20260101000000_a'])
    expect(readHistoryLock(dir)).toBeNull()
    const lock = appendHistoryLock(null, journal, dir)
    writeFileSync(join(dir, 'migrations-history.lock.json'), JSON.stringify(lock))
    expect(readHistoryLock(dir)?.entries).toEqual(lock.entries)
  })

  test('buildLockEntry 的 snapshot 路径使用 tag 的 UTC+8 前缀', () => {
    const { dir, journal } = fixture(['20260101000000_a'])
    const first = journal[0]
    if (first === undefined) throw new Error('fixture 缺少 journal 条目')
    expect(buildLockEntry(first, dir).snapshotSha256).toMatch(/^[0-9a-f]{64}$/)
  })
})
