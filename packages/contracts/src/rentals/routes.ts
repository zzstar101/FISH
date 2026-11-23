/**
 * 租赁域路由常量（#706）。与 `LISTING_ROUTES` 同一取舍：API 路径集中在这里，
 * 端上写相对路径 `/api` + 常量，禁止在别处硬编码。
 *
 * 为什么单开 `/rentals` 而不是给 `/listings` 加 `?type=RENTAL`：
 * 两者的列表语义不同（出租有日租价、押金、可用租期），查询参数也不同（`days` vs `free`），
 * 塞进同一个端点会让每个筛选条件都要先判类型。独立路径也让「关闭租赁入口」这档开关
 * （#713 的灰度）只影响这一个前缀。
 */
export const RENTAL_ROUTES = {
  /** 租赁广场（公开）。 */
  base: '/rentals',
  detail: (id: string) => `/rentals/${id}`,
  /** 下架：ACTIVE → OFFLINE；对已 OFFLINE 幂等。 */
  offline: (id: string) => `/rentals/${id}/offline`,
  /** 重新上架：OFFLINE → ACTIVE；对已 ACTIVE 幂等。 */
  online: (id: string) => `/rentals/${id}/online`,
  /** 「我发布的出租」（本人作用域，含待审 / 已下架）。 */
  mine: '/rentals/mine',
} as const

export const RENTAL_ORDER_ROUTES = {
  availability: (listingId: string) => `/rentals/${listingId}/availability`,
  ownerAvailability: (listingId: string) => `/rentals/${listingId}/availability/manage`,
  request: (listingId: string) => `/rentals/${listingId}/orders`,
  base: '/rental-orders',
  detail: (id: string) => `/rental-orders/${id}`,
  accept: (id: string) => `/rental-orders/${id}/accept`,
  reject: (id: string) => `/rental-orders/${id}/reject`,
  withdraw: (id: string) => `/rental-orders/${id}/withdraw`,
  cancel: (id: string) => `/rental-orders/${id}/cancel`,
  reconfirm: (id: string) => `/rental-orders/${id}/reconfirm`,
} as const

export const RENTAL_HANDOVER_ROUTES = {
  detail: (id: string) => `/rental-orders/${id}/handover`,
  pickup: (id: string) => `/rental-orders/${id}/handover/pickup`,
  startReturn: (id: string) => `/rental-orders/${id}/handover/return/start`,
  confirmReturn: (id: string) => `/rental-orders/${id}/handover/return/confirm`,
  uploadEvidence: (id: string, phase: 'pickup' | 'return') =>
    `/rental-orders/${id}/handover/${phase}/evidence`,
  evidence: (id: string, evidenceId: string) =>
    `/rental-orders/${id}/handover/evidence/${evidenceId}`,
} as const

/**
 * 租赁争议路由（#710 RNT-06）。
 *
 * 单开 `/rental-disputes` 而不是挂在 `/rental-orders/:id/disputes` 下：争议是**独立资源**
 * （有自身状态机、附件与证据、管理端队列），`GET /rental-disputes/mine` 与详情页都按争议 id
 * 寻址；只有「发起」需要订单 id，作为请求体字段给出。
 */
export const RENTAL_DISPUTE_ROUTES = {
  base: '/rental-disputes',
  /** 「我的租赁争议」（发起的 + 被诉的）。必须注册在 `/:disputeId` 之前。 */
  mine: '/rental-disputes/mine',
  detail: (id: string) => `/rental-disputes/${id}`,
  withdraw: (id: string) => `/rental-disputes/${id}/withdraw`,
  attachmentPresign: (id: string) => `/rental-disputes/${id}/attachments/presign`,
  attachments: (id: string) => `/rental-disputes/${id}/attachments`,
  evidenceMessages: (id: string) => `/rental-disputes/${id}/evidence-messages`,
} as const
