// dsh-web-remote / lib/qr.js
// 零依赖二维码编码器（byte mode，纠错等级 L/M，版本 1–10 自动选择）。
// 目的：入口卡片要在宿主侧直接给出「内联 SVG / PNG data URL」，不引任何 npm 包、不联网出图。
// 实现按 ISO/IEC 18004：功能图案 → 数据码字 → RS 纠错 → 交织 → 落点 → 掩码（按罚分选）→ 格式/版本信息。
//
// 只用 node:zlib 来压 PNG 的 IDAT；SVG 是纯字符串。

import zlib from 'node:zlib'

// ---- 常量表 ------------------------------------------------------------------
// [每块纠错码字数, 组1块数, 组1数据码字数, 组2块数, 组2数据码字数]
const RS_BLOCKS = {
  L: {
    1: [7, 1, 19, 0, 0],
    2: [10, 1, 34, 0, 0],
    3: [15, 1, 55, 0, 0],
    4: [20, 1, 80, 0, 0],
    5: [26, 1, 108, 0, 0],
    6: [18, 2, 68, 0, 0],
    7: [20, 2, 78, 0, 0],
    8: [24, 2, 97, 0, 0],
    9: [30, 2, 116, 0, 0],
    10: [18, 2, 68, 2, 69],
  },
  M: {
    1: [10, 1, 16, 0, 0],
    2: [16, 1, 28, 0, 0],
    3: [26, 1, 44, 0, 0],
    4: [18, 2, 32, 0, 0],
    5: [24, 2, 43, 0, 0],
    6: [16, 4, 27, 0, 0],
    7: [18, 4, 31, 0, 0],
    8: [22, 2, 38, 2, 39],
    9: [22, 3, 36, 2, 37],
    10: [26, 4, 43, 1, 44],
  },
}

const ALIGNMENT = {
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
  10: [6, 28, 50],
}

const REMAINDER_BITS = { 1: 0, 2: 7, 3: 7, 4: 7, 5: 7, 6: 7, 7: 0, 8: 0, 9: 0, 10: 0 }
const EC_LEVEL_BITS = { L: 1, M: 0, Q: 3, H: 2 }

// ---- GF(256) 与 Reed-Solomon --------------------------------------------------
const EXP = new Uint8Array(512)
const LOG = new Uint8Array(256)
;(function initTables() {
  let value = 1
  for (let i = 0; i < 255; i++) {
    EXP[i] = value
    LOG[value] = i
    value <<= 1
    if (value & 0x100) value ^= 0x11d
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]
})()

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0
  return EXP[LOG[a] + LOG[b]]
}

function rsGenerator(degree) {
  let poly = [1]
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0)
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]
      next[j + 1] ^= gfMul(poly[j], EXP[i])
    }
    poly = next
  }
  return poly
}

function rsEncode(data, degree) {
  const gen = rsGenerator(degree)
  const out = new Array(degree).fill(0)
  for (const byte of data) {
    const factor = byte ^ out[0]
    out.shift()
    out.push(0)
    if (factor !== 0) {
      for (let i = 0; i < degree; i++) out[i] ^= gfMul(gen[i + 1], factor)
    }
  }
  return out
}

// ---- 位缓冲 ------------------------------------------------------------------
class BitBuffer {
  constructor() { this.bits = [] }
  push(value, length) {
    for (let i = length - 1; i >= 0; i--) this.bits.push((value >>> i) & 1)
  }
  toBytes() {
    const bytes = []
    for (let i = 0; i < this.bits.length; i += 8) {
      let byte = 0
      for (let j = 0; j < 8; j++) byte = (byte << 1) | (this.bits[i + j] || 0)
      bytes.push(byte)
    }
    return bytes
  }
}

// ---- 容量 -------------------------------------------------------------------
function dataCodewords(version, level) {
  const [ecc, b1, d1, b2, d2] = RS_BLOCKS[level][version]
  void ecc
  return b1 * d1 + b2 * d2
}

function byteCapacity(version, level) {
  const headerBits = 4 + (version < 10 ? 8 : 16)
  return Math.floor((dataCodewords(version, level) * 8 - headerBits) / 8)
}

export function pickVersion(text, level) {
  const bytes = Buffer.from(String(text), 'utf8')
  for (let version = 1; version <= 10; version++) {
    if (bytes.length <= byteCapacity(version, level)) return version
  }
  const error = new Error('二维码内容过长（' + bytes.length + ' 字节，v10-' + level + ' 上限 ' + byteCapacity(10, level) + '）')
  error.code = 'QR_TOO_LONG'
  throw error
}

// ---- 编码数据码字 -------------------------------------------------------------
function buildCodewords(text, version, level) {
  const bytes = Buffer.from(String(text), 'utf8')
  const total = dataCodewords(version, level)
  const buffer = new BitBuffer()
  buffer.push(4, 4) // byte mode
  buffer.push(bytes.length, version < 10 ? 8 : 16)
  for (const byte of bytes) buffer.push(byte, 8)
  const capacityBits = total * 8
  const terminator = Math.min(4, capacityBits - buffer.bits.length)
  buffer.push(0, terminator)
  while (buffer.bits.length % 8 !== 0) buffer.bits.push(0)
  const data = buffer.toBytes()
  let pad = 0xec
  while (data.length < total) {
    data.push(pad)
    pad = pad === 0xec ? 0x11 : 0xec
  }
  return data
}

/** 分块 + RS 纠错 + 交织，返回最终的码字序列（数据 + 纠错）。 */
export function interleave(data, version, level) {
  const [eccLen, blocks1, dataLen1, blocks2, dataLen2] = RS_BLOCKS[level][version]
  const spec = []
  for (let i = 0; i < blocks1; i++) spec.push(dataLen1)
  for (let i = 0; i < blocks2; i++) spec.push(dataLen2)
  const blocks = []
  let at = 0
  for (const size of spec) {
    const chunk = data.slice(at, at + size)
    at += size
    blocks.push({ data: chunk, ecc: rsEncode(chunk, eccLen) })
  }
  const out = []
  const maxData = Math.max.apply(null, spec)
  for (let i = 0; i < maxData; i++) {
    for (const block of blocks) if (i < block.data.length) out.push(block.data[i])
  }
  for (let i = 0; i < eccLen; i++) {
    for (const block of blocks) out.push(block.ecc[i])
  }
  return out
}

// ---- 矩阵 -------------------------------------------------------------------
function createGrid(size) {
  const modules = []
  const reserved = []
  for (let row = 0; row < size; row++) {
    modules.push(new Array(size).fill(false))
    reserved.push(new Array(size).fill(false))
  }
  return { modules, reserved }
}

function placeFinder(grid, top, left) {
  for (let r = -1; r <= 7; r++) {
    for (let c = -1; c <= 7; c++) {
      const row = top + r
      const col = left + c
      if (row < 0 || col < 0 || row >= grid.modules.length || col >= grid.modules.length) continue
      const inCore = r >= 0 && r <= 6 && c >= 0 && c <= 6
      const dark = inCore && ((r === 0 || r === 6 || c === 0 || c === 6) || (r >= 2 && r <= 4 && c >= 2 && c <= 4))
      grid.modules[row][col] = dark
      grid.reserved[row][col] = true
    }
  }
}

function placeAlignment(grid, centerRow, centerCol) {
  for (let r = -2; r <= 2; r++) {
    for (let c = -2; c <= 2; c++) {
      const dark = Math.max(Math.abs(r), Math.abs(c)) !== 1
      grid.modules[centerRow + r][centerCol + c] = dark
      grid.reserved[centerRow + r][centerCol + c] = true
    }
  }
}

function placeTiming(grid) {
  const size = grid.modules.length
  for (let i = 8; i < size - 8; i++) {
    const dark = i % 2 === 0
    grid.modules[6][i] = dark
    grid.reserved[6][i] = true
    grid.modules[i][6] = dark
    grid.reserved[i][6] = true
  }
}

function reserveFormatAreas(grid) {
  const size = grid.modules.length
  for (let i = 0; i < 9; i++) {
    if (!grid.reserved[8][i]) { grid.reserved[8][i] = true }
    if (!grid.reserved[i][8]) { grid.reserved[i][8] = true }
  }
  for (let i = 0; i < 8; i++) {
    grid.reserved[8][size - 1 - i] = true
    grid.reserved[size - 1 - i][8] = true
  }
  grid.modules[size - 8][8] = true // dark module
  grid.reserved[size - 8][8] = true
}

function reserveVersionAreas(grid, version) {
  if (version < 7) return
  const size = grid.modules.length
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j < 3; j++) {
      grid.reserved[size - 11 + j][i] = true
      grid.reserved[i][size - 11 + j] = true
    }
  }
}

function placeData(grid, codewords, version) {
  const size = grid.modules.length
  const totalBits = codewords.length * 8 + (REMAINDER_BITS[version] || 0)
  let bitIndex = 0
  const nextBit = function () {
    if (bitIndex >= codewords.length * 8) { bitIndex += 1; return 0 }
    const byte = codewords[bitIndex >> 3]
    const bit = (byte >> (7 - (bitIndex & 7))) & 1
    bitIndex += 1
    return bit
  }
  void totalBits
  let upward = true
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col -= 1
    for (let step = 0; step < size; step++) {
      const row = upward ? size - 1 - step : step
      for (let k = 0; k < 2; k++) {
        const c = col - k
        if (grid.reserved[row][c]) continue
        grid.modules[row][c] = nextBit() === 1
      }
    }
    upward = !upward
  }
}

const MASKS = [
  function (r, c) { return (r + c) % 2 === 0 },
  function (r) { return r % 2 === 0 },
  function (r, c) { return c % 3 === 0 },
  function (r, c) { return (r + c) % 3 === 0 },
  function (r, c) { return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0 },
  function (r, c) { return ((r * c) % 2) + ((r * c) % 3) === 0 },
  function (r, c) { return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0 },
  function (r, c) { return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0 },
]

function applyMask(grid, mask) {
  const size = grid.modules.length
  const fn = MASKS[mask]
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      if (grid.reserved[row][col]) continue
      if (fn(row, col)) grid.modules[row][col] = !grid.modules[row][col]
    }
  }
}

// ---- BCH：格式信息与版本信息 --------------------------------------------------
export function bchFormat(mask, level) {
  const levelBits = EC_LEVEL_BITS[level || 'M']
  const data = (levelBits << 3) | mask
  let value = data << 10
  for (let i = 14; i >= 10; i--) {
    if ((value >> i) & 1) value ^= 0x537 << (i - 10)
  }
  return ((data << 10) | value) ^ 0x5412
}

function bchVersion(version) {
  let value = version << 12
  for (let i = 17; i >= 12; i--) {
    if ((value >> i) & 1) value ^= 0x1f25 << (i - 12)
  }
  return (version << 12) | value
}

// 规范位置（bit0 = LSB）：
//   副本 A（左上竖直列 8）：i<6 → (i,8)；i=6 → (7,8)；i=7 → (8,8)
//   副本 B（右下）：i>8 → (size-15+i, 8)
//   副本 C（行 8，右上）：i<8 → (8,size-1-i)；i=8 → (8,7)；i>8 → (8,14-i)
function writeFormat(grid, level, mask) {
  const size = grid.modules.length
  const bits = bchFormat(mask, level)
  for (let i = 0; i < 15; i++) {
    const dark = ((bits >> i) & 1) === 1
    if (i < 6) grid.modules[i][8] = dark
    else if (i === 6) grid.modules[7][8] = dark
    else if (i === 7) grid.modules[8][8] = dark
    else grid.modules[size - 15 + i][8] = dark

    if (i < 8) grid.modules[8][size - 1 - i] = dark
    else if (i === 8) grid.modules[8][7] = dark
    else grid.modules[8][14 - i] = dark
  }
}

function writeVersion(grid, version) {
  if (version < 7) return
  const size = grid.modules.length
  const bits = bchVersion(version)
  for (let i = 0; i < 18; i++) {
    const dark = ((bits >> i) & 1) === 1
    const row = Math.floor(i / 3)
    const col = i % 3
    grid.modules[size - 11 + col][row] = dark
    grid.modules[row][size - 11 + col] = dark
  }
}

// ---- 罚分（选 mask）----------------------------------------------------------
function penalty(grid) {
  const size = grid.modules.length
  let score = 0
  // 规则 1：同色连续 ≥5
  for (let i = 0; i < size; i++) {
    let runRow = 1
    let runCol = 1
    for (let j = 1; j < size; j++) {
      runRow = grid.modules[i][j] === grid.modules[i][j - 1] ? runRow + 1 : 1
      if (runRow === 5) score += 3
      else if (runRow > 5) score += 1
      runCol = grid.modules[j][i] === grid.modules[j - 1][i] ? runCol + 1 : 1
      if (runCol === 5) score += 3
      else if (runCol > 5) score += 1
    }
  }
  // 规则 2：2x2 同色块
  for (let row = 0; row < size - 1; row++) {
    for (let col = 0; col < size - 1; col++) {
      const value = grid.modules[row][col]
      if (value === grid.modules[row][col + 1] && value === grid.modules[row + 1][col] && value === grid.modules[row + 1][col + 1]) score += 3
    }
  }
  // 规则 3：类找像图案 1011101 且两侧 4 白
  const pattern = [true, false, true, true, true, false, true]
  const matches = function (get) {
    let count = 0
    for (let i = 0; i + 6 < size; i++) {
      let hit = true
      for (let k = 0; k < 7; k++) if (get(i + k) !== pattern[k]) { hit = false; break }
      if (!hit) continue
      let before = true
      for (let k = 1; k <= 4; k++) {
        if (i - k < 0) break
        if (get(i - k)) { before = false; break }
      }
      let after = true
      for (let k = 1; k <= 4; k++) {
        if (i + 6 + k >= size) break
        if (get(i + 6 + k)) { after = false; break }
      }
      if (before || after) count += 1
    }
    return count
  }
  for (let row = 0; row < size; row++) score += 40 * matches(function (i) { return grid.modules[row][i] })
  for (let col = 0; col < size; col++) score += 40 * matches(function (i) { return grid.modules[i][col] })
  // 规则 4：黑块比例偏离 50%
  let dark = 0
  for (let row = 0; row < size; row++) for (let col = 0; col < size; col++) if (grid.modules[row][col]) dark += 1
  const ratio = (dark * 100) / (size * size)
  score += Math.floor(Math.abs(ratio - 50) / 5) * 10
  return score
}

/** 生成二维码矩阵：{ size, modules[row][col]=true, version, level, mask } */
export function qrMatrix(text, options) {
  const opts = options || {}
  const level = String(opts.level || 'M').toUpperCase()
  if (!RS_BLOCKS[level]) {
    const error = new Error('不支持的纠错等级：' + level + '（可用 L / M）')
    error.code = 'QR_LEVEL'
    throw error
  }
  const version = opts.version || pickVersion(text, level)
  const codewords = interleave(buildCodewords(text, version, level), version, level)
  const size = 17 + version * 4

  const base = createGrid(size)
  placeFinder(base, 0, 0)
  placeFinder(base, 0, size - 7)
  placeFinder(base, size - 7, 0)
  placeTiming(base)
  const centers = ALIGNMENT[version]
  for (let i = 0; i < centers.length; i++) {
    for (let j = 0; j < centers.length; j++) {
      const row = centers[i]
      const col = centers[j]
      if ((row === 6 && col === 6) || (row === 6 && col === size - 7) || (row === size - 7 && col === 6)) continue
      placeAlignment(base, row, col)
    }
  }
  reserveFormatAreas(base)
  reserveVersionAreas(base, version)
  placeData(base, codewords, version)

  let best = null
  const forced = Number.isFinite(opts.mask) ? opts.mask : null
  const candidates = forced === null ? [0, 1, 2, 3, 4, 5, 6, 7] : [forced]
  for (const mask of candidates) {
    const grid = { modules: base.modules.map(function (row) { return row.slice() }), reserved: base.reserved }
    applyMask(grid, mask)
    writeFormat(grid, level, mask)
    writeVersion(grid, version)
    const score = forced === null ? penalty(grid) : 0
    if (!best || score < best.score) best = { score: score, mask: mask, grid: grid }
  }

  return { size: size, modules: best.grid.modules, version: version, level: level, mask: best.mask }
}

// ---- 渲染：SVG / PNG ---------------------------------------------------------
export function qrSvg(text, options) {
  const opts = options || {}
  const matrix = qrMatrix(text, opts)
  const quiet = opts.quiet === undefined ? 4 : Number(opts.quiet)
  const scale = opts.scale === undefined ? 6 : Number(opts.scale)
  const total = (matrix.size + quiet * 2) * scale
  let path = ''
  for (let row = 0; row < matrix.size; row++) {
    for (let col = 0; col < matrix.size; col++) {
      if (!matrix.modules[row][col]) continue
      path += 'M' + ((col + quiet) * scale) + ' ' + ((row + quiet) * scale) + 'h' + scale + 'v' + scale + 'h-' + scale + 'z'
    }
  }
  return '<svg xmlns="http://www.w3.org/2000/svg" width="' + total + '" height="' + total + '" viewBox="0 0 ' + total + ' ' + total + '" shape-rendering="crispEdges">' +
    '<rect width="' + total + '" height="' + total + '" fill="#ffffff"/>' +
    '<path d="' + path + '" fill="#000000"/>' +
    '</svg>'
}

const CRC_TABLE = (function () {
  const table = new Int32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c
  }
  return table
})()

function crc32(buffer) {
  let crc = -1
  for (let i = 0; i < buffer.length; i++) crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ -1) >>> 0
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const typeBuffer = Buffer.from(type, 'latin1')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0)
  return Buffer.concat([length, typeBuffer, data, crc])
}

/** 1bit 灰度 PNG（bitDepth=1, colorType=0），静区默认 4 模块，scale 默认 6 像素/模块。 */
export function qrPng(text, options) {
  const opts = options || {}
  const matrix = qrMatrix(text, opts)
  const quiet = opts.quiet === undefined ? 4 : Number(opts.quiet)
  const scale = opts.scale === undefined ? 6 : Number(opts.scale)
  const modules = matrix.size + quiet * 2
  const pixels = modules * scale
  const bytesPerRow = Math.ceil(pixels / 8)
  const raw = Buffer.alloc((bytesPerRow + 1) * pixels, 0)
  for (let y = 0; y < pixels; y++) {
    const rowStart = y * (bytesPerRow + 1)
    raw[rowStart] = 0 // filter: none
    const moduleRow = Math.floor(y / scale) - quiet
    if (moduleRow < 0 || moduleRow >= matrix.size) continue
    for (let x = 0; x < pixels; x++) {
      const moduleCol = Math.floor(x / scale) - quiet
      if (moduleCol < 0 || moduleCol >= matrix.size) continue
      if (!matrix.modules[moduleRow][moduleCol]) continue
      const byteIndex = rowStart + 1 + (x >> 3)
      raw[byteIndex] |= 0x80 >> (x & 7)
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(pixels, 0)
  ihdr.writeUInt32BE(pixels, 4)
  ihdr[8] = 1 // bit depth
  ihdr[9] = 0 // grayscale
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

export function qrPngDataUrl(text, options) {
  return 'data:image/png;base64,' + qrPng(text, options).toString('base64')
}

/** 终端里直接看的 ASCII（'##' / '  '），调试与自测用。 */
export function qrAscii(text, options) {
  const matrix = qrMatrix(text, options)
  const quiet = 2
  const lines = []
  for (let row = -quiet; row < matrix.size + quiet; row++) {
    let line = ''
    for (let col = -quiet; col < matrix.size + quiet; col++) {
      const dark = row >= 0 && col >= 0 && row < matrix.size && col < matrix.size && matrix.modules[row][col]
      line += dark ? '##' : '  '
    }
    lines.push(line)
  }
  return lines.join('\n')
}

export const __internals = {
  bchFormat,
  bchVersion,
  RS_BLOCKS,
  ALIGNMENT,
  byteCapacity,
  rsEncode,
  gfMul,
  gfPow: function (exponent) { return EXP[((exponent % 255) + 255) % 255] },
  crc32,
  MASKS,
}

