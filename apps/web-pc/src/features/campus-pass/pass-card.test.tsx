import { describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { CampusPassCard } from './pass-card'

describe('PC 端广应科校园通行证卡片', () => {
  test('LV.5 深海蓝曜黑金卡渲染烫金内框、压印 UID 与履约信息', () => {
    const html = renderToStaticMarkup(
      <CampusPassCard
        avatarUrl={null}
        nickname="阿岚"
        pass={{
          tier: 5,
          cardSkin: 'skin_lv5',
          avatarFrame: 'frame_lv5',
          title: 'title_lv5',
          featuredSeller: true,
          creditLevel: 'EXCELLENT',
          fulfillmentRate: 100,
          goodRate: 100,
          progressPercent: 60,
          nextTierMinExp: 2500,
          totalExp: 1780,
        }}
        signature="闲置都很爱惜用"
        uid="8042193650"
        verified
      />,
    )

    expect(html).toContain('深海蓝曜黑金卡')
    expect(html).toContain('✦ LV.5 · 鎏金鲲')
    expect(html).toContain('广应科认证')
    expect(html).toContain('名仕严选')
    expect(html).toContain('UID 8042193650')
    expect(html).toContain('履约率 100%')
  })

  test('LV.1 未认证态不展示已认证徽章，提示待校园认证', () => {
    const html = renderToStaticMarkup(
      <CampusPassCard
        avatarUrl={null}
        nickname="新同学"
        pass={{
          tier: 1,
          cardSkin: null,
          avatarFrame: null,
          title: null,
          featuredSeller: false,
          creditLevel: 'NEW',
          fulfillmentRate: null,
          goodRate: null,
        }}
        signature={null}
        uid="1234567890"
        verified={false}
      />,
    )

    expect(html).toContain('待校园认证')
    expect(html).toContain('晴空初遇白瓷卡')
    expect(html).toContain('样本积累中')
    expect(html).not.toContain('广应科认证')
  })
})
