/**
 * feed 游标编解码（#6 契约 §2.1）。
 *
 * 契约规定 cursor 对前端是**不透明字符串**：前端只原样回传，不得解析或构造。
 * 这里用 base64url(JSON) 承载 `(排序键, id)`：
 *
 * - 用 cursor 而不是 offset —— 新商品会插到列表最前，offset 翻页必然重复/漏项；
 * - 排序键之外还要带 id 做 tie-break —— 同一毫秒创建或同一价格的商品必须有确定顺序，
 *   否则 `LIMIT/OFFSET` 式的比较会在边界上跳项。
 *
 * 解码失败一律返回 `null`（路由层报 422），不做"宽容解析"：一个伪造或截断的游标如果被
 * 当成合法起点，用户会看到静默错乱的列表，比直接报错难查得多。
 */
import { ListingCursorTimestampSchema } from '@fish/contracts/listings/schema'
import {
  decodePublicId,
  encodePublicId,
  isPublicId,
  PUBLIC_ID_PREFIX,
} from '@fish/shared/public-id'

export type RelevanceCursorMode = 'semantic' | 'lexical'

export type FeedCursor = {
  sortKey: string | number
  id: string
  /** 仅搜索翻页携带：锁定翻页期间的召回口径（语义 / 纯字面），防止跨页候选集或分值尺度漂移。 */
  mode?: RelevanceCursorMode
  /** 仅 `sort=relevance` 携带：与价格游标（同样是数字 sortKey）彻底区分。 */
  sort?: 'relevance'
}

/**
 * `newest` 排序的 sortKey 必须是**带微秒**的 UTC ISO 时间，且值域合法。
 *
 * 为什么不用 `Date.toISOString()` 生成：JS `Date` 只有毫秒，而 `created_at` 是 timestamptz（微秒）。
 * 截断后再比较会让同一毫秒内排在边界行之后的商品**两个分支都不成立**，从而在翻页里永久消失
 * （实测：`.123700` 与 `.123300` 同毫秒，第二页为空）。契约 §2.1 承诺"同毫秒不重不漏"。
 *
 * 为什么不能只校验形状：手写正则放得过 `2026-13-45T99:99:99.999999Z` 与 `2026-02-31T…`，
 * 它们随后被 PG 的 `::timestamptz` 拒绝 → 500（实测），而契约 §2.1 要求 422。
 * 实际校验交给契约包的 `ListingCursorTimestampSchema`（zod 会查月/日/时/分/秒的值域）。
 */
export function isCursorTimestamp(value: string): boolean {
  return ListingCursorTimestampSchema.safeParse(value).success
}

export function encodeCursor(cursor: FeedCursor): string {
  const payload = {
    sortKey: cursor.sortKey,
    id: encodePublicId(PUBLIC_ID_PREFIX.listing, cursor.id),
    ...(cursor.mode !== undefined ? { mode: cursor.mode } : {}),
    ...(cursor.sort !== undefined ? { sort: cursor.sort } : {}),
  }
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
}

export function decodeCursor(raw: string): FeedCursor | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'))
  } catch {
    return null
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null

  const { sortKey, id, mode, sort } = parsed as Record<string, unknown>
  // Public cursor contains only lst_ IDs. Reject bare UUID and wrong prefixes before
  // decoding for the store's UUID column (invalid cursors must return 422, not SQL 500).
  if (!isPublicId(PUBLIC_ID_PREFIX.listing, id)) return null
  if (typeof sortKey !== 'string' && typeof sortKey !== 'number') return null
  // 字符串型 sortKey 只有一种合法来源：`newest` 排序的微秒时间戳（价格与相关分游标是数字）。
  // 在这里（而不是只在上层）校验值域，是为了让"字符串形状"本身就蕴含"可被 ::timestamptz 解析"。
  if (typeof sortKey === 'string' && !isCursorTimestamp(sortKey)) return null
  // NaN / Infinity 无法与 SQL 参数比较，必须在入口挡掉
  if (typeof sortKey === 'number' && !Number.isFinite(sortKey)) return null
  if (mode !== undefined && mode !== 'semantic' && mode !== 'lexical') return null
  if (sort !== undefined && sort !== 'relevance') return null

  return {
    sortKey,
    id: decodePublicId(PUBLIC_ID_PREFIX.listing, id),
    ...(mode !== undefined ? { mode } : {}),
    ...(sort !== undefined ? { sort } : {}),
  }
}
