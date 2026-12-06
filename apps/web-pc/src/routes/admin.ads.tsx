import { createFileRoute } from '@tanstack/react-router'
import { AdminAdsPage } from '../features/ads/admin-ads-page'

export const Route = createFileRoute('/admin/ads')({ component: AdminAdsPage })
