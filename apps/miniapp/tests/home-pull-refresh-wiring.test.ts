import { describe, expect, test } from 'bun:test'

/**
 * 首页「自管下拉刷新」接线（弱验证，仓库没有 Taro 组件渲染基建）：
 * 顶栏钉死、内容层整体跟手下移、上方露出三点波动（#803 视觉 + #804 接管重做的最终形态）。
 * 这些断言锁住结构与关键约定，防止有人把接管改回原生下拉、或把内容层/刷新带拆掉。
 */

async function source(rel: string): Promise<string> {
  return Bun.file(new URL(rel, import.meta.url)).text()
}

describe('首页自管下拉刷新接线', () => {
  test('关闭原生下拉，改由页面自管', async () => {
    const config = await source('../src/pages/home/index.config.ts')
    expect(config).toContain('enablePullDownRefresh: false')
    // 不再走 Taro 原生下拉生命周期
    const tsx = await source('../src/pages/home/index.tsx')
    expect(tsx).not.toContain('usePullDownRefresh')
    expect(tsx).not.toContain('stopPullDownRefresh')
    // 也不再依赖 ScrollView 原生 refresher
    expect(tsx).not.toContain('refresherEnabled')
    expect(tsx).not.toContain('onRefresherRefresh')
  })

  test('根容器挂三套触摸手势（开始 / 移动 / 结束），内容层用 translateY 跟手', async () => {
    const tsx = await source('../src/pages/home/index.tsx')
    expect(tsx).toContain('onTouchStart={onHomeTouchStart}')
    expect(tsx).toContain('onTouchMove={onHomeTouchMove}')
    expect(tsx).toContain('onTouchEnd={onHomeTouchEnd}')
    // 内容层整体位移，而不是只移动某个局部
    expect(tsx).toContain('className="home__sheet"')
    expect(tsx).toContain('translateY(')
    expect(tsx).toContain('pullDistance')
    // 阈值 / 上限 / 手感曲线三件套
    expect(tsx).toContain('PULL_TRIGGER')
    expect(tsx).toContain('PULL_MAX')
    // 手感走橡胶带曲线（起手跟手、越拉越沉），不是等比例线性阻尼
    expect(tsx).toContain('rubberBand')
    expect(tsx).toContain('Math.exp(-raw / PULL_MAX)')
    expect(tsx).not.toContain('PULL_RESISTANCE')
    // 阈值必须按手指原始位移判（阻尼会把观感位移砍半，不能拿来卡触发）
    expect(tsx).toContain('PULL_TRIGGER_RAW')
    expect(tsx).toContain('pullRawRef')
    // 刷新态有最短展示时长，避免请求过快时「闪一下」
    expect(tsx).toContain('REFRESH_MIN_MS')
    // 「在顶部」必须带容差：真机 scrollTop 常有小数/回弹余量，严格 <=0 会完全不接管
    expect(tsx).toContain('PULL_AT_TOP_TOLERANCE')
    // 越过阈值就在 move 里触发，不能只等 touchend（模拟器/部分机型松手不派发 touchend）
    expect(tsx).toContain('pullRawRef.current >= PULL_TRIGGER_RAW')
  })

  test('下拉刷新带用三点组件，且顶栏在内容层之外（不会被一起拖走）', async () => {
    const tsx = await source('../src/pages/home/index.tsx')
    expect(tsx).toContain('home__pull')
    expect(tsx).toContain('<LoaderDots')
    // TopBar 必须在 home__sheet 开始之前出现，才能保持 fixed 不动
    const topbarAt = tsx.indexOf('<TopBar')
    const sheetAt = tsx.indexOf('className="home__sheet"')
    expect(topbarAt).toBeGreaterThan(-1)
    expect(sheetAt).toBeGreaterThan(topbarAt)
  })

  test('下拉时从屏幕顶铺一块同色背板，把顶栏也包进同一片色（对齐闲鱼）', async () => {
    const tsx = await source('../src/pages/home/index.tsx')
    // 背板高度 = 顶栏高 + 下拉位移：从 y=0 铺到内容层当前上沿，中间不断色
    expect(tsx).toContain('home__pull-bg')
    expect(tsx).toContain('navHeight + pullDistance')
    // 根容器要带 is-pulling，样式表才能在下拉期间去掉顶栏底描边
    expect(tsx).toContain("pullDistance > 0 ? ' is-pulling' : ''")

    const scss = await source('../src/pages/home/index.scss')
    // 背板压在顶栏（z-index 40）之下：磨砂玻璃透出的就是这块同色底
    const bgBlock = scss.slice(scss.indexOf('.home__pull-bg'), scss.indexOf('.home__pull {'))
    expect(bgBlock).toContain('z-index: 34')
    expect(bgBlock).toContain('top: 0')
    // 下拉期间顶栏去掉底描边，否则一道线横在色块中间
    expect(scss).toContain('.home.is-pulling .topbar--glass')
    // 且顶栏背景转透明 —— 只换成「同一个蓝」仍会因半透明叠加偏白一档（用户图二的白色区域）
    const pullingBlock = scss.slice(scss.indexOf('.home.is-pulling .topbar--glass'))
    expect(pullingBlock).toContain('background-color: transparent')
    expect(pullingBlock).toContain('box-shadow: none')
    // 刷新带自己不再铺底色，避免与背板叠成两层深浅不一的蓝
    const pullBlock = scss.slice(scss.indexOf('.home__pull {'), scss.indexOf('.home__pull-dots'))
    expect(pullBlock).not.toContain('background: var(--home-sky)')
  })

  test('样式表提供内容层与刷新带', async () => {
    const scss = await source('../src/pages/home/index.scss')
    expect(scss).toContain('.home__sheet')
    expect(scss).toContain('.home__pull')
    expect(scss).toContain('--loader-dots-color')
  })

  test('吸顶分类栏不受内容层 transform 影响', async () => {
    const scss = await source('../src/pages/home/index.scss')
    // `.home__sheet` 一旦带 transform / will-change: transform，就会成为 fixed 后代的
    // 包含块；吸顶分类栏 `.home__catnav` 是 fixed，会跟着页面滚走（下滑不吸顶、回顶闪一下）
    const sheetAt = scss.indexOf('.home__sheet {')
    expect(sheetAt).toBeGreaterThan(-1)
    const sheetBlock = scss.slice(sheetAt, scss.indexOf('}', sheetAt) + 1)
    expect(sheetBlock).not.toContain('will-change')
    expect(sheetBlock).not.toContain('transform')

    const tsx = await source('../src/pages/home/index.tsx')
    // 分类栏必须渲染在内容层之外：grid 在 sheet 内，它的位置要早于 catnav
    const gridAt = tsx.indexOf('className={`home__grid')
    const catnavAt = tsx.indexOf('className={`home__catnav')
    expect(gridAt).toBeGreaterThan(-1)
    expect(catnavAt).toBeGreaterThan(gridAt)
  })

  test('评审回归：租赁成败可判、回弹过渡保留、横向手势不接管、被作废的加载不报成功', async () => {
    const tsx = await source('../src/pages/home/index.tsx')
    // 租赁 reload 现在返回 ok，页面据此决定是否弹「已刷新」
    const rental = await source('../src/pages/home/use-home-rental.ts')
    expect(rental).toContain('Promise<{ ok: boolean }>')
    expect(rental).toContain('return { ok: true }')
    expect(rental).toContain('return { ok: false }')
    expect(tsx).toContain('rentalOutcome.ok')
    // 收起时短暂保留 transform，0.36s 回弹才真的播放（否则 transform/transition 一起消失直接跳回）
    expect(tsx).toContain('sheetClosing')
    expect(tsx).toContain('collapseSheet')
    // 方向锁：横向位移更大时放弃接管，避免横滑 banner / 分类栏误触发刷新
    expect(tsx).toContain('pullStartXRef')
    expect(tsx).toContain('Math.abs(deltaX) > Math.abs(deltaY)')
    // 结果被作废（切分类 / 身份变化提前返回）时不能报「已刷新」
    expect(tsx).toContain('discarded')
  })
})
