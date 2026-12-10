#!/usr/bin/env bun
/**
 * FISH 发版门禁、变更盘点与飞书播报拼装脚本。
 *
 * 所有可程序化校验的发版规则都收口在这里（由 GitHub Actions 与 Agent 共同调用）：
 * - 版本号严格校验：`vX.Y.Z`（正式）或 `vX.Y.Z-rc.N`（体验版候选）
 * - 单调递增校验 & 防重名 & 防对已有 rc 的版本绕过 promote 直接部署
 * - 微信小程序门禁：改动波及 apps/miniapp（含 shared/contracts 传递闭包）时禁止直接发正式版
 * - 飞书播报拼装：强制携带关键词「鱼小应」，避免被群机器人拒收
 */

import { type Area, computeFlags, type Flags } from './ci-changes'

export const FEISHU_REQUIRED_KEYWORD = '鱼小应'

const RELEASE_TAG_PATTERN = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-rc\.([1-9]\d*))?$/

export interface ParsedReleaseTag {
  tag: string
  /** 去掉前缀 `v` 的完整版本字符串，如 `1.1.2-rc.2` 或 `1.1.2` */
  version: string
  major: number
  minor: number
  patch: number
  /** 不含 `-rc.N` 的正式版本号（也是微信小程序上传 `-v` 用的值），如 `1.1.2` */
  baseVersion: string
  /** 对应的正式 Tag，如 `v1.1.2` */
  baseTag: string
  rc: number | null
  isPrerelease: boolean
}

export interface TagSummary {
  all: ParsedReleaseTag[]
  latestAny: ParsedReleaseTag | null
  latestStable: ParsedReleaseTag | null
}

export interface ReleasePlanInput {
  version: string
  existingTags: readonly string[]
  changedFilesSinceStable: readonly string[]
  /** 尚无任何正式 Tag 时按全量范围判定，防止首个版本漏判 miniapp */
  noStableBaseline?: boolean
  skipMiniapp?: boolean
}

export interface CompatibilityRisk {
  severity: 'high' | 'medium'
  kind: 'destructive_ddl' | 'contract_change'
  file: string
  detail: string
}

export interface ReleasePlanResult {
  parsed: ParsedReleaseTag
  flags: Flags
  shouldUploadMiniapp: boolean
  miniappVersion: string
  hasNewMigrations: boolean
  hasEnvExampleChanges: boolean
  latestStableTag: string | null
  latestAnyTag: string | null
}

export interface PromotePlanResult {
  rc: ParsedReleaseTag
  formalTag: string
  formalVersion: string
  previousStableTag: string | null
}

export type FeishuEventKind = 'rc' | 'release' | 'promote' | 'rollback' | 'failed'

export interface FeishuMessageInput {
  event: FeishuEventKind
  version: string
  sha: string
  summary?: string
  url?: string
  miniappVersion?: string
  extraNote?: string
}

export function parseReleaseTag(raw: string): ParsedReleaseTag {
  const tag = raw.trim()
  const match = RELEASE_TAG_PATTERN.exec(tag)
  if (!match) {
    throw new Error(
      `版本号格式不合法：${JSON.stringify(raw)}。只接受 vX.Y.Z（正式版）或 vX.Y.Z-rc.N（体验版候选），例如 v1.1.2-rc.2 或 v1.1.3`,
    )
  }
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3])
  const rc = match[4] !== undefined ? Number(match[4]) : null
  const baseVersion = `${major}.${minor}.${patch}`
  const baseTag = `v${baseVersion}`
  const isPrerelease = rc !== null

  return {
    tag,
    version: tag.slice(1),
    major,
    minor,
    patch,
    baseVersion,
    baseTag,
    rc,
    isPrerelease,
  }
}

export function tryParseReleaseTag(raw: string): ParsedReleaseTag | null {
  try {
    return parseReleaseTag(raw)
  } catch {
    return null
  }
}

/** 标准 SemVer 排序：`v1.1.2-rc.1 < v1.1.2-rc.2 < v1.1.2 < v1.1.3-rc.1 < v1.1.3`。 */
export function compareReleaseTags(a: ParsedReleaseTag, b: ParsedReleaseTag): number {
  if (a.major !== b.major) return a.major - b.major
  if (a.minor !== b.minor) return a.minor - b.minor
  if (a.patch !== b.patch) return a.patch - b.patch
  if (a.rc === null && b.rc === null) return 0
  if (a.rc === null) return 1
  if (b.rc === null) return -1
  return a.rc - b.rc
}

export function summarizeReleaseTags(tags: readonly string[]): TagSummary {
  const parsed = tags
    .map((tag) => tryParseReleaseTag(tag))
    .filter((item): item is ParsedReleaseTag => item !== null)
    .sort(compareReleaseTags)

  const latestAny = parsed.at(-1) ?? null
  const stables = parsed.filter((item) => !item.isPrerelease)
  const latestStable = stables.at(-1) ?? null
  return { all: parsed, latestAny, latestStable }
}

export function detectMigrationFiles(files: readonly string[]): string[] {
  return files.filter((file) => /^packages\/db\/src\/migrations\/[^/]+\.sql$/.test(file.trim()))
}

export function detectContractFiles(files: readonly string[]): string[] {
  return files.filter((file) => {
    const trimmed = file.trim()
    return (
      trimmed.startsWith('packages/contracts/src/') &&
      trimmed.endsWith('.ts') &&
      !trimmed.endsWith('.test.ts')
    )
  })
}

function stripSqlComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ')
}

const DESTRUCTIVE_DDL_RULES: readonly {
  severity: 'high' | 'medium'
  pattern: RegExp
  label: string
}[] = [
  { severity: 'high', pattern: /\bDROP\s+TABLE\b/i, label: 'DROP TABLE（会破坏旧版 API 与回滚）' },
  {
    severity: 'high',
    pattern: /\bDROP\s+COLUMN\b/i,
    label: 'DROP COLUMN（违反 Expand & Contract，旧版 API/回滚可能直接 500）',
  },
  {
    severity: 'high',
    pattern: /\bRENAME\s+COLUMN\b/i,
    label: 'RENAME COLUMN（旧版 SQL 查询会直接报列不存在）',
  },
  {
    severity: 'high',
    pattern: /\bALTER\s+TABLE\b[^;]*\bRENAME\s+TO\b/i,
    label: 'ALTER TABLE ... RENAME TO（旧版 SQL 查询会直接报表不存在）',
  },
  { severity: 'high', pattern: /\bDROP\s+TYPE\b/i, label: 'DROP TYPE（可能破坏旧版枚举读写）' },
  {
    severity: 'medium',
    pattern: /\bALTER\s+COLUMN\b[^;]*\bSET\s+NOT\s+NULL\b/i,
    label: 'SET NOT NULL（请确认历史数据已回填且旧版写路径不会写入 NULL）',
  },
  {
    severity: 'medium',
    pattern: /\bALTER\s+COLUMN\b[^;]*\b(?:SET\s+DATA\s+)?TYPE\b/i,
    label: 'ALTER COLUMN TYPE（请确认旧版读/写类型与锁表时长安全）',
  },
]

/**
 * 扫描新增 SQL 迁移中的破坏性 / 非前向兼容 DDL（用于体验版与正式版同库运行时的风险拦截）。
 */
export function detectDestructiveMigrationStatements(
  file: string,
  sql: string,
): CompatibilityRisk[] {
  const cleaned = stripSqlComments(sql)
  const risks: CompatibilityRisk[] = []
  for (const rule of DESTRUCTIVE_DDL_RULES) {
    if (rule.pattern.test(cleaned)) {
      risks.push({
        severity: rule.severity,
        kind: 'destructive_ddl',
        file,
        detail: rule.label,
      })
    }
  }
  return risks
}

export function validateReleasePlan(input: ReleasePlanInput): ReleasePlanResult {
  const parsed = parseReleaseTag(input.version)
  const summary = summarizeReleaseTags(input.existingTags)
  const skipMiniapp = input.skipMiniapp === true

  if (summary.all.some((existing) => existing.tag === parsed.tag)) {
    throw new Error(`Tag ${parsed.tag} 已存在，禁止覆写历史发版标签`)
  }

  if (parsed.isPrerelease) {
    if (summary.all.some((existing) => existing.tag === parsed.baseTag)) {
      throw new Error(
        `正式版 ${parsed.baseTag} 已存在，不能再为其创建候选版本 ${parsed.tag}，请递增目标版本号`,
      )
    }
  } else {
    const existingRcsForSameBase = summary.all.filter(
      (existing) => existing.isPrerelease && existing.baseTag === parsed.baseTag,
    )
    const latestSameBaseRc = existingRcsForSameBase.at(-1)
    if (latestSameBaseRc) {
      throw new Error(
        `已存在 ${parsed.baseTag} 的候选版本（最新为 ${latestSameBaseRc.tag}）。请使用 promote-release.yml 将过审的 rc 转正，禁止通过 release.yml 重复部署正式版`,
      )
    }
  }

  if (summary.latestAny && compareReleaseTags(parsed, summary.latestAny) <= 0) {
    throw new Error(
      `版本号必须严格大于当前最新发版标签 ${summary.latestAny.tag}（当前请求：${parsed.tag}）`,
    )
  }

  const flags = computeFlags(input.changedFilesSinceStable, {
    full: input.noStableBaseline === true,
  })
  const hasNewMigrations = detectMigrationFiles(input.changedFilesSinceStable).length > 0
  const hasEnvExampleChanges = input.changedFilesSinceStable.some(
    (file) => file.trim() === '.env.example',
  )

  if (!parsed.isPrerelease && flags.areas.miniapp && !skipMiniapp) {
    throw new Error(
      `本次变更涉及微信小程序（或共享契约/包），不能直接通过 release.yml 发布正式版 ${parsed.tag}。请先发 Pre-release（如 ${parsed.tag}-rc.1）上体验版并通过微信审核，再使用 promote-release.yml 转正；若确需仅发服务端/PC，请显式启用 skip_miniapp`,
    )
  }

  const shouldUploadMiniapp = parsed.isPrerelease && !skipMiniapp

  return {
    parsed,
    flags,
    shouldUploadMiniapp,
    miniappVersion: parsed.baseVersion,
    hasNewMigrations,
    hasEnvExampleChanges,
    latestStableTag: summary.latestStable?.tag ?? null,
    latestAnyTag: summary.latestAny?.tag ?? null,
  }
}

export function validatePromotePlan(
  rcTagRaw: string,
  existingTags: readonly string[],
): PromotePlanResult {
  const rc = parseReleaseTag(rcTagRaw)
  if (!rc.isPrerelease) {
    throw new Error(`promote-release 只接受 -rc.N 候选标签，收到：${rc.tag}`)
  }

  const summary = summarizeReleaseTags(existingTags)
  if (!summary.all.some((existing) => existing.tag === rc.tag)) {
    throw new Error(`找不到候选标签 ${rc.tag}，请确认该体验版已通过 release.yml 发布`)
  }
  if (summary.all.some((existing) => existing.tag === rc.baseTag)) {
    throw new Error(`正式版标签 ${rc.baseTag} 已存在，无法重复转正`)
  }

  const formalParsed = parseReleaseTag(rc.baseTag)
  const previousStable =
    summary.all
      .filter(
        (existing) => !existing.isPrerelease && compareReleaseTags(existing, formalParsed) < 0,
      )
      .at(-1) ?? null

  return {
    rc,
    formalTag: rc.baseTag,
    formalVersion: rc.baseVersion,
    previousStableTag: previousStable?.tag ?? null,
  }
}

export function buildFeishuReleaseMessage(input: FeishuMessageInput): {
  msg_type: 'text'
  content: { text: string }
} {
  const shortSha = input.sha.trim().slice(0, 8)
  const headlineByEvent: Record<FeishuEventKind, string> = {
    rc: `${FEISHU_REQUIRED_KEYWORD}发版：体验版候选 ${input.version} 已上线`,
    release: `${FEISHU_REQUIRED_KEYWORD}发版：正式版 ${input.version} 已上线`,
    promote: `${FEISHU_REQUIRED_KEYWORD}发版：正式版 ${input.version} 已转正发布`,
    rollback: `${FEISHU_REQUIRED_KEYWORD}发版：生产已回滚至 ${input.version}`,
    failed: `${FEISHU_REQUIRED_KEYWORD}发版失败：${input.version}`,
  }

  const lines: string[] = [headlineByEvent[input.event]]
  const metaParts = [`Commit: ${shortSha || 'unknown'}`]
  if (input.miniappVersion) {
    metaParts.push(`小程序版本: ${input.miniappVersion}`)
  }
  lines.push(metaParts.join(' ｜ '))

  const summary = input.summary?.trim()
  if (summary) {
    lines.push(summary)
  }
  const extraNote = input.extraNote?.trim()
  if (extraNote) {
    lines.push(extraNote)
  }
  const url = input.url?.trim()
  if (url) {
    lines.push(`详情：${url}`)
  }

  return {
    msg_type: 'text',
    content: { text: lines.join('\n') },
  }
}

function runGit(args: readonly string[]): string {
  const result = Bun.spawnSync(['git', ...args], { stdout: 'pipe', stderr: 'pipe' })
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(' ')} 失败：${result.stderr.toString().trim()}`)
  }
  return result.stdout.toString().trim()
}

function listRepoTags(): string[] {
  const out = runGit(['tag', '--list'])
  return out === '' ? [] : out.split('\n').filter((line) => line !== '')
}

function diffFilesBetween(base: string, head: string): string[] {
  const out = runGit(['diff', '--name-only', '--no-renames', base, head])
  return out === '' ? [] : out.split('\n').filter((line) => line !== '')
}

function readGitFileOrNull(ref: string, path: string): string | null {
  const result = Bun.spawnSync(['git', 'show', `${ref}:${path}`], {
    stdout: 'pipe',
    stderr: 'pipe',
  })
  if (result.exitCode !== 0) return null
  return result.stdout.toString()
}

function collectCompatibilityRisks(
  head: string,
  migrationFiles: readonly string[],
  contractFiles: readonly string[],
): CompatibilityRisk[] {
  const risks: CompatibilityRisk[] = []
  for (const file of migrationFiles) {
    const sql = readGitFileOrNull(head, file)
    if (sql !== null) {
      risks.push(...detectDestructiveMigrationStatements(file, sql))
    }
  }
  for (const file of contractFiles) {
    risks.push({
      severity: 'medium',
      kind: 'contract_change',
      file,
      detail:
        '契约文件相对最新正式版有改动，请确认未破坏旧正式版（新能力需走 X-Fish-Capabilities）',
    })
  }
  return risks
}

function formatAreas(areas: Record<Area, boolean>): string {
  const labels: Record<Area, string> = {
    api: 'API',
    worker: 'Worker',
    web_pc: 'PC Web',
    miniapp: '微信小程序',
    db: 'DB',
    contracts: 'Contracts',
    shared: 'Shared',
    ui: 'UI',
  }
  const active = (Object.entries(areas) as [Area, boolean][])
    .filter(([, enabled]) => enabled)
    .map(([area]) => labels[area])
  return active.length > 0 ? active.join(' · ') : '无业务代码变动'
}

function suggestNextVersions(summary: TagSummary, hasMiniappChanges: boolean): string[] {
  const suggestions: string[] = []
  const latestAny = summary.latestAny
  const latestStable = summary.latestStable

  if (latestAny?.isPrerelease && latestAny.rc !== null) {
    suggestions.push(
      `${latestAny.baseTag}-rc.${latestAny.rc + 1}（同一目标版本下一轮体验版 / 窗口期热修）`,
    )
    return suggestions
  }

  const base = latestStable ?? { major: 1, minor: 0, patch: 0 }
  const nextPatch = `v${base.major}.${base.minor}.${base.patch + 1}`
  const nextMinor = `v${base.major}.${base.minor + 1}.0`

  if (hasMiniappChanges) {
    suggestions.push(`${nextMinor}-rc.1（含新功能 + 小程序体验版）`)
    suggestions.push(`${nextPatch}-rc.1（仅修复/优化 + 小程序体验版）`)
  } else {
    suggestions.push(`${nextPatch}（纯服务端 / PC 正式版，不传小程序）`)
    suggestions.push(`${nextMinor}（纯服务端 / PC 功能正式版，不传小程序）`)
  }
  return suggestions
}

function readFlag(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name)
  if (index === -1) return undefined
  const next = argv[index + 1]
  if (next === undefined || next.startsWith('--')) {
    throw new Error(`参数 ${name} 缺少值`)
  }
  return next
}

function hasFlag(argv: readonly string[], name: string): boolean {
  return argv.includes(name)
}

function runCheckReleaseCli(argv: readonly string[]): void {
  const version = readFlag(argv, '--version')
  if (!version) throw new Error('缺少 --version 参数')
  const head = readFlag(argv, '--head') ?? 'HEAD'
  const skipMiniapp = hasFlag(argv, '--skip-miniapp')
  const githubOutput = hasFlag(argv, '--github-output')

  const existingTags = listRepoTags()
  const summary = summarizeReleaseTags(existingTags)
  const baseTag = summary.latestStable?.tag ?? null
  const changedFiles = baseTag ? diffFilesBetween(baseTag, head) : []
  const resolvedSha = runGit(['rev-parse', head])
  const shortSha = resolvedSha.slice(0, 8)

  const plan = validateReleasePlan({
    version,
    existingTags,
    changedFilesSinceStable: changedFiles,
    noStableBaseline: baseTag === null,
    skipMiniapp,
  })

  const migrationsSinceLatestAny = summary.latestAny
    ? detectMigrationFiles(diffFilesBetween(summary.latestAny.tag, head))
    : detectMigrationFiles(changedFiles)
  const ddlRisks = collectCompatibilityRisks(head, migrationsSinceLatestAny, []).filter(
    (item) => item.kind === 'destructive_ddl',
  )
  if (plan.parsed.isPrerelease && ddlRisks.length > 0) {
    for (const risk of ddlRisks) {
      console.error(`::warning::[compat] ${risk.file}: ${risk.detail}`)
    }
  }

  const outputs: Record<string, string> = {
    tag: plan.parsed.tag,
    version: plan.parsed.version,
    base_tag: plan.parsed.baseTag,
    base_version: plan.parsed.baseVersion,
    is_prerelease: String(plan.parsed.isPrerelease),
    rc_number: plan.parsed.rc === null ? '' : String(plan.parsed.rc),
    should_upload_miniapp: String(plan.shouldUploadMiniapp),
    miniapp_version: plan.miniappVersion,
    has_new_migrations: String(plan.hasNewMigrations || migrationsSinceLatestAny.length > 0),
    has_destructive_ddl: String(ddlRisks.length > 0),
    has_env_example_changes: String(plan.hasEnvExampleChanges),
    latest_stable_tag: plan.latestStableTag ?? '',
    latest_any_tag: plan.latestAnyTag ?? '',
    affected_areas: formatAreas(plan.flags.areas),
    sha: resolvedSha,
    short_sha: shortSha,
    health_version: `${plan.parsed.version}+${shortSha}`,
  }

  if (githubOutput) {
    for (const [key, value] of Object.entries(outputs)) {
      console.log(`${key}=${value}`)
    }
    return
  }
  console.log(JSON.stringify(outputs, null, 2))
}

function runCheckPromoteCli(argv: readonly string[]): void {
  const rcTag = readFlag(argv, '--rc-tag')
  if (!rcTag) throw new Error('缺少 --rc-tag 参数')
  const githubOutput = hasFlag(argv, '--github-output')

  const existingTags = listRepoTags()
  const plan = validatePromotePlan(rcTag, existingTags)
  const sha = runGit(['rev-list', '-n', '1', plan.rc.tag])
  const shortSha = sha.slice(0, 8)

  const outputs: Record<string, string> = {
    rc_tag: plan.rc.tag,
    formal_tag: plan.formalTag,
    formal_version: plan.formalVersion,
    previous_stable_tag: plan.previousStableTag ?? '',
    sha,
    short_sha: shortSha,
  }

  if (githubOutput) {
    for (const [key, value] of Object.entries(outputs)) {
      console.log(`${key}=${value}`)
    }
    return
  }
  console.log(JSON.stringify(outputs, null, 2))
}

function runInspectCli(argv: readonly string[]): void {
  const head = readFlag(argv, '--head') ?? 'HEAD'
  const asJson = hasFlag(argv, '--json')

  const existingTags = listRepoTags()
  const summary = summarizeReleaseTags(existingTags)
  const headSha = runGit(['rev-parse', head])
  const shortSha = headSha.slice(0, 8)
  const diffBase = summary.latestStable?.tag ?? summary.latestAny?.tag ?? null
  const changedFiles = diffBase ? diffFilesBetween(diffBase, head) : []
  const flags = computeFlags(changedFiles, { full: summary.latestStable === null })
  const migrations = detectMigrationFiles(changedFiles)
  const changedContractFiles = detectContractFiles(changedFiles)
  const compatibilityRisks = collectCompatibilityRisks(head, migrations, changedContractFiles)
  const envExampleChanged = changedFiles.includes('.env.example')
  const logRange = summary.latestAny ? `${summary.latestAny.tag}..${head}` : `${head}`
  const commitLines = runGit(['log', '--oneline', '-n', '30', logRange])
    .split('\n')
    .filter((line) => line !== '')

  const report = {
    headSha,
    shortSha,
    latestStableTag: summary.latestStable?.tag ?? null,
    latestAnyTag: summary.latestAny?.tag ?? null,
    diffBase,
    changedFileCount: changedFiles.length,
    affectedAreas: formatAreas(flags.areas),
    miniappChanged: flags.areas.miniapp,
    newMigrations: migrations,
    changedContractFiles,
    compatibilityRisks,
    envExampleChanged,
    suggestedVersions: suggestNextVersions(summary, flags.areas.miniapp),
    commitsSinceLatestTag: commitLines,
  }

  if (asJson) {
    console.log(JSON.stringify(report, null, 2))
    return
  }

  console.log(`当前目标: ${shortSha} (${headSha})`)
  console.log(`最新正式 Tag: ${report.latestStableTag ?? '无（尚无正式版基线 Tag）'}`)
  console.log(`最新发版 Tag: ${report.latestAnyTag ?? '无'}`)
  console.log(`影响范围: ${report.affectedAreas}`)
  console.log(`涉及小程序: ${report.miniappChanged ? '是（必须先发 -rc.N 体验版）' : '否'}`)
  console.log(
    `新增 SQL 迁移: ${report.newMigrations.length > 0 ? report.newMigrations.join(', ') : '无'}`,
  )
  console.log(
    `契约文件变动: ${report.changedContractFiles.length > 0 ? report.changedContractFiles.join(', ') : '无'}`,
  )
  if (report.compatibilityRisks.length > 0) {
    console.log('旧正式版兼容性风险提醒:')
    for (const risk of report.compatibilityRisks) {
      console.log(`  - [${risk.severity.toUpperCase()}] ${risk.file}: ${risk.detail}`)
    }
  } else {
    console.log('旧正式版兼容性风险提醒: 无')
  }
  console.log(
    `.env.example 变动: ${report.envExampleChanged ? '有（发版前请核对生产 env）' : '无'}`,
  )
  console.log('推荐版本号:')
  for (const item of report.suggestedVersions) {
    console.log(`  - ${item}`)
  }
  console.log(`自 ${summary.latestAny?.tag ?? '仓库起点'} 以来提交（最多 30 条）:`)
  for (const line of report.commitsSinceLatestTag) {
    console.log(`  ${line}`)
  }
}

function runFormatFeishuCli(argv: readonly string[]): void {
  const event = readFlag(argv, '--event') as FeishuEventKind | undefined
  const version = readFlag(argv, '--version')
  const sha = readFlag(argv, '--sha')
  if (!event || !['rc', 'release', 'promote', 'rollback', 'failed'].includes(event)) {
    throw new Error('--event 必须是 rc / release / promote / rollback / failed')
  }
  if (!version) throw new Error('缺少 --version 参数')
  if (!sha) throw new Error('缺少 --sha 参数')

  const payload = buildFeishuReleaseMessage({
    event,
    version,
    sha,
    summary: readFlag(argv, '--summary'),
    url: readFlag(argv, '--url'),
    miniappVersion: readFlag(argv, '--miniapp-version'),
    extraNote: readFlag(argv, '--extra-note'),
  })
  console.log(JSON.stringify(payload))
}

function main(argv: readonly string[]): void {
  const [command, ...rest] = argv
  switch (command) {
    case 'check-release':
      runCheckReleaseCli(rest)
      return
    case 'check-promote':
      runCheckPromoteCli(rest)
      return
    case 'inspect':
      runInspectCli(rest)
      return
    case 'format-feishu':
      runFormatFeishuCli(rest)
      return
    default:
      throw new Error(
        '用法：bun scripts/release-guard.ts <check-release|check-promote|inspect|format-feishu> [选项]',
      )
  }
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(`[release-guard] ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}
