import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

interface SnapshotIndex {
  method: string
  columns: { expression: string; opclass?: string }[]
  where?: string
}

interface Snapshot {
  tables: Record<
    string,
    {
      columns: Record<string, { type: string }>
      indexes: Record<string, SnapshotIndex>
      checkConstraints: Record<string, { value: string }>
    }
  >
}

function latestSnapshot(): Snapshot {
  const dir = join(import.meta.dir, 'migrations')
  const journal = JSON.parse(readFileSync(join(dir, 'meta', '_journal.json'), 'utf8')) as {
    entries: { tag: string }[]
  }
  const tag = journal.entries.at(-1)?.tag
  if (!tag) throw new Error('migration journal 为空')
  return JSON.parse(
    readFileSync(join(dir, 'meta', `${tag.split('_')[0]}_snapshot.json`), 'utf8'),
  ) as Snapshot
}

/**
 * pgvector 维度与向量索引的硬约束：
 * 1. `embeddings.embedding` 必须是 `vector(1536)`，不能写裸 `vector`（不校验维度、HNSW 也建不了）；
 * 2. `dimensions` 列必须有 `= 1536` 的 CHECK；
 * 3. `embeddings` 与 `listing_visual_embeddings` 的 HNSW 索引必须使用 `vector_cosine_ops`（与 `<=>` 匹配），
 *    且 `embeddings` 的两条部分索引必须带对应的 `listing_id / wish_id IS NOT NULL` 谓词。
 */
function embeddingsTable(): Snapshot['tables'][string] {
  const table = latestSnapshot().tables['public.embeddings']
  if (!table) throw new Error('snapshot 缺少 public.embeddings')
  return table
}

function column(table: Snapshot['tables'][string], name: string) {
  const value = table.columns[name]
  if (!value) throw new Error(`embeddings 缺少列 ${name}`)
  return value
}

function expectCosineHnswIndex(
  index: SnapshotIndex | undefined,
  name: string,
  expectedWhere?: RegExp,
) {
  if (!index) throw new Error(`snapshot 缺少向量索引 ${name}`)
  expect(index.method).toBe('hnsw')
  expect(index.columns).toHaveLength(1)
  expect(index.columns[0]?.expression).toBe('embedding')
  expect(index.columns[0]?.opclass).toBe('vector_cosine_ops')
  if (expectedWhere) {
    expect(index.where ?? '').toMatch(expectedWhere)
  } else {
    expect(index.where).toBeUndefined()
  }
}

test('embeddings 的 pgvector 维度契约由 snapshot 强制', () => {
  const embeddings = embeddingsTable()
  expect(column(embeddings, 'embedding').type).toBe('vector(1536)')
  const dimensionCheck = embeddings.checkConstraints.embeddings_dimensions_matches_column
  if (!dimensionCheck) throw new Error('embeddings 缺少 dimensions CHECK')
  expect(dimensionCheck.value).toMatch(/^\s*\(?"embeddings"\."dimensions" = 1536\)?\s*$/)
})

test('embeddings 与 listing_visual_embeddings 已建立经实测验证的 HNSW 向量索引', () => {
  const snapshot = latestSnapshot()
  const embeddings = embeddingsTable()
  const embeddingHnswNames = Object.entries(embeddings.indexes)
    .filter(([, index]) => index.method === 'hnsw')
    .map(([name]) => name)
    .sort()
  expect(embeddingHnswNames).toEqual([
    'embeddings_listing_embedding_hnsw_idx',
    'embeddings_wish_embedding_hnsw_idx',
  ])
  expectCosineHnswIndex(
    embeddings.indexes.embeddings_listing_embedding_hnsw_idx,
    'embeddings_listing_embedding_hnsw_idx',
    /listing_id"?\s+is not null/i,
  )
  expectCosineHnswIndex(
    embeddings.indexes.embeddings_wish_embedding_hnsw_idx,
    'embeddings_wish_embedding_hnsw_idx',
    /wish_id"?\s+is not null/i,
  )

  const visual = snapshot.tables['public.listing_visual_embeddings']
  if (!visual) throw new Error('snapshot 缺少 public.listing_visual_embeddings')
  const visualHnswNames = Object.entries(visual.indexes)
    .filter(([, index]) => index.method === 'hnsw')
    .map(([name]) => name)
  expect(visualHnswNames).toEqual(['listing_visual_embeddings_embedding_hnsw_idx'])
  expectCosineHnswIndex(
    visual.indexes.listing_visual_embeddings_embedding_hnsw_idx,
    'listing_visual_embeddings_embedding_hnsw_idx',
  )
})
