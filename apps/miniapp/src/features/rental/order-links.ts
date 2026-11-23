export function rentalOrderPageUrl(orderId: string) {
  return `/pkg-rental/pages/rental-order/index?id=${encodeURIComponent(orderId)}`
}
