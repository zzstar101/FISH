export function galleryHeight(width: number, height: number): number {
  if (width <= 0 || height <= 0 || !Number.isFinite(width + height)) return 90
  return Math.max(60, Math.min(112, (height / width) * 100))
}

export function galleryIndex(index: number, count: number): number {
  return Math.max(0, Math.min(index, count - 1))
}
