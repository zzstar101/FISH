import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'

/**
 * 响应契约「入严出宽」自动化守门测试。
 *
 * 鱼小应的体验版与正式版共用生产 API，后端常领先线上正式版一个或多个版本。
 * 如果任何响应 / DTO / 实时事件 Schema 使用了 `z.strictObject`，后端新增哪怕一个可选字段，
 * 旧正式版客户端在 `.parse()` 时就会直接抛出 `ZodError` 导致页面崩溃。
 *
 * 规则：
 * - 请求体 / 查询参数 / Worker Job Payload 继续使用 `z.strictObject`（入严）；
 * - 所有服务端返回给客户端的响应、DTO 与实时事件一律使用普通 `z.object`（出宽，未知字段自动剥离）。
 *
 * 仅允许历史已发版快照 Schema 留在显式豁免名单中（如 `VisualSearchLegacyResponseSchema`）。
 */

const FROZEN_LEGACY_STRICT_ALLOWLIST = new Set<string>([
  // #638：专门模拟 #584 之前已发布老小程序的 strict 校验器，用于验证旧端回归，不是新响应契约。
  'visual/schema.ts#VisualSearchLegacyResponseSchema',
])

const RESPONSE_LIKE_NAME_PATTERN =
  /(Response|Dto|Event|Result|View|Summary|Overview|Detail|Card|Item|Profile|Snapshot|Restriction|Interpretation|SubjectBox|Stats)Schema$/i

const INPUT_OR_INTERNAL_NAME_PATTERN =
  /(Input|Request|Query|Param|Job|Payload|Batch|Report|Breakdown|Contribution)Schema$/i

type ZodLikeDef = {
  type?: string
  catchall?: { def?: { type?: string } }
  shape?: Record<string, unknown>
  element?: unknown
  options?: unknown[]
  innerType?: unknown
  in?: unknown
  out?: unknown
  valueType?: unknown
  left?: unknown
  right?: unknown
}

function getZodDef(value: unknown): ZodLikeDef | null {
  if (typeof value !== 'object' || value === null) return null
  const candidate = value as { def?: unknown; _zod?: { def?: unknown } }
  const def = candidate.def ?? candidate._zod?.def
  if (typeof def !== 'object' || def === null) return null
  return def as ZodLikeDef
}

function findStrictObjectPaths(
  schema: unknown,
  path: string,
  visited: WeakSet<object>,
  hits: string[],
): void {
  if (typeof schema !== 'object' || schema === null) return
  if (visited.has(schema)) return
  visited.add(schema)

  const def = getZodDef(schema)
  if (!def) return

  if (def.type === 'object') {
    if (def.catchall?.def?.type === 'never') {
      hits.push(path)
    }
    if (def.shape) {
      for (const [key, fieldSchema] of Object.entries(def.shape)) {
        findStrictObjectPaths(fieldSchema, `${path}.${key}`, visited, hits)
      }
    }
    return
  }

  if (def.element) {
    findStrictObjectPaths(def.element, `${path}[]`, visited, hits)
  }
  if (Array.isArray(def.options)) {
    def.options.forEach((option, index) => {
      findStrictObjectPaths(option, `${path}|${index}`, visited, hits)
    })
  }
  if (def.innerType) {
    findStrictObjectPaths(def.innerType, path, visited, hits)
  }
  if (def.in) {
    findStrictObjectPaths(def.in, `${path}.in`, visited, hits)
  }
  if (def.out) {
    findStrictObjectPaths(def.out, `${path}.out`, visited, hits)
  }
  if (def.valueType) {
    findStrictObjectPaths(def.valueType, `${path}.*`, visited, hits)
  }
  if (def.left) {
    findStrictObjectPaths(def.left, `${path}&left`, visited, hits)
  }
  if (def.right) {
    findStrictObjectPaths(def.right, `${path}&right`, visited, hits)
  }
}

describe('contracts response schemas forward-compatibility guard', () => {
  test('no server-to-client response/DTO/event schema uses z.strictObject', async () => {
    const contractsSrcRoot = join(import.meta.dir, '..')
    const glob = new Bun.Glob('**/*.ts')
    const violations: string[] = []
    let inspectedCount = 0

    for await (const relative of glob.scan({ cwd: contractsSrcRoot })) {
      const normalized = relative.replaceAll('\\', '/')
      if (normalized.endsWith('.test.ts') || normalized.endsWith('.d.ts')) continue

      const mod = (await import(join(contractsSrcRoot, normalized))) as Record<string, unknown>
      for (const [exportName, exportedValue] of Object.entries(mod)) {
        if (!RESPONSE_LIKE_NAME_PATTERN.test(exportName)) continue
        if (INPUT_OR_INTERNAL_NAME_PATTERN.test(exportName)) continue
        if (!getZodDef(exportedValue)) continue

        const qualified = `${normalized}#${exportName}`
        if (FROZEN_LEGACY_STRICT_ALLOWLIST.has(qualified)) continue

        inspectedCount += 1
        const hits: string[] = []
        findStrictObjectPaths(exportedValue, exportName, new WeakSet<object>(), hits)
        for (const hit of hits) {
          violations.push(`${normalized}: ${hit}`)
        }
      }
    }

    expect(inspectedCount).toBeGreaterThan(20)
    expect(violations).toEqual([])
  })
})
