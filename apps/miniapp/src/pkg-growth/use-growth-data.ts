import { useCallback, useEffect, useRef, useState } from 'react'
import { authSnapshot } from '@/features/auth/store'
import { isApiError } from '@/lib/request'

export function errorMessage(error: unknown, fallback: string) {
  return isApiError(error) ? error.message : fallback
}

export function useGrowthData<T>(userId: string, load: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null)
  const [pending, setPending] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const active = useRef(false)
  const sequence = useRef(0)
  const current = useCallback(() => active.current && authSnapshot().user?.id === userId, [userId])
  const reload = useCallback(async () => {
    if (!current()) return
    const seq = ++sequence.current
    const canCommit = () => current() && sequence.current === seq
    setPending(true)
    setError(null)
    try {
      const result = await load()
      if (canCommit()) setData(result)
    } catch (caught) {
      if (canCommit()) setError(errorMessage(caught, '加载失败，请稍后重试'))
    } finally {
      if (canCommit()) setPending(false)
    }
  }, [current, load])

  useEffect(() => {
    active.current = true
    void reload()
    return () => {
      active.current = false
      sequence.current++
    }
  }, [reload])

  return { data, setData, pending, error, reload, current }
}
