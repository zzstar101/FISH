import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * seed 的 TRUNCATE 清单从**最新 migration snapshot** 派生（#476 之后的所有业务表）。
 *
 * 为什么要派生：手写清单每加一张表都要同步改 `seed.ts` + 注释 + `seed.test.ts`，
 * 漏一张就会在运行时撞 `0A000`（表被外键引用），或悄悄留下上一轮数据。
 * snapshot 是 drizzle-kit 生成出来的 schema 唯一真源，新增表会自动进入清单。
 *
 * 只保留三张明确不清理的表（语义见 `seed.ts` 中 `listingNumbers` 附近注释）：
 * - `listing_numbers`：历史商品编号必须保持占用，重复 seed 只能由同一 UUID 取回；
 * - `listing_lookup_attempts`：60s 限流台账，subjectKey 是 HMAC，不引用业务表；
 * - `id_rekeys`：ID 迁移台账，无外键。
 *
 * 如果将来需要新增"不清理"的表，必须改这里并写清理由，而不是继续往 seed.ts 堆注释。
 */
export const SEED_KEPT_TABLES = ['id_rekeys', 'listing_lookup_attempts', 'listing_numbers'] as const

const MIGRATIONS_DIR = join(import.meta.dir, 'migrations')

interface MigrationJournal {
  entries: { tag: string; when: number }[]
}

interface MigrationSnapshot {
  tables: Record<string, unknown>
}

function normalizeTableName(key: string): string {
  if (key.startsWith('public.')) return key.slice('public.'.length)
  if (key.includes('.')) {
    throw new Error(
      `migration snapshot 含非 public schema 表：${JSON.stringify(key)}；seed 只支持 public`,
    )
  }
  return key
}

function assertSafeTableName(name: string): string {
  if (!/^[a-z][a-z0-9_]*$/.test(name)) {
    throw new Error(`migration snapshot 中出现非法表名：${JSON.stringify(name)}`)
  }
  return name
}

/** 从 snapshot 的 `public.<table>` 键派生可 TRUNCATE 的表名（去掉 schema 前缀并排序）。 */
export function deriveTruncateTableNames(
  snapshot: MigrationSnapshot,
  kept: readonly string[] = SEED_KEPT_TABLES,
): string[] {
  const keptSet = new Set(kept)
  const names = Object.keys(snapshot.tables)
    .map(normalizeTableName)
    .map(assertSafeTableName)
    .filter((name) => !keptSet.has(name))
  return [...new Set(names)].sort()
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T
}

/** 读取仓库内最新 migration snapshot 并返回 seed 的 TRUNCATE 表名。 */
export function truncateTableNamesFromMigrations(migrationsDir: string = MIGRATIONS_DIR): string[] {
  const journal = readJson<MigrationJournal>(join(migrationsDir, 'meta', '_journal.json'))
  const last = journal.entries.at(-1)
  if (!last) throw new Error('migration journal 为空，无法派生 seed TRUNCATE 清单')
  const snapshotPath = join(migrationsDir, 'meta', `${last.tag.split('_')[0]}_snapshot.json`)
  return deriveTruncateTableNames(readJson<MigrationSnapshot>(snapshotPath))
}

/** 生成 `TRUNCATE TABLE "a", "b"` 的 SQL；表名已在 `deriveTruncateTableNames` 校验过。 */
export function truncateSql(tableNames: readonly string[]): string {
  if (tableNames.length === 0) throw new Error('seed TRUNCATE 清单为空')
  return `TRUNCATE TABLE ${tableNames.map((name) => `"${assertSafeTableName(name)}"`).join(', ')}`
}
