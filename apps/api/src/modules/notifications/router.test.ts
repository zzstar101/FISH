import { describe, expect, test } from 'bun:test'
import {
  GROWTH_NOTIFICATION_HEADER,
  RENTAL_NOTIFICATION_HEADER,
} from '@fish/contracts/notifications/routes'
import { CLIENT_CAPABILITIES, CLIENT_HEADERS } from '@fish/contracts/system/client'
import { createNotificationsRouter } from './router'
import type { NotificationService } from './service'
import type { NotificationCapabilities } from './store'

function makeRouter(onCall: (caps?: NotificationCapabilities) => void) {
  const service: NotificationService = {
    listNotifications: async (_userId, _query, capabilities) => {
      onCall(capabilities)
      return { items: [] }
    },
    getUnreadCount: async (_userId, capabilities) => {
      onCall(capabilities)
      return { unreadCount: 0 }
    },
    markRead: async (_userId, _id, capabilities) => {
      onCall(capabilities)
      throw new Error('unused')
    },
  }

  return createNotificationsRouter({
    service,
    getUserId: () => '11111111-1111-4111-8111-111111111111',
  })
}

describe('notifications router capability negotiation', () => {
  test('accepts both legacy headers and unified X-Fish-Capabilities header', async () => {
    const seen: Array<NotificationCapabilities | undefined> = []
    const app = makeRouter((caps) => seen.push(caps))

    const legacy = await app.request('/unread-count', {
      headers: { [RENTAL_NOTIFICATION_HEADER]: '1' },
    })
    expect(legacy.status).toBe(200)
    expect(legacy.headers.get('vary')).toContain(RENTAL_NOTIFICATION_HEADER)
    expect(legacy.headers.get('vary')).toContain(GROWTH_NOTIFICATION_HEADER)
    expect(legacy.headers.get('vary')).toContain(CLIENT_HEADERS.capabilities)

    const unified = await app.request('/unread-count', {
      headers: {
        [CLIENT_HEADERS.capabilities]: `${CLIENT_CAPABILITIES.rentalNotifications}, ${CLIENT_CAPABILITIES.growthNotifications}`,
      },
    })
    expect(unified.status).toBe(200)

    const none = await app.request('/unread-count')
    expect(none.status).toBe(200)

    expect(seen).toEqual([
      { rental: true, growth: false },
      { rental: true, growth: true },
      { rental: false, growth: false },
    ])
  })
})
