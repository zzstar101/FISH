/**
 * 租赁入口开关（#712 RNT-08，与小程序 `features/rental/flag.ts` 同一口径）。
 *
 * 默认**开**；构建时给 `VITE_RENTAL_ENTRY=0` 关掉后，PC 左侧导航与首页入口不再露出
 * 「租赁广场」。关掉入口 ≠ 下线页面：直达链接、历史订单与在途会话仍可访问 ——
 * #713 的灰度回滚要求「关闭新增入口和新预约后，已接单订单仍可查看、归还和申诉」。
 *
 * 用构建常量而不是服务端配置：端上开关只控制**入口是否露出**，不承担权限语义；
 * 服务端的资格、品类、租期校验一条不少。真正的服务端 kill switch 归 #713。
 */
export const RENTAL_ENTRY_ENABLED: boolean =
  (import.meta.env.VITE_RENTAL_ENTRY ?? '1') !== '0'
