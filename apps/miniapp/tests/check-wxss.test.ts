import { expect, test } from 'bun:test'
import { findUnsupportedWxssSelectors } from '../scripts/check-wxss'

test('拦截微信 WXSS 不支持的裸伪类、通配符与现代函数伪类选择器', () => {
  const issues = findUnsupportedWxssSelectors(`
    .rental-receipt__columns > :nth-child(3n + 1) { text-align: left; }
    .rental-receipt__columns > :nth-child(-n + 3) { color: #666; }
    .card * { box-sizing: border-box; }
    .btn:is(.primary, .accent) { color: #fff; }
    .row:where(.dense) { gap: 4rpx; }
    .box:has(.tag) { padding: 8rpx; }
  `)

  expect(issues.map((issue) => issue.selector)).toEqual([
    '.rental-receipt__columns > :nth-child(3n + 1)',
    '.rental-receipt__columns > :nth-child(-n + 3)',
    '.card *',
    '.btn:is(.primary, .accent)',
    '.row:where(.dense)',
    '.box:has(.tag)',
  ])
})

test('放行微信 WXSS 支持的常规类名、带前缀伪类、伪元素与 keyframes', () => {
  const issues = findUnsupportedWxssSelectors(`
    @keyframes rental-paper-feed {
      from { transform: translateY(-100%); }
      50% { transform: translateY(-50%); }
      to { transform: translateY(0); }
    }
    .rental-receipt::after { content: ""; }
    .rental-order__button:not(.is-primary) { color: #333; }
    .rental-receipt__col-start { text-align: left; }
    .rental-receipt__col-head { font-size: 24rpx; }
    .list > .item:nth-child(2n + 1) { opacity: 0.9; }
    @media (prefers-reduced-motion: reduce) {
      .rental-receipt { animation: none; }
    }
  `)

  expect(issues).toEqual([])
})
