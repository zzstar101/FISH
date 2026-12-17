export type WishFieldErrors = Partial<Record<'title' | 'budgetMin' | 'budgetMax', string>>

export function validateWishForm(keyword: string, budgetMin: string, budgetMax: string) {
  const errors: WishFieldErrors = {}
  const trimmed = keyword.trim()
  const length = [...trimmed].length
  if (length < 2 || length > 30) {
    errors.title = '关键词需要 2–30 个字'
  } else if (!/[^\s\p{P}]/u.test(trimmed)) {
    errors.title = '关键词不能只有空白或标点'
  }

  const min = budgetMin.trim() || '0'
  const max = budgetMax.trim()
  const budgetMinCents = Number(min) * 100
  const budgetMaxCents = Number(max) * 100
  if (!/^\d+$/.test(min) || !Number.isSafeInteger(budgetMinCents)) {
    errors.budgetMin = '最低价需为 0 或正整数'
  }
  if (!max) {
    errors.budgetMax = '请填写最高价'
  } else if (!/^\d+$/.test(max) || !Number.isSafeInteger(budgetMaxCents) || budgetMaxCents <= 0) {
    errors.budgetMax = '最高价需为正整数'
  } else if (!errors.budgetMin && budgetMaxCents < budgetMinCents) {
    errors.budgetMax = '最高价不能低于最低价'
  }

  return { errors, keyword: trimmed.toLowerCase(), budgetMinCents, budgetMaxCents }
}
