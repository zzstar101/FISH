import Taro from '@tarojs/taro'
import { useCallback, useState } from 'react'
import { readNavMetrics } from './nav-metrics'

export function useFormErrors<Field extends string>(order: readonly Field[]) {
  type Errors = Partial<Record<Field, string>>
  const [fieldErrors, setFieldErrors] = useState<Errors>({})

  const clearError = useCallback((field: Field) => {
    setFieldErrors((current) => {
      if (!current[field]) return current
      const next = { ...current }
      delete next[field]
      return next
    })
  }, [])

  const showErrors = useCallback(
    (errors: Errors) => {
      setFieldErrors(errors)
      const first = order.find((field) => errors[field])
      if (!first) return false
      Taro.nextTick(() => {
        void Taro.pageScrollTo({
          selector: `#field-${first}`,
          offsetTop: -readNavMetrics().totalHeight - 12,
          duration: 220,
        }).catch(() => undefined)
      })
      return true
    },
    [order],
  )

  return { fieldErrors, setFieldErrors, clearError, showErrors }
}
