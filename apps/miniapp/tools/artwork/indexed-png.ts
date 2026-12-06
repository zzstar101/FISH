import { deflateSync } from 'node:zlib'

type Color = { rgba: number[]; count: number; index: number }

function colorBox(colors: Color[]) {
  const min = [255, 255, 255, 255]
  const max = [0, 0, 0, 0]
  let count = 0
  for (const color of colors) {
    count += color.count
    for (let axis = 0; axis < 4; axis++) {
      min[axis] = Math.min(min[axis], color.rgba[axis])
      max[axis] = Math.max(max[axis], color.rgba[axis])
    }
  }
  let axis = 0
  for (let i = 1; i < 4; i++) {
    if (max[i] - min[i] > max[axis] - min[axis]) axis = i
  }
  return { colors, count, axis, score: (max[axis] - min[axis]) * Math.sqrt(count) }
}

function chunk(name: string, body: Uint8Array): Buffer {
  const result = Buffer.alloc(body.length + 12)
  result.writeUInt32BE(body.length)
  result.write(name, 4, 'ascii')
  result.set(body, 8)
  result.writeUInt32BE(Bun.hash.crc32(result.subarray(4, -4)), body.length + 8)
  return result
}

/** Encode PNG-8 from resvg's premultiplied RGBA pixels with a weighted median-cut palette. */
export function indexedPng(pixels: Uint8Array, width: number, height: number): Buffer {
  const rgba = new Uint32Array(pixels.buffer, pixels.byteOffset, pixels.length / 4)
  // Keep fully transparent pixels in their own palette entry and exclude them from quantization.
  const colors = new Map<number, Color>()
  for (let i = 0; i < rgba.length; i++) {
    if (pixels[i * 4 + 3] === 0) continue
    const key = rgba[i]
    const color = colors.get(key)
    if (color) color.count++
    else colors.set(key, { rgba: [...pixels.subarray(i * 4, i * 4 + 4)], count: 1, index: 0 })
  }

  const boxes = [colorBox([...colors.values()])]
  while (boxes.length < 255) {
    boxes.sort((a, b) => b.score - a.score)
    const box = boxes[0]
    if (box.score === 0) break
    box.colors.sort((a, b) => a.rgba[box.axis] - b.rgba[box.axis])
    let i = 0
    let count = 0
    do {
      count += box.colors[i++].count
    } while (count < box.count / 2 && i < box.colors.length - 1)
    boxes.splice(0, 1, colorBox(box.colors.slice(0, i)), colorBox(box.colors.slice(i)))
  }

  const palette = Buffer.alloc(3 * (boxes.length + 1))
  const alpha = Buffer.alloc(boxes.length + 1)
  for (let i = 0; i < boxes.length; i++) {
    const box = boxes[i]
    const sums = [0, 0, 0, 0]
    for (const color of box.colors) {
      color.index = i + 1
      for (let axis = 0; axis < 4; axis++) sums[axis] += color.rgba[axis] * color.count
    }
    if (sums[3] === 0) continue
    alpha[i + 1] = Math.round(sums[3] / box.count)
    // PNG stores straight alpha, so undo premultiplication after averaging.
    for (let axis = 0; axis < 3; axis++) {
      palette[3 * (i + 1) + axis] = Math.round((255 * sums[axis]) / sums[3])
    }
  }

  const scanlines = Buffer.alloc((width + 1) * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      scanlines[y * (width + 1) + x + 1] = colors.get(rgba[y * width + x])?.index ?? 0
    }
  }

  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 3 // Indexed color
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('PLTE', palette),
    chunk('tRNS', alpha),
    chunk('IDAT', deflateSync(scanlines, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
