import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_API_VERSION, resolveApiVersion } from './version'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'fish-version-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('resolveApiVersion', () => {
  test('prefers FISH_RELEASE_VERSION env over release meta file', () => {
    const dir = makeTempDir()
    const metaPath = join(dir, '.release-meta.json')
    writeFileSync(metaPath, JSON.stringify({ version: 'v1.1.2-rc.1', commit: 'a35a64f429da' }))

    expect(
      resolveApiVersion({
        envVersion: 'v1.2.0+deadbeef',
        metaPath,
      }),
    ).toBe('1.2.0+deadbeef')
  })

  test('combines version and 8-char short commit from .release-meta.json', () => {
    const dir = makeTempDir()
    const metaPath = join(dir, '.release-meta.json')
    writeFileSync(
      metaPath,
      JSON.stringify({
        version: 'v1.1.2-rc.2',
        commit: '671D7826AABBCCDD11223344556677889900AABB',
      }),
    )

    expect(resolveApiVersion({ metaPath })).toBe('1.1.2-rc.2+671d7826')
  })

  test('avoids duplicating commit suffix when version already contains build metadata', () => {
    const dir = makeTempDir()
    const metaPath = join(dir, '.release-meta.json')
    writeFileSync(
      metaPath,
      JSON.stringify({
        version: '1.1.2+671d7826',
        commit: '671d7826aabbccdd',
      }),
    )

    expect(resolveApiVersion({ metaPath })).toBe('1.1.2+671d7826')
  })

  test('falls back to 0.0.0+<sha> when only commit is present', () => {
    const dir = makeTempDir()
    const metaPath = join(dir, '.release-meta.json')
    writeFileSync(metaPath, JSON.stringify({ commit: 'a35a64f429da7c45' }))

    expect(resolveApiVersion({ metaPath })).toBe('0.0.0+a35a64f4')
  })

  test('falls back to default version when file is missing or malformed', () => {
    const dir = makeTempDir()
    expect(resolveApiVersion({ metaPath: join(dir, 'missing.json') })).toBe(DEFAULT_API_VERSION)

    const badPath = join(dir, '.release-meta.json')
    writeFileSync(badPath, '{not-json')
    expect(resolveApiVersion({ metaPath: badPath })).toBe(DEFAULT_API_VERSION)
  })
})
