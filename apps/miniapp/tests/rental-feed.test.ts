import { expect, mock, test } from 'bun:test'

const requests: Array<{ cursor?: string; q?: string }> = []
let totalPages = 6

mock.module('@/lib/request', () => ({
  isApiError: () => false,
  apiRequest: async (_path: string, options: { query: (typeof requests)[number] }) => {
    requests.push(options.query)
    return {
      items: [],
      nextCursor: requests.length < totalPages ? `page-${requests.length}` : null,
    }
  },
}))

const { fetchRentalFeed } = await import('@/features/rental/api')

test('达到单批页数上限后，可按同一关键词从原游标继续读取', async () => {
  requests.length = 0
  totalPages = 6
  const first = await fetchRentalFeed({ keyword: '相机' })
  expect(first.nextCursor).toBe('page-5')
  const rest = await fetchRentalFeed({ keyword: '相机', cursor: first.nextCursor ?? undefined })
  expect(requests.map(({ cursor }) => cursor)).toEqual([
    undefined,
    'page-1',
    'page-2',
    'page-3',
    'page-4',
    'page-5',
  ])
  expect(requests.every(({ q }) => q === '相机')).toBe(true)
  expect(rest.nextCursor).toBeNull()
})

test('刷新已加载的两批结果时，从头按原关键词重建翻页游标', async () => {
  requests.length = 0
  totalPages = 11
  const refreshed = await fetchRentalFeed({ keyword: '相机' }, 2)
  expect(requests.map(({ cursor }) => cursor)).toEqual([
    undefined,
    ...Array.from({ length: 9 }, (_, index) => `page-${index + 1}`),
  ])
  expect(refreshed.nextCursor).toBe('page-10')
  expect(requests.every(({ q }) => q === '相机')).toBe(true)
})
