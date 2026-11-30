/**
 * 争议附件上传链（#497）：presign → 客户端直传对象存储 → confirm。
 *
 * 与发布页（`features/upload/api.ts` 的 `uploadListingImage`）同一三步语义，**但路径不同**：
 * 争议附件的 presign/confirm 挂在 `/disputes/:id/attachments*` 上，配额与写入方（只发起人）
 * 都由服务端按争议判，不能复用发布链。
 *
 * ## 三步之间为什么要反复校验
 *
 * `apiRequest` 的 Cookie 是调用那一刻现取的。页面卸载后（换号会重定向登录页并卸载页面）再发
 * confirm，可能带着**别的账号**的会话打到不对的争议上；PUT 还会在对象存储里留下没人引用的对象。
 * 所以每次 await 前后都校验「页面还在 + 仍是发起时的登录用户」。传 `undefined` 表示不关心归属
 * （页面在压栈期间不会卸载）。
 *
 * ## confirm 失败与重试（审查发现：丢 key 会白耗配额）
 *
 * 预算在 presign + PUT 那一刻就花掉了；此后无论是 **PUT 的响应丢了**（字节已落桶、超时/断网）
 * 还是 **confirm 撞上网络抖动**，都别把 `objectKey` 丢掉重走整条链（用户重试时又要选图、
 * 又要占一次 presign 配额，桶里还多一个没人引用的对象）。这里在模块级记一份
 * `disputeId → objectKey`（当前进程内保留；对象 key 不随签名 URL 过期）：
 * - 进入上传先尝试用记住的 key confirm（服务端 confirm 幂等，成功会清掉缓存），但**只认同一张图**
 *   （见 `fingerprintOf`：换图后旧 key 直接作废，重新 presign + PUT）；
 * - presign 成功后立刻记住 key（早于 PUT，才盖得住「响应丢失」这一种）；confirm 成功后清除；
 * - **明确不可用**的错误（422 附件失效 / 额度满、409 已非 PENDING、404 争议不在）清掉缓存，
 *   因为重试同一个 key 只会同样失败；网络/5xx 保留，用户再点一次就能续上。PUT 非 2xx
 *   也可能来自网关，不能据此判定对象不存在；重试时由 confirm 核实，422 后再重新上传。
 * - 换号/卸载导致中途放弃：不发 confirm（不产生台账行），缓存也清掉 —— 那条对象没有台账行，
 *   属于服务端清理能力缺口（无公开删除端点），PR 里如实写明并并入 #500 跟进。
 */
import type { DisputeAttachment } from '@fish/contracts/disputes/schema'
import Taro from '@tarojs/taro'
import { assertUploadActive, UploadAbortedError } from '@/features/upload/active'
import { type PickedPhoto, readFileBuffer, UPLOAD_TIMEOUT_MS } from '@/features/upload/api'
import { isApiError } from '@/lib/request'
import { confirmDisputeAttachment, presignDisputeAttachment } from './api'

type PendingConfirm = {
  objectKey: string
  /** 这次上传的是哪一张图（`chooseMedia` 的临时路径 + 大小 + 类型）；换一张图就不许复用旧 key */
  fingerprint: string
}

/**
 * 同一套直传状态机适配不同争议域（交易 / 租赁）的接口。
 *
 * 两个域的附件路径与 presign 请求体不同（租赁契约的 presign 只收 contentType），但
 * 「续 confirm 缓存 → presign → PUT → confirm」的坑完全一样，所以只在这里抽象平台层，
 * 业务接口由调用方注入。
 */
export type AttachmentUploadAdapter<TAttachment> = {
  /** 模块级续传缓存命名空间：两个域的 disputeId 各自一套，避免同 id 串缓存 */
  namespace: string
  presign: (
    disputeId: string,
    photo: PickedPhoto,
  ) => Promise<{ uploadUrl: string; objectKey: string; headers: Record<string, string> }>
  confirm: (disputeId: string, objectKey: string) => Promise<{ attachment: TAttachment }>
}

/**
 * 选图指纹：只用来区分「同一张图的重试」与「用户换了另一张图」。
 *
 * `tempFilePath` 在同一个 `chooseMedia` 选择里稳定；换图/重选会拿到新路径，大小与类型再兜一层。
 * 只存 `objectKey` 不够 —— 旧实现会把「换图后的第一次 confirm」误当成续传，把上一张图挂到
 * 这条争议上（B1）。
 */
function fingerprintOf(photo: PickedPhoto): string {
  return `${photo.path}|${photo.sizeBytes}|${photo.mime}`
}

/** 模块级：页面在「PUT 成功、confirm 失败」之间重新挂载时也能续上（缓存键与上传域 + disputeId 绑定）。 */
const pendingConfirms = new Map<string, PendingConfirm>()

function cacheKeyOf(namespace: string, disputeId: string): string {
  return `${namespace}:${disputeId}`
}

function readPendingConfirm(storageKey: string, photo: PickedPhoto): string | null {
  const pending = pendingConfirms.get(storageKey)
  if (pending === undefined) return null
  // 指纹不一致 = 用户换了另一张图：旧 key 属于上一张图，不能拿来 confirm，清掉走整条链
  if (pending.fingerprint !== fingerprintOf(photo)) {
    pendingConfirms.delete(storageKey)
    return null
  }
  return pending.objectKey
}

/** confirm 明确「再用同一个 key 也没用」的错误 → 清缓存；网络/5xx 保留以便续传。 */
function isHopelessConfirmError(error: unknown): boolean {
  if (!isApiError(error)) return false
  return error.status >= 400 && error.status < 500
}

export type DisputeUploadContext = {
  /** 页面仍挂载且没有换号/刷新（详情页的 `alive && epoch` 判据） */
  isActive?: () => boolean
  /** 当前登录用户 id：上传开始时记下，confirm 前要求仍是同一个人 */
  currentUserId?: () => string | null
}

function assertSameUser(startedBy: string | null, context: DisputeUploadContext): void {
  if (context.currentUserId === undefined) return
  if (context.currentUserId() === startedBy) return
  throw new UploadAbortedError()
}

/**
 * 通用争议附件上传状态机：先续上次没登记的 key（若有）→ presign → 记 key → 读文件 → PUT → confirm。
 */
export async function uploadAttachmentWith<TAttachment>(
  adapter: AttachmentUploadAdapter<TAttachment>,
  disputeId: string,
  photo: PickedPhoto,
  context: DisputeUploadContext,
): Promise<TAttachment> {
  const { isActive } = context
  const startedBy = context.currentUserId?.() ?? null
  const assertSame = () => assertSameUser(startedBy, context)
  const storageKey = cacheKeyOf(adapter.namespace, disputeId)

  assertUploadActive(isActive)
  assertSame()

  // 1) 上次 PUT 成功但 confirm 没回来的：先用同一个 key 续 confirm（服务端幂等）
  const remembered = readPendingConfirm(storageKey, photo)
  if (remembered !== null) {
    try {
      const confirmed = await adapter.confirm(disputeId, remembered)
      pendingConfirms.delete(storageKey)
      return confirmed.attachment
    } catch (error) {
      if (!isHopelessConfirmError(error)) throw error
      pendingConfirms.delete(storageKey)
    }
    assertUploadActive(isActive)
    assertSame()
  }

  assertUploadActive(isActive)
  assertSame()
  const presign = await adapter.presign(disputeId, photo)

  assertUploadActive(isActive)
  assertSame()
  const buffer = await readFileBuffer(photo.path)

  assertUploadActive(isActive)
  assertSame()
  // presign 已经发出去了，这个 key 是本次唯一的机会：PUT 的字节可能已经落桶、响应却丢在
  // 超时/断网里，端上拿不到状态码，只有记住 key 才能免掉「再 presign 一次、再白占一个对象」。
  // 下一次上传先拿它幂等 confirm：对象确实在 → 直接登记；其实没上去 → 服务端 422
  // （`DISPUTE_ATTACHMENT_INVALID`），清掉后重走整条链。
  pendingConfirms.set(storageKey, {
    objectKey: presign.objectKey,
    fingerprint: fingerprintOf(photo),
  })

  const uploaded = await Taro.request({
    url: presign.uploadUrl,
    method: 'PUT',
    data: buffer,
    header: { ...presign.headers, 'content-type': photo.mime },
    timeout: UPLOAD_TIMEOUT_MS,
  })
  if (uploaded.statusCode < 200 || uploaded.statusCode >= 300) {
    // 网关的非 2xx 也不能证明对象未落桶；保留 key，让下次 confirm 核实。
    throw new Error('图片上传失败，请重试')
  }

  // PUT 之后、confirm 之前再核一次归属：换号瞬间的极窄窗口里，confirm 会写到
  // 「上一个账号的争议」上（或直接 404），而桶里那条对象没人心疼 —— 不发 confirm，
  // 也就不产生台账行；缓存清掉，避免下次拿旧 key 去撞别人的争议。
  const stillMine =
    (isActive === undefined || isActive()) && startedBy === (context.currentUserId?.() ?? null)
  if (!stillMine) {
    pendingConfirms.delete(storageKey)
    throw new UploadAbortedError()
  }
  assertUploadActive(isActive)

  try {
    const confirmed = await adapter.confirm(disputeId, presign.objectKey)
    pendingConfirms.delete(storageKey)
    return confirmed.attachment
  } catch (error) {
    // 422（key 不在 / 额度满）/ 4xx（争议已非 PENDING 等）：同一个 key 再试也一样，清掉重来；
    // 网络错则保留，用户再点一次就续上（见文件头）。
    if (isHopelessConfirmError(error)) pendingConfirms.delete(storageKey)
    throw error
  }
}

/**
 * 上传一张争议附件，返回服务端台账行（交易域；路径为 `/disputes/:id/attachments*`）。
 */
export async function uploadDisputeAttachment(
  disputeId: string,
  photo: PickedPhoto,
  context: DisputeUploadContext = {},
): Promise<DisputeAttachment> {
  return uploadAttachmentWith<DisputeAttachment>(
    {
      namespace: 'trade-dispute',
      presign: (id, picked) =>
        presignDisputeAttachment(id, {
          contentType: picked.mime,
          sizeBytes: picked.sizeBytes,
        }),
      confirm: (id, objectKey) => confirmDisputeAttachment(id, objectKey),
    },
    disputeId,
    photo,
    context,
  )
}
