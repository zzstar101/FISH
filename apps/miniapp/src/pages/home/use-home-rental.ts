import type { RentalCard, RentalDetail, RentalSort } from '@fish/contracts/rentals/schema'
import Taro, { useDidHide, useDidShow } from '@tarojs/taro'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { fetchRentalFeed, RENTAL_LISTING_STATUS_CHANGED } from '@/features/rental/api'
import type { RentalProductType } from '@/features/rental/product-types'
import {
  deriveRentalFeedSlices,
  type RentalQueryKey,
  shouldKeepRentalListOnReload,
} from './rental-state'

type LoadOverrides = {
  silent?: boolean
  keyword?: string
  sort?: RentalSort
  days?: number | undefined
  hasDays?: boolean
}

export type HomeRentalController = ReturnType<typeof useHomeRental>

/**
 * 首页「租赁」频道控制器（V2 原地双频道）。
 *
 * 懒加载：仅在用户第一次切到「租赁」频道时才请求 `/rentals`，不影响闲置首屏冷启动；
 * 与闲置频道共用身份重置与下拉/触底生命周期。
 */
export function useHomeRental(options: { active: boolean }) {
  const { active } = options
  const [items, setItems] = useState<RentalCard[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [initialized, setInitialized] = useState(false)
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [failed, setFailed] = useState(false)
  const [keyword, setKeyword] = useState('')
  const [appliedKeyword, setAppliedKeyword] = useState('')
  const [productType, setProductType] = useState<RentalProductType | 'all'>('all')
  const [sort, setSortState] = useState<RentalSort>('newest')
  const [days, setDaysState] = useState<number | undefined>(undefined)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchFocus, setSearchFocus] = useState(false)
  const [filterOpen, setFilterOpen] = useState(false)

  const requestSeq = useRef(0)
  const loadedOnceRef = useRef(false)
  const staleRef = useRef(false)
  const pageVisibleRef = useRef(true)
  const searchOpenRef = useRef(false)
  searchOpenRef.current = searchOpen
  const activeRef = useRef(active)
  activeRef.current = active
  const openingRef = useRef(false)
  const loadedBatchesRef = useRef(1)
  const loadedQueryRef = useRef<RentalQueryKey | null>(null)
  const refreshingSilentRef = useRef(false)
  const loadingRef = useRef(false)
  const loadingMoreRef = useRef(false)

  const queryStateRef = useRef({
    keyword: '',
    sort: 'newest' as RentalSort,
    days: undefined as number | undefined,
    itemsLength: 0,
    failed: false,
  })
  queryStateRef.current = {
    keyword: appliedKeyword,
    sort,
    days,
    itemsLength: items.length,
    failed,
  }

  const load = useCallback(async (overrides: LoadOverrides = {}): Promise<{ ok: boolean }> => {
    const nextKeyword = (overrides.keyword ?? queryStateRef.current.keyword).trim()
    const nextSort = overrides.sort ?? queryStateRef.current.sort
    const nextDays = overrides.hasDays ? overrides.days : queryStateRef.current.days
    const nextQuery: RentalQueryKey = { keyword: nextKeyword, sort: nextSort, days: nextDays }
    const keepList = shouldKeepRentalListOnReload({
      silent: overrides.silent === true,
      failed: queryStateRef.current.failed,
      itemsLength: queryStateRef.current.itemsLength,
      loadedQuery: loadedQueryRef.current,
      nextQuery,
    })
    const seq = ++requestSeq.current

    loadingMoreRef.current = false
    setLoadingMore(false)
    setFailed(false)
    if (overrides.keyword !== undefined) setAppliedKeyword(nextKeyword)

    if (keepList) {
      refreshingSilentRef.current = true
    } else {
      refreshingSilentRef.current = false
      loadedQueryRef.current = null
      setItems([])
      setNextCursor(null)
      loadingRef.current = true
      setLoading(true)
    }

    try {
      const batches = keepList ? loadedBatchesRef.current : 1
      const page = await fetchRentalFeed(
        {
          keyword: nextKeyword || undefined,
          sort: nextSort,
          days: nextDays,
        },
        batches,
      )
      if (seq !== requestSeq.current) return { ok: false }
      loadedOnceRef.current = true
      staleRef.current = false
      loadedQueryRef.current = nextQuery
      if (!keepList) loadedBatchesRef.current = 1
      setInitialized(true)
      setItems(page.items)
      setNextCursor(page.nextCursor)
      setFailed(false)
      return { ok: true }
    } catch {
      if (seq !== requestSeq.current) return { ok: false }
      if (keepList) {
        void Taro.showToast({ title: '刷新失败，请稍后再试', icon: 'none' })
      } else {
        setFailed(true)
      }
      return { ok: false }
    } finally {
      if (seq === requestSeq.current) {
        loadingRef.current = false
        refreshingSilentRef.current = false
        setLoading(false)
      }
    }
  }, [])

  const effectiveLoading = loading || (active && !initialized && !failed)

  const loadMore = useCallback(async () => {
    if (
      !nextCursor ||
      effectiveLoading ||
      loadingRef.current ||
      loadingMore ||
      loadingMoreRef.current ||
      failed ||
      refreshingSilentRef.current
    ) {
      return
    }
    const seq = ++requestSeq.current
    loadingMoreRef.current = true
    setLoadingMore(true)
    try {
      const page = await fetchRentalFeed({
        keyword: queryStateRef.current.keyword || undefined,
        sort: queryStateRef.current.sort,
        days: queryStateRef.current.days,
        cursor: nextCursor,
      })
      if (seq !== requestSeq.current) return
      loadedBatchesRef.current += 1
      setItems((prev) => [...prev, ...page.items])
      setNextCursor(page.nextCursor)
    } catch {
      if (seq === requestSeq.current) {
        void Taro.showToast({ title: '加载失败，请重试', icon: 'none' })
      }
    } finally {
      if (seq === requestSeq.current) {
        loadingMoreRef.current = false
        setLoadingMore(false)
      }
    }
  }, [effectiveLoading, failed, loadingMore, nextCursor])

  useDidShow(() => {
    pageVisibleRef.current = true
    if (activeRef.current && staleRef.current && loadedOnceRef.current) {
      void load({ silent: true })
    }
  })

  useDidHide(() => {
    pageVisibleRef.current = false
  })

  useEffect(() => {
    return () => {
      requestSeq.current += 1
    }
  }, [])

  useEffect(() => {
    if (!active) return
    if (!loadedOnceRef.current) {
      void load()
    } else if (staleRef.current && pageVisibleRef.current) {
      void load({ silent: true })
    }
  }, [active, load])

  useEffect(() => {
    const onStatusChanged = (id: string, status: RentalDetail['status']) => {
      if (status === 'OFFLINE') {
        setItems((prev) => prev.filter((item) => item.id !== id))
      }
      if (activeRef.current && pageVisibleRef.current) {
        void load({ silent: true })
      } else {
        staleRef.current = true
      }
    }
    Taro.eventCenter.on(RENTAL_LISTING_STATUS_CHANGED, onStatusChanged)
    return () => {
      Taro.eventCenter.off(RENTAL_LISTING_STATUS_CHANGED, onStatusChanged)
    }
  }, [load])

  const resetForIdentityChange = useCallback(() => {
    requestSeq.current += 1
    loadedOnceRef.current = false
    staleRef.current = false
    loadedBatchesRef.current = 1
    loadedQueryRef.current = null
    refreshingSilentRef.current = false
    loadingRef.current = false
    loadingMoreRef.current = false
    setInitialized(false)
    setItems([])
    setNextCursor(null)
    setLoading(false)
    setLoadingMore(false)
    setFailed(false)
    if (activeRef.current) {
      void load()
    }
  }, [load])

  const toggleSearch = useCallback(() => {
    const nextOpen = !searchOpenRef.current
    searchOpenRef.current = nextOpen
    setSearchOpen(nextOpen)
    setSearchFocus(nextOpen)
    return nextOpen
  }, [])

  const blurSearch = useCallback(() => {
    setSearchFocus(false)
  }, [])

  const submitSearch = useCallback(
    (value?: string) => {
      const target = (value ?? keyword).trim()
      setKeyword(target)
      setAppliedKeyword(target)
      setSearchFocus(false)
      queryStateRef.current = { ...queryStateRef.current, keyword: target }
      void load({ keyword: target })
    },
    [keyword, load],
  )

  const clearSearch = useCallback(() => {
    searchOpenRef.current = false
    setSearchOpen(false)
    setSearchFocus(false)
    setKeyword('')
    if (queryStateRef.current.keyword !== '') {
      setAppliedKeyword('')
      queryStateRef.current = { ...queryStateRef.current, keyword: '' }
      void load({ keyword: '' })
    }
  }, [load])

  const toggleFilter = useCallback(() => {
    setFilterOpen((prev) => !prev)
  }, [])

  const closePanels = useCallback(() => {
    setFilterOpen(false)
    searchOpenRef.current = false
    setSearchOpen(false)
    setSearchFocus(false)
    setKeyword(queryStateRef.current.keyword)
  }, [])

  const setSort = useCallback(
    (nextSort: RentalSort) => {
      if (nextSort === queryStateRef.current.sort && !queryStateRef.current.failed) return
      queryStateRef.current = { ...queryStateRef.current, sort: nextSort }
      setSortState(nextSort)
      void load({ sort: nextSort })
    },
    [load],
  )

  const setDays = useCallback(
    (nextDays: number | undefined) => {
      if (nextDays === queryStateRef.current.days && !queryStateRef.current.failed) return
      queryStateRef.current = { ...queryStateRef.current, days: nextDays }
      setDaysState(nextDays)
      void load({ days: nextDays, hasDays: true })
    },
    [load],
  )

  const resetFilters = useCallback(() => {
    queryStateRef.current = {
      ...queryStateRef.current,
      keyword: '',
      sort: 'newest',
      days: undefined,
    }
    searchOpenRef.current = false
    setProductType('all')
    setSortState('newest')
    setDaysState(undefined)
    setKeyword('')
    setAppliedKeyword('')
    setFilterOpen(false)
    setSearchOpen(false)
    setSearchFocus(false)
    void load({ keyword: '', sort: 'newest', days: undefined, hasDays: true })
  }, [load])

  const openDetail = useCallback(async (id: string) => {
    if (openingRef.current) return
    openingRef.current = true
    try {
      await Taro.navigateTo({ url: `/pkg-rental/pages/rental-detail/index?id=${id}` })
    } catch {
      void Taro.showToast({ title: '详情打开失败，请重试', icon: 'none' })
    } finally {
      openingRef.current = false
    }
  }, [])

  const openPublish = useCallback(async () => {
    if (openingRef.current) return
    openingRef.current = true
    try {
      await Taro.navigateTo({ url: '/pkg-rental/pages/rental-publish/index' })
    } catch {
      void Taro.showToast({ title: '页面打开失败，请重试', icon: 'none' })
    } finally {
      openingRef.current = false
    }
  }, [])

  const { visibleItems, heroItem, gridItems, filterSummary, hasAnyFilter } = useMemo(
    () =>
      deriveRentalFeedSlices({
        items,
        productType,
        appliedKeyword,
        sort,
        days,
        loading: effectiveLoading,
        failed,
      }),
    [appliedKeyword, days, effectiveLoading, failed, items, productType, sort],
  )

  return {
    items,
    visibleItems,
    heroItem,
    gridItems,
    nextCursor,
    loading: effectiveLoading,
    loadingMore,
    failed,
    keyword,
    appliedKeyword,
    productType,
    sort,
    days,
    searchOpen,
    searchFocus,
    filterOpen,
    filterSummary,
    hasAnyFilter,
    setKeyword,
    toggleSearch,
    blurSearch,
    submitSearch,
    clearSearch,
    toggleFilter,
    closePanels,
    setProductType,
    setSort,
    setDays,
    resetFilters,
    reload: load,
    loadMore,
    openDetail,
    openPublish,
    resetForIdentityChange,
  }
}
