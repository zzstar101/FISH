import { describe, expect, test } from 'bun:test'
import {
  buildFeishuReleaseMessage,
  compareReleaseTags,
  detectContractFiles,
  detectDestructiveMigrationStatements,
  FEISHU_REQUIRED_KEYWORD,
  parseReleaseTag,
  summarizeReleaseTags,
  validatePromotePlan,
  validateReleasePlan,
} from './release-guard'

describe('parseReleaseTag & SemVer ordering', () => {
  test('parses stable and rc tags and extracts WeChat base version', () => {
    const rc = parseReleaseTag('v1.1.2-rc.2')
    expect(rc).toEqual({
      tag: 'v1.1.2-rc.2',
      version: '1.1.2-rc.2',
      major: 1,
      minor: 1,
      patch: 2,
      baseVersion: '1.1.2',
      baseTag: 'v1.1.2',
      rc: 2,
      isPrerelease: true,
    })

    const stable = parseReleaseTag('v1.1.2')
    expect(stable.isPrerelease).toBe(false)
    expect(stable.rc).toBeNull()
    expect(stable.baseVersion).toBe('1.1.2')
  })

  test('rejects invalid formats including beta, rc.0, leading zeros, or missing v', () => {
    for (const invalid of [
      '1.1.2',
      'v1.1.2-beta.1',
      'v1.1.2-rc.0',
      'v01.1.2',
      'v1.2',
      'v1.1.2-rc',
    ]) {
      expect(() => parseReleaseTag(invalid)).toThrow('版本号格式不合法')
    }
  })

  test('orders rc tags strictly below their formal tag and ignores unrelated tags', () => {
    const summary = summarizeReleaseTags([
      'pr549-final',
      'v1.0.0',
      'v1.1.2-rc.10',
      'v1.1.2-rc.2',
      'v1.1.2-rc.1',
      'simplify-backup',
    ])
    expect(summary.latestStable?.tag).toBe('v1.0.0')
    expect(summary.latestAny?.tag).toBe('v1.1.2-rc.10')
    expect(
      compareReleaseTags(parseReleaseTag('v1.1.2-rc.10'), parseReleaseTag('v1.1.2')),
    ).toBeLessThan(0)
  })
})

describe('validateReleasePlan', () => {
  test('allows v1.1.2-rc.2 after v1.1.2-rc.1 and sets miniapp version to 1.1.2', () => {
    const plan = validateReleasePlan({
      version: 'v1.1.2-rc.2',
      existingTags: ['v1.0.0', 'v1.1.2-rc.1'],
      changedFilesSinceStable: ['apps/api/src/app.ts', 'apps/miniapp/src/pages/home/index.tsx'],
    })

    expect(plan.parsed.isPrerelease).toBe(true)
    expect(plan.shouldUploadMiniapp).toBe(true)
    expect(plan.miniappVersion).toBe('1.1.2')
    expect(plan.latestStableTag).toBe('v1.0.0')
    expect(plan.latestAnyTag).toBe('v1.1.2-rc.1')
  })

  test('allows review-window backend hotfix as rc.(N+1) with skipMiniapp=true', () => {
    const plan = validateReleasePlan({
      version: 'v1.1.2-rc.3',
      existingTags: ['v1.0.0', 'v1.1.2-rc.1', 'v1.1.2-rc.2'],
      changedFilesSinceStable: ['apps/api/src/app.ts', 'apps/miniapp/src/pages/home/index.tsx'],
      skipMiniapp: true,
    })

    expect(plan.shouldUploadMiniapp).toBe(false)
    expect(plan.parsed.tag).toBe('v1.1.2-rc.3')
  })

  test('blocks direct formal release when miniapp or shared contracts changed', () => {
    expect(() =>
      validateReleasePlan({
        version: 'v1.1.3',
        existingTags: ['v1.1.2'],
        changedFilesSinceStable: ['packages/contracts/src/listings/schema.ts'],
      }),
    ).toThrow('请先发 Pre-release')
  })

  test('allows direct formal release for pure backend or PC web changes', () => {
    const plan = validateReleasePlan({
      version: 'v1.1.3',
      existingTags: ['v1.1.2'],
      changedFilesSinceStable: [
        'apps/api/src/modules/listings/router.ts',
        'packages/db/src/migrations/20261208120000_add_idx.sql',
      ],
    })

    expect(plan.parsed.isPrerelease).toBe(false)
    expect(plan.shouldUploadMiniapp).toBe(false)
    expect(plan.hasNewMigrations).toBe(true)
  })

  test('blocks publishing formal vX.Y.Z via release.yml if rc tags exist for the same base', () => {
    expect(() =>
      validateReleasePlan({
        version: 'v1.1.2',
        existingTags: ['v1.0.0', 'v1.1.2-rc.1', 'v1.1.2-rc.2'],
        changedFilesSinceStable: ['apps/api/src/app.ts'],
      }),
    ).toThrow('promote-release.yml')
  })

  test('blocks duplicate tags, non-monotonic versions, and rc for already released version', () => {
    expect(() =>
      validateReleasePlan({
        version: 'v1.1.2-rc.1',
        existingTags: ['v1.1.2-rc.1'],
        changedFilesSinceStable: [],
      }),
    ).toThrow('已存在')

    expect(() =>
      validateReleasePlan({
        version: 'v1.1.2-rc.1',
        existingTags: ['v1.1.2'],
        changedFilesSinceStable: [],
      }),
    ).toThrow('正式版 v1.1.2 已存在')

    expect(() =>
      validateReleasePlan({
        version: 'v1.1.1',
        existingTags: ['v1.1.2'],
        changedFilesSinceStable: ['apps/api/src/app.ts'],
      }),
    ).toThrow('严格大于')
  })
})

describe('validatePromotePlan', () => {
  test('promotes existing rc tag to formal tag even when a review-window rc.3 exists', () => {
    const plan = validatePromotePlan('v1.1.2-rc.2', [
      'v1.0.0',
      'v1.1.2-rc.1',
      'v1.1.2-rc.2',
      'v1.1.2-rc.3',
    ])

    expect(plan.formalTag).toBe('v1.1.2')
    expect(plan.formalVersion).toBe('1.1.2')
    expect(plan.previousStableTag).toBe('v1.0.0')
  })

  test('rejects non-rc tag, missing rc tag, or already promoted formal tag', () => {
    expect(() => validatePromotePlan('v1.1.2', ['v1.1.2'])).toThrow('只接受 -rc.N')
    expect(() => validatePromotePlan('v1.1.2-rc.9', ['v1.1.2-rc.1'])).toThrow('找不到候选标签')
    expect(() => validatePromotePlan('v1.1.2-rc.2', ['v1.1.2-rc.2', 'v1.1.2'])).toThrow('已存在')
  })
})

describe('buildFeishuReleaseMessage', () => {
  test('always includes required Feishu bot keyword across every event kind', () => {
    const events = ['rc', 'release', 'promote', 'rollback', 'failed'] as const
    for (const event of events) {
      const payload = buildFeishuReleaseMessage({
        event,
        version: 'v1.1.2-rc.2',
        sha: '671d7826aabbccdd',
        summary: '性能优化上线',
        miniappVersion: event === 'rc' ? '1.1.2' : undefined,
        url: 'https://github.com/zzstar101/FISH/actions/runs/1',
      })
      expect(payload.msg_type).toBe('text')
      expect(payload.content.text).toContain(FEISHU_REQUIRED_KEYWORD)
      expect(payload.content.text).toContain('671d7826')
    }
  })
})

describe('backward-compatibility risk scanners', () => {
  test('flags destructive DDL statements while ignoring SQL comments and additive migrations', () => {
    const safeSql = `
      -- DO NOT DROP COLUMN legacy_col yet
      /* ALTER TABLE listings DROP TABLE old_tmp; */
      ALTER TABLE "listings" ADD COLUMN "featured_badge" text;
      CREATE INDEX IF NOT EXISTS "idx_listings_featured" ON "listings" ("featured_badge");
    `
    expect(detectDestructiveMigrationStatements('001_safe.sql', safeSql)).toEqual([])

    const riskySql = `
      ALTER TABLE "listings" DROP COLUMN "legacy_price";
      ALTER TABLE "users" ALTER COLUMN "campus_email" SET NOT NULL;
    `
    const risks = detectDestructiveMigrationStatements('002_risky.sql', riskySql)
    expect(risks).toHaveLength(2)
    expect(risks[0]?.severity).toBe('high')
    expect(risks[0]?.detail).toContain('DROP COLUMN')
    expect(risks[1]?.severity).toBe('medium')
    expect(risks[1]?.detail).toContain('SET NOT NULL')
  })

  test('detectContractFiles picks non-test source files under packages/contracts/src', () => {
    expect(
      detectContractFiles([
        'packages/contracts/src/listings/schema.ts',
        'packages/contracts/src/listings/schema.test.ts',
        'packages/contracts/package.json',
        'apps/api/src/app.ts',
      ]),
    ).toEqual(['packages/contracts/src/listings/schema.ts'])
  })
})
