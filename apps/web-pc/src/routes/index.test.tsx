import { expect, test } from 'bun:test'
import type { Me } from '@fish/contracts/auth/user'
import type { ListingCard } from '@fish/contracts/listings/schema'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRouter, RouterProvider } from '@tanstack/react-router'
import { renderToStaticMarkup } from 'react-dom/server'
import { AUTH_ME_QUERY_KEY } from '../lib/session-cache'
import { routeTree } from '../routeTree.gen'

test('首页热门求购保留搜索分类，紧急商品同时显示成色', async () => {
  const listing = {
    id: 'lst_01jc000000e00800000000000a',
    title: '显示器',
    priceCents: 2000,
    category: 'DIGITAL',
    condition: 'LIKE_NEW',
    status: 'ACTIVE',
    listingType: 'SALE',
    urgent: true,
    negotiable: false,
    free: false,
    coverUrl: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    wants: 0,
    views: 0,
    moderationStatus: null,
  } satisfies ListingCard
  const client = new QueryClient()
  client.setQueryData(AUTH_ME_QUERY_KEY, {
    id: 'usr_01jc000000e00800000000000a',
    uid: '1000000001',
    nickname: '阿岚',
    avatarUrl: null,
    authStatus: 'UNVERIFIED',
    verifiedAt: null,
    phoneBound: false,
    maskedPhone: null,
    signature: null,
  } satisfies Me)
  client.setQueryData(['pc', 'listings', 'home'], {
    pages: [{ items: [listing], requestId: null, nextCursor: null }],
    pageParams: [null],
  })
  client.setQueryData(['pc', 'wishes', 'trending'], {
    items: [{ keyword: '机械键盘', category: 'DIGITAL', wisherCount: 5 }],
  })
  const router = createRouter({
    routeTree,
    isServer: false,
    origin: 'http://localhost',
    basepath: '/pc',
    history: createMemoryHistory({ initialEntries: ['/pc/'] }),
  })
  await router.load()

  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  const trendingUrl = new URL(
    html.match(/href="([^"]+)"[^>]*><span[^>]*>机械键盘<\/span>/)?.[1]?.replaceAll('&amp;', '&') ??
      '/',
    'http://localhost',
  )
  expect(trendingUrl.pathname).toBe('/pc/search')
  expect(trendingUrl.searchParams.get('q')).toBe('机械键盘')
  expect(trendingUrl.searchParams.get('category')).toBe('DIGITAL')
  expect(html).toContain('急出')
  expect(html).toContain('99新')
})
