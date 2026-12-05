import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

interface JournalEntry {
  tag: string
  when: number
  breakpoints: boolean
}

interface HistoryLock {
  version: number
  entries: {
    tag: string
    when: number
    breakpoints: boolean
    sqlSha256: string
    snapshotSha256: string
  }[]
}

const MIGRATIONS_DIR = join(import.meta.dir, 'migrations')
const journal = JSON.parse(readFileSync(join(MIGRATIONS_DIR, 'meta', '_journal.json'), 'utf8')) as {
  entries: JournalEntry[]
}
const lock = JSON.parse(
  readFileSync(join(import.meta.dir, 'migrations-history.lock.json'), 'utf8'),
) as HistoryLock

function sha256(path: string): string {
  return new Bun.CryptoHasher('sha256').update(readFileSync(path)).digest('hex')
}

/**
 * 冻结**已合入**的 migration 历史（tag / when / breakpoints / SQL / snapshot 的字节哈希）。
 *
 * 这条规则原先只是 agent 指令：已合入迁移的 tag、when、
 * 文件内容一个字节都不改，新迁移只能由 `generate` 追加。文字约束容易被忽略，
 * 这里把全部已生成迁移变成可执行断言；`generate` 会同步刷新锁文件。
 */
test('已合入 migration 的 tag/when/breakpoints/SQL/snapshot 与冻结锁逐字节一致', () => {
  expect(lock.version).toBe(1)
  // 锁必须覆盖全部 journal 条目：新增迁移后未刷新锁会在这里失败。
  expect(lock.entries.map((e) => [e.tag, e.when, e.breakpoints])).toEqual(
    journal.entries.map((e) => [e.tag, e.when, e.breakpoints]),
  )

  for (const entry of lock.entries) {
    const prefix = entry.tag.split('_')[0]
    const sqlPath = join(MIGRATIONS_DIR, `${entry.tag}.sql`)
    const snapshotPath = join(MIGRATIONS_DIR, 'meta', `${prefix}_snapshot.json`)
    expect(sha256(sqlPath), `历史 migration 被修改：${entry.tag}.sql`).toBe(entry.sqlSha256)
    expect(sha256(snapshotPath), `历史 snapshot 被修改：${prefix}_snapshot.json`).toBe(
      entry.snapshotSha256,
    )
  }
})
