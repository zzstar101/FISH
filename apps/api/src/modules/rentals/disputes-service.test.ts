import { expect, test } from 'bun:test'
import { RENTAL_MESSAGING_TITLES } from '@fish/contracts/rentals/messaging'
import { projectEvidenceContent } from './disputes-service'

test('证据里的租赁系统消息转成聊天页同款中文，不把协议 JSON 端给用户', () => {
  const content = JSON.stringify({
    type: 'rental',
    orderId: 'rno_01m88yqpr0eftsq64jj7mhysbt',
    event: 'ACCEPTED',
    startDate: '2026-12-01',
    endDateExclusive: '2026-12-03',
  })
  expect(projectEvidenceContent('SYSTEM', content)).toBe(RENTAL_MESSAGING_TITLES.ACCEPTED)
})

test('普通文本与其它系统消息保持原文', () => {
  expect(projectEvidenceContent('TEXT', '我取走时镜头就有划痕')).toBe('我取走时镜头就有划痕')
  expect(projectEvidenceContent('SYSTEM', '买家发起了交易确认。')).toBe('买家发起了交易确认。')
})
