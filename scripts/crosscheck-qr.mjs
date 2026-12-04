#!/usr/bin/env node
// dsh-web-remote / scripts/crosscheck-qr.mjs
// 二维码编码的独立交叉验证：从 npm 取一个第三方实现（qrcode-generator）在 vm 里跑一遍，
// 把我方矩阵按"参考实现选中的 mask"重新生成后逐格比对。
//
// 说明：两边各自按规范的罚分挑 mask，实现细节可能不同，所以比对必须固定 mask；
// 固定后逐格相同，说明位流、纠错块、交织、功能图案、格式/版本信息、数据落点全部一致。
// 没有网络时打 SKIP 并正常退出（离线也能跑完主验证 scripts/verify-client.mjs）。

import { fileURLToPath } from 'node:url'
import path from 'node:path'
import vm from 'node:vm'
import { loadBundle } from './client-module.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const mine = (await loadBundle(path.join(root, 'client', 'index.js'))).exports

const REF_URL = 'https://unpkg.com/qrcode-generator@1.4.4/qrcode.js'
const SAMPLES = [
  'http://127.0.0.1:41790/go',
  'https://box-tail1234.ts.net/',
  'http://192.168.1.9:41790/go?k=abc',
  'https://abc-def-ghi.trycloudflare.com/',
  'http://[fe80::1]:41790/go',
]

// 参考实现的 isDark(row, col)；格式信息第 i 位在 (row=i, col=8)，第 6/7 位在 (7,8)/(8,8)。
function decodeMask(isDark) {
  const bits = []
  for (let i = 0; i <= 5; i++) bits.push(isDark(i, 8) ? 1 : 0)
  bits.push(isDark(7, 8) ? 1 : 0)
  bits.push(isDark(8, 8) ? 1 : 0)
  bits.push(isDark(8, 7) ? 1 : 0)
  for (let i = 9; i < 15; i++) bits.push(isDark(8, 14 - i) ? 1 : 0)
  let value = 0
  for (let i = 0; i < 15; i++) if (bits[i]) value |= 1 << i
  for (let mask = 0; mask < 8; mask++) if (mine.__internals.bchFormat(mask) === value) return mask
  return -1
}

async function fetchRef() {
  try {
    const response = await fetch(REF_URL, { signal: AbortSignal.timeout(20000) })
    if (!response.ok) return null
    return await response.text()
  } catch {
    return null
  }
}

function compare(refSource) {
  const refSandbox = { module: { exports: {} }, exports: {}, console, Math, Array, String, Number, Object }
  refSandbox.self = refSandbox
  refSandbox.globalThis = refSandbox
  vm.createContext(refSandbox)
  vm.runInContext(refSource, refSandbox, { filename: 'qrcode-generator.js' })
  const qrcode = refSandbox.qrcode || refSandbox.module.exports
  if (typeof qrcode !== 'function') {
    process.stdout.write('SKIP: 参考实现装载失败\n')
    return 0
  }
  let bad = 0
  for (const text of SAMPLES) {
    const ref = qrcode(0, 'M')
    ref.addData(text, 'Byte')
    ref.make()
    const size = ref.getModuleCount()
    const refMask = decodeMask(ref.isDark)
    const forced = refMask >= 0 ? mine.qrMatrix(text, { mask: refMask }) : null
    let diff = -1
    if (forced && forced.size === size) {
      diff = 0
      for (let row = 0; row < size; row++) {
        for (let col = 0; col < size; col++) {
          if (ref.isDark(row, col) !== forced.modules[row][col]) diff += 1
        }
      }
    }
    if (diff !== 0) bad += 1
    process.stdout.write('  ' + (diff === 0 ? 'ok  ' : 'FAIL') + ' ' + text + '  size=' + size + ' mask=' + refMask + ' diff=' + diff + '\n')
  }
  process.stdout.write('\n' + (bad === 0
    ? 'CROSSCHECK_OK ' + SAMPLES.length + '/' + SAMPLES.length
    : 'CROSSCHECK_MISMATCH ' + bad + '/' + SAMPLES.length) + '\n')
  return bad
}

const source = await fetchRef()
if (!source) {
  process.stdout.write('SKIP: 取不到 ' + REF_URL + '（离线），跳过二维码交叉验证\n')
  process.exitCode = 0
} else {
  process.exitCode = compare(source) === 0 ? 0 : 1
}

