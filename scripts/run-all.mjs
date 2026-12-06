// scripts/run-all.mjs — 一条命令跑完全部套件（**串行**），末尾给一张总表。
//
// 为什么串行：本机/CI 上同时跑几套会互相抢私有端口与假 CF，出现「单跑全绿、并发红」的假红
// （这轮已经踩过：faults 44/46、journey 30/31，单跑都 46/46、31/31）。串行是刻意的设计，
// 不要改成 Promise.all。
//
// 用法：
//   node scripts/run-all.mjs                 # 跑全部（test/*.mjs 6 个 + scripts/verify-*.mjs 27 个）
//   node scripts/run-all.mjs --only gzip     # 只跑名字含 gzip 的（模糊匹配，也可传 * 通配）
//   node scripts/run-all.mjs --list          # 只列出会跑哪些，不执行
//   node scripts/run-all.mjs --timeout 60000 # 单套件上限（默认 180s），超时记 TIMEOUT 而不是卡死
//
// 退出码：全部通过 0；任一失败/超时 1。`--live` 路径需要活宿主，**不在**这里跑（用 live-smoke 的 --live）。
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const flag = (name) => argv.indexOf(name) >= 0
const value = (name, fallback) => {
  const i = argv.indexOf(name)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback
}

const TIMEOUT_MS = Math.max(5000, Number(value('--timeout', '180000')) || 180000)
const ONLY = value('--only', '')

// ---- 收集套件：固定顺序 = 先 test/*.mjs（自测/夹具），再 scripts/verify-*.mjs（验收），各自按名字排序 ----
function list(pattern) {
  const dir = path.join(ROOT, path.dirname(pattern))
  const prefix = path.basename(pattern).split('*')[0]   // 'test/*.mjs' → ''，'scripts/verify-*.mjs' → 'verify-'
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir)
    .filter((f) => f.endsWith('.mjs') && f.startsWith(prefix))
    .sort()
    .map((f) => path.join(path.dirname(pattern), f))
}
const PALETTE = [...list('test/*.mjs'), ...list('scripts/verify-*.mjs')]

function matches(rel) {
  if (!ONLY) return true
  if (ONLY.indexOf('*') >= 0) {
    const re = new RegExp('^' + ONLY.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$')
    return re.test(rel) || re.test(path.basename(rel))
  }
  return rel.indexOf(ONLY) >= 0
}
const SUITES = PALETTE.filter(matches)

if (flag('--list')) {
  console.log('会跑 ' + SUITES.length + ' 个套件（串行）：')
  for (const rel of SUITES) console.log('  ' + rel)
  process.exit(0)
}
if (!SUITES.length) {
  console.log('没有匹配到任何套件（--only ' + ONLY + '）')
  process.exit(1)
}

// ---- 从输出里抽断言数：优先吃标准 SUMMARY，其次吃「N/M 通过|passed」 ----
function parseCounts(text) {
  const m = /SUMMARY total=(\d+) pass=(\d+) fail=(\d+)/.exec(text)
  if (m) return { total: Number(m[1]), pass: Number(m[2]), fail: Number(m[3]), source: 'SUMMARY' }
  const g = /(\d+)\/(\d+) (?:通过|passed)/g
  let last = null
  let hit = null
  while ((last = g.exec(text)) !== null) hit = last
  if (hit) return { total: Number(hit[2]), pass: Number(hit[1]), fail: Number(hit[2]) - Number(hit[1]), source: 'N/M' }
  return { total: null, pass: null, fail: null, source: '-' }
}

function runOne(rel) {
  return new Promise((resolve) => {
    const started = Date.now()
    const child = spawn(process.execPath, [rel], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      try { child.kill('SIGKILL') } catch (e) {}
    }, TIMEOUT_MS)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (c) => { out += c })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (c) => { out += c })
    child.on('close', (code) => {
      clearTimeout(timer)
      const counts = parseCounts(out)
      const summaryLine = (out.split('\n').filter((l) => /^SUMMARY /.test(l)).pop() || '').trim()
      resolve({ rel, code: timedOut ? 'TIMEOUT' : code, ms: Date.now() - started, counts, summaryLine, out })
    })
  })
}

const pad = (s, n) => { s = String(s); return s.length >= n ? s : s + ' '.repeat(n - s.length) }
const padL = (s, n) => { s = String(s); return s.length >= n ? s : ' '.repeat(n - s.length) + s }

const results = []
console.log('串行跑 ' + SUITES.length + ' 个套件（单套件上限 ' + Math.round(TIMEOUT_MS / 1000) + 's，禁止并行）\n')
for (let i = 0; i < SUITES.length; i++) {
  const rel = SUITES[i]
  process.stdout.write('[' + padL(i + 1, 2) + '/' + SUITES.length + '] ' + pad(rel, 40) + ' ... ')
  const r = await runOne(rel)
  results.push(r)
  const ok = r.code === 0
  const detail = r.counts.total !== null ? (r.counts.pass + '/' + r.counts.total) : (ok ? 'ok' : 'no-summary')
  console.log((ok ? 'ok   ' : 'FAIL ') + pad(detail, 10) + padL(r.ms + 'ms', 8) + (ok ? '' : '  exit=' + r.code))
  if (!ok) {
    // 失败的套件把最后几行打出来，省得再去翻日志（截断到 12 行）
    const tail = r.out.split('\n').filter((l) => l.trim()).slice(-12)
    for (const line of tail) console.log('        | ' + line.slice(0, 160))
  }
}

// ---- 总表 ----
const okCount = results.filter((r) => r.code === 0).length
const failCount = results.length - okCount
const timeouts = results.filter((r) => r.code === 'TIMEOUT').length
const totalAssertions = results.reduce((n, r) => n + (r.counts.total || 0), 0)
const totalPass = results.reduce((n, r) => n + (r.counts.pass || 0), 0)
const totalMs = results.reduce((n, r) => n + r.ms, 0)

console.log('\n================ 总表（串行） ================')
console.log(pad('套件', 42) + padL('断言', 6) + padL('通过', 6) + padL('失败', 6) + padL('耗时', 9) + '  结果')
for (const r of results) {
  const c = r.counts
  console.log(pad(r.rel, 42) +
    padL(c.total === null ? '—' : c.total, 6) +
    padL(c.pass === null ? '—' : c.pass, 6) +
    padL(c.fail === null ? '—' : c.fail, 6) +
    padL(r.ms + 'ms', 9) +
    '  ' + (r.code === 0 ? 'PASS' : (r.code === 'TIMEOUT' ? 'TIMEOUT' : 'FAIL(exit ' + r.code + ')')))
}
console.log('---------------------------------------------------------------')
console.log('套件 ' + results.length + ' 个 · 断言 ' + totalAssertions + ' 条（通过 ' + totalPass + '）· 总耗时 ' + (totalMs / 1000).toFixed(1) + 's')
console.log('TOTAL suites=' + results.length + ' pass=' + okCount + ' fail=' + failCount + (timeouts ? ' timeout=' + timeouts : ''))
console.log('===============================================================')
process.exit(failCount ? 1 : 0)
