// Pack .ico reading raw PNG scanlines (no decode/re-encode round trip).
// 256 stored as PNG; smaller sizes as 32-bit BMP per Windows convention.
import fs from 'fs'
import path from 'path'
import zlib from 'zlib'

const [dir, out] = process.argv.slice(2)
const sizes = [256, 128, 64, 48, 32, 16]

function readPng(file) {
  const png = fs.readFileSync(file)
  const chunks = []
  let pos = 8, width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0
  while (pos < png.length) {
    const len = png.readUInt32BE(pos), type = png.toString('ascii', pos + 4, pos + 8)
    const data = png.subarray(pos + 8, pos + 8 + len)
    if (type === 'IHDR') { width = data.readUInt32BE(0); height = data.readUInt32BE(4); bitDepth = data[8]; colorType = data[9]; interlace = data[12] }
    else if (type === 'IDAT') chunks.push(data)
    else if (type === 'IEND') break
    pos += 12 + len
  }
  if (bitDepth !== 8 || colorType !== 6 || interlace !== 0) throw new Error('unsupported PNG')
  const raw = zlib.inflateSync(Buffer.concat(chunks))
  return { width, height, raw }
}

function bmpFromPng(file) {
  const { width, height, raw } = readPng(file)
  const bpp = 4, stride = width * bpp
  const pixels = Buffer.alloc(height * stride)
  let rp = 0
  for (let y = 0; y < height; y++) {
    const filter = raw[rp++]
    const line = raw.subarray(rp, rp + stride); rp += stride
    const dst = y * stride
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? pixels[dst + x - bpp] : 0
      const b = y > 0 ? pixels[dst - stride + x] : 0
      const c = x >= bpp && y > 0 ? pixels[dst - stride + x - bpp] : 0
      let v = line[x]
      if (filter === 1) v += a
      else if (filter === 2) v += b
      else if (filter === 3) v += (a + b) >> 1
      else if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      }
      pixels[dst + x] = v & 0xff
    }
  }

  const header = Buffer.alloc(40)
  header.writeUInt32LE(40, 0)
  header.writeInt32LE(width, 4)
  header.writeInt32LE(height * 2, 8)
  header.writeUInt16LE(1, 12)
  header.writeUInt16LE(32, 14)
  header.writeUInt32LE(width * height * 4, 20)

  const xor = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) {
    const src = (height - 1 - y) * stride
    for (let x = 0; x < width; x++) {
      const s = src + x * 4, d = (y * width + x) * 4
      xor[d] = pixels[s + 2]; xor[d + 1] = pixels[s + 1]; xor[d + 2] = pixels[s]; xor[d + 3] = pixels[s + 3]
    }
  }

  const maskStride = Math.ceil(width / 32) * 4
  const and = Buffer.alloc(maskStride * height)
  for (let y = 0; y < height; y++) {
    const src = (height - 1 - y) * stride
    for (let x = 0; x < width; x++) {
      if (pixels[src + x * 4 + 3] === 0) and[y * maskStride + (x >> 3)] |= 0x80 >> (x & 7)
    }
  }
  return Buffer.concat([header, xor, and])
}

const entries = sizes.map((s) => {
  const file = path.join(dir, `${s}.png`)
  return { size: s, data: s === 256 ? fs.readFileSync(file) : bmpFromPng(file) }
})

const header = Buffer.alloc(6)
header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(entries.length, 4)
let offset = 6 + entries.length * 16
const table = Buffer.alloc(entries.length * 16)
entries.forEach((e, i) => {
  const o = i * 16
  table[o] = e.size === 256 ? 0 : e.size
  table[o + 1] = e.size === 256 ? 0 : e.size
  table.writeUInt16LE(1, o + 4)
  table.writeUInt16LE(32, o + 6)
  table.writeUInt32LE(e.data.length, o + 8)
  table.writeUInt32LE(offset, o + 12)
  offset += e.data.length
})
fs.writeFileSync(out, Buffer.concat([header, table, ...entries.map((e) => e.data)]))
console.log('wrote', out, sizes.join('/'))
