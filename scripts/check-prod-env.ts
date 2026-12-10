#!/usr/bin/env bun
/**
 * 生产环境全量配置预检（停服前运行，零停机拦截缺失/非法/占位配置）。
 *
 * 直接复用 `@fish/shared/env` 中 API 与 Worker 启动时实际调用的全部加载器，
 * 一次性校验生产配置文件：
 * - `/srv/fish/.env`（API + Worker 共享，位于原子目录根以兼容 fish-ops 备份）
 * - `/etc/fish/api-mail.env`（仅 API）
 * - `/etc/fish/tencent-cloud.env`（可选，API + Worker 共享）
 *
 * 所有错误信息只报变量名与原因，绝不回显任何密文值。
 */

import { existsSync } from 'node:fs'
import { isIP } from 'node:net'
import {
  loadAiPolishEnv,
  loadCdnPurgeEnv,
  loadContentModerationEnv,
  loadEmbeddingEnv,
  loadMailTransportEnv,
  loadMeetupTokenEnv,
  loadMinMiniappVersionEnv,
  loadModerationBotEnv,
  loadModerationReviewEnv,
  loadRecommendationRateLimitEnv,
  loadServerEnv,
  loadSubscribeMessageTemplatesEnv,
  loadVisualEmbeddingEnv,
  loadVisualParseEnv,
  loadWechatEnv,
} from '../packages/shared/src/env'
import { loadLegacyMediaAuditEnv } from '../packages/shared/src/legacy-media-audit-env'

export type EnvRecord = Record<string, string | undefined>

export interface ProdEnvCheckOptions {
  shared: EnvRecord
  apiOnly: EnvRecord
  tencent?: EnvRecord
  allowHttpOrigin?: boolean
}

export interface ProdEnvCheckResult {
  ok: boolean
  errors: string[]
  warnings: string[]
}

const PLACEHOLDER_PREFIXES = ['dev-only-', 'ci-only-', 'REPLACE_']

function hasPlaceholderPrefix(value: string | undefined): boolean {
  if (!value) return false
  return PLACEHOLDER_PREFIXES.some((prefix) => value.startsWith(prefix))
}

function unquoteEnvValue(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\')
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

/**
 * 解析 systemd `EnvironmentFile` / `.env` 格式文件（支持 `#` 注释、`export `、引号、CRLF）。
 */
export function parseEnvContent(content: string): EnvRecord {
  const result: EnvRecord = {}
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '' || line.startsWith('#')) continue

    const normalized = line.startsWith('export ') ? line.slice('export '.length).trim() : line
    const eqIndex = normalized.indexOf('=')
    if (eqIndex <= 0) continue

    const key = normalized.slice(0, eqIndex).trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue

    const rawValue = normalized.slice(eqIndex + 1)
    result[key] = unquoteEnvValue(rawValue)
  }
  return result
}

function collectError(errors: string[], scope: string, fn: () => void): void {
  try {
    fn()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    errors.push(`[${scope}] ${message}`)
  }
}

/**
 * 按 systemd `EnvironmentFile` + `bun --env-file` 的实际优先级合并并校验 API / Worker 生产配置：
 * `bun --env-file` 不会覆盖已由 systemd `EnvironmentFile` 注入的环境变量，因此专属文件覆盖共享 `.env`。
 */
export function validateProdEnv(options: ProdEnvCheckOptions): ProdEnvCheckResult {
  const errors: string[] = []
  const warnings: string[] = []
  const tencent = options.tencent ?? {}
  const apiEnv: EnvRecord = { ...options.shared, ...options.apiOnly, ...tencent }
  const workerEnv: EnvRecord = { ...options.shared, ...tencent }

  let apiEmbeddingModel: string | null = null
  let workerEmbeddingModel: string | null = null

  collectError(errors, 'api', () => {
    const server = loadServerEnv(apiEnv)
    if (!options.allowHttpOrigin && !server.WEB_ORIGIN.startsWith('https://')) {
      throw new Error(
        'WEB_ORIGIN 在公网生产环境必须以 https:// 开头（决定会话 Cookie Secure 属性）',
      )
    }
    if (server.WEB_ORIGIN.endsWith('/')) {
      throw new Error('WEB_ORIGIN 不能带尾斜杠')
    }
  })

  collectError(errors, 'api', () => {
    const mail = loadMailTransportEnv(apiEnv)
    if (mail.transport === 'outbox') {
      throw new Error('生产环境禁止 MAIL_TRANSPORT=outbox（请配置 smtp 或 resend）')
    }
    if (mail.transport === 'smtp' && hasPlaceholderPrefix(mail.smtp.pass)) {
      throw new Error('SMTP_PASS 仍是占位值，请替换为真实 SMTP 专用密码')
    }
  })

  collectError(errors, 'api', () => {
    const meetup = loadMeetupTokenEnv(apiEnv)
    if (hasPlaceholderPrefix(meetup.MEETUP_TOKEN_SECRET)) {
      throw new Error('MEETUP_TOKEN_SECRET 仍是 .env.example / CI 占位值，请替换为独立强随机密钥')
    }
  })

  collectError(errors, 'api', () => {
    const ai = loadAiPolishEnv(apiEnv)
    if (ai.transport === 'stub') {
      throw new Error('生产环境禁止 AI_POLISH_TRANSPORT=stub（请配置 live 上游模型）')
    }
    if (hasPlaceholderPrefix(ai.apiKey)) {
      throw new Error('AI_POLISH_API_KEY 仍是占位值，请替换为真实上游密钥')
    }
  })

  collectError(errors, 'api', () => {
    loadWechatEnv(apiEnv, 'production')
  })

  collectError(errors, 'api', () => {
    loadContentModerationEnv(apiEnv, 'production')
  })

  collectError(errors, 'api', () => {
    const visual = loadVisualEmbeddingEnv(apiEnv, apiEnv.NODE_ENV)
    if (visual.transport === 'stub') {
      warnings.push(
        '[api] VISUAL_EMBEDDING_TRANSPORT=stub（图搜当前使用占位向量；接入多模态模型后请切到 live）',
      )
    }
  })

  collectError(errors, 'api', () => {
    loadVisualParseEnv(apiEnv)
  })

  collectError(errors, 'api', () => {
    loadSubscribeMessageTemplatesEnv(apiEnv)
  })

  collectError(errors, 'api', () => {
    const embedding = loadEmbeddingEnv(apiEnv, 'production')
    if (embedding.transport === 'live') {
      apiEmbeddingModel = embedding.model
    }
  })

  collectError(errors, 'api', () => {
    loadRecommendationRateLimitEnv(apiEnv)
  })

  collectError(errors, 'api', () => {
    loadModerationBotEnv(apiEnv)
  })

  collectError(errors, 'api', () => {
    loadMinMiniappVersionEnv(apiEnv)
  })

  collectError(errors, 'api', () => {
    const proxyIp = apiEnv.LISTING_LOOKUP_TRUSTED_PROXY_IP?.trim()
    if (proxyIp !== undefined && proxyIp !== '' && isIP(proxyIp) === 0) {
      throw new Error('LISTING_LOOKUP_TRUSTED_PROXY_IP 必须是规范 IPv4 或 IPv6 地址')
    }
  })

  collectError(errors, 'worker', () => {
    loadServerEnv(workerEnv)
  })

  collectError(errors, 'worker', () => {
    const embedding = loadEmbeddingEnv(workerEnv, 'production')
    if (embedding.transport === 'live') {
      workerEmbeddingModel = embedding.model
    }
  })

  collectError(errors, 'worker', () => {
    loadModerationReviewEnv(workerEnv)
  })

  collectError(errors, 'worker', () => {
    loadVisualEmbeddingEnv(workerEnv, workerEnv.NODE_ENV)
  })

  collectError(errors, 'worker', () => {
    loadCdnPurgeEnv(workerEnv)
  })

  collectError(errors, 'worker', () => {
    loadLegacyMediaAuditEnv(workerEnv)
  })

  if (
    apiEmbeddingModel !== null &&
    workerEmbeddingModel !== null &&
    apiEmbeddingModel !== workerEmbeddingModel
  ) {
    errors.push(
      '[consistency] API 与 Worker 的 EMBEDDING_MODEL 不一致，请确认没有在 api-mail.env 中覆盖共享配置',
    )
  }

  return { ok: errors.length === 0, errors, warnings }
}

function readArg(argv: readonly string[], name: string, fallback: string): string {
  const index = argv.indexOf(name)
  if (index === -1) return fallback
  const value = argv[index + 1]
  if (!value || value.startsWith('--')) {
    throw new Error(`参数 ${name} 缺少文件路径`)
  }
  return value
}

async function readEnvFile(path: string, required: boolean): Promise<EnvRecord> {
  if (!existsSync(path)) {
    if (required) {
      throw new Error(`读不到必填配置文件：${path}（生产机上请以 root / sudo 运行预检）`)
    }
    return {}
  }
  const text = await Bun.file(path).text()
  return parseEnvContent(text)
}

async function main(argv: readonly string[]): Promise<void> {
  const sharedPath = readArg(argv, '--shared', '/srv/fish/.env')
  const apiEnvPath = readArg(argv, '--api-env', '/etc/fish/api-mail.env')
  const tencentPath = readArg(argv, '--tencent-env', '/etc/fish/tencent-cloud.env')
  const allowHttpOrigin = argv.includes('--allow-http-origin')

  const [shared, apiOnly, tencent] = await Promise.all([
    readEnvFile(sharedPath, true),
    readEnvFile(apiEnvPath, true),
    readEnvFile(tencentPath, false),
  ])

  const result = validateProdEnv({ shared, apiOnly, tencent, allowHttpOrigin })
  for (const warn of result.warnings) {
    console.warn(`[check-prod-env] 警告：${warn}`)
  }
  if (!result.ok) {
    console.error(
      `[check-prod-env] 预检失败，发现 ${result.errors.length} 项配置问题（未停止任何服务）：`,
    )
    for (const err of result.errors) {
      console.error(`  - ${err}`)
    }
    process.exit(1)
  }

  console.log('[check-prod-env] API 与 Worker 全部生产环境变量校验通过')
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`[check-prod-env] ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  })
}
