/**
 * transaction-meetup 页的时序判据（#147 P2 / #170 D）。
 *
 * 为什么抽出来：这几条判据本身就是修复点 —— 自动 confirm 的终态分类、同步提交锁的
 * 取得与释放、子页返回的延后刷新 —— 但本页没有渲染测试基建，判据留在 `index.tsx`
 * 里就没有任何用例能在它们被改坏时变红（同 `pages/match/view.ts` 的取舍）。
 *
 * 边界：这里只覆盖**判据**（给定状态算出该不该取锁 / 该怎么分类失败 / 该不该重同步），
 * 不覆盖组件接线（ref 赋值时机、`useDidShow` 注册顺序、渲染期 setState）。后者仍须在
 * 微信开发者工具里按双账号时序实测，不能用本文件的用例代替端上验收。
 */

/** 同步提交锁的持有者：持锁那条操作链所属的账号代次；`null` = 空闲。 */
export type SubmitLock = number | null

export function orderTime(iso: string | null) {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/**
 * 同 tick 双击 / 换账号后重入能否取锁（#147 P2）。
 *
 * 为什么不能只靠 `submitting` state：同一个 tick 里连点两下，第二下读到的仍是上一帧
 * 的 `false`，两次都会发请求。用代次比较则第二次点击当场就看到锁已被**本代次**持有。
 * 换账号后代次前进，新账号照常可取锁，不受旧链还没收尾的阻碍。
 */
export function canAcquire(holder: SubmitLock, epoch: number): boolean {
  return holder !== epoch
}

/**
 * 释放锁：**只有持锁者本人**能释放（#147 P2）。
 *
 * 场景：A 的操作链在飞时换到 B，B 随即开始自己的提交并持锁；A 的 `finally` 迟到，
 * 若无条件置空就会把 B 的锁放掉，B 页面同 tick 又能再发一次。代次不匹配时原样返回，
 * 谁持锁谁释放。
 */
export function releaseLock(holder: SubmitLock, epoch: number): SubmitLock {
  return holder === epoch ? null : holder
}

/**
 * 核销之后「确认面交」那一步的判据搬到了 `@/features/transaction/meetup-code`：
 * 相机页的交易码浮层（#674）在「码已核销、确认失败」时必须和本页走同一口径，
 * 两份判据一分叉，同一笔交易在两个页面就会给出相反的出路。这里保留同名导出，
 * 本页与既有用例的引用路径不变。
 */
export {
  type ConfirmFailure,
  type ConfirmOutcome,
  classifyConfirmFailure,
  nextConfirmPending,
} from '@/features/transaction/meetup-code'

/**
 * 从子页（扫码页）返回时的重同步结论（#170 D / #147 返回刷新）。
 *
 * - `skip`：首次 show，或登录态 / 身份未就绪。首次那次让渡给登录态 effect ——
 *   冷启动时 `authStatus` 可能还是 `unknown`，交给它时点才准，不跳过就会一进页双发。
 * - `defer`：本代次有写入在飞。立刻重读会把页面拉回写入前的快照，改为挂起，
 *   等这条链收尾后补一次：既不丢刷新，也不打断在途任务（不把有效任务卡死）。
 * - `sync`：立刻重读。
 */
export type ShowSync = 'skip' | 'defer' | 'sync'

export function showSync(input: {
  firstShow: boolean
  authed: boolean
  userId: string | null
  submitInFlight: boolean
}): ShowSync {
  if (input.firstShow) return 'skip'
  if (!input.authed || input.userId === null) return 'skip'
  return input.submitInFlight ? 'defer' : 'sync'
}

/** 一次 confirm 请求的落定结果：成功看交易终态，失败看分类。 */

/**
 * 终态 409 之后重读交易，确认入口该留还是该撤（#147 P2）。
 *
 * 409 `TRANSACTION_NOT_IN_PENDING` 已经确证交易**离开了** `PENDING_MEETUP`，所以只有读到
 * 仍是 `PENDING_MEETUP` 时才保留入口（与那个 409 自相矛盾，但以「凭证已消耗」为准：留着
 * 至少还能重试确认）；读到任一种终态一律撤下 —— `CANCELLED` 不得继续显示「还差最后一步
 * 确认」，`COMPLETED` 也不能停在待确认。
 *
 * `dto === null`（重读失败）同样撤下：保留入口会让已取消的单子继续显示「还差最后一步
 * 确认」，正是那条验收要挡住的。但本地快照此刻还停在 `PENDING_MEETUP`，照它渲染出来的
 * 6 位码输入态同样是错的（凭证已经 CONSUMED，再输、再扫都只会被拒）—— 两种渲染都不可信。
 * 所以调用点在 `dto === null` 时必须把这份旧快照一起丢掉，落到「加载失败 + 重试」，由
 * `bootstrap` 重读后落到正确的终态卡。
 */
export function pendingAfterTerminalRefetch(dto: { status: string } | null): boolean {
  return dto !== null && dto.status === 'PENDING_MEETUP'
}

/**
 * 在途操作重读到终态之后，要不要播完成动效（Owner 拍板的产品口径）。
 *
 * 口径是「**在途操作**里重读到 `COMPLETED` 就播」：包括核销成功后自动 confirm 撞上
 * 「对方已经确认」的 409 冲突路径 —— 那一瞬这笔面交在用户眼前结束，给一次动效是合理的。
 *
 * 静态进页读到终态**不播**（`bootstrap` 冷启动、返回刷新落到 `COMPLETED`）：那属于
 * 「进来时就已经完成了」，重播只会让每次返回都闪一次（见 `FxPhase` 的注释）。
 */
export function playsCompletionFx(status: string | null): boolean {
  return status === 'COMPLETED'
}

/**
 * 单调任务序号是否已被更新的任务超越（#147 返回刷新 / #170 D / 审查 R6）。
 *
 * 两条序号共用这一个比较，因为判据是同一回事：发出时捕获的序号回来时对不上，就说明
 * 期间已经有更新的任务接管，这份结果落地只会把对方刚写下的状态盖回去 —— 丢比盖安全。
 *
 * 但两个**计数器**必须互相独立，不能用其中一个替代另一个：
 * - `writeSeq`（本页写入，取锁时自增）挡住的是「写入完成并放掉锁之后，写入前发出的读取
 *   快照才落地」。此刻「有没有人持锁」已经是空的，只有写入序号能证明这份快照旧了；
 * - `showReadSeq`（返回读取，每次 `syncOnShow` 自增）挡住的是「同一账号内两次返回刷新的
 *   响应反序完成」：第一次读取发出时交易还待面交 → 对方取消 → 再次返回触发第二次读取、
 *   先落到 CANCELLED → 第一次的旧快照最后才到。前后账号代次相同、本页一次写入都没有，
 *   前两个守卫全都判不出先发的那次已经过期。
 */
export function sequenceSuperseded(seen: number, current: number): boolean {
  return seen !== current
}

/** 写链收尾时，被挂起的返回刷新该怎么处置。 */
export type PendingFlush = {
  /** 现在是否补做一次返回刷新 */
  sync: boolean
  /** 挂起标记的下一帧值 */
  pending: boolean
}

/**
 * 被挂起的返回刷新如何收尾（#147 返回刷新 / #170 D）。
 *
 * 代次不是当前时**只留标记**：此时能观察到的标记只可能是**新代次**自己写下的
 * （代次自增那次渲染已经把旧标记清掉了），旧链没资格替新账号做这次刷新，更不能顺手
 * 把标记清掉 —— 清了，新账号那次刷新就永远丢了（旧链收尾晚于新账号入页是常态）。
 * 同代次才补做并清标记。
 */
export function nextPendingSync(
  pending: boolean,
  epoch: number,
  currentEpoch: number,
): PendingFlush {
  if (!pending) return { sync: false, pending: false }
  if (epoch !== currentEpoch) return { sync: false, pending: true }
  return { sync: true, pending: false }
}
