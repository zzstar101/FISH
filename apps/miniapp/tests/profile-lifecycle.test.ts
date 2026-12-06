import { describe, expect, test } from 'bun:test'
import {
  acceptsRefreshedProfile,
  canLoad,
  isLatestLoad,
  isNotOlderThan,
  shouldRefreshOnShow,
} from '../src/pages/profile/view'

describe('#170 D 判据层：什么时候允许重拉', () => {
  test('冷启动首帧（unknown）不发受限请求', () => {
    expect(shouldRefreshOnShow({ firstShow: true, authed: false, userId: null })).toBe(false)
    expect(shouldRefreshOnShow({ firstShow: false, authed: false, userId: null })).toBe(false)
  })

  test('首次 show 一律跳过，让渡给登录态 effect', () => {
    expect(shouldRefreshOnShow({ firstShow: true, authed: true, userId: 'user-a' })).toBe(false)
  })

  test('非首次 show 且已登录才重拉', () => {
    expect(shouldRefreshOnShow({ firstShow: false, authed: true, userId: 'user-a' })).toBe(true)
  })

  test('状态与身份不一致时不重拉', () => {
    expect(shouldRefreshOnShow({ firstShow: false, authed: true, userId: null })).toBe(false)
    expect(shouldRefreshOnShow({ firstShow: false, authed: false, userId: 'user-a' })).toBe(false)
  })

  test('canLoad 只认「确定已登录且有身份」', () => {
    expect(canLoad(true, 'user-a')).toBe(true)
    expect(canLoad(false, 'user-a')).toBe(false)
    expect(canLoad(true, null)).toBe(false)
    expect(canLoad(false, null)).toBe(false)
  })
})

describe('#170 D 判据层：迟到 / 跨账号的响应不得落地', () => {
  test('isLatestLoad 只认最后一次', () => {
    expect(isLatestLoad(3, 3)).toBe(true)
    expect(isLatestLoad(2, 3)).toBe(false)
  })

  test('更旧的快照不覆盖已展示的更新快照', () => {
    expect(isNotOlderThan(2, 1)).toBe(true)
    expect(isNotOlderThan(1, 1)).toBe(true)
    expect(isNotOlderThan(1, 2)).toBe(false)
  })

  test('刷新失败（null）保留旧数据', () => {
    expect(acceptsRefreshedProfile(null, 'user-a', 'user-a')).toBe(false)
  })

  test('同一账号的响应才收下', () => {
    const next = { user: { id: 'user-a' }, stats: {} }
    expect(acceptsRefreshedProfile(next, 'user-a', 'user-a')).toBe(true)
  })

  test('换号后 A 的刷新响应不写进 B 的页面', () => {
    const fromA = { user: { id: 'user-a' }, stats: {} }
    expect(acceptsRefreshedProfile(fromA, 'user-a', 'user-b')).toBe(false)
    expect(acceptsRefreshedProfile(fromA, 'user-a', null)).toBe(false)
  })

  test('响应本身就不属于发请求时的账号时也不收', () => {
    const fromB = { user: { id: 'user-b' }, stats: {} }
    expect(acceptsRefreshedProfile(fromB, 'user-a', 'user-a')).toBe(false)
  })
})
