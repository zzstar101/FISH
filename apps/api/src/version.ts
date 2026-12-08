import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

export const DEFAULT_API_VERSION = '0.0.0'

export interface ReleaseMeta {
  version?: unknown
  commit?: unknown
  deployedAt?: unknown
}

export interface ResolveApiVersionOptions {
  envVersion?: string
  metaPath?: string
}

const DEFAULT_RELEASE_META_PATH = resolve(import.meta.dir, '../../..', '.release-meta.json')

function normalizeVersionTag(raw: string): string {
  return raw.trim().replace(/^v(?=\d)/, '')
}

function shortCommit(raw: string): string {
  const cleaned = raw.trim()
  if (!/^[0-9a-f]{7,40}$/i.test(cleaned)) return ''
  return cleaned.slice(0, 8).toLowerCase()
}

/**
 * 解析当前 API 进程的运行版本号（用于 `GET /health`）：
 * 1. 优先读取环境变量 `FISH_RELEASE_VERSION`；
 * 2. 其次读取部署期写入仓库根目录的 `.release-meta.json`（格式 `<version>+<shortSha>`）；
 * 3. 本地开发未注入时回落 `'0.0.0'`。
 */
export function resolveApiVersion(options: ResolveApiVersionOptions = {}): string {
  const envVersion = options.envVersion?.trim()
  if (envVersion) {
    return normalizeVersionTag(envVersion)
  }

  const metaPath = options.metaPath ?? DEFAULT_RELEASE_META_PATH
  if (!existsSync(metaPath)) {
    return DEFAULT_API_VERSION
  }

  try {
    const parsed = JSON.parse(readFileSync(metaPath, 'utf8')) as ReleaseMeta
    const version = typeof parsed.version === 'string' ? normalizeVersionTag(parsed.version) : ''
    const commit = typeof parsed.commit === 'string' ? shortCommit(parsed.commit) : ''

    if (version && commit) {
      return version.includes('+') ? version : `${version}+${commit}`
    }
    if (version) return version
    if (commit) return `${DEFAULT_API_VERSION}+${commit}`
  } catch {
    // 元信息损坏时不阻断 API 启动，回落默认版本号。
  }

  return DEFAULT_API_VERSION
}

/** API 版本：优先从环境变量或部署期 `.release-meta.json` 注入，本地缺省为 `0.0.0`。 */
export const API_VERSION = resolveApiVersion({
  envVersion: process.env.FISH_RELEASE_VERSION,
})
