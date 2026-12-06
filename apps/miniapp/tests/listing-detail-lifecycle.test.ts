import { describe, expect, test } from 'bun:test'
import type { AuthStatus } from '../src/features/auth/store'
import {
  type ActionTask,
  beginActionTask,
  beginReloadWrite,
  beginTask,
  type CommentsRead,
  clearedPrivateScope,
  consumeDeferredReload,
  createDeferredReload,
  type DeferredReload,
  dropPendingComments,
  hasInflightWrites,
  isColdStartIdentityResolution,
  isCurrentActionTask,
  isLatestLoad,
  isOwnerSwitch,
  isReloadDue,
  isTaskCurrent,
  mergeRefreshedComments,
  ownerChanged,
  PENDING_COMMENT_PREFIX,
  requestDeferredReload,
  resolveRefreshedComments,
  settleReloadWrite,
  shouldRefreshOnShow,
  shouldReleaseActionTask,
  shouldSurfaceStaleAuthFailure,
  type WriteTask,
} from '../src/pkg-browse/pages/listing-detail/view'

/**
 * 商品详情页账号作用域与返回同步判据的回归（#170 判据 C/D）。
 *
 * 本页特殊在它是**公开页**：不挂守卫、匿名可读，所以「切号清场」清的只是留言草稿、
 * 未确认的乐观占位与收藏心形 —— 公开的商品快照与已发布留言对任何账号都是同一份。
 * 锁的是只看单帧状态看不出来的时序：
 * - `authed(A) → authed(B)`（含 `→ 匿名`）的**同一渲染周期**内清掉 A 的草稿与未确认占位；
 * - A 的在途留言 / 回复（成功换 DTO、失败回滚 + toast）不得落进 B 的页面；
 * - `A → B → A` 时 A 的**旧**响应不得写进 A 的新会话 —— 只比对 ownerId 挡不住这条；
 * - 从子页返回要同步服务端数据（判据 D），且重试 / 返回刷新互不接受陈旧响应；
 * - 写入在飞时那次返回刷新可以延后，但**不能丢**；
 * - 刷新在飞时**新开始**的那笔写入不能被服务端快照抹掉（`conversation` 页 #186 的 P2-1）；
 * - 底栏两个新动作（「聊一聊」的建会话请求、「立即购买」的原生弹窗回调）也是账号作用域的
 *   异步回调：换号 / 退出 / 离页后既不能导航、弹错、写「待店家确认」，也不能占着新账号的锁。
 *
 * 两层：
 * 1. 判据层 —— 跑 `view.ts` 的纯函数，用最小的「页面 + 写任务」模型模拟交错；
 * 2. 接线层 —— 读 `index.tsx` 源码，断言两条写入链与读取链**确实**接上了这些守卫，
 *    且守卫在**落地语句之前**（只钉「子串存在」的话，把守卫挪到 setter 之后仍会全绿）。
 *
 * 边界：接线层只证明源码里这些语句的**位置**，不证明运行时时序（React 批处理、Taro
 * `useDidShow` 与 `useLoad` 的先后、ref 读取时刻）。那部分按 C/D 时序在微信开发者
 * 工具实测（`docs/miniapp-dev-workflow.md` §5），不拿本文件当端上证明。
 */

/** 页面本地的留言节点（判据只需要 id 与嵌套回复） */
type Node = { id: string; replies: Node[] }

function node(id: string, replies: Node[] = []): Node {
  return { id, replies }
}

/** 一个未确认的乐观占位（id 带 `local-` 前缀，切号清场要认得它） */
function pendingNode(seq = 1): Node {
  return node(`${PENDING_COMMENT_PREFIX}${seq}`)
}

/** 一个最小的「页面 + 写入 / 读取」模型：只保留跨账号交错与刷新排序需要的字段 */
function page() {
  return {
    ownerId: null as string | null,
    epoch: 0,
    comments: [] as Node[],
    listed: '商品快照',
    loadSeq: 0,
    /** 在途写入与延后刷新的账（判据 D 的先后 + 判据 C 的归属） */
    reload: createDeferredReload() as DeferredReload,
    ...clearedPrivateScope(),
  }
}

type Page = ReturnType<typeof page>

/** 换账号：渲染期同步清场 + 代次前进（对应 index.tsx 的 `ownerChanged` 分支） */
function switchOwner(p: Page, next: string | null): void {
  if (!ownerChanged(p.ownerId, next)) return
  const previous = p.ownerId
  p.ownerId = next
  p.epoch += 1
  // 在途写入的账整本换新：上一代的结算从此不认（否则 A 的 finally 会替 B 销账）
  p.reload = createDeferredReload(p.epoch)
  // 真正的换号连读取世代一起推进；冷启动解析身份（null → id）不算换号
  if (isOwnerSwitch(previous)) p.loadSeq += 1
  Object.assign(p, clearedPrivateScope())
  p.comments = dropPendingComments(p.comments)
}

/** 页面卸载：在途任务一并作废（对应 index.tsx 的卸载 effect） */
function unmount(p: Page): void {
  p.epoch += 1
  p.loadSeq += 1
}

/** 一次写入响应落地：只有任务仍属于当前账号、且这一轮没被作废才允许写入 */
function settle(p: Page, task: WriteTask, write: () => void): boolean {
  if (!isTaskCurrent(task, p.epoch, p.ownerId)) return false
  write()
  return true
}

/** 页面里的 `requestRefresh`：本代有写入在飞就先记账延后，否则立刻刷 */
function requestRefresh(p: Page): 'refresh' | 'deferred' {
  if (hasInflightWrites(p.reload)) {
    p.reload = requestDeferredReload(p.reload)
    return 'deferred'
  }
  return 'refresh'
}

/** 页面里的 `finishWrite`：按发起那次写入的 epoch 销账，该补跑才补跑 */
function finishWrite(p: Page, epoch: number): boolean {
  p.reload = settleReloadWrite(p.reload, epoch)
  if (!isReloadDue(p.reload)) return false
  p.reload = consumeDeferredReload(p.reload)
  return true
}

describe('详情页账号私有 state 的清场（#170 判据 C）', () => {
  test('换号与退出都算换场，同一账号重渲染不算', () => {
    expect(ownerChanged(null, 'user-a')).toBe(true)
    expect(ownerChanged('user-a', 'user-b')).toBe(true)
    expect(ownerChanged('user-a', null)).toBe(true)
    expect(ownerChanged('user-a', 'user-a')).toBe(false)
  })

  test('清场只覆盖草稿、收藏与购买流程，公开快照不在其中', () => {
    expect(clearedPrivateScope()).toEqual({
      commentInput: '',
      replyInput: '',
      replyTo: null,
      faved: false,
      buyRequested: false,
      buyOpen: false,
      buySubmitError: null,
      buyBusy: false,
      offlineConfirmOpen: false,
      offlineSubmit: 'idle',
    })
  })

  test('换号后 A 的草稿、回复行、收藏心形与购买流程都不留在 B 的页面上', () => {
    const p = page()
    switchOwner(p, 'user-a')
    p.commentInput = 'A 写到一半的留言'
    p.replyInput = 'A 的回复草稿'
    p.replyTo = 'c-1'
    p.faved = true
    p.buyRequested = true
    p.buyOpen = true
    p.buySubmitError = '发起交易确认失败，请重试'
    p.buyBusy = true

    switchOwner(p, 'user-b')
    expect(p.commentInput).toBe('')
    expect(p.replyInput).toBe('')
    expect(p.replyTo).toBeNull()
    expect(p.faved).toBe(false)
    expect(p.buyRequested).toBe(false)
    expect(p.buyOpen).toBe(false)
    expect(p.buySubmitError).toBeNull()
    expect(p.buyBusy).toBe(false)
  })

  test('换号不动公开的商品快照与已发布留言', () => {
    const p = page()
    switchOwner(p, 'user-a')
    p.comments = [node('c-1'), node('c-2', [node('r-1')])]

    switchOwner(p, 'user-b')
    expect(p.listed).toBe('商品快照')
    expect(p.comments.map((entry) => entry.id)).toEqual(['c-1', 'c-2'])
    expect(p.comments[1]?.replies.map((entry) => entry.id)).toEqual(['r-1'])
  })

  test('退出登录同样清场（匿名不是「没有身份」，不能继承上一个账号的草稿）', () => {
    const p = page()
    switchOwner(p, 'user-a')
    p.commentInput = 'A 的草稿'
    p.faved = true
    p.buyRequested = true

    switchOwner(p, null)
    expect(p.commentInput).toBe('')
    expect(p.faved).toBe(false)
    expect(p.buyRequested).toBe(false)
  })

  test('未确认的乐观占位随换号丢掉，已确认的留言保持原序', () => {
    const p = page()
    switchOwner(p, 'user-a')
    p.comments = [pendingNode(2), node('c-1'), node('c-2')]

    switchOwner(p, 'user-b')
    expect(p.comments.map((entry) => entry.id)).toEqual(['c-1', 'c-2'])
  })

  test('嵌套回复里的未确认占位也丢掉，同一节点其余回复不动', () => {
    const dropped = dropPendingComments([node('c-1', [pendingNode(3), node('r-1')])])
    expect(dropped.map((entry) => entry.id)).toEqual(['c-1'])
    expect(dropped[0]?.replies.map((entry) => entry.id)).toEqual(['r-1'])
  })

  test('没有占位时不做无谓的重建（引用原样保留）', () => {
    const original = node('c-1', [node('r-1')])
    expect(dropPendingComments([original])[0]).toBe(original)
  })
})

describe('详情页在途写入的账号守卫（#170 判据 C）', () => {
  test('同账号同世代：写入照常落地', () => {
    const p = page()
    switchOwner(p, 'user-a')
    const task = beginTask(p.epoch, 'user-a')
    expect(settle(p, task, () => undefined)).toBe(true)
  })

  test('换号后：A 的迟到成功与迟到失败都不再落地（回滚与 toast 是副作用）', () => {
    const p = page()
    switchOwner(p, 'user-a')
    const task = beginTask(p.epoch, 'user-a')

    switchOwner(p, 'user-b')
    expect(settle(p, task, () => undefined)).toBe(false)
  })

  test('A → B → A：只比对账号挡不住，代次必须前进', () => {
    const p = page()
    switchOwner(p, 'user-a')
    const staleTaskA = beginTask(p.epoch, 'user-a')

    switchOwner(p, 'user-b')
    switchOwner(p, 'user-a')
    // 账号又是 A 了，但这是 A 的**新**会话
    expect(isTaskCurrent(staleTaskA, p.epoch, p.ownerId)).toBe(false)
  })

  test('卸载后任务一并作废', () => {
    const p = page()
    switchOwner(p, 'user-a')
    const task = beginTask(p.epoch, 'user-a')

    unmount(p)
    expect(settle(p, task, () => undefined)).toBe(false)
  })

  test('匿名自己发起的写入仍允许落地（匿名沿用既有 401 口径，不是新增门禁）', () => {
    const p = page()
    const task = beginTask(p.epoch, null)
    expect(settle(p, task, () => undefined)).toBe(true)
  })

  test('退出登录后 A 的迟到响应不得写进匿名态', () => {
    const p = page()
    switchOwner(p, 'user-a')
    const task = beginTask(p.epoch, 'user-a')

    switchOwner(p, null)
    expect(settle(p, task, () => undefined)).toBe(false)
  })

  test('会话过期（401）造成的「迟到」失败仍要弹提示，真正换号才彻底作废', () => {
    // 401 会让 `apiRequest` 清会话、store 同步回到匿名 —— 失败的正是本人，不能静默
    expect(shouldSurfaceStaleAuthFailure(true, null)).toBe(true)
    // 换到别人：A 的 toast 不许弹在 B 脸上
    expect(shouldSurfaceStaleAuthFailure(true, 'user-b')).toBe(false)
    // 非未认证错误（网络抖动等）照旧由当前账号那条链自己处理
    expect(shouldSurfaceStaleAuthFailure(false, null)).toBe(false)
  })

  test('A 发留言时会话过期：占位随匿名清场丢掉，但失败提示要弹出来', () => {
    const p = page()
    switchOwner(p, 'user-a')
    const task = beginTask(p.epoch, 'user-a')
    p.comments = [pendingNode(9)]

    switchOwner(p, null)
    expect(settle(p, task, () => undefined)).toBe(false)
    expect(p.comments).toEqual([])
    expect(shouldSurfaceStaleAuthFailure(true, p.ownerId)).toBe(true)
  })
})

describe('详情页读取世代与延后刷新（#170 判据 D）', () => {
  test('首次 show 让给 useLoad 的首屏加载，不重复拉一次', () => {
    expect(shouldRefreshOnShow(true)).toBe(false)
  })

  test('从子页返回要同步服务端数据', () => {
    expect(shouldRefreshOnShow(false)).toBe(true)
  })

  test('重试与返回刷新只有最新一次能写入，先发后到的被判过期', () => {
    const p = page()
    p.loadSeq += 1
    const stale = p.loadSeq
    p.loadSeq += 1

    expect(isLatestLoad(stale, p.loadSeq)).toBe(false)
    expect(isLatestLoad(p.loadSeq, p.loadSeq)).toBe(true)
  })

  test('翻页途中若重来过，那一批（旧游标拼的）不再追加', () => {
    const p = page()
    p.loadSeq += 1
    const paginationSeq = p.loadSeq
    p.loadSeq += 1

    expect(isLatestLoad(paginationSeq, p.loadSeq)).toBe(false)
  })

  test('冷启动解析身份不算换号（否则首屏加载永远被判过期），真正的换号才算', () => {
    const p = page()
    p.loadSeq += 1
    const firstLoad = p.loadSeq

    switchOwner(p, 'user-a')
    expect(isOwnerSwitch(null)).toBe(false)
    expect(isLatestLoad(firstLoad, p.loadSeq)).toBe(true)

    switchOwner(p, 'user-b')
    expect(isOwnerSwitch('user-a')).toBe(true)
    expect(isLatestLoad(firstLoad, p.loadSeq)).toBe(false)
  })

  test('写入在飞时这次刷新延后而不是取消，写入结算后补跑一次', () => {
    const p = page()
    switchOwner(p, 'user-a')
    const task = beginTask(p.epoch, 'user-a')
    p.reload = beginReloadWrite(p.reload, task.epoch)

    expect(requestRefresh(p)).toBe('deferred')
    // 还有写入在飞时不补跑
    expect(isReloadDue(p.reload)).toBe(false)

    expect(finishWrite(p, task.epoch)).toBe(true)
    // 补跑只消费一次：后续结算不会凭空再刷一次
    expect(isReloadDue(p.reload)).toBe(false)
  })

  test('多条写入在飞时等最后一条结算才补跑', () => {
    const p = page()
    switchOwner(p, 'user-a')
    const first = beginTask(p.epoch, 'user-a')
    const second = beginTask(p.epoch, 'user-a')
    p.reload = beginReloadWrite(p.reload, first.epoch)
    p.reload = beginReloadWrite(p.reload, second.epoch)

    expect(requestRefresh(p)).toBe('deferred')
    expect(finishWrite(p, first.epoch)).toBe(false)
    expect(finishWrite(p, second.epoch)).toBe(true)
  })

  test('没有写入在飞时刷新立即执行，也不留下待补跑的标记', () => {
    const p = page()
    switchOwner(p, 'user-a')
    expect(requestRefresh(p)).toBe('refresh')
    expect(p.reload.deferred).toBe(false)
  })

  test('没有刷新被延后时结算不空跑一次刷新', () => {
    const p = page()
    switchOwner(p, 'user-a')
    const task = beginTask(p.epoch, 'user-a')
    p.reload = beginReloadWrite(p.reload, task.epoch)

    expect(finishWrite(p, task.epoch)).toBe(false)
  })

  test('换号后 A 的迟到结算不会替 B 销账，也不会在 B 的页面上补跑刷新', () => {
    const p = page()
    switchOwner(p, 'user-a')
    const taskA = beginTask(p.epoch, 'user-a')
    p.reload = beginReloadWrite(p.reload, taskA.epoch)
    expect(requestRefresh(p)).toBe('deferred')

    switchOwner(p, 'user-b')
    // A 的请求迟到结算：带的是 A 那一代的 epoch，整笔账对 B 无效
    expect(finishWrite(p, taskA.epoch)).toBe(false)
    expect(p.reload).toEqual(createDeferredReload(p.epoch))
  })

  test('换号后 B 自己的写入结算照常补跑 B 的那次返回刷新', () => {
    const p = page()
    switchOwner(p, 'user-a')
    const taskA = beginTask(p.epoch, 'user-a')
    p.reload = beginReloadWrite(p.reload, taskA.epoch)

    switchOwner(p, 'user-b')
    const taskB = beginTask(p.epoch, 'user-b')
    p.reload = beginReloadWrite(p.reload, taskB.epoch)
    expect(requestRefresh(p)).toBe('deferred')
    expect(finishWrite(p, taskA.epoch)).toBe(false)
    expect(finishWrite(p, taskB.epoch)).toBe(true)
  })
})

describe('详情页返回刷新与服务端快照的合并（#170 判据 D）', () => {
  test('刷新期间才发起的留言不会被服务端快照抹掉', () => {
    const previous = [pendingNode(7), node('c-1')]
    const incoming = [node('c-1'), node('c-2')]

    const merged = mergeRefreshedComments(previous, incoming, new Set(['c-1']))
    // 本地新增排在最前（本页列表最新在前），服务端快照为底
    expect(merged.map((entry) => entry.id)).toEqual([`${PENDING_COMMENT_PREFIX}7`, 'c-1', 'c-2'])
  })

  test('刚被服务端确认、但快照早于它落地的那条也要留住', () => {
    // 占位已被 `.then` 换成服务端 id，而刷新起飞时的快照里只有当时的 `local-` id
    const previous = [node('c-9'), node('c-1')]
    const merged = mergeRefreshedComments(previous, [node('c-1')], new Set(['local-1', 'c-1']))

    expect(merged.map((entry) => entry.id)).toEqual(['c-9', 'c-1'])
  })

  test('服务端已经带回的同一条不重复', () => {
    const merged = mergeRefreshedComments([node('c-1')], [node('c-1')], new Set(['c-1']))
    expect(merged.map((entry) => entry.id)).toEqual(['c-1'])
  })

  test('嵌套回复：刷新期间才发出的回复接在该条留言的回复之后', () => {
    const previous = [node('c-1', [pendingNode(8), node('r-1')])]
    const incoming = [node('c-1', [node('r-1')])]

    const merged = mergeRefreshedComments(previous, incoming, new Set(['c-1', 'r-1']))
    expect(merged[0]?.replies.map((entry) => entry.id)).toEqual([
      'r-1',
      `${PENDING_COMMENT_PREFIX}8`,
    ])
  })

  test('服务端快照带回来的修正（顺序 / 删除）以快照为准', () => {
    const merged = mergeRefreshedComments(
      [node('c-1'), node('c-2')],
      [node('c-2')],
      new Set(['c-1', 'c-2']),
    )
    expect(merged.map((entry) => entry.id)).toEqual(['c-2'])
  })

  test('没有本地新增时合并结果就是服务端快照（节点引用原样）', () => {
    const incoming = [node('c-1')]
    const merged = mergeRefreshedComments([node('c-1')], incoming, new Set(['c-1']))
    expect(merged).toEqual(incoming)
    expect(merged[0]).toBe(incoming[0])
  })
})

describe('详情页静默刷新的留言读取成败语义（#170 复查 N6）', () => {
  test('留言读取失败：这次刷新不落地，已显示的留言与游标保持不动', () => {
    expect(resolveRefreshedComments<Node>({ status: 'failed', comments: [] })).toBeNull()
  })

  test('失败分支带着 fixture 兜底列表时同样不落地（兜底只给首次加载用）', () => {
    const failed: CommentsRead<Node> = { status: 'failed', comments: [node('c-1')] }
    expect(resolveRefreshedComments(failed)).toBeNull()
  })

  test('失败与换号交错：结果本身不可落地，旧账号的兜底留言没有机会回填到新账号', () => {
    // 刷新起飞时是 A、落地时已是 B。守卫先把这次刷新整条作废；即便守卫先放行，
    // 失败结果也只会得到 `null`（而不是一份「A 的留言」），B 的列表不可能被回填。
    const failed: CommentsRead<Node> = { status: 'failed', comments: [node('c-a')] }
    expect(resolveRefreshedComments(failed)).toBeNull()
  })

  test('成功读到空列表：按服务端确认的空结果更新，不永久保留旧快照', () => {
    const applied = resolveRefreshedComments<Node>({ status: 'ok', comments: [], nextCursor: null })
    expect(applied).toEqual({ comments: [], nextCursor: null })
    // 刷新起飞时见过的旧留言既不在快照里、也不在 baseIds 之外 ⇒ 以快照为准被移除
    expect(
      mergeRefreshedComments([node('c-1')], applied?.comments ?? [], new Set(['c-1'])),
    ).toEqual([])
  })

  test('成功读到空列表：刷新期间新写入的那条仍然留住', () => {
    const applied = resolveRefreshedComments<Node>({ status: 'ok', comments: [], nextCursor: null })
    const merged = mergeRefreshedComments(
      [pendingNode(9), node('c-1')],
      applied?.comments ?? [],
      new Set(['c-1']),
    )
    expect(merged.map((entry) => entry.id)).toEqual([`${PENDING_COMMENT_PREFIX}9`])
  })

  test('成功读取带回留言与游标：一起交给合并与游标提交', () => {
    const incoming = [node('c-2')]
    const applied = resolveRefreshedComments<Node>({
      status: 'ok',
      comments: incoming,
      nextCursor: 'c-2',
    })
    expect(applied).toEqual({ comments: incoming, nextCursor: 'c-2' })
  })
})

/**
 * 底栏动作的最小模型：**两把**在飞锁（各持一个令牌或 `null`）+ 当页的账号、代次与登录态。
 *
 * 换号清场（对应 `index.tsx` 的 `ownerChanged` 分支）在这个模型里就是一次
 * `switchActionOwner`：代次前进 + 两把锁都作废。
 */
function actionPage() {
  return {
    ownerId: null as string | null,
    epoch: 0,
    /** 当页的登录态：`unknown` 才会吃冷启动豁免 */
    authStatus: 'unknown' as AuthStatus,
    /** 「聊一聊」的在飞锁：持有它的是某一次点击的令牌（`null` = 没有在途请求） */
    chatInFlight: null as number | null,
    /** 「立即购买」的在飞锁，同形 */
    buyInFlight: null as number | null,
    tokenSeq: 0,
    buyRequested: false,
  }
}

type ActionPage = ReturnType<typeof actionPage>

/** 渲染期换号清场：代次前进、两把在飞锁一并作废（对应 `index.tsx` 的 `isOwnerSwitch` 分支） */
function switchActionOwner(p: ActionPage, next: string | null): void {
  p.ownerId = next
  p.epoch += 1
  p.chatInFlight = null
  p.buyInFlight = null
}

/**
 * 冷启动解析身份：`unknown`（匿名、身份未解析）→ `authed` 的 A。
 *
 * **与换号不同**：代次前进，但在飞锁**不清**（同一个人，cookie 本来就取自本地存储）。
 */
function resolveIdentity(p: ActionPage, userId: string): void {
  p.authStatus = 'authed'
  p.ownerId = userId
  p.epoch += 1
}

/** 一次点击：铸令牌并占锁（对应 `index.tsx` 里 `beginActionTask` + 置在飞 ref） */
function tap(p: ActionPage, which: 'chat' | 'buy'): ActionTask {
  p.tokenSeq += 1
  const task = beginActionTask(p.epoch, p.ownerId, p.tokenSeq, p.authStatus)
  if (which === 'chat') p.chatInFlight = task.token
  else p.buyInFlight = task.token
  return task
}

/** 令牌此刻是否还有效（`index.tsx` 里 `isTaskLive()` 读的就是这些量） */
function taskLive(p: ActionPage, task: ActionTask, which: 'chat' | 'buy'): boolean {
  const inFlight = which === 'chat' ? p.chatInFlight : p.buyInFlight
  const current = { ownerId: p.ownerId, epoch: p.epoch, token: inFlight }
  return isCurrentActionTask(task, current) || isColdStartIdentityResolution(task, current)
}

/** 直接铸一个动作任务（不走点击模型）：给「不依赖当页状态」的纯判据用例用 */
function beginTask4(
  ownerId: string | null,
  authStatus: AuthStatus,
  epoch: number,
  token: number,
): ActionTask {
  return beginActionTask(epoch, ownerId, token, authStatus)
}

/** 收尾：只有持锁的那次点击能释放锁（对应 `.finally(release)`） */
function release(p: ActionPage, task: ActionTask, which: 'chat' | 'buy'): void {
  const inFlight = which === 'chat' ? p.chatInFlight : p.buyInFlight
  if (!shouldReleaseActionTask(task, inFlight)) return
  if (which === 'chat') p.chatInFlight = null
  else p.buyInFlight = null
}

describe('详情页底栏动作的账号作用域（#236 复查 P2）', () => {
  test('同账号同世代、且仍持有那把锁：这次建会话的回调照常落地', () => {
    const p = actionPage()
    p.ownerId = 'user-a'
    const task = tap(p, 'chat')
    expect(taskLive(p, task, 'chat')).toBe(true)
    expect(shouldReleaseActionTask(task, p.chatInFlight)).toBe(true)
  })

  test('换号后 A 的迟到建会话响应不再落地（不导航、不弹错），且不占着 B 的锁', () => {
    const p = actionPage()
    p.ownerId = 'user-a'
    const task = tap(p, 'chat')

    switchActionOwner(p, 'user-b')
    expect(taskLive(p, task, 'chat')).toBe(false)
    // A 的收尾也认不出这把锁（锁已经是 `null` / 或 B 的新令牌），不会删掉 B 的标记
    expect(shouldReleaseActionTask(task, p.chatInFlight)).toBe(false)
  })

  test('A → B → A：账号名又相同也必须判旧（代次与令牌都不是原来那一个）', () => {
    const p = actionPage()
    p.ownerId = 'user-a'
    const stale = tap(p, 'chat')
    release(p, stale, 'chat')

    switchActionOwner(p, 'user-b')
    switchActionOwner(p, 'user-a')
    expect(taskLive(p, stale, 'chat')).toBe(false)
  })

  test('卸载让在途的建会话任务作废', () => {
    const p = actionPage()
    p.ownerId = 'user-a'
    const task = tap(p, 'chat')

    // 卸载只推进代次（在飞 ref 随组件一起丢弃，不需要逐个释放）
    p.epoch += 1
    expect(taskLive(p, task, 'chat')).toBe(false)
  })

  test('锁只由持锁的那一次点击释放：B 已重新发起时 A 的收尾不删 B 的锁', () => {
    const p = actionPage()
    p.ownerId = 'user-a'
    const aTask = tap(p, 'chat')

    // 换号清场把锁还给 B，B 立刻点了同一次「聊一聊」
    switchActionOwner(p, 'user-b')
    const bTask = tap(p, 'chat')

    release(p, aTask, 'chat')
    // A 的迟到收尾没有删掉 B 的锁：B 仍在飞，连点第二次会被挡住
    expect(p.chatInFlight).toBe(bTask.token)
    expect(taskLive(p, bTask, 'chat')).toBe(true)
  })

  test('换号把在飞锁作废：B 的点击不被 A 的在途请求堵住', () => {
    const p = actionPage()
    p.ownerId = 'user-a'
    tap(p, 'chat')
    expect(p.chatInFlight).not.toBeNull()

    switchActionOwner(p, 'user-b')
    // B 能立刻发起自己的请求（若沿用裸布尔锁，这里仍是被 A 占着的 true）
    const bTask = tap(p, 'chat')
    expect(p.chatInFlight).toBe(bTask.token)
  })

  test('冷启动解析身份（unknown → 已登录）不算换号：匿名期点的「聊一聊」照常导航', () => {
    const p = actionPage()
    // 公开页：登录态还没解析出来（store 是 `unknown`）时底栏就点得动
    const task = tap(p, 'chat')

    // `GET /me` 回来，身份解析成 A —— 代次前进一次，但在飞锁不清（同一个人）
    resolveIdentity(p, 'user-a')
    expect(taskLive(p, task, 'chat')).toBe(true)
    // 收尾也能正常释放自己那把锁
    release(p, task, 'chat')
    expect(p.chatInFlight).toBeNull()
  })

  test('冷启动豁免不能放大到真换号：A → B、退出后登录、A → B → A 一律判旧', () => {
    const current = (p: ActionPage, task: ActionTask) => ({
      ownerId: p.ownerId,
      epoch: p.epoch,
      token: p.chatInFlight ?? task.token,
    })

    // A → B：代次只前进一次，但账号从「有」变成「另一个」，不是身份解析
    const p = actionPage()
    p.ownerId = 'user-a'
    p.authStatus = 'authed'
    const task = tap(p, 'chat')
    p.ownerId = 'user-b'
    p.epoch += 1
    expect(isColdStartIdentityResolution(task, current(p, task))).toBe(false)

    // 退出后重新登录成 B：两次代次前进（退出一次、登录一次）
    const p2 = actionPage()
    p2.ownerId = 'user-a'
    p2.authStatus = 'authed'
    const task2 = tap(p2, 'chat')
    switchActionOwner(p2, null)
    resolveIdentity(p2, 'user-b')
    expect(isColdStartIdentityResolution(task2, current(p2, task2))).toBe(false)

    // A → B → A：也是两次，账号名绕回来也不算
    const p3 = actionPage()
    p3.ownerId = 'user-a'
    p3.authStatus = 'authed'
    const task3 = tap(p3, 'chat')
    switchActionOwner(p3, 'user-b')
    switchActionOwner(p3, 'user-a')
    expect(isColdStartIdentityResolution(task3, current(p3, task3))).toBe(false)
  })

  test('冷启动豁免只对「发起时确实是 unknown」成立：已登录 / 已确认匿名的旧任务不能靠它复活', () => {
    const at = (epoch: number, token: number) => ({ ownerId: 'user-a', epoch, token })

    // 已登录（A）时发起，之后代次只前进一次 —— 身份早就解析完了，不是冷启动
    expect(isColdStartIdentityResolution(beginTask4('user-a', 'authed', 0, 1), at(1, 1))).toBe(
      false,
    )
    // **已确认匿名**（用户真的没登录）时发起，随后登录成 A：不是身份解析，是换了身份
    expect(isColdStartIdentityResolution(beginTask4(null, 'anonymous', 0, 1), at(1, 1))).toBe(false)
    // 对照：`unknown` 时发起的同一个任务，同样条件下放行
    expect(isColdStartIdentityResolution(beginTask4(null, 'unknown', 0, 1), at(1, 1))).toBe(true)
  })

  test('冷启动豁免要求「仍持有那把锁」：匿名请求在飞时又点了一次，旧响应不再导航', () => {
    const p = actionPage()
    const stale = tap(p, 'chat')

    // 身份解析还没落地，用户又点了一次「聊一聊」——令牌前进、锁被新任务接走
    const fresh = tap(p, 'chat')
    p.ownerId = 'user-a'
    p.epoch += 1

    const current = { ownerId: p.ownerId, epoch: p.epoch, token: p.chatInFlight }
    expect(isColdStartIdentityResolution(stale, current)).toBe(false)
    expect(taskLive(p, stale, 'chat')).toBe(false)
    // 新任务照常有效（否则用户这一下就白点了）
    expect(isColdStartIdentityResolution(fresh, current)).toBe(true)
    expect(taskLive(p, fresh, 'chat')).toBe(true)
  })

  test('购买弹窗的迟到回写：换号 / 退出后不把「待店家确认」写给下一个账号', () => {
    const p = actionPage()
    p.ownerId = 'user-a'
    const task = tap(p, 'buy')

    // 弹窗还开着的时候换号清场了（清场只能清「已写下」的状态，挡不住随后的回写）
    switchActionOwner(p, 'user-b')
    expect(taskLive(p, task, 'buy')).toBe(false)
    // 守卫真的挡住了这次回写（模拟 `.then` 里 confirm 分支的落地语句）
    if (taskLive(p, task, 'buy')) p.buyRequested = true
    expect(p.buyRequested).toBe(false)
  })

  test('购买弹窗的确认在同一账号上照常落地（守卫不是「一律拦住」）', () => {
    const p = actionPage()
    p.ownerId = 'user-a'
    const task = tap(p, 'buy')

    if (taskLive(p, task, 'buy')) p.buyRequested = true
    expect(p.buyRequested).toBe(true)
  })

  test('两把锁互不相干：一个在飞不挡住另一个钮', () => {
    const p = actionPage()
    p.ownerId = 'user-a'
    const chatTask = tap(p, 'chat')

    // 「聊一聊」在飞时点「立即购买」照样能开弹窗（共用一把锁的话这里会被按死）
    const buyTask = tap(p, 'buy')
    expect(p.buyInFlight).toBe(buyTask.token)
    expect(p.chatInFlight).toBe(chatTask.token)
    release(p, chatTask, 'chat')
    expect(p.chatInFlight).toBeNull()
    // 「聊一聊」收尾没有连坐购买那把锁
    expect(p.buyInFlight).toBe(buyTask.token)
  })
})
