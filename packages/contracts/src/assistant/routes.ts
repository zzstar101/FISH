/** AI 助手 routes. API paths are root-level. `:id` 为会话 id（Hono 路径参数）。 */
export const ASSISTANT_ROUTES = {
  sessions: '/assistant/sessions',
  sessionMessages: '/assistant/sessions/:id/messages',
  sessionMessagesStream: '/assistant/sessions/:id/messages/stream',
  session: '/assistant/sessions/:id',
  listingComments: '/assistant/listings/:id/comments',
} as const
