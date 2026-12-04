import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

interface JournalEntry {
  tag: string
  when: number
}

interface HistoryLock {
  version: number
  entries: {
    tag: string
    when: number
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
 * 冻结**已合入**的 migration 历史（tag / when / SQL / snapshot 的字节哈希）。
 *
 * 这条规则原先写在 `AGENTS.md` / `packages/db/AGENTS.md`：已合入迁移的 tag、when、
 * 文件内容一个字节都不改，新迁移只能由 `generate` 追加。文字约束容易被忽略，
 * 这里把历史快照变成可执行断言；新迁移不在锁里，因此正常追加不会失败。
 */
test('已合入 migration 的 tag/when/SQL/snapshot 与冻结锁逐字节一致', () => {
  expect(lock.version).toBe(1)
  // 历史条目必须是 journal 的前缀：删条目/重排历史都会在这里失败。
  expect(journal.entries.slice(0, lock.entries.length).map((e) => [e.tag, e.when])).toEqual(
    lock.entries.map((e) => [e.tag, e.when]),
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
