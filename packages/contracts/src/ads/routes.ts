export const ADS_ROUTES = {
  slots: '/ads/slots',
  dismiss: (id: string) => `/ads/${id}/dismiss`,
  admin: '/admin/ads',
  adminImagePreview: '/admin/ads/image-preview',
  adminDetail: (id: string) => `/admin/ads/${id}`,
  adminStatus: (id: string) => `/admin/ads/${id}/status`,
} as const
