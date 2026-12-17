import { describe, expect, test } from 'bun:test'

/**
 * 个人主页名片卡改版的结构守卫（弱验证，仓库没有 Taro 组件渲染基建）：
 * 去掉本人态「关闭主页 / 返回我的」提示行，把个性签名从卡外收进 `.uhome__idcard`。
 */

async function source(rel: string): Promise<string> {
  return Bun.file(new URL(rel, import.meta.url)).text()
}

describe('个人主页名片卡：签名入卡、本人态提示行移除', () => {
  test('本人态提示行与返回主页入口连同样式一起删掉', async () => {
    const tsx = await source('../src/pkg-browse/pages/user/index.tsx')
    const scss = await source('../src/pkg-browse/pages/user/index.scss')
    expect(tsx).not.toContain('uhome-selfnote')
    expect(tsx).not.toContain('uhome__selfnote')
    expect(tsx).not.toContain('goMyProfile')
    expect(tsx).not.toContain('这是你的公开主页')
    expect(tsx).not.toContain('回我的')
    expect(scss).not.toContain('uhome__selfnote')
  })

  test('数据态：签名在 .uhome__idcard 内，位于头像行之后、等级 / 信用条之前', async () => {
    const tsx = await source('../src/pkg-browse/pages/user/index.tsx')
    const dataStart = tsx.indexOf('id="uhome-idcard"')
    expect(dataStart).toBeGreaterThan(-1)
    const dataBlock = tsx.slice(
      dataStart,
      tsx.indexOf('<View className="uhome__stats">', dataStart),
    )

    expect(dataBlock).toContain('className="uhome__profile"')
    const profileAt = dataBlock.indexOf('className="uhome__profile"')
    const psignAt = dataBlock.indexOf('id="uhome-psign"')
    const passAt = dataBlock.indexOf('uhome__pass uhome__pass--${')
    expect(psignAt).toBeGreaterThan(profileAt)
    expect(passAt).toBeGreaterThan(psignAt)
  })

  test('骨架态：签名占位也跟到名片卡内、等级条之前', async () => {
    const tsx = await source('../src/pkg-browse/pages/user/index.tsx')
    const idcardId = 'id="uhome-idcard"'
    const dataStart = tsx.indexOf(idcardId)
    const skelStart = tsx.indexOf(idcardId, dataStart + idcardId.length)
    expect(skelStart).toBeGreaterThan(dataStart)
    const skelBlock = tsx.slice(
      skelStart,
      tsx.indexOf('<View className="uhome__stats">', skelStart),
    )

    const psignAt = skelBlock.indexOf('className="uhome__psign"')
    const passAt = skelBlock.indexOf('uhome__pass--skel')
    expect(psignAt).toBeGreaterThan(-1)
    expect(passAt).toBeGreaterThan(psignAt)
  })

  test('滚动联动的身份区测量只量名片卡（签名已在卡内）', async () => {
    const tsx = await source('../src/pkg-browse/pages/user/index.tsx')
    const measureStart = tsx.indexOf('const measureIdentity = useCallback')
    expect(measureStart).toBeGreaterThan(-1)
    const measureBlock = tsx.slice(measureStart, tsx.indexOf('}, [])', measureStart) + 5)
    expect(measureBlock).toContain(".select('#uhome-idcard')")
    expect(measureBlock).not.toContain('#uhome-psign')
    expect(measureBlock).not.toContain('#uhome-selfnote')
    // 签名收窄进卡内后，一行可容纳字数要随宽度重算
    expect(tsx).toContain('const SIGN_CHARS_PER_LINE = 22')
  })

  test('名片卡上部底色与下沿等级条共用同一套等级 / 卡面 tone 类', async () => {
    const tsx = await source('../src/pkg-browse/pages/user/index.tsx')
    const scss = await source('../src/pkg-browse/pages/user/index.scss')
    expect(tsx).toMatch(/uhome__idcard--\$\{passToneClass\(profile\.pass\)\}/)
    expect(tsx).toMatch(/uhome__pass uhome__pass--\$\{passToneClass\(profile\.pass\)\}/)
    for (const tone of ['lv1', 'lv2', 'lv3', 'lv4', 'lv5', 'lv6', 'campus']) {
      expect(scss).toContain(`.uhome__idcard--${tone} {`)
    }
  })
})
