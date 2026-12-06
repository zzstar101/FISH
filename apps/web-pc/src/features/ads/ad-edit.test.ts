import { expect, test } from 'bun:test'
import { changedAdFields } from './ad-edit'
import type { AdminNativeAd } from './api'

const original: AdminNativeAd = {
  id: 'nad_01jc000000e00800000000000a',
  placement: 'pc_sidebar',
  imageUrl: 'https://example.com/ad.jpg',
  imageObjectKey: 'listings/ad.jpg',
  title: '校内优惠',
  subtitle: '凭学生认证享专属礼遇',
  benefitText: '立减 ¥800',
  sponsorLabel: '品牌合作',
  targetUrl: '/pages/home/index',
  dismissible: true,
  status: 'DRAFT',
  priority: 1,
  startsAt: '2026-10-01T12:00:00.000Z',
  endsAt: null,
  createdBy: 'usr_01jc000000e00800000000000a',
  createdAt: '2026-09-01T12:00:00.000Z',
  updatedAt: '2026-09-01T12:00:00.000Z',
}

test('编辑广告只提交改动，保留清空排期与关闭隐藏选项的操作', () => {
  expect(
    changedAdFields(original, {
      title: original.title,
      subtitle: original.subtitle,
      imageObjectKey: original.imageObjectKey,
      startsAt: null,
      dismissible: false,
    }),
  ).toEqual({ startsAt: null, dismissible: false })
})
