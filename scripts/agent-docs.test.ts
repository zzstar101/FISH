import { expect, test } from 'bun:test'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const ROOT = join(import.meta.dir, '..')

/** 这些文件是 agent 会读的入口；它们的命令与链接必须可执行/可解析。 */
export const AGENT_DOCS = [
  'AGENTS.md',
  'README.md',
  'apps/miniapp/AGENTS.md',
  'packages/db/AGENTS.md',
  'docs/architecture.md',
  'docs/miniapp-dev-workflow.md',
] as const

/** 根指令的上下文预算：超过就说明又在一本正经地复述代码。 */
export const MAX_ROOT_AGENTS_BYTES = 7000

interface Manifest {
  name: string
  scripts?: Record<string, string>
}

function manifests(root: string): Map<string, Manifest> {
  const result = new Map<string, Manifest>()
  for (const group of ['apps', 'packages']) {
    const dir = join(root, group)
    if (!existsSync(dir)) continue
    for (const name of Array.from(new Bun.Glob(`*/package.json`).scanSync({ cwd: dir }))) {
      const manifest = JSON.parse(readFileSync(join(dir, name), 'utf8')) as Manifest
      result.set(manifest.name, manifest)
    }
  }
  return result
}

/** 抽出 `bun run [--filter <pkg>] <script>`，返回 null 表示不是仓内命令。 */
export function extractBunRunCommands(text: string): { packageName?: string; script: string }[] {
  const commands: { packageName?: string; script: string }[] = []
  const regex =
    /\bbun run (?:--filter\s+['"`]?(@fish\/[a-z0-9-]+|\*)['"`]?\s+)?([a-z][a-z0-9:_-]*)/g
  for (const match of text.matchAll(regex)) {
    commands.push({ packageName: match[1], script: match[2] })
  }
  return commands
}

export function unknownScripts(root: string, docs: readonly string[]): string[] {
  const all = manifests(root)
  const failures: string[] = []
  for (const doc of docs) {
    const text = readFileSync(join(root, doc), 'utf8')
    for (const command of extractBunRunCommands(text)) {
      if (command.packageName === '*') continue
      const target = command.packageName
        ? all.get(command.packageName)
        : (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as Manifest)
      if (!target) {
        failures.push(`${doc}: 引用了不存在的 workspace 包 ${command.packageName}`)
        continue
      }
      if (!target.scripts?.[command.script]) {
        failures.push(
          `${doc}: bun run ${command.packageName ? `--filter '${command.packageName}' ` : ''}${command.script} 没有对应 script`,
        )
      }
    }
  }
  return failures
}

export function brokenRelativeLinks(root: string, docs: readonly string[]): string[] {
  const failures: string[] = []
  for (const doc of docs) {
    const source = readFileSync(join(root, doc), 'utf8')
    for (const match of source.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
      const href = match[1].trim()
      if (/^(?:https?:|mailto:|#)/.test(href)) continue
      const path = href.split('#')[0]
      if (!path) continue
      const absolute = resolve(root, dirname(doc), path)
      if (!existsSync(absolute)) failures.push(`${doc}: 链接目标不存在 ${href}`)
    }
  }
  return failures
}

test('agent 文档中的 bun run 命令都能在 package.json 找到', () => {
  expect(unknownScripts(ROOT, AGENT_DOCS)).toEqual([])
})

test('agent 文档中的相对链接都能解析', () => {
  expect(brokenRelativeLinks(ROOT, AGENT_DOCS)).toEqual([])
})

test('根 AGENTS.md 不超过 7000 字节（超过说明又在复述代码）', () => {
  expect(statSync(join(ROOT, 'AGENTS.md')).size).toBeLessThanOrEqual(MAX_ROOT_AGENTS_BYTES)
})
