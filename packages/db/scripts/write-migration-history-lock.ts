#!/usr/bin/env bun
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

interface JournalEntry {
  tag: string
  when: number
}

const srcDir = join(import.meta.dir, '..', 'src')
const migrationsDir = join(srcDir, 'migrations')
const journal = JSON.parse(readFileSync(join(migrationsDir, 'meta', '_journal.json'), 'utf8')) as {
  entries: JournalEntry[]
}

function sha256(path: string): string {
  return new Bun.CryptoHasher('sha256').update(readFileSync(path)).digest('hex')
}

const entries = journal.entries.map((entry) => {
  const prefix = entry.tag.split('_')[0]
  return {
    tag: entry.tag,
    when: entry.when,
    sqlSha256: sha256(join(migrationsDir, `${entry.tag}.sql`)),
    snapshotSha256: sha256(join(migrationsDir, 'meta', `${prefix}_snapshot.json`)),
  }
})

const lock = {
  version: 1,
  note: '历史 migration 的 tag/when/SQL/snapshot 内容哈希锁；generate 后自动更新，历史条目永不修改。',
  entries,
}
writeFileSync(join(srcDir, 'migrations-history.lock.json'), `${JSON.stringify(lock, null, 2)}\n`)
console.log(`[migrations] 已写入 ${entries.length} 条历史迁移哈希`)
