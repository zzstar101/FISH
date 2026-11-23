import { expect, mock, test } from 'bun:test'

const requests: Array<{ cursor?: string; q?: string }> = []

mock.module('@/lib/request', () => ({
  isApiError: () => false,
  apiRequest: async (_path: string, options: { query: (typeof requests)[number] }) => {
    requests.push(options.query)
    return {
      items: [],
      nextCursor: requests.length <= 5 ? `page-${requests.length}` : null,
    }
  },
}))

const { fetchRentalFeed } = await import('@/features/rental/api')

test('达到单批页数上限后，可按同一关键词从原游标继续读取', async () => {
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
