export const TONES = {
  brand: '#2563EB', // --brand
  fg: '#0F172A', // --fg
  muted: '#64748B', // --muted
  white: '#FFFFFF', // 深色/品牌色底上的反白
  danger: '#EF4444', // --danger：仅退出登录、警示
} as const

export type Tone = keyof typeof TONES

type Variant = 'svg-line' | 'svg-duotone-mono'
type Glyph = {
  name: string
  tones: readonly Tone[]
  variant: Variant
  active?: boolean
  filled?: boolean
}

const line = (name: string, ...tones: Tone[]): Glyph => ({ name, tones, variant: 'svg-line' })
const duo = (name: string, ...tones: Tone[]): Glyph => ({
  name,
  tones,
  variant: 'svg-duotone-mono',
})
const tab = (name: string): Glyph => ({ ...line(name, 'muted', 'brand'), active: true })

export const MANIFEST: Record<string, Glyph> = {
  'tab-home': tab('home'),
  'tab-wish': tab('sparkles'),
  'tab-message': tab('message-circle'),
  'tab-me': tab('user-round'),
  back: line('chevron-left', 'fg', 'white'),
  copy: line('copy', 'muted'),
  close: line('x', 'fg', 'white'),
  search: line('search', 'muted'),
  plus: line('plus', 'brand', 'white'),
  'chevron-right': line('chevron-right', 'muted', 'fg'),
  'chevron-down': line('chevron-down', 'muted'),
  'chevron-up': line('chevron-up', 'muted', 'brand'),
  'arrow-right': line('arrow-right', 'white'),
  check: line('check', 'brand', 'white'),
  'check-circle': duo('circle-check', 'brand'),
  'check-double': line('check-check', 'brand', 'muted'),
  trash: line('trash', 'fg', 'white'),
  refresh: line('rotate-cw', 'brand'),
  scan: line('scan-line', 'brand'),
  qr: line('qr-code', 'fg'),
  share: line('share', 'fg'),
  edit: line('pencil', 'brand'),
  'user-add': line('user-round-plus', 'brand'),
  lock: line('lock-keyhole', 'fg'),
  mail: line('mail', 'fg'),
  key: line('key-round', 'white'),
  shield: duo('shield', 'brand', 'muted', 'fg'),
  'shield-check': line('shield-check', 'brand'),
  verified: duo('badge-verified', 'brand'),
  bell: duo('bell', 'fg'),
  camera: line('camera', 'muted', 'white'),
  image: line('image', 'muted', 'white'),
  tag: line('tag', 'muted'),
  star: duo('star', 'brand'),
  heart: line('heart', 'muted', 'white'),
  'heart-fill': { ...line('heart', 'brand'), filled: true },
  chat: line('message-circle', 'fg', 'white'),
  feedback: line('message-square-plus', 'fg', 'muted'),
  clock: line('clock', 'fg', 'muted'),
  order: duo('receipt', 'fg', 'muted'),
  box: duo('package', 'muted'),
  doc: line('file-text', 'fg', 'muted'),
  file: line('file', 'fg'),
  grid: line('grid', 'fg'),
  crown: duo('crown', 'brand'),
  sparkle: duo('sparkle', 'brand'),
  info: line('info', 'fg', 'muted'),
  warn: duo('triangle-alert', 'fg', 'danger'),
  power: line('power', 'danger'),
  settings: line('settings', 'muted'),
  headset: line('headset', 'muted'),
  mic: line('mic', 'fg'),
  keyboard: line('keyboard', 'fg'),
  cart: line('shopping-cart', 'fg'),
  'cat-books': duo('book-open', 'brand'),
  'cat-digital': duo('headphones', 'brand'),
  'cat-daily': duo('mug', 'brand'),
  'cat-apparel': duo('shirt', 'brand'),
  'cat-sports': duo('dumbbell', 'brand'),
  'cat-transport': line('bicycle', 'brand'),
  'cat-beauty': duo('lipstick', 'brand'),
  'cat-other': duo('gift', 'brand'),
  home: line('home', 'muted'),
  wish: line('sparkles', 'muted'),
  user: line('user-round', 'fg'),
}
