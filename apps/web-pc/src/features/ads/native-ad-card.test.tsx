import { describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { NativeAdCard } from './native-ad-card'

describe('PC 端原生琉璃广告卡片', () => {
  test('渲染合规赞助标识、利益点与可关闭控件', () => {
    const html = renderToStaticMarkup(
      <NativeAdCard
        ad={{
          imageUrl: 'https://example.com/ad.jpg',
          title: '校园教育优惠',
          subtitle: '凭学生认证享专属礼遇',
          benefitText: '立减 ¥800',
          sponsorLabel: '校内合作 · 推广',
          targetUrl: '/search',
          dismissible: true,
        }}
        onDismiss={() => undefined}
      />,
    )

    expect(html).toContain('pc-glass-gold')
    expect(html).toContain('校内合作 · 推广')
    expect(html).toContain('立减 ¥800')
    expect(html).toContain('关闭广告')
    expect(html).toContain('href="/pc/search"')
  })

  test('把小程序路径映射为 PC 端可用链接，未映射路径降级为不可跳转提示', () => {
    const rentalHtml = renderToStaticMarkup(
      <NativeAdCard
        ad={{
          imageUrl: 'https://example.com/ad2.jpg',
          title: '数码租赁',
          subtitle: '副标题',
          benefitText: '九折',
          sponsorLabel: '品牌合作',
          targetUrl: '/pkg-rental/pages/rental-detail/index?id=rnt_1',
          dismissible: false,
        }}
      />,
    )
    expect(rentalHtml).toContain('href="/pc/rental/rnt_1"')

    const unmappedHtml = renderToStaticMarkup(
      <NativeAdCard
        ad={{
          imageUrl: 'https://example.com/ad3.jpg',
          title: '成长活动',
          subtitle: '副标题',
          benefitText: '+100 EXP',
          sponsorLabel: '推广',
          targetUrl: '/pkg-growth/pages/center/index',
          dismissible: false,
        }}
      />,
    )
    expect(unmappedHtml).toContain('请在鱼小应小程序内查看')
    expect(unmappedHtml).not.toContain('<a ')
  })

  test('关闭失败时提示重试，并保留关闭按钮', () => {
    const html = renderToStaticMarkup(
      <NativeAdCard
        ad={{
          imageUrl: 'https://example.com/ad.jpg',
          title: '校园教育优惠',
          subtitle: '凭学生认证享专属礼遇',
          benefitText: '立减 ¥800',
          sponsorLabel: '校内合作 · 推广',
          targetUrl: '/search',
          dismissible: true,
        }}
        dismissError
        onDismiss={() => undefined}
      />,
    )

    expect(html).toContain('aria-label="关闭广告"')
    expect(html).not.toMatch(/<button[^>]* disabled=""/)
    expect(html).toContain('role="alert">关闭广告失败，请重试')
  })
})
