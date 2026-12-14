const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type InvitationCursor = {
  createdAt: Date
  id: string
}

export function encodeInvitationCursor(cursor: InvitationCursor): string {
  const payload = JSON.stringify({
    t: cursor.createdAt.toISOString(),
    id: cursor.id,
  })
  return Buffer.from(payload, 'utf8').toString('base64url')
}

export function decodeInvitationCursor(raw: string): InvitationCursor | null {
  try {
    const json = Buffer.from(raw, 'base64url').toString('utf8')
    const parsed = JSON.parse(json) as { t?: unknown; id?: unknown }
    if (typeof parsed.t !== 'string' || typeof parsed.id !== 'string') return null
    if (!UUID_RE.test(parsed.id)) return null
    const createdAt = new Date(parsed.t)
    if (Number.isNaN(createdAt.getTime())) return null
    return { createdAt, id: parsed.id }
  } catch {
    return null
  }
}
