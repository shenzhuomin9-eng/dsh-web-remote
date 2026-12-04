// dsh-web-remote / test/qr-selftest.mjs
// 二维码自测：① 用独立写的解码器把自己的矩阵解回原文（含 RS 伴随式必须全 0）；
// ② 有网络时再拉 qrcode-generator 逐格交叉验证（固定 mask）；③ SVG / PNG 结构检查。
// 运行：node test/qr-selftest.mjs

import assert from 'node:assert/strict'
import https from 'node:https'
import vm from 'node:vm'
import zlib from 'node:zlib'
import { qrMatrix, qrSvg, qrPng, qrPngDataUrl, __internals } from '../lib/qr.js'

const results = []
function record(name, ok, detail) {
  results.push({ name, ok, detail: detail || '' })
  process.stdout.write((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : '') + '\n')
}
async function check(name, fn) {
  try { record(name, true, await fn()) } catch (error) { record(name, false, error && error.message ? error.message : String(error)) }
}

const SAMPLES = [
  'http://192.168.1.9:41790/?t=abc',
  'http://127.0.0.1:41790/go',
  'https://box-tail1234.ts.net:8443/',
  'https://abc-def-ghi.trycloudflare.com/?t=' + 'x'.repeat(60),
  'http://[fe80::1]:41790/?t=lan-token',
]

// ---- 独立解码器（按 ISO/IEC 18004 重写一遍，不复用编码侧函数）-------------------
function buildReserved(size, version) {
  const reserved = []
  for (let r = 0; r < size; r++) reserved.push(new Array(size).fill(false))
  const mark = (r, c) => { if (r >= 0 && c >= 0 && r < size && c < size) reserved[r][c] = true }
  for (const [top, left] of [[0, 0], [0, size - 7], [size - 7, 0]]) {
    for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) mark(top + r, left + c)
  }
  for (let i = 0; i < size; i++) { mark(6, i); mark(i, 6) }
  const centers = __internals.ALIGNMENT[version] || []
  for (const row of centers) for (const col of centers) {
    if ((row === 6 && col === 6) || (row === 6 && col === size - 7) || (row === size - 7 && col === 6)) continue
    for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) mark(row + r, col + c)
  }
  for (let i = 0; i < 9; i++) { mark(8, i); mark(i, 8) }
  for (let i = 0; i < 8; i++) { mark(8, size - 1 - i); mark(size - 1 - i, 8) }
  if (version >= 7) {
    for (let i = 0; i < 6; i++) for (let j = 0; j < 3; j++) { mark(size - 11 + j, i); mark(i, size - 11 + j) }
  }
  return reserved
}

function readFormat(modules) {
  let bits = 0
  const at = (r, c) => (modules[r][c] ? 1 : 0)
  // 读第 8 行的完整副本：i<8 → (8,size-1-i)，i=8 → (8,7)，i>8 → (8,14-i)
  const size = modules.length
  for (let i = 0; i < 8; i++) bits |= at(8, size - 1 - i) << i
  bits |= at(8, 7) << 8
  for (let i = 9; i < 15; i++) bits |= at(8, 14 - i) << i
  for (const level of ['L', 'M']) {
    for (let mask = 0; mask < 8; mask++) {
      if (__internals.bchFormat(mask, level) === bits) return { level, mask }
    }
  }
  throw new Error('格式信息解不出来：0x' + bits.toString(16))
}

const MASKS = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
]

function readCodewords(matrix) {
  const size = matrix.size
  const reserved = buildReserved(size, matrix.version)
  const bits = []
  let upward = true
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col -= 1
    for (let step = 0; step < size; step++) {
      const row = upward ? size - 1 - step : step
      for (let k = 0; k < 2; k++) {
        const c = col - k
        if (reserved[row][c]) continue
        const dark = matrix.modules[row][c]
        bits.push(dark ? 1 : 0)
      }
    }
    upward = !upward
  }
  const bytes = []
  for (let i = 0; i + 7 < bits.length; i += 8) {
    let byte = 0
    for (let k = 0; k < 8; k++) byte = (byte << 1) | bits[i + k]
    bytes.push(byte)
  }
  return bytes
}

function rsSyndromes(block, eccLen) {
  const syndrome = []
  for (let i = 0; i < eccLen; i++) {
    let value = 0
    for (const byte of block) value = __internals.gfMul(value, __internals.EXP ? __internals.EXP[i] : 0) ^ byte
    syndrome.push(value)
  }
  return syndrome
}

function decodeMatrix(matrix) {
  const size = matrix.size
  const version = (size - 17) / 4
  const { level, mask } = readFormat(matrix.modules)
  const unmasked = matrix.modules.map((row, r) => row.map((value, c) => {
    const reserved = buildReserved(size, version)
    if (reserved[r][c]) return value
    return MASKS[mask](r, c) ? !value : value
  }))
  const codewords = readCodewords({ size, version, modules: unmasked })
  const spec = __internals.RS_BLOCKS[level][version]
  const [eccLen, blocks1, dataLen1, blocks2, dataLen2] = spec
  const sizes = []
  for (let i = 0; i < blocks1; i++) sizes.push(dataLen1)
  for (let i = 0; i < blocks2; i++) sizes.push(dataLen2)
  const blocks = sizes.map(() => ({ data: [], ecc: [] }))
  let at = 0
  const maxData = Math.max.apply(null, sizes)
  for (let i = 0; i < maxData; i++) {
    for (let b = 0; b < blocks.length; b++) {
      if (i < sizes[b]) blocks[b].data.push(codewords[at++])
    }
  }
  for (let i = 0; i < eccLen; i++) for (let b = 0; b < blocks.length; b++) blocks[b].ecc.push(codewords[at++])
  const data = []
  for (const block of blocks) for (const byte of block.data) data.push(byte)
  // 解析 byte mode
  const bitAt = (index) => (data[index >> 3] >> (7 - (index & 7))) & 1
  let cursor = 0
  const readBits = (count) => {
    let value = 0
    for (let i = 0; i < count; i++) value = (value << 1) | bitAt(cursor + i)
    cursor += count
    return value
  }
  const mode = readBits(4)
  const length = readBits(version < 10 ? 8 : 16)
  const bytes = []
  for (let i = 0; i < length; i++) bytes.push(readBits(8))
  return { version, level, mask, mode, text: Buffer.from(bytes).toString('utf8'), blocks, eccLen, data }
}

await check('规范向量：格式信息的 BCH 与标准表一致（M/mask0 = 0x5412，L/mask0 = 0x77C4）', async function () {
  assert.equal(__internals.bchFormat(0, 'M'), 0b101010000010010)
  assert.equal(__internals.bchFormat(0, 'L'), 0b111011111000100)
  return '0x' + __internals.bchFormat(0, 'M').toString(16) + ' / 0x' + __internals.bchFormat(0, 'L').toString(16)
})

await check('解码回原文：5 个样本（含 IPv6、长 token）都能解回输入', async function () {
  const report = []
  for (const text of SAMPLES) {
    const matrix = qrMatrix(text)
    const decoded = decodeMatrix(matrix)
    assert.equal(decoded.text, text, '解回的文本不一致：' + decoded.text)
    assert.equal(decoded.mode, 4, '不是 byte mode')
    report.push('v' + decoded.version + '/' + decoded.level + '/m' + decoded.mask)
  }
  return report.join(' ')
})

function syndromes(codewordBytes, eccLen) {
  const out = []
  for (let i = 0; i < eccLen; i++) {
    const alpha = __internals.gfPow(i)
    let value = 0
    for (const byte of codewordBytes) value = __internals.gfMul(value, alpha) ^ byte
    out.push(value)
  }
  return out
}

await check('RS 纠错：合法码字伴随式全 0，翻转一个数据字节后必不为 0', async function () {
  const decoded = decodeMatrix(qrMatrix(SAMPLES[3]))
  const block = decoded.blocks[0]
  const full = block.data.concat(block.ecc)
  const clean = syndromes(full, decoded.eccLen)
  assert.ok(clean.every((value) => value === 0), '合法码字的伴随式不全 0：' + clean.join(','))
  const broken = full.slice()
  broken[3] ^= 0x40
  const dirty = syndromes(broken, decoded.eccLen)
  assert.ok(dirty.some((value) => value !== 0), '翻转后伴随式仍全 0，说明纠错没接上')
  return 'clean=0 x' + decoded.eccLen + ' dirty=' + dirty.filter((v) => v !== 0).length + ' 个非零'
})

await check('自动版本与等级：长文本升版本，等级可切 L', async function () {
  const short = qrMatrix('http://a/')
  const long = qrMatrix('https://abc-def-ghi.trycloudflare.com/?t=' + 'y'.repeat(120))
  assert.ok(long.version > short.version, 'v' + long.version + ' 不大于 v' + short.version)
  const low = qrMatrix(SAMPLES[3], { level: 'L' })
  assert.equal(low.level, 'L')
  return 'short=v' + short.version + ' long=v' + long.version + ' L=v' + low.version
})

await check('SVG：包含 viewBox / 白底 / 深色路径，尺寸 = (size+8)*scale', async function () {
  const svg = qrSvg(SAMPLES[0], { scale: 4 })
  const matrix = qrMatrix(SAMPLES[0])
  const total = (matrix.size + 8) * 4
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/)
  assert.match(svg, new RegExp('width="' + total + '" height="' + total + '"'))
  assert.match(svg, /fill="#ffffff"/)
  assert.match(svg, /<path d="M/)
  return 'svg=' + svg.length + 'B total=' + total + 'px'
})

await check('PNG：签名 / IHDR 尺寸 / 每个 chunk 的 CRC 都合法，能 inflate 回扫描线', async function () {
  const png = qrPng(SAMPLES[0], { scale: 5 })
  const matrix = qrMatrix(SAMPLES[0])
  assert.deepEqual(Array.from(png.subarray(0, 8)), [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  let at = 8
  const chunks = []
  while (at < png.length) {
    const length = png.readUInt32BE(at)
    const type = png.subarray(at + 4, at + 8).toString('latin1')
    const body = png.subarray(at + 8, at + 8 + length)
    const crc = png.readUInt32BE(at + 8 + length)
    assert.equal(__internals.crc32(Buffer.concat([Buffer.from(type, 'latin1'), body])), crc, type + ' 的 CRC 不对')
    chunks.push({ type, body })
    at += 12 + length
  }
  const ihdr = chunks.find((chunk) => chunk.type === 'IHDR')
  const pixels = (matrix.size + 8) * 5
  assert.equal(ihdr.body.readUInt32BE(0), pixels)
  assert.equal(ihdr.body.readUInt32BE(4), pixels)
  assert.equal(ihdr.body[8], 1)
  assert.equal(ihdr.body[9], 0)
  const idat = chunks.filter((chunk) => chunk.type === 'IDAT').map((chunk) => chunk.body)
  const raw = zlib.inflateSync(Buffer.concat(idat))
  const bytesPerRow = Math.ceil(pixels / 8)
  assert.equal(raw.length, (bytesPerRow + 1) * pixels)
  const dataUrl = qrPngDataUrl(SAMPLES[0], { scale: 2 })
  assert.ok(dataUrl.startsWith('data:image/png;base64,'))
  return 'png=' + png.length + 'B ' + chunks.map((c) => c.type).join('/') + ' dataUrl=' + dataUrl.length + 'B'
})

await check('参考实现交叉验证（有网络时）：逐格与 qrcode-generator 一致', async function () {
  // 用 node:https 而不是 fetch：undici 在 Windows/Node 24 退出时会留 handle，
  // 触发 libuv 断言（0xC0000409）把本来通过的测试变成崩溃退出。
  const source = await new Promise(function (resolve) {
    const req = https.get('https://unpkg.com/qrcode-generator@1.4.4/qrcode.js', { headers: { connection: 'close' } }, function (res) {
      if (res.statusCode !== 200) { res.resume(); return resolve(null) }
      const chunks = []
      res.on('data', function (chunk) { chunks.push(chunk) })
      res.on('end', function () { resolve(Buffer.concat(chunks).toString('utf8')) })
    })
    req.setTimeout(20000, function () { req.destroy(); resolve(null) })
    req.on('error', function () { resolve(null) })
  })
  if (!source) return 'SKIP：离线，跳过（自有解码器已覆盖位流/纠错/落点）'
  const sandbox = { module: { exports: {} }, exports: {}, console, Math, Array, String, Number, Object }
  sandbox.self = sandbox
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  vm.runInContext(source, sandbox, { filename: 'qrcode-generator.js' })
  const qrcode = sandbox.qrcode || sandbox.module.exports
  const rows = []
  const refMaskOf = function (ref, size) {
    const at = (r, c) => (ref.isDark(r, c) ? 1 : 0)
    let bits = 0
    for (let i = 0; i < 8; i++) bits |= at(8, size - 1 - i) << i
    bits |= at(8, 7) << 8
    for (let i = 9; i < 15; i++) bits |= at(8, 14 - i) << i
    for (let mask = 0; mask < 8; mask++) if (__internals.bchFormat(mask, 'M') === bits) return mask
    return -1
  }
  for (const text of SAMPLES) {
    const ref = qrcode(0, 'M')
    ref.addData(text, 'Byte')
    ref.make()
    const size = ref.getModuleCount()
    const refMask = refMaskOf(ref, size)
    assert.ok(refMask >= 0, '参考实现的 mask 解不出来')
    const forced = qrMatrix(text, { mask: refMask })
    assert.equal(forced.size, size, '尺寸不一致')
    let diff = 0
    for (let row = 0; row < size; row++) {
      for (let col = 0; col < size; col++) if (Boolean(ref.isDark(row, col)) !== forced.modules[row][col]) diff += 1
    }
    assert.equal(diff, 0, text + ' 有 ' + diff + ' 格不一致')
    rows.push(size + '格/0差异')
  }
  return rows.join(' ')
})

const failed = results.filter((item) => !item.ok)
process.stdout.write('\n' + (results.length - failed.length) + '/' + results.length + ' 通过\n')
if (failed.length) {
  for (const item of failed) process.stdout.write('FAILED: ' + item.name + ' — ' + item.detail + '\n')
  process.exit(1)
}
process.exit(0)

