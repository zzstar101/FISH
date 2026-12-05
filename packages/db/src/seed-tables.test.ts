import { expect, test } from 'bun:test'
import {
  deriveTruncateTableNames,
  SEED_KEPT_TABLES,
  truncateSql,
  truncateTableNamesFromMigrations,
} from './seed-tables'

test('seed TRUNCATE 清单从最新 migration snapshot 派生且只排除三张台账', () => {
  const tables = truncateTableNamesFromMigrations()
  expect(tables.length).toBeGreaterThan(60)
  expect(tables).toContain('users')
  expect(tables).toContain('listings')
  for (const kept of SEED_KEPT_TABLES) expect(tables).not.toContain(kept)
  expect([...SEED_KEPT_TABLES].sort()).toEqual([
    'id_rekeys',
    'listing_lookup_attempts',
    'listing_numbers',
  ])
})

test('新增 snapshot 表会不带人工清单地自动进入 TRUNCATE', () => {
  const names = deriveTruncateTableNames({
    tables: {
      'public.users': {},
      'public.brand_new_business_table': {},
      'public.listing_numbers': {},
    },
  })
  expect(names).toEqual(['brand_new_business_table', 'users'])
})

test('非 public schema 表会显式拒绝，而不是在 seed 时抛非法表名', () => {
  expect(() => deriveTruncateTableNames({ tables: { 'auth.users': {} } })).toThrow(
    '非 public schema',
  )
})

test('snapshot 非法表名会被拒绝，避免把生成物里的脏字符拼进 SQL', () => {
  expect(() => deriveTruncateTableNames({ tables: { 'public.bad-name; drop': {} } })).toThrow(
    '非法表名',
  )
})

test('truncateSql 输出带引号的单条 TRUNCATE 语句', () => {
  expect(truncateSql(['users', 'listings'])).toBe('TRUNCATE TABLE "users", "listings"')
  expect(() => truncateSql([])).toThrow('清单为空')
})
