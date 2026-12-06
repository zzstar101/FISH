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
  shouldReleaseOfflineTask,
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

/** 取 `index.tsx` 里 `from` 到其后第一个 `to` 之间的源码 */
async function source(): Promise<string> {
  return await Bun.file(
    new URL('../src/pkg-browse/pages/listing-detail/index.tsx', import.meta.url),
  ).text()
}

async function pageSlice(from: string, to: string): Promise<string> {
  const code = await source()
  const start = code.indexOf(from)
  expect(start).toBeGreaterThanOrEqual(0)
  const end = code.indexOf(to, start)
  expect(end).toBeGreaterThan(start)
  return code.slice(start, end)
}

/** 在已切好的一段源码里再切一段：`from` 之后到其后第一个 `to` 之前 */
function inner(from: string, to: string) {
  return (block: string): string => {
    const start = block.indexOf(from)
    expect(start, `缺少片段：${from}`).toBeGreaterThanOrEqual(0)
    const end = block.indexOf(to, start + from.length)
    expect(end, `缺少片段：${to}`).toBeGreaterThan(start)
    return block.slice(start + from.length, end)
  }
}

/** 断言 `first` 在 `block` 里出现在 `second` **之前**（两者都必须真的存在） */
function expectBefore(block: string, first: string, second: string): void {
  const head = block.indexOf(first)
  const tail = block.indexOf(second)
  expect(head, `缺少片段：${first}`).toBeGreaterThanOrEqual(0)
  expect(tail, `缺少片段：${second}`).toBeGreaterThanOrEqual(0)
  expect(head).toBeLessThan(tail)
}

describe('详情页接线（#170 判据 C/D）', () => {
  test('换号清场块清账号私有 state、丢掉未确认占位、推进代次与读取世代，且不动公开快照', async () => {
    const block = await pageSlice('if (ownerChanged(prevUserId, userId)) {', 'useEffect(')
    expect(block).toContain('setPrevUserId(userId)')
    expect(block).toContain('setCommentInput(cleared.commentInput)')
    expect(block).toContain('setReplyInput(cleared.replyInput)')
    expect(block).toContain('setReplyTo(cleared.replyTo)')
    expect(block).toContain('setFaved(cleared.faved)')
    expect(block).toContain('epochRef.current += 1')
    // 在途写入的账整本换新，读取世代与两把动作锁只在**真正的换号**时推进 / 作废
    // （冷启动解析身份不算：那会把首屏 load 判过期，也会让匿名期那次点击永远失效）
    expect(block).toContain('reloadRef.current = createDeferredReload(epochRef.current)')
    expect(block).toContain('if (isOwnerSwitch(prevUserId)) {')
    expect(block).toContain('loadSeqRef.current += 1')
    expect(block).toContain('chatInFlightRef.current = null')
    expect(block).toContain('buyInFlightRef.current = null')
    expect(block).toContain('setComments((prev) => dropPendingComments(prev))')
    // 公开快照不清：清了只会白闪一次骨架屏
    expect(block).not.toContain('setData(')
    expect(block).not.toContain('setLoadState(')
    expect(block).not.toContain('setComments([])')
  })

  test('账号私有态的初值按当前账号播种（冷启动已登录时不白跑一次清场）', async () => {
    const code = await source()
    expect(code).toContain('useState<string | null>(userId)')
    // 每帧把当前账号写进 ref：写成 `prevUserId` 的话守卫比的永远是上一帧的账号
    expect(code).toContain('ownerRef.current = userId')
    // 刷新合并以「发起刷新那一刻」的留言树为基准
    expect(code).toContain('commentsRef.current = comments')
  })

  test('本页仍是公开页：不挂守卫（匿名可读的口径不变）', async () => {
    const code = await source()
    // 注释里会提到 `useAuthGuard`，所以看的是**真的没接**：既不引守卫模块，也不调它
    expect(code).not.toContain("from '@/features/auth/guard'")
    expect(code).not.toMatch(/useAuthGuard\(/)
  })

  test('卸载时作废在途任务并让读取世代前进', async () => {
    const block = await pageSlice('mountedRef.current = false', 'const metrics = useMemo')
    expect(block).toContain('epochRef.current += 1')
    expect(block).toContain('loadSeqRef.current += 1')
  })

  test('发留言：任务与在途账都在乐观插入 / 发请求之前记好', async () => {
    const block = await pageSlice('const sendComment = () => {', '/** 回复某条顶层留言')
    expectBefore(block, 'const task = beginTask(', 'const pending = localComment(')
    expectBefore(
      block,
      'beginReloadWrite(reloadRef.current, task.epoch)',
      'postComment(id, content)',
    )
    // 旧实现的裸计数 / 裸布尔不再出现：账必须带 epoch
    expect(block).not.toMatch(/pendingWritesRef|deferredRefreshRef/)
    // 结算按发起那次写入的 epoch 走：旧世代的结算不能替新账号销账
    expect(block).toContain('finishWrite(task.epoch)')
    expectBefore(block, '.finally(() => {', 'finishWrite(task.epoch)')
  })

  test('发留言：成功落地前确认任务仍有效（守卫在 setter 之前）', async () => {
    const block = await pageSlice('const sendComment = () => {', '/** 回复某条顶层留言')
    const thenBlock = inner('.then((created) => {', '.catch((error) => {')(block)
    expectBefore(
      thenBlock,
      'if (!isTaskCurrent(task, epochRef.current, ownerRef.current)) return',
      'setComments(',
    )
  })

  test('发留言：失败的回滚与 toast 都在守卫之后，且会话过期仍要提示', async () => {
    const block = await pageSlice('const sendComment = () => {', '/** 回复某条顶层留言')
    const catchBlock = inner('.catch((error) => {', '.finally(() => {')(block)
    const guard = 'if (!isTaskCurrent(task, epochRef.current, ownerRef.current))'
    expectBefore(catchBlock, guard, 'setComments((prev) => prev.filter')
    expectBefore(catchBlock, guard, "notifyCommentFailure('留言', error)")
    // 守卫内部：会话过期（401）造成的迟到失败例外放行，其余静默
    expect(catchBlock).toContain('shouldSurfaceStaleAuthFailure(isUnauthenticatedError(error)')
  })

  test('发回复：同一条守卫口径', async () => {
    const block = await pageSlice('const sendReply = (commentId: string) => {', 'const toggleReply')
    expectBefore(block, 'const task = beginTask(', 'const pending = localComment(')
    expectBefore(block, 'beginReloadWrite(reloadRef.current, task.epoch)', 'postReply(commentId')
    expect(block).toContain('finishWrite(task.epoch)')
    const thenBlock = inner('.then((created) => {', '.catch((error) => {')(block)
    expectBefore(
      thenBlock,
      'if (!isTaskCurrent(task, epochRef.current, ownerRef.current)) return',
      'setComments(',
    )
    const catchBlock = inner('.catch((error) => {', '.finally(() => {')(block)
    const guard = 'if (!isTaskCurrent(task, epochRef.current, ownerRef.current))'
    expectBefore(catchBlock, guard, 'setComments((prev) =>')
    expectBefore(catchBlock, guard, "notifyCommentFailure('回复', error)")
    expect(catchBlock).toContain('shouldSurfaceStaleAuthFailure(isUnauthenticatedError(error)')
  })

  test('首屏加载：详情与留言落地前都确认是最新的一次请求', async () => {
    const block = await pageSlice('const load = () => {', '* 从子页返回时的**静默**同步')
    const guard = 'if (!isLatestLoad(seq, loadSeqRef.current)) return'
    expect(block.split(guard).length - 1).toBe(2)
    expectBefore(block, guard, 'setData(view)')
    expectBefore(
      block,
      'setData(view)',
      'result.extrasPromise.then((extras) => applyDetailExtras(seq, extras))',
    )
    expectBefore(block, guard, 'setComments(loaded.comments)')
  })

  test('返回刷新是静默的：不清残留、不回骨架屏，失败保留内容，只有 notFound 才切空态', async () => {
    const block = await pageSlice('const refresh = () => {', 'const requestRefresh')
    // 静默 = 开头不重置：`setData(null)` 只允许出现在 notFound 分支里（商品真没了才清）
    expect(block).not.toContain("setLoadState('loading')")
    expect(block).toContain("if (result.status === 'notFound')")
    expect(block.indexOf('setData(null)')).toBeGreaterThan(
      block.indexOf("if (result.status === 'notFound')"),
    )
    expect(block).toContain('setComments([])')
    expect(block).toContain('setCommentsCursor(null)')
    // 商品真没了，购买弹层也要一起收（#676 审查）：留着会让摘要写出「¥0.00」，
    // 而确认钮因 `listing === undefined` 静默 return —— 用户点了没反应
    expect(inner("if (result.status === 'notFound') {", '}')(block)).toContain('setBuyOpen(false)')
    const guard = 'if (!isLatestLoad(seq, loadSeqRef.current)) return'
    expect(block.split(guard).length - 1).toBe(2)
    expectBefore(block, guard, 'setData(result.view)')
    // 留言那一次落地也要先判序号：只看整块的话，详情那次守卫会把它遮住
    const mergeBlock = inner('setData(result.view)', 'setCommentsCursor(applied.nextCursor)')(block)
    expectBefore(mergeBlock, guard, 'setComments((prev) => mergeRefreshedComments')
    // 留言读失败时不落地（#170 复查 N6）：先取决策，`null` 直接返回，绝不动留言与游标
    expectBefore(
      mergeBlock,
      'const applied = resolveRefreshedComments(loaded)',
      'if (!applied) return',
    )
    expectBefore(mergeBlock, 'if (!applied) return', 'setComments((prev) => mergeRefreshedComments')
    expectBefore(block, 'if (!applied) return', 'setCommentsCursor(applied.nextCursor)')
  })

  test('返回刷新按起飞时的 id 快照合并，不整体覆盖留言树', async () => {
    const block = await pageSlice('const refresh = () => {', 'const requestRefresh')
    expectBefore(block, 'const baseIds = new Set(', 'loadListingDetail(id)')
    expectBefore(block, 'const baseIds = new Set(', 'mergeRefreshedComments(')
    expect(block).toContain('mergeRefreshedComments(prev, applied.comments, baseIds)')
    // 旧写法（直接拿读取结果整体合并）必须已经不存在：它正是 N6 的成因
    expect(block).not.toContain('mergeRefreshedComments(prev, loaded.comments, baseIds)')
  })

  test('返回刷新要等写入结算：在飞时先记账，结算时按发起那次写入的 epoch 销账', async () => {
    const requestBlock = await pageSlice('const requestRefresh = () => {', 'const finishWrite')
    expectBefore(requestBlock, 'if (hasInflightWrites(reloadRef.current))', 'refresh()')
    expect(requestBlock).toContain('reloadRef.current = requestDeferredReload(reloadRef.current)')

    const finishBlock = await pageSlice(
      'const finishWrite = (epoch: number) => {',
      'useLoad(() => {',
    )
    expectBefore(finishBlock, 'settleReloadWrite(reloadRef.current, epoch)', 'isReloadDue(')
    // 极性也要钉住：写成 `if (isReloadDue(...)) return` 就是「该补跑时不补、不该补时补」
    expect(finishBlock).toContain('if (!isReloadDue(reloadRef.current)) return')
    expectBefore(finishBlock, 'consumeDeferredReload(reloadRef.current)', 'refresh()')
    expect(finishBlock).toContain('refresh()')
  })

  test('useDidShow 接线：首屏跳过，其余交给刷新判定', async () => {
    const block = await pageSlice('useDidShow(() => {', 'const [leftSimilar')
    expect(block).toContain('const firstShow = firstShowRef.current')
    expect(block).toContain('firstShowRef.current = false')
    expect(block).toContain('if (!shouldRefreshOnShow(firstShow)) return')
    expect(block).toContain('requestRefresh()')
  })

  test('「加载更多」：追加前确认读取世代没被重试 / 刷新顶掉', async () => {
    const block = await pageSlice(
      'const loadMoreComments = async () => {',
      'const listing = data?.listing',
    )
    expect(block).toContain('const seq = loadSeqRef.current')
    expectBefore(block, 'if (!isLatestLoad(seq, loadSeqRef.current)) return', 'setComments((prev)')
  })

  test('留言读取带成败（N6）：失败分支带兜底列表但没有游标，成功分支才带游标', async () => {
    const block = await pageSlice('async function loadComments', 'function logCommentFailure')
    expect(block).toContain(
      "return { status: 'ok', comments: page.items.map(dtoToNode), nextCursor: page.nextCursor }",
    )
    expect(block).toContain(
      "return { status: 'failed', comments: mockFallback.map(mockCommentToNode) }",
    )
    // 失败分支不再回一个「看起来像成功」的 `nextCursor: null`
    expect(block).not.toContain('nextCursor: null')
  })

  test('首屏加载：分页游标只在留言读取成功时收下', async () => {
    const block = await pageSlice('const load = () => {', '* 从子页返回时的**静默**同步')
    expectBefore(
      block,
      'setComments(loaded.comments)',
      "setCommentsCursor(loaded.status === 'ok' ? loaded.nextCursor : null)",
    )
  })
})

describe('详情页底栏动作的接线（#236 复查 P2）', () => {
  test('聊一聊：令牌在发请求之前铸好并占锁，且不再是裸布尔锁', async () => {
    const block = await pageSlice('const chatWithSeller = () => {', '/**\n   * 「立即购买」')
    expectBefore(block, 'const task = beginActionTask(', 'createConversation(id)')
    expectBefore(block, 'chatInFlightRef.current = task.token', 'createConversation(id)')
    // 裸布尔锁会「换号后 B 被 A 的在途请求堵住 + A 的收尾删掉 B 的锁」
    expect(block).not.toMatch(/chatInFlightRef\.current = (true|false)/)
    expect(block).toContain('if (chatInFlightRef.current !== null) return')
  })

  test('聊一聊：成功导航与失败提示都在守卫之后，finally 只释放自己的锁', async () => {
    const block = await pageSlice('const chatWithSeller = () => {', '/**\n   * 「立即购买」')
    const thenBlock = inner(
      '.then(async (conversation) => {',
      '.catch((error: unknown) => {',
    )(block)
    expectBefore(
      thenBlock,
      'if (!isTaskLive(task, chatInFlightRef.current)) return',
      'Taro.navigateTo(',
    )

    const catchBlock = inner('.catch((error: unknown) => {', '.finally(release)')(block)
    const guard = 'if (!isTaskLive(task, chatInFlightRef.current)) {'
    expectBefore(catchBlock, guard, "Taro.showToast({ title: '请先登录后再聊一聊'")
    // 守卫内部：会话过期（401）造成的迟到失败仍要提示；真正换号才彻底静默
    expect(catchBlock).toContain('shouldSurfaceStaleAuthFailure(isUnauthenticatedError(error)')
    // 收尾只释放自己的锁：`release` 内部按令牌比对，A 的迟到 finally 删不掉 B 的标记
    const releaseBlock = inner(
      'const release = (): void => {',
      'void createConversation(id)',
    )(block)
    expectBefore(
      releaseBlock,
      'if (!shouldReleaseActionTask(task, chatInFlightRef.current)) return',
      'chatInFlightRef.current = null',
    )
    expect(block).toContain('.finally(release)')
  })

  test('换号清场把两把在飞锁一并作废（B 不被 A 的在途动作堵住）', async () => {
    const block = await pageSlice('if (ownerChanged(prevUserId, userId)) {', 'useEffect(')
    expect(block).toContain('chatInFlightRef.current = null')
    expect(block).toContain('buyInFlightRef.current = null')
  })

  test('立即购买：两步写的每个 await 边界都先确认任务仍属于当前账号', async () => {
    const block = await pageSlice('const openBuy = () => {', '/**\n   * 发一条顶层留言')
    // 令牌在发起前捕获：建会话（第一步写）之前必须已经铸好任务
    expectBefore(block, 'const task = beginActionTask(', 'await createConversation(id)')
    expectBefore(
      block,
      'if (!isTaskLive(task, buyInFlightRef.current)) return',
      'setBuyRequested(true)',
    )
  })

  test('立即购买：在飞时不重复发起、弹层不许关，迟到失败不写状态', async () => {
    const block = await pageSlice('const openBuy = () => {', '/**\n   * 发一条顶层留言')
    // 没有这把锁，连点会叠出第二次两步写
    expect(block).toContain(
      'if (buyBusy || buyInFlightRef.current !== null || listing === undefined) return',
    )
    expectBefore(block, 'buyInFlightRef.current = task.token', 'await createConversation(id)')
    // 迟到失败不写任何状态；例外是会话过期（401）仍要提示本人（同 confirmOffline 口径）
    const catchBlock = inner('} catch (error) {', '} finally {')(block)
    expect(catchBlock).toContain('if (!isTaskLive(task, buyInFlightRef.current)) {')
    expect(catchBlock).toContain('shouldSurfaceStaleAuthFailure(isUnauthenticatedError(error)')
    expect(catchBlock).not.toContain('setBuyRequested(true)')
  })

  test('立即购买：提交中弹层关不掉（蒙层与「再想想」都走 dismissBuy 的早退）', async () => {
    // 需求「提交中弹层不许关」—— 只有 `dismissBuy` 在 `buyBusy` 时早退才成立；
    // 蒙层与「再想想」两个入口都调它，所以钉住这一处即可
    const dismiss = await pageSlice('const dismissBuy = () => {', 'const confirmBuy')
    expect(dismiss).toContain('if (buyBusy) return')
    expectBefore(dismiss, 'if (buyBusy) return', 'setBuyOpen(false)')
    // 两个关闭入口都必须走它，不能自己 setBuyOpen(false)
    const dialog = await pageSlice('{buyOpen ? (', '<BackTop show={showTop}')
    expect(dialog).toContain('onClick={dismissBuy}')
    expect(dialog).not.toContain('onClick={() => setBuyOpen(false)}')
  })

  test('立即购买：金额是只读展示，弹层里没有可编辑输入口（#676）', async () => {
    /*
      改价权归卖家：弹层只展示挂价（`proposalAmountText`），买家侧不许再出现输入框。
      用源码文本断言是因为它守的是「结构上不存在输入口」—— 纯函数测试覆盖不到 JSX；
      回归时若有人把 `<Input` 加回金额那一格，金额就又能被改了。
    */
    const dialog = await pageSlice('{buyOpen ? (', '<BackTop show={showTop}')
    expect(dialog).not.toContain('<Input')
    expect(dialog).toContain('detail__buy-value')
    expect(dialog).toContain('由卖家设定，不可修改')
  })

  test('立即购买：商品已不在售时走静默 refresh（不能用 load 把详情清空）', async () => {
    const block = await pageSlice('const openBuy = () => {', '/**\n   * 发一条顶层留言')
    const catchBlock = inner('} catch (error) {', '} finally {')(block)
    // 注释里为了解释「为什么不能用 load」正提到了它，断言前先剥掉注释只看代码
    const code = catchBlock.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
    /*
      `describeProposeFailure` 对 `LISTING_NOT_ACTIVE` 给 `refresh: true`。
      这一步必须走**静默**的 `refresh()`：`load()` 会先 `setData(null)` 回骨架屏，而弹层
      摘要读的是实时 listing —— 重取期间会写出「挂价 ¥0」、确认钮也会因 listing 为
      undefined 变成点了没反应（PC 的 `onListingStale → refetch()` 保留旧数据）。
    */
    expect(code).toContain('refresh()')
    expect(code).not.toContain('load()')
  })

  test('立即购买：两步失败各用各的映射器（第一步不借用第二步的文案）', async () => {
    const block = await pageSlice('const openBuy = () => {', '/**\n   * 发一条顶层留言')
    const catchBlock = inner('} catch (error) {', '} finally {')(block)
    // 第二步之前先换档，第一步失败才不会被说成「发起交易确认失败」
    expectBefore(block, "let step: 'conversation' | 'propose' = 'conversation'", "step = 'propose'")
    expect(catchBlock).toContain('describeCreateConversationFailure(error)')
    const stepOne = catchBlock.slice(
      catchBlock.indexOf("if (step === 'conversation') {"),
      catchBlock.indexOf('const failure = describeProposeFailure(error)'),
    )
    expect(stepOne).toContain('describeCreateConversationFailure(error)')
    expect(stepOne).not.toContain('describeProposeFailure')
  })

  test('冷启动解析身份不清购买弹层（清了会把在飞的那次写的结果吞掉）', async () => {
    /*
      冷启动（null → id）走 `ownerChanged` 但**不走** `isOwnerSwitch`：那时弹层可能已经
      打开、两步写正在飞（入口刻意放行 `unknown`，冷启动豁免会让它继续作数）。弹层状态若
      在 `isOwnerSwitch` 之外复位，身份一解析就关层 + `buyBusy` 清零，而那次写还在飞 ——
      它失败时错误会被写进一个已经关掉的弹层，用户什么都看不到。
    */
    const block = await pageSlice('if (ownerChanged(prevUserId, userId)) {', 'useEffect(')
    // 购买弹层的复位必须落在 `cleared` 之后那个 `isOwnerSwitch` 块里（锁那块在它之前）
    const start = block.indexOf(
      'if (isOwnerSwitch(prevUserId)) {',
      block.indexOf('const cleared = clearedPrivateScope()'),
    )
    expect(start).toBeGreaterThanOrEqual(0)
    const end = block.indexOf('setOfflineConfirmOpen(cleared.offlineConfirmOpen)')
    expect(end).toBeGreaterThan(start)
    const switchOnly = block.slice(start, end)
    for (const setter of [
      'setBuyOpen(cleared.buyOpen)',
      'setBuySubmitError(cleared.buySubmitError)',
      'setBuyBusy(cleared.buyBusy)',
    ]) {
      expect(switchOnly).toContain(setter)
    }
    // 「待店家确认」终态仍按原来的（更宽的）口径清场：冷启动解析身份时它也确实该重置
    expect(block).toContain('setBuyRequested(cleared.buyRequested)')
    expect(switchOnly).not.toContain('setBuyRequested(cleared.buyRequested)')
  })

  test('冷启动解析身份的豁免接在两个动作的守卫上（不是只写在注释里）', async () => {
    const block = await pageSlice('const isTaskLive = (task: ActionTask', 'const chatWithSeller')
    expect(block).toContain('isCurrentActionTask(task, {')
    // 豁免必须走完整的 current（含令牌 + 账号 + 代次），不是只传两个标量
    expect(block).toContain('isColdStartIdentityResolution(task, {')
    expect(block).toContain('token: inFlight,')
    // 铸任务时必须把发起那一刻的登录态带上，否则「已确认匿名」也会被当成冷启动
    expect(await source()).toContain('authStatus,')
    // 两个动作都必须走这条守卫（漏一个就会「点了没反应」）：
    // 「聊一聊」成功 / 失败两条链各一次；「立即购买」确认链共四次 ——
    // 两步写的每个 await 边界各一次（建会话后 / 提案后）、迟到失败守卫一次、
    // finally 的清尾判活一次（先判再放锁，否则「正在发起…」会卡死）
    const code = await source()
    expect(code.match(/isTaskLive\(task, chatInFlightRef\.current\)/g)?.length).toBe(2)
    expect(code.match(/isTaskLive\(task, buyInFlightRef\.current\)/g)?.length).toBe(4)
  })
})

/**
 * 「管理」ActionSheet 的迟到回调（#236 复查 P2）。
 *
 * 弹层结果是跨帧回调：A 作为卖家弹出菜单，在结果返回**之前**换号 / 卸载之后，旧结果
 * 仍会去写编辑交接、`navigateTo` 出物页或给已经清场的页面重开卖家下架卡 —— 这三步都在服务器
 * 任何校验之前，商品归属校验拦不住。所以判据是「铸任务（owner + epoch + token）→ 回调
 * 返回后校验 → 过期整条丢弃」，锁的释放只认令牌。
 */

/** 一次弹层点击：铸令牌并占锁（对应 `index.tsx` 里 `beginActionTask` + 置 `menuInFlightRef`） */
function openSheet(p: ActionPage): ActionTask {
  p.tokenSeq += 1
  const task = beginActionTask(p.epoch, p.ownerId, p.tokenSeq, p.authStatus)
  p.inFlight = task.token
  return task
}

/** 令牌此刻是否还有效（`index.tsx` 里 `isTaskLive()` 读的就是这些量，含冷启动豁免） */
function sheetTaskOk(p: ActionPage, task: ActionTask): boolean {
  const current = { ownerId: p.ownerId, epoch: p.epoch, token: p.inFlight }
  return isCurrentActionTask(task, current) || isColdStartIdentityResolution(task, current)
}

/** 收尾：只有持锁的那次点击能释放锁（对应 `.finally(release)`） */
function releaseSheet(p: ActionPage, task: ActionTask): void {
  if (!shouldReleaseActionTask(task, p.inFlight)) return
  p.inFlight = null
}

/** 回调返回后的落地：编辑交接 + 导航，或重开下架卡（都是账号作用域的副作用） */
function applySheetResult(
  p: ActionPage,
  task: ActionTask,
  tapIndex: number,
): { handoff: string | null; navigated: boolean; confirmOpen: boolean } {
  if (!sheetTaskOk(p, task)) return { handoff: null, navigated: false, confirmOpen: false }
  if (tapIndex === 0) return { handoff: 'listing-1', navigated: true, confirmOpen: false }
  return { handoff: null, navigated: false, confirmOpen: true }
}

describe('详情页「管理」ActionSheet 的迟到回调（#236 复查 P2）', () => {
  test('同账号同世代、且仍持有那把锁：A 的两项操作照常落地', () => {
    const p = actionPage()
    p.ownerId = 'user-a'
    const task = openSheet(p)
    expect(applySheetResult(p, task, 0)).toEqual({
      handoff: 'listing-1',
      navigated: true,
      confirmOpen: false,
    })
    expect(applySheetResult(p, task, 1)).toEqual({
      handoff: null,
      navigated: false,
      confirmOpen: true,
    })
  })

  test('挂起期间换号：A 的「编辑」「下架」结果都不落地（无交接、无导航、不重开下架卡）', () => {
    const p = actionPage()
    p.ownerId = 'user-a'
    const task = openSheet(p)

    // 渲染期清场：代次前进、弹层锁一并作废
    p.ownerId = 'user-b'
    p.epoch += 1
    p.inFlight = null

    expect(applySheetResult(p, task, 0)).toEqual({
      handoff: null,
      navigated: false,
      confirmOpen: false,
    })
    expect(applySheetResult(p, task, 1)).toEqual({
      handoff: null,
      navigated: false,
      confirmOpen: false,
    })
    // A 的迟到收尾也认不出这把锁（锁已是 `null` / 或 B 的新令牌），删不掉 B 的标记
    expect(shouldReleaseActionTask(task, p.inFlight)).toBe(false)
  })

  test('挂起期间卸载：同样整条丢弃', () => {
    const p = actionPage()
    p.ownerId = 'user-a'
    const task = openSheet(p)

    p.epoch += 1
    p.inFlight = null

    expect(applySheetResult(p, task, 0).navigated).toBe(false)
    expect(applySheetResult(p, task, 1).confirmOpen).toBe(false)
  })

  test('A → B → A：账号名又相同也必须判旧（代次与令牌都不是原来那一个）', () => {
    const p = actionPage()
    p.ownerId = 'user-a'
    const stale = openSheet(p)

    p.ownerId = 'user-b'
    p.epoch += 1
    p.ownerId = 'user-a'
    p.epoch += 1

    expect(sheetTaskOk(p, stale)).toBe(false)
    expect(applySheetResult(p, stale, 0).navigated).toBe(false)
  })

  test('换号把弹层锁还给 B：A 的迟到收尾删不掉 B 的锁，B 能重新弹层', () => {
    const p = actionPage()
    p.ownerId = 'user-a'
    const aTask = openSheet(p)

    p.ownerId = 'user-b'
    p.epoch += 1
    p.inFlight = null
    const bTask = openSheet(p)

    releaseSheet(p, aTask)
    expect(p.inFlight).toBe(bTask.token)
    expect(sheetTaskOk(p, bTask)).toBe(true)
  })

  test('下架请求的迟到收尾同样只释放自己的令牌（布尔锁会删掉下一轮的在飞标记）', () => {
    // 下架走的是 `WriteTask`（只有 owner + epoch，没有令牌），锁另配一个发号器：
    // 令牌对不上就不能动锁，否则同一件商品会被重复下架
    const inFlight: { token: number | null } = { token: null }
    let seq = 0
    const lock = (): number => {
      seq += 1
      inFlight.token = seq
      return seq
    }
    const release = (taskToken: number): void => {
      if (!shouldReleaseOfflineTask(taskToken, inFlight.token)) return
      inFlight.token = null
    }

    const first = lock()

    // A → B → A 之间 B（或 A 自己下一轮）重新发起下架
    inFlight.token = null
    const second = lock()
    release(first)
    expect(inFlight.token).toBe(second)

    // 第二轮自己收尾时锁才真的还回去
    release(second)
    expect(inFlight.token).toBeNull()
  })
})

describe('详情页卖家底栏的接线（#236 复查 P2）', () => {
  test('管理：令牌在弹层之前铸好并占锁，不再是「弹完再补」', async () => {
    const block = await pageSlice('const manageListing = () => {', '/**\n   * 「看谁想要」')
    expectBefore(block, 'const task = beginActionTask(', 'Taro.showActionSheet(')
    expectBefore(block, 'menuInFlightRef.current = task.token', 'Taro.showActionSheet(')
    expect(block).toContain('if (menuInFlightRef.current !== null) return')
  })

  test('管理：编辑交接与下架卡都在守卫之后，finally 只释放自己的锁', async () => {
    const block = await pageSlice('const manageListing = () => {', '/**\n   * 「看谁想要」')
    // 判据不能只看「回调里有一行 if」：守卫必须是共用的 `isTaskLive`（内部落到 `./view`
    // 的 `isCurrentActionTask` 三元比对：账号 + 世代 + 锁令牌），掏空成 `() => true`
    // 会连 `isCurrentActionTask` 一起删掉，「聊一聊 / 立即购买」那组断言就挂
    const thenBlock = inner('.then((res) => {', '.catch(() => {})')(block)
    const guard = 'if (!isTaskLive(task, menuInFlightRef.current)) return'
    expectBefore(thenBlock, guard, 'requestSellEdit(id)')
    // #629：出物页是二级页，跳转从 `switchTab` 换成 `navigateTo`（压栈、返回回本页）
    expectBefore(thenBlock, guard, "navigateTo({ url: '/pages/sell/index' })")
    expectBefore(thenBlock, guard, 'setOfflineConfirmOpen(true)')

    const releaseBlock = inner('const release = (): void => {', 'void Taro.showActionSheet(')(block)
    expectBefore(
      releaseBlock,
      'if (!shouldReleaseActionTask(task, menuInFlightRef.current)) return',
      'menuInFlightRef.current = null',
    )
    expect(block).toContain('.finally(release)')
  })

  test('换号清场把 ActionSheet 与下架请求的在飞锁一并作废', async () => {
    const block = await pageSlice('if (ownerChanged(prevUserId, userId)) {', 'useEffect(')
    expect(block).toContain('menuInFlightRef.current = null')
    expect(block).toContain('offlineInFlightRef.current = null')
  })

  test('下架：确认卡请求也先铸任务、再落地状态（清场挡不住迟到的回写）', async () => {
    const block = await pageSlice('const confirmOffline = () => {', '/**\n   * 发一条顶层留言')
    expectBefore(block, 'const task = beginActionTask(', 'await offlineListing(id)')
    expectBefore(
      block,
      'if (!isTaskLive(task, offlineInFlightRef.current)) return',
      "title: '已下架'",
    )
    expectBefore(
      block,
      'if (!isTaskLive(task, offlineInFlightRef.current)) {',
      "setOfflineSubmit('failed')",
    )
  })

  test('下架的在飞锁是令牌而不是布尔，且收尾只释放自己的令牌', async () => {
    const block = await pageSlice('const confirmOffline = () => {', '/**\n   * 发一条顶层留言')
    expect(block).not.toContain('offlineInFlightRef = useRef(false)')
    expectBefore(block, 'offlineInFlightRef.current = task.token', 'await offlineListing(id)')

    const releaseBlock = inner(
      'const release = (): void => {',
      'reloadRef.current = beginReloadWrite',
    )(block)
    expectBefore(
      releaseBlock,
      'if (!shouldReleaseOfflineTask(task.token, offlineInFlightRef.current)) return',
      'offlineInFlightRef.current = null',
    )
    expect(block).toContain('release()')
  })
})
