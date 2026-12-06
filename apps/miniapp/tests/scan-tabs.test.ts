import { describe, expect, test } from 'bun:test'
import { parseScanEntry, SCAN_PAGE, scanPageUrl } from '../src/components/scan-tabs/tabs'

describe('scanPageUrl ↔ parseScanEntry', () => {
  test('两个 tab 往返一致；只有面交页带 from=meetup', () => {
    expect(scanPageUrl('scan')).toBe(`${SCAN_PAGE}?tab=scan`)
    expect(scanPageUrl('photo')).toBe(`${SCAN_PAGE}?tab=photo`)
    expect(scanPageUrl('scan', { fromMeetup: true })).toBe(`${SCAN_PAGE}?tab=scan&from=meetup`)

    const query = (url: string) => Object.fromEntries(new URLSearchParams(url.split('?')[1]))
    expect(parseScanEntry(query(scanPageUrl('photo')))).toEqual({ tab: 'photo', fromMeetup: false })
    expect(parseScanEntry(query(scanPageUrl('scan', { fromMeetup: true })))).toEqual({
      tab: 'scan',
      fromMeetup: true,
    })
  })

  test('缺省 / 未知的 tab 落扫一扫', () => {
    expect(parseScanEntry({})).toEqual({ tab: 'scan', fromMeetup: false })
    expect(parseScanEntry({ tab: 'vision' })).toEqual({ tab: 'scan', fromMeetup: false })
  })
})
