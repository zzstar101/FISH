import { expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

interface PackageManifest {
  name: string
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  exports?: Record<string, string>
  dir: string
}

const ROOT = join(import.meta.dir, '..')

/** 这些包在运行时不允许出现：Bun 原生 API 已覆盖，或项目明确排除该组件。 */
export const BANNED_RUNTIME_DEPENDENCIES = [
  '@elastic/elasticsearch',
  '@hono/node-server',
  'better-sqlite3',
  'ioredis',
  'kafkajs',
  'mongodb',
  'mysql2',
  'pg',
  'postgres',
  'redis',
] as const

function readManifest(dir: string): PackageManifest {
  return {
    ...(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Omit<
      PackageManifest,
      'dir'
    >),
    dir,
  }
}

export function workspaceManifests(root: string = ROOT): PackageManifest[] {
  const dirs = [join(root, 'package.json')]
  for (const group of ['apps', 'packages']) {
    for (const name of readdirSync(join(root, group), { withFileTypes: true })) {
      if (name.isDirectory() && existsSync(join(root, group, name.name, 'package.json'))) {
        dirs.push(join(root, group, name.name, 'package.json'))
      }
    }
  }
  return dirs.map((manifest) => readManifest(join(manifest, '..')))
}

export function bannedDependencyViolations(
  manifests: PackageManifest[],
): { package: string; dependency: string; field: string }[] {
  const banned = new Set<string>(BANNED_RUNTIME_DEPENDENCIES)
  const violations: { package: string; dependency: string; field: string }[] = []
  for (const manifest of manifests) {
    for (const field of [
      'dependencies',
      'devDependencies',
      'peerDependencies',
      'optionalDependencies',
    ] as const) {
      for (const dependency of Object.keys(manifest[field] ?? {})) {
        if (!banned.has(dependency)) continue
        // `postgres` 只允许作为 packages/db 的 devDependency（drizzle-kit CLI 的 Node 例外）。
        if (
          dependency === 'postgres' &&
          manifest.name === '@fish/db' &&
          field === 'devDependencies'
        ) {
          continue
        }
        violations.push({ package: manifest.name, dependency, field })
      }
    }
  }
  return violations
}

/** 提取静态 import / 字面量动态 import / 字面量 require 中的 @fish/* 说明符。 */
export function fishImportSpecifiers(source: string): string[] {
  const specifiers =
    /\b(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s*)['"](@fish\/[^'"]+)['"]/g
  return [...source.matchAll(specifiers)].map((match) => match[1])
}

export function findUnsupportedFishImports(root: string): string[] {
  const manifests = workspaceManifests(root)
  const byName = new Map(
    manifests.filter((m) => m.name.startsWith('@fish/')).map((m) => [m.name, m]),
  )
  const files = Bun.spawnSync(['git', 'ls-files', '-z'], { cwd: root })
    .stdout.toString()
    .split('\0')
    .filter((file) => /\.(?:ts|tsx)$/.test(file))
  const failures: string[] = []
  for (const file of files) {
    if (!existsSync(join(root, file))) continue // 工作区里已删除、尚未提交的文件
    const source = readFileSync(join(root, file), 'utf8')
    for (const specifier of fishImportSpecifiers(source)) {
      const [scope, packageName, ...rest] = specifier.split('/')
      const fullName = `${scope}/${packageName}`
      const manifest = byName.get(fullName)
      if (!manifest) {
        failures.push(`${file}: 未知 workspace 包 ${specifier}`)
        continue
      }
      const subpath = rest.join('/')
      const key = subpath ? `./${subpath}` : '.'
      if (manifest.exports?.[key]) continue
      const wildcard = manifest.exports?.['./*']
      if (wildcard && subpath) {
        const target = wildcard.replace('*', subpath)
        if (Bun.file(join(manifest.dir, target)).size > 0) continue
      }
      failures.push(`${file}: ${specifier} 不在 ${fullName} 的 exports 中`)
    }
  }
  return failures
}

test('所有 workspace 不引入被排除的运行时依赖（Bun 原生 API / 无 Redis/Kafka/OpenSearch）', () => {
  expect(bannedDependencyViolations(workspaceManifests())).toEqual([])
})

test('packages/db 保留 postgres 仅作为 drizzle-kit 的 devDependency 例外', () => {
  const db = workspaceManifests().find((manifest) => manifest.name === '@fish/db')
  expect(db?.devDependencies?.postgres).toBeString()
  expect(db?.dependencies?.postgres).toBeUndefined()
})

test('跨包 import 只能走 package.json exports 暴露的路径（禁止私有深路径）', () => {
  expect(findUnsupportedFishImports(ROOT)).toEqual([])
})

function lintConfigFiles(root: string = ROOT): string[] {
  const configName =
    /^(?:\.eslintrc(?:\.[^/]+)?|eslint\.config\.[cm]?[jt]s|\.prettierrc(?:\.[^/]+)?|prettier\.config\.[cm]?[jt]s)$/
  return Bun.spawnSync(['git', 'ls-files', '-z'], { cwd: root })
    .stdout.toString()
    .split('\0')
    .filter((file) => configName.test(file.split('/').at(-1) ?? ''))
}

test('不引入 ESLint / Prettier 配置或依赖', () => {
  const manifests = workspaceManifests()
  for (const manifest of manifests) {
    for (const field of ['dependencies', 'devDependencies'] as const) {
      const deps = manifest[field] ?? {}
      expect(
        Object.keys(deps).filter((name) => /^(?:eslint|prettier)(?:$|[-/])/.test(name)),
      ).toEqual([])
    }
  }
  expect(lintConfigFiles()).toEqual([])
})

test('devDependencies 中的运行时依赖同样会被拒绝', () => {
  expect(
    bannedDependencyViolations([
      { name: '@fish/api', dir: '/tmp/api', devDependencies: { pg: '^8.0.0' } },
    ]),
  ).toEqual([{ package: '@fish/api', dependency: 'pg', field: 'devDependencies' }])
})

test('包边界检查覆盖静态、动态与 require 导入', () => {
  expect(
    fishImportSpecifiers(
      "import { a } from '@fish/contracts/system/health'; import('@fish/db/seed'); require('@fish/ui/button')",
    ),
  ).toEqual(['@fish/contracts/system/health', '@fish/db/seed', '@fish/ui/button'])
})

test('Biome 配置把编码铁律变成可执行规则', () => {
  const biome = JSON.parse(readFileSync(join(ROOT, 'biome.json'), 'utf8')) as {
    linter: {
      rules: {
        suspicious?: { noExplicitAny?: string; noTsIgnore?: string }
        style?: {
          noRestrictedImports?: { level?: string; options?: { paths?: Record<string, string> } }
        }
        performance?: { noBarrelFile?: string }
      }
    }
  }
  const rules = biome.linter.rules
  expect(rules.suspicious?.noExplicitAny).toBe('error')
  expect(rules.suspicious?.noTsIgnore).toBe('error')
  expect(rules.performance?.noBarrelFile).toBe('error')
  expect(rules.style?.noRestrictedImports?.level).toBe('error')
  const restricted = Object.keys(rules.style?.noRestrictedImports?.options?.paths ?? {})
  for (const dependency of BANNED_RUNTIME_DEPENDENCIES) {
    if (dependency === 'postgres') continue // 由上面的 devDependency 例外断言兜住 import 侧
    expect(restricted).toContain(dependency)
  }
})
