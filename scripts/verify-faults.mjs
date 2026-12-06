// dsh-web-remote / scripts/verify-faults.mjs
// 故障注入 / 鲁棒性验收（M1 收尾用）：坏 token、上游 500、上游挂起、token 泄漏、畸形字段、
// 缺面板头、并发、脏 primary、KV 403、端口黑洞、relay 端口被占、反复起停、只读状态目录。
//
// 全部离线：Cloudflare 用本进程内的假 API（只在 127.0.0.1:41903 监听，绝不外连），
// 状态目录一律 os.tmpdir()+pid+时间戳，子进程收尾全杀。端口只取 41796-41825。
//
// 判定约定：
//   ok    / FAIL  —— 契约要求的行为，FAIL 计入 exit code
//   XFAIL / XPASS —— 已确认的实现缺陷（3 次连跑稳定复现），单独计数，
//                    不计入 exit code（免得 CI 被已知问题长期染红）；修好后会变成 XPASS，
//                    提示可以把该条的 expect() 改回 chk()。缺陷详情见 output 的「实测缺陷」。
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

const REPO = path.resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
const LIB_URL = new URL('../lib/index.js', import.meta.url).href
// 假 CF 默认按项目约定用 41903；若被其它套件当着（并行跑验收时会撞），自动退到 41890-41899，
// 仍然只监听 127.0.0.1、绝不出网。端口号打印在输出里，不静默。
// 假 CF 用**系统分配的私有端口**（listen(0)）：既不会撞别人的套件，也不会有别人的网关
// 往我这个 mock 里写 KV（那会把 PUT 计数和旧值串掉 —— 并发矩阵里 44/46 就是这么来的）。
// MOCK_ID 是本次实例的随机 id，用于「我连的是我自己」的隔离自检。
const MOCK_ID = 'mock-' + Math.random().toString(36).slice(2, 10)
let CF_PORT = 0
let CF_BASE = ''

const BASE = path.join(os.tmpdir(), 'dsh-verify-faults-' + process.pid + '-' + Date.now())
const HOME = path.join(BASE, 'home')
const APPDATA = path.join(BASE, 'appdata')
for (const dir of [HOME, APPDATA]) fs.mkdirSync(dir, { recursive: true })
// 临时 DSH_HOME 里放自造 credentials.yaml（lib 的 cookie 签名要读 browser-session secret）
fs.writeFileSync(path.join(HOME, '.credentials.yaml'),
  'client-connection/browser-session:\n  secret: "verify-only-fake-secret-0123456789"\n')
process.env.DSH_HOME = HOME

let pass = 0
let fail = 0
let xfail = 0
let xpass = 0
let skip = 0
const chk = (name, ok, extra) => {
  ok ? pass++ : fail++
  console.log((ok ? 'ok    ' : 'FAIL  ') + name + (extra ? '  [' + String(extra).slice(0, 150) + ']' : ''))
}
// 已知缺陷：稳定复现的实现问题，单独计数（见文件头说明）。
// FAULTS_STRICT=1 时把它们按真实失败计入 exit code（发布闸门用），默认不计入。
const STRICT = process.env.FAULTS_STRICT === '1'
const expect = (name, ok, extra) => {
  if (ok) {
    xpass++
    console.log('XPASS ' + name + '  [缺陷已修复，可把 expect() 改回 chk()]' + (extra ? ' [' + String(extra).slice(0, 120) + ']' : ''))
    return
  }
  if (STRICT) {
    fail++
    console.log('FAIL  ' + name + '  [known-defect · FAULTS_STRICT=1]  [' + String(extra || '').slice(0, 130) + ']')
    return
  }
  xfail++
  console.log('XFAIL ' + name + '  [' + String(extra || '').slice(0, 150) + ']')
}
const doSkip = (name, why) => { skip++; console.log('SKIP  ' + name + '  [' + why + ']') }
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

function req(url, opts) {
  return new Promise((resolve, reject) => {
    const u = new URL(url)
    const r = http.request({
      hostname: u.hostname, port: u.port, path: u.pathname + u.search,
      method: (opts && opts.method) || 'GET',
      headers: (opts && opts.headers) || {},
      agent: false,
    }, (res) => {
      let d = ''
      res.on('data', (c) => (d += c))
      res.on('end', () => resolve({ status: res.statusCode, body: d, len: d.length }))
    })
    r.on('error', reject)
    if (opts && opts.body !== undefined) r.write(opts.body)
    r.end()
  })
}

// 会挂起的请求：超时就放弃（返回 timedOut），绝不把整个套件拖死
function reqBounded(url, opts, ms) {
  return new Promise((resolve) => {
    const u = new URL(url)
    let done = false
    const finish = (v) => { if (!done) { done = true; resolve(v) } }
    const r = http.request({
      hostname: u.hostname, port: u.port, path: u.pathname + u.search,
      method: (opts && opts.method) || 'GET', headers: (opts && opts.headers) || {}, agent: false,
    }, (res) => {
      let d = ''
      res.on('data', (c) => (d += c))
      res.on('end', () => finish({ status: res.statusCode, body: d, len: d.length }))
    })
    r.on('error', (e) => finish({ error: String((e && e.code) || e) }))
    const t = setTimeout(() => { try { r.destroy() } catch (e) {} ; finish({ timedOut: true }) }, ms)
    if (t.unref) t.unref()
    if (opts && opts.body !== undefined) r.write(opts.body)
    r.end()
  })
}

// ---- 端口占用诊断（Windows：netstat -ano + powershell 读命令行）----
// 上一轮跑挂的 mock / 网关会赖在固定端口上，若不清理就会出现「复用别人 mock 状态」的假红。
function listeningPids(port) {
  let out = ''
  try { out = execFileSync('netstat', ['-ano'], { encoding: 'utf8', timeout: 20000 }) } catch (e) { return [] }
  const pids = []
  for (const line of out.split('\n')) {
    if (line.indexOf(':' + port + ' ') < 0) continue
    const parts = line.trim().split(/\s+/)
    if (parts.length >= 5 && /LISTENING/i.test(parts[3])) pids.push(parts[4])
  }
  return pids
}
function pidCmdline(pid) {
  try {
    return String(execFileSync('powershell', ['-NoProfile', '-Command',
      "(Get-CimInstance Win32_Process -Filter 'ProcessId=" + pid + "').CommandLine"], { encoding: 'utf8', timeout: 20000 })).trim()
  } catch (e) { return '' }
}
// 只杀「本项目测试残留」（mock / 启动器 / 上一次的验收脚本），不碰无关进程
function pidAgeSec(pid) {
  // 只有「活得够久」的占用才可能是上一轮跑挂的残留；刚起的多半是别人正在跑的套件，不去动它。
  try {
    const out = String(execFileSync('powershell', ['-NoProfile', '-Command',
      "(Get-CimInstance Win32_Process -Filter 'ProcessId=" + pid + "').CreationDate.ToString('o')"], { encoding: 'utf8', timeout: 20000 })).trim()
    const t = Date.parse(out)
    return Number.isFinite(t) ? Math.round((Date.now() - t) / 1000) : -1
  } catch (e) { return -1 }
}
const STALE_ARTIFACT = /mock-cf\.mjs|launch-gw|verify-[a-z-]+\.mjs|e2e-gw\.mjs|gw-standalone\.mjs|gw-cf-test\.mjs/i
async function preflightPort(port, label) {
  // 非 Windows：没有 netstat/taskkill，硬做只会把「查不到占用者」误当成「端口空闲」，
  // 反而掩盖问题。所以显式跳过，并在调用处打印 SKIP。
  if (process.platform !== 'win32') return { ok: true, note: '非 Windows，跳过端口预检' }
  if (!listeningPids(port).length) return { ok: true, note: '空闲' }
  // 宽限：别人正跑着的套件通常几十秒内自己释放，先等（默认 20s，可用 VERIFY_PORT_WAIT_MS 调）
  const graceMs = Math.max(1000, Number(process.env.VERIFY_PORT_WAIT_MS) || 20000)
  const grace = await until(() => listeningPids(port).length === 0, graceMs, 200)
  if (grace >= 0) return { ok: true, note: '等 ' + grace + 'ms 后自然释放' }
  const killed = []
  const foreign = []
  for (const pid of listeningPids(port)) {
    const cmd = pidCmdline(pid)
    const age = pidAgeSec(pid)
    // 只清「本项目测试残留 + 已经活了 ≥120s」的：刚起的进程属于别人正在跑的套件，绝不误杀
    if (process.env.VERIFY_NO_KILL !== '1' && STALE_ARTIFACT.test(cmd) && (age < 0 || age >= 120)) {
      try {
        execFileSync('taskkill', ['/F', '/PID', pid], { timeout: 20000, stdio: 'ignore' })
        killed.push(pid + ':' + cmd.slice(0, 50))
      } catch (e) { foreign.push(pid + ' ' + cmd.slice(0, 50)) }
    } else if (STALE_ARTIFACT.test(cmd)) foreign.push(pid + ' 正在运行中的并发套件（已 ' + age + 's，不动它）')
    else foreign.push(pid + '  ' + (cmd.slice(0, 70) || '(读不到命令行)'))
  }
  if (killed.length) await until(() => listeningPids(port).length === 0, 2000, 100)
  const still = listeningPids(port)
  if (still.length) return { ok: false, note: label + ' 端口 ' + port + ' 残留 PID=' + still.join(',') + (foreign.length ? '（' + foreign.join('; ') + '）' : '') }
  return { ok: true, note: '已清理残留 ' + killed.join(',') }
}

async function pickPort(from, to, used) {
  for (let p = from; p <= to; p++) {
    if (used && used.has(p)) continue
    const ok = await new Promise((resolve) => {
      const s = net.createServer()
      s.once('error', () => resolve(false))
      s.listen(p, '127.0.0.1', () => s.close(() => resolve(true)))
    })
    if (ok) return p
  }
  throw new Error('区间 ' + from + '-' + to + ' 没有空闲端口')
}
async function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer()
    s.once('error', () => resolve(false))
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)))
  })
}
async function until(fn, limitMs, stepMs) {
  const t0 = Date.now()
  while (Date.now() - t0 < limitMs) {
    let ok = false
    try { ok = await fn() } catch (e) { ok = false }
    if (ok) return Date.now() - t0
    await wait(stepMs || 40)
  }
  return -1
}

// ============ 假 Cloudflare（可注入故障） ============
const calls = []
let mode = 'ok'
const CANARY = 'test-leak-canary-' + Math.random().toString(36).slice(2, 10)
const LONG_TEXT = 'Z'.repeat(20000)

const mockHandler = (rq, rs) => {
  let body = ''
  rq.on('data', (c) => (body += c))
  rq.on('end', () => {
    const send = (code, obj, ct) => {
      rs.writeHead(code, { 'content-type': ct || 'application/json' })
      rs.end(typeof obj === 'string' ? obj : JSON.stringify(obj))
    }
    if (rq.url.startsWith('/__mode')) { mode = new URL('http://x' + rq.url).searchParams.get('m') || 'ok'; return send(200, { mode: mode }) }
    if (rq.url === '/__calls') return send(200, { calls: calls, mode: mode, mockId: MOCK_ID })
    calls.push(rq.method + ' ' + rq.url)
    if (mode === 'hang') return // accept 但不回包：验证客户端超时
    if (mode === 'verify500text' && rq.url === '/user/tokens/verify') return send(500, LONG_TEXT, 'text/plain')
    if (mode === 'kvlist500' && rq.method === 'GET' && /\/storage\/kv\/namespaces$/.test(rq.url)) {
      return send(500, { success: false, errors: [{ code: 10000, message: LONG_TEXT }] })
    }
    if (mode === 'denyall') return send(403, { success: false, errors: [{ code: 10000, message: 'Authentication error' }] })
    if (!/^Bearer test-token/.test(String(rq.headers.authorization || ''))) {
      return send(403, { success: false, errors: [{ code: 10000, message: 'Authentication error' }] })
    }
    if (rq.url === '/user/tokens/verify') return send(200, { success: true, result: { status: 'active' } })
    if (rq.url === '/accounts') return send(200, { success: true, result: [{ id: 'acc123', name: 'Test Account' }] })
    if (rq.url === '/accounts/acc123/storage/kv/namespaces' && rq.method === 'GET') {
      return send(200, { success: true, result: [{ id: 'kv1', title: 'dsh-relay-upstream' }] })
    }
    if (rq.url === '/accounts/acc123/storage/kv/namespaces' && rq.method === 'POST') {
      return send(200, { success: true, result: { id: 'kv1' } })
    }
    const kvPut = /^\/accounts\/acc123\/storage\/kv\/namespaces\/kv1\/values\/(.+)$/.exec(rq.url)
    if (kvPut) {
      if (mode === 'kv403') return send(403, { success: false, errors: [{ code: 10000, message: 'KV write denied' }] })
      return send(200, { success: true })
    }
    if (rq.url === '/accounts/acc123/workers/scripts/dsh-relay' && rq.method === 'PUT') return send(200, { success: true, result: {} })
    if (rq.url === '/accounts/acc123/workers/scripts/dsh-relay/subdomain' && rq.method === 'POST') {
      return send(200, { success: true, result: { enabled: true } })
    }
    if (rq.url === '/accounts/acc123/workers/subdomain' && rq.method === 'GET') {
      return send(200, { success: true, result: { subdomain: 'acctexample' } })
    }
    send(404, { success: false, errors: [{ code: 7000, message: 'no route ' + rq.url }] })
  })
}
let mock = http.createServer(mockHandler)
// hang 模式会把请求挂住，测试结束时统一销毁这些 socket
const hanging = new Set()
mock.on('connection', (s) => { s.on('error', () => {}); hanging.add(s); s.on('close', () => hanging.delete(s)) })

async function tryListen(port) {
  return new Promise((resolve) => {
    const onErr = () => { mock.removeListener('listening', onOk); resolve(0) }
    const onOk = () => { mock.removeListener('error', onErr); resolve(mock.address().port) }
    mock.once('error', onErr)
    mock.once('listening', onOk)
    try { mock.listen(port, '127.0.0.1') } catch (e) { resolve(0) }
  })
}
// 起假 CF（系统分配端口）+ 隔离自检：起完 400ms 内确认「我连的是我自己起的实例」。
// 判据取「端口归属 + 实例 id」两者都对上（三选二里最硬的两条）：端口是我 listen 出来的，
// /__calls 回的 mockId 是我这次的随机 id。抢输/被别人接管就收掉重试，最多 3 次。
if (process.platform !== 'win32') console.log('SKIP 非 Windows，跳过端口预检（netstat/taskkill 不可用）')
let mockReady = false
for (let attempt = 1; attempt <= 3 && !mockReady; attempt++) {
  const bound = await tryListen(0)
  if (!bound) { await wait(300); continue }
  CF_PORT = bound
  CF_BASE = 'http://127.0.0.1:' + bound
  await wait(400)
  let seen = null
  try { seen = JSON.parse((await req(CF_BASE + '/__calls')).body) } catch (e) { seen = null }
  const mine = Boolean(seen) && seen.mockId === MOCK_ID
  // 端口归属再确认一次：这个端口现在 listen 的就是我这个进程
  const owner = mock.address() && Number(mock.address().port) === CF_PORT
  if (mine && owner) { mockReady = true; break }
  console.log('--   假 CF 隔离自检没过（attempt ' + attempt + '）：mockId=' + (seen && seen.mockId) + ' owner=' + owner + '，收掉重试')
  try { mock.close() } catch (e) {}
  await wait(500)
  if (attempt === 3) throw new Error('假 Cloudflare 3 次都没通过隔离自检（连不到自己起的实例）')
  // 重新建 server（close 过的不能再 listen）
  mock = http.createServer(mockHandler)
  mock.on('connection', (sock) => { sock.on('error', () => {}); hanging.add(sock); sock.on('close', () => hanging.delete(sock)) })
}
console.log('--   假 CF 端口 = ' + CF_PORT + '（系统分配 + 隔离自检通过，mockId=' + MOCK_ID + '）')
const setMode = async (m) => { await req(CF_BASE + '/__mode?m=' + m) }
const mockCalls = async () => JSON.parse((await req(CF_BASE + '/__calls')).body)
const kvPuts = async () => (await mockCalls()).calls.filter((c) => /^PUT /.test(c) && c.indexOf('/values/') >= 0).length

// ============ 子进程启动器 ============
const LAUNCHER = path.join(BASE, 'launch-gw.mjs')
fs.writeFileSync(LAUNCHER, [
  'import { createAccessConsole } from ' + JSON.stringify(LIB_URL),
  'const inst = createAccessConsole({',
  '  plugin: { logLevel: "debug", singleInstance: false },',
  '  gateway: { host: "127.0.0.1", port: Number(process.env.GW_PORT) },',
  '  access: { public: false, key: process.env.GW_KEY },',
  '  routes: { lan: { enabled: false }, relay: process.env.GW_RELAY_PORT ? { enabled: true, host: "127.0.0.1", port: Number(process.env.GW_RELAY_PORT) } : { enabled: false } },',
  '})',
  'await inst.start()',
  'process.stdout.write("READY " + JSON.stringify({ port: Number(process.env.GW_PORT), stateDir: inst.gateway.stateDir }) + "\\n")',
  'setInterval(function () {',
  '  const s = inst.gateway.snapshot()',
  '  process.stdout.write("SNAP " + JSON.stringify({ t: Date.now(), listening: s.gateway.listening, policy: s.gateway.policy, health: s.health }) + "\\n")',
  '}, 100)',
  'process.on("uncaughtException", function (e) { process.stdout.write("CRASH " + String((e && e.stack) || e) + "\\n") })',
  'process.on("unhandledRejection", function (e) { process.stdout.write("REJECT " + String((e && e.message) || e) + "\\n") })',
  '',
].join('\n'))

function startGateway(port, stateDir, extraEnv) {
  const env = Object.assign({}, process.env, {
    GW_PORT: String(port),
    GW_KEY: 'k-faults-0123456789abcdef',
    DSH_WEB_REMOTE_STATE: stateDir,
    DSH_HOME: HOME,
    USERPROFILE: HOME,
    APPDATA: APPDATA,
    CF_API_BASE: CF_BASE,
    CLOUDFLARE_API_TOKEN: '',
    DSH_WEB_REMOTE_HEALTH_MS: '600000',
    DSH_WEB_REMOTE_SYNC_MS: '600000',
    DSH_WEB_REMOTE_SELF_PROBE_MS: '300',
    DSH_WEB_REMOTE_PORT_RETRY_BASE_MS: '100',
  }, extraEnv || {})
  const child = spawn(process.execPath, [LAUNCHER], { stdio: ['ignore', 'pipe', 'pipe'], env: env })
  const box = { child: child, snaps: [], err: '', out: '', crash: '', ready: null, buf: '' }
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    box.buf += chunk
    const lines = box.buf.split('\n')
    box.buf = lines.pop()
    for (const line of lines) {
      if (line.startsWith('SNAP ')) { try { box.snaps.push(JSON.parse(line.slice(5))) } catch (e) {} }
      else if (line.startsWith('READY ')) { try { box.ready = JSON.parse(line.slice(6)); box.readyAt = Date.now() } catch (e) {} }
      else if (line.startsWith('CRASH ')) box.crash = line.slice(6)
    }
  })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (c) => { box.err += String(c).slice(0, 4000) })
  return box
}
async function killGateway(box) {
  if (!box || !box.child || box.child.exitCode !== null) return
  box.child.kill()
  const gone = await until(() => box.child.exitCode !== null, 3000, 30)
  if (gone < 0) { try { box.child.kill('SIGKILL') } catch (e) {} }
}
const lastSnap = (box) => (box && box.snaps.length ? box.snaps[box.snaps.length - 1] : null)
function seedState(dir, files) {
  fs.mkdirSync(dir, { recursive: true })
  for (const k of Object.keys(files || {})) fs.writeFileSync(path.join(dir, k), files[k])
  return dir
}
function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch (e) { return null } }

const used = new Set()
let boxMain = { child: null, snaps: [], err: '', crash: '' }
let boxHang = { child: null, snaps: [], err: '', crash: '' }
let boxHole = { child: null, snaps: [], err: '', crash: '' }
let boxRelay = { child: null, snaps: [], err: '', crash: '' }
let blackhole = null
let relayHolder = null
let stateROPath = ''
const H = { 'x-dsh-panel': '1' }
const JSONH = { 'content-type': 'application/json', 'x-dsh-panel': '1' }

try {
  // ===================== 母网关（同步 + 卡片动作都用它） =====================
  const portMain = await pickPort(41796, 41808, used); used.add(portMain)
  const stateMain = seedState(path.join(BASE, 'state-main'), {
    'cf-token.txt': 'test-token-abc',
    'cf-account.txt': 'acc123',
    'cf-kv.txt': 'kv1',
    'primary.txt': 'https://start.trycloudflare.com',
  })
  boxMain = startGateway(portMain, stateMain, { DSH_WEB_REMOTE_SYNC_MS: '200' })
  await until(() => Boolean(boxMain.ready), 10000, 40)
  chk('母网关起来（' + portMain + '，public=false + 显式 key）', Boolean(boxMain.ready), boxMain.ready ? 'READY' : (boxMain.err || boxMain.out).slice(0, 140))

  const cardsMain = async () => JSON.parse((await req('http://127.0.0.1:' + portMain + '/api/access/cards', { headers: H })).body)
  const actMain = async (fields, rawBody) => {
    const body = rawBody === undefined ? JSON.stringify({ fields: fields || {} }) : rawBody
    const t0 = Date.now()
    const r = await req('http://127.0.0.1:' + portMain + '/api/access/card/cf-fixed/next', { method: 'POST', headers: JSONH, body: body })
    return Object.assign({ ms: Date.now() - t0 }, r)
  }

  // ===================== 8. 隧道同步吃脏数据 =====================
  const pfile = path.join(stateMain, 'primary.txt')
  const writePrimary = (v) => fs.writeFileSync(pfile, v)
  const syncState = () => readJson(path.join(stateMain, 'kv-sync.json'))

  await until(async () => syncState() !== null, 4000, 50) // 首次同步把合法地址写进 KV
  const base8 = await kvPuts()
  writePrimary('')
  await wait(700)
  const dirtyEmpty = (await kvPuts()) - base8
  writePrimary('ftp://not-a-tunnel')
  await wait(700)
  const dirtyFtp = (await kvPuts()) - base8 - dirtyEmpty
  writePrimary('x'.repeat(20480)) // 超长垃圾（不以 http 开头）
  await wait(700)
  const dirtyJunk = (await kvPuts()) - base8 - dirtyEmpty - dirtyFtp
  chk('脏 primary（空串 / ftp:// / 20KB 垃圾）一律不同步',
    dirtyEmpty === 0 && dirtyFtp === 0 && dirtyJunk === 0,
    'put增量=' + [dirtyEmpty, dirtyFtp, dirtyJunk].join('/'))

  const before20 = await kvPuts()
  writePrimary('https://' + 'q'.repeat(20480)) // 形如地址但要 20KB
  await wait(700)
  const put20 = (await kvPuts()) - before20
  const kv20 = syncState()
  // D4 已修：形状校验（≤2048 / 无空白 / 单行 http(s)）落地后，超长值既不写 KV，也会在 kv-sync 里留下 INVALID_TUNNEL_VALUE
  chk('超长（20KB）形如 https 的值被拒：不写 KV 且 kv-sync 记 INVALID_TUNNEL_VALUE',
    put20 === 0 && String((kv20 && kv20.error) || '') === 'INVALID_TUNNEL_VALUE',
    'put增量=' + put20 + ' kv-sync=' + JSON.stringify(kv20 || {}).slice(0, 90))

  const before2l = await kvPuts()
  writePrimary('https://a.trycloudflare.com\nhttps://b.trycloudflare.com')
  await wait(700)
  const put2l = (await kvPuts()) - before2l
  const kv2l = syncState()
  chk('含换行的两行地址被拒：不写 KV 且 kv-sync 记 INVALID_TUNNEL_VALUE',
    put2l === 0 && String((kv2l && kv2l.error) || '') === 'INVALID_TUNNEL_VALUE',
    'put增量=' + put2l + ' kv-sync=' + JSON.stringify(kv2l || {}).slice(0, 90))

  const beforeOk = await kvPuts()
  writePrimary('https://good.trycloudflare.com')
  await wait(700)
  const putOk = (await kvPuts()) - beforeOk
  chk('随后写入合法地址仍能正常同步一次', putOk === 1 && String(syncState().value) === 'https://good.trycloudflare.com',
    'put增量=' + putOk + ' value=' + (syncState() ? syncState().value : '?'))
  chk('脏数据期间网关没崩', boxMain.child.exitCode === null && !boxMain.crash, boxMain.crash || 'alive')

  // ===================== 9. KV 403 → 失败落盘 → 恢复 =====================
  await setMode('kv403')
  writePrimary('https://kv403.trycloudflare.com')
  const failed9 = await until(() => { const s = syncState(); return Boolean(s && s.ok === false && s.error) }, 4000, 50)
  const cards92 = await cardsMain()
  const cf92 = (cards92.cards || []).find((c) => c.id === 'cf-fixed')
  chk('KV 写 403 时 kv-sync.json 记 ok=false + 原因', failed9 >= 0, JSON.stringify(syncState() || {}).slice(0, 120))
  chk('KV 写 403 时 cf-fixed 卡片提示「已失效」', /已失效/.test(String(cf92.note || '')), cf92 && cf92.note)
  await setMode('ok')
  const recovered = await until(() => { const s = syncState(); return Boolean(s && s.ok === true && s.value === 'https://kv403.trycloudflare.com') }, 4000, 50)
  chk('mock 恢复 200 后下一轮重试即变 ok', recovered >= 0, JSON.stringify(syncState() || {}).slice(0, 120))

  // ===================== 1. 坏 token（403） =====================
  await setMode('denyall')
  const r1 = await actMain({ token: 'test-token-abc' })
  const j1 = (() => { try { return JSON.parse(r1.body) } catch (e) { return {} } })()
  chk('上游 403 → 结构化失败（CF_AUTH/NEED_LOGIN），不是 5xx',
    r1.status < 500 && j1.ok === false && (j1.code === 'CF_AUTH' || j1.code === 'NEED_LOGIN'),
    'status=' + r1.status + ' code=' + j1.code)
  chk('失败 message 是给人看的中文短句（不夹上游原文）',
    typeof j1.message === 'string' && j1.message.length > 4 && j1.message.length <= 512 && /Token|Worker|权限|令牌/.test(j1.message),
    String(j1.message || '').slice(0, 80))
  chk('坏 token 之后网关进程仍存活', boxMain.child.exitCode === null && !boxMain.crash, boxMain.crash || 'alive')

  // ===================== 2. 上游 500 =====================
  await setMode('verify500text')
  const r2 = await actMain({ token: 'test-token-abc' })
  const j2 = (() => { try { return JSON.parse(r2.body) } catch (e) { return {} } })()
  chk('verify 500（纯文本 20KB）→ 结构化失败且 message 被截断',
    r2.status < 500 && j2.ok === false && String(j2.message || '').length <= 512 && String(r2.body).indexOf(LONG_TEXT) < 0,
    'status=' + r2.status + ' code=' + j2.code + ' msgLen=' + String(j2.message || '').length)

  await setMode('kvlist500')
  const r2b = await reqBounded('http://127.0.0.1:' + portMain + '/api/access/card/cf-fixed/next', { method: 'POST', headers: JSONH, body: JSON.stringify({ fields: { token: 'test-token-abc' } }) }, 8000)
  const j2b = (() => { try { return JSON.parse(r2b.body || '{}') } catch (e) { return {} } })()
  chk('上游 JSON 错误体被截断（≤300 字符 + …），不原样回显 20KB 原文',
    String(j2b.message || '').length <= 300 && String(r2b.body || '').indexOf(LONG_TEXT) < 0,
    'status=' + r2b.status + ' code=' + j2b.code + ' msgLen=' + String(j2b.message || '').length + ' bodyLen=' + r2b.len)

  // ===================== 4. token 不泄漏（三处） =====================
  await setMode('denyall')
  const rLeak = await actMain({ token: CANARY })
  const leakBody = String(rLeak.body || '')
  chk('失败响应体里没有 token 明文', leakBody.indexOf(CANARY) < 0, leakBody.slice(0, 90))
  const healthLeak = await req('http://127.0.0.1:' + portMain + '/api/access/health', { headers: H })
  chk('/api/access/health 里没有 token 明文',
    healthLeak.body.indexOf(CANARY) < 0 && healthLeak.body.indexOf(CANARY.slice(0, 8)) < 0,
    'healthLen=' + healthLeak.len)

  // ===================== 5. fields 畸形 =====================
  await setMode('ok')
  const malformed = [
    ['非 JSON body（not-json）', 'not-json'],
    ['fields 为 null', '{"fields":null}'],
    ['fields.token 为数组', '{"fields":{"token":["a","b"]}}'],
    ['10KB 超长 token', JSON.stringify({ fields: { token: 'test-token-' + 'A'.repeat(10240) } })],
    ['含 <img onerror> 的 token', JSON.stringify({ fields: { token: '<img src=x onerror=alert(1)>' } })],
    ['含 CRLF 的 token', JSON.stringify({ fields: { token: 'test-token-abc\r\nX-Injected: 1' } })],
  ]
  for (const [label, body] of malformed) {
    let res = null
    try { res = await reqBounded('http://127.0.0.1:' + portMain + '/api/access/card/cf-fixed/next', { method: 'POST', headers: JSONH, body: body }, 8000) } catch (e) { res = { error: String(e.message) } }
    let parsed = null
    try { parsed = JSON.parse(res.body) } catch (e) {}
    chk('畸形输入「' + label + '」→ 非 5xx 且返回 JSON',
      Boolean(res) && !res.timedOut && !res.error && res.status < 500 && parsed !== null && typeof parsed === 'object',
      res && (res.status || res.error || 'timedOut'))
  }

  // ===================== 6. 缺 x-dsh-panel =====================
  const cardsNoHead = await req('http://127.0.0.1:' + portMain + '/api/access/cards')
  const cardsHead = await req('http://127.0.0.1:' + portMain + '/api/access/cards', { headers: H })
  const healthNoHead = await req('http://127.0.0.1:' + portMain + '/api/access/health')
  const healthHead = await req('http://127.0.0.1:' + portMain + '/api/access/health', { headers: H })
  // D1 已修：cards 与 health 走同一个面板闸（本机回环 + x-dsh-panel + 回环 Origin）
  let noHeadJson = null
  try { noHeadJson = JSON.parse(cardsNoHead.body) } catch (e) {}
  chk('/api/access/cards 缺 x-dsh-panel 返回 401 且 body 是结构化 {error,reason}',
    cardsNoHead.status === 401 && Boolean(noHeadJson) && Boolean(noHeadJson.error) && Boolean(noHeadJson.reason),
    'status=' + cardsNoHead.status + ' body=' + String(cardsNoHead.body).slice(0, 90))
  chk('/api/access/health 缺 x-dsh-panel 被拒（401）', healthNoHead.status === 401, 'status=' + healthNoHead.status)
  chk('带 x-dsh-panel 时 cards / health 都是 200', cardsHead.status === 200 && healthHead.status === 200,
    cardsHead.status + '/' + healthHead.status)
  const keyInBody = cardsNoHead.body.indexOf('k-faults-0123456789abcdef') >= 0
  chk('无凭据读不到 cards（也就读不到 access key 明文）', !keyInBody, 'keyInNoHeadBody=' + keyInBody + ' noHeadLen=' + cardsNoHead.len)
  // 私密模式（public=false）下，即使带面板头，响应体里也不该出现完整钥匙
  const headKeyInBody = cardsHead.body.indexOf('k-faults-0123456789abcdef') >= 0
  chk('public=false 时连面板响应体也不含完整 access key', cardsHead.status === 200 && !headKeyInBody,
    'status=' + cardsHead.status + ' keyInHeadBody=' + headKeyInBody + ' len=' + cardsHead.len)
  // 卡片动作同样要面板头，否则任何人都能借本机已存 token 重新部署 Worker
  const actNoHead = await req('http://127.0.0.1:' + portMain + '/api/access/card/cf-fixed/next', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fields: {} }) })
  let actNoHeadJson = null
  try { actNoHeadJson = JSON.parse(actNoHead.body) } catch (e) {}
  chk('POST /api/access/card/*/next 缺 x-dsh-panel 返回 401', actNoHead.status === 401 && Boolean(actNoHeadJson && actNoHeadJson.error),
    'status=' + actNoHead.status + ' body=' + String(actNoHead.body).slice(0, 80))
  // 跨站 Origin 即使带了 x-dsh-panel 也不放行（防「有头就放行」被浏览器跨站利用）
  const evilOrigin = await req('http://127.0.0.1:' + portMain + '/api/access/cards', { headers: { 'x-dsh-panel': '1', origin: 'https://evil.example' } })
  chk('带 x-dsh-panel 但 Origin=https://evil.example 仍被拒（401/403）', evilOrigin.status === 401 || evilOrigin.status === 403,
    'status=' + evilOrigin.status + ' body=' + String(evilOrigin.body).slice(0, 80))

  // ===================== 7. 并发 =====================
  const t7 = Date.now()
  const jobs = []
  for (let i = 0; i < 20; i++) jobs.push(req('http://127.0.0.1:' + portMain + '/api/access/cards', { headers: H }))
  for (let i = 0; i < 10; i++) jobs.push(req('http://127.0.0.1:' + portMain + '/api/access/card/relay/next', { method: 'POST', headers: JSONH, body: JSON.stringify({ fields: {} }) }))
  const settled = await Promise.allSettled(jobs)
  const wall7 = Date.now() - t7
  const bad7 = settled.filter((s) => s.status !== 'fulfilled' || !s.value || s.value.status >= 500).length
  chk('20 并发 GET cards + 10 并发 POST 卡动作：无 5xx、无拒绝、墙钟 < 2s',
    bad7 === 0 && wall7 < 2000, 'bad=' + bad7 + ' wall=' + wall7 + 'ms')

  // ===================== 3. 上游永不响应（独立网关） =====================
  await setMode('hang')
  const portHang = await pickPort(41809, 41814, used); used.add(portHang)
  boxHang = startGateway(portHang, seedState(path.join(BASE, 'state-hang'), { 'primary.txt': 'https://hang-fixture.trycloudflare.com' }), { DSH_WEB_REMOTE_SYNC_MS: '600000' })
  await until(() => Boolean(boxHang.ready), 10000, 40)
  const t3 = Date.now()
  const r3 = await reqBounded('http://127.0.0.1:' + portHang + '/api/access/card/cf-fixed/next', { method: 'POST', headers: JSONH, body: JSON.stringify({ fields: { token: 'test-token-abc' } }) }, 8000)
  const ms3 = Date.now() - t3
  // D2 已修：cf() 带 AbortSignal.timeout(8000)，cf-fixed 整段还有 7s 兜底闸
  let hangJson = null
  try { hangJson = JSON.parse(r3.body || '{}') } catch (e) {}
  chk('上游挂起时卡动作 8s 内返回可读失败（CF_TIMEOUT）',
    !r3.timedOut && ms3 < 8000 && Boolean(hangJson) && hangJson.ok === false && hangJson.code === 'CF_TIMEOUT' && /Cloudflare|超时|无响应/.test(String(hangJson.message || '')),
    'ms=' + ms3 + ' status=' + r3.status + ' code=' + (hangJson && hangJson.code) + ' msg=' + String((hangJson && hangJson.message) || '').slice(0, 60))
  await setMode('ok')
  const aliveHang = await reqBounded('http://127.0.0.1:' + portHang + '/api/access/cards', { headers: H }, 3000)
  chk('挂起请求不影响网关其它接口（cards 仍 200）', aliveHang.status === 200, 'status=' + aliveHang.status)
  await killGateway(boxHang)

  // ===================== 10. /api/access/self 黑洞 =====================
  const portHole = await pickPort(41815, 41818, used); used.add(portHole)
  const holeSockets = new Set()
  // accept 但不回包：网关的退避重试会不停连上来，所以收尾必须先杀网关再销毁这些 socket
  blackhole = net.createServer((sock) => { sock.on('error', () => {}); holeSockets.add(sock); sock.on('close', () => holeSockets.delete(sock)) })
  await new Promise((res, rej) => { blackhole.once('error', rej); blackhole.listen(portHole, '127.0.0.1', res) })
  boxHole = startGateway(portHole, seedState(path.join(BASE, 'state-hole'), {}), { DSH_WEB_REMOTE_SYNC_MS: '600000' })
  await until(() => Boolean(boxHole.ready), 8000, 40)
  const holeStart = Date.now()
  const judge = await until(() => {
    const s = lastSnap(boxHole)
    return Boolean(s && s.policy && s.policy.state === 'occupied-foreign')
  }, 5000, 50)
  chk('探测黑洞时在 selfProbeTimeout 内放弃并判 occupied-foreign',
    judge >= 0 && judge < 3000,
    'judgedIn=' + (judge >= 0 ? judge + 'ms' : '超时') + ' state=' + (lastSnap(boxHole) ? lastSnap(boxHole).policy.state : '?'))
  chk('黑洞探测不会把启动拖死（start() 已返回、进程无 CRASH）',
    Boolean(boxHole.ready) && boxHole.child.exitCode === null && !boxHole.crash,
    'ready=' + Boolean(boxHole.ready) + ' crash=' + (boxHole.crash || 'none'))
  await killGateway(boxHole)
  for (const s of holeSockets) { try { s.destroy() } catch (e) {} }
  holeSockets.clear()
  try { blackhole.close() } catch (e) {}
  blackhole = null

  // ===================== 11. relay 端口被外部占用 =====================
  const portRelayGw = await pickPort(41819, 41822, used); used.add(portRelayGw)
  const portRelay = await pickPort(41823, 41826, used); used.add(portRelay)
  relayHolder = http.createServer((rq, rs) => { rs.writeHead(200); rs.end('not-the-relay') })
  await new Promise((res, rej) => { relayHolder.once('error', rej); relayHolder.listen(portRelay, '127.0.0.1', res) })
  boxRelay = startGateway(portRelayGw, seedState(path.join(BASE, 'state-relay'), {}), { GW_RELAY_PORT: String(portRelay), DSH_WEB_REMOTE_SYNC_MS: '600000' })
  await until(() => Boolean(boxRelay.ready), 10000, 40)
  const cardsRelay = JSON.parse((await req('http://127.0.0.1:' + portRelayGw + '/api/access/cards', { headers: H })).body)
  const healthRelay = JSON.parse((await req('http://127.0.0.1:' + portRelayGw + '/api/access/health', { headers: H })).body)
  const relayCard = (cardsRelay.cards || []).find((c) => c.id === 'relay')
  chk('relay 端口被占不影响主端口监听与 cards', cardsRelay.ok === true && cardsRelay.gateway.listening === true && cardsRelay.gateway.port === portRelayGw,
    'listening=' + cardsRelay.gateway.listening + ' port=' + cardsRelay.gateway.port)
  chk('卡片/health 如实反映 relay 未就绪',
    healthRelay.health.relayListening === false && Boolean(relayCard) && relayCard.action.terminal === false,
    'health.relayListening=' + healthRelay.health.relayListening + ' relayCard.terminal=' + (relayCard && relayCard.action.terminal))
  chk('占位服务仍持有 relay 端口（没被硬抢）', relayHolder.listening === true, portRelay + ' still held')
  await new Promise((res) => relayHolder.close(res)); relayHolder = null
  await killGateway(boxRelay)

  // ===================== 12. 反复起停 5 次（同端口） =====================
  const portCycle = await pickPort(41827, 41830, used); used.add(portCycle)
  const stateCycle = path.join(BASE, 'state-cycle')
  fs.mkdirSync(stateCycle, { recursive: true })
  process.env.DSH_WEB_REMOTE_STATE = stateCycle
  process.env.CF_API_BASE = CF_BASE
  process.env.DSH_WEB_REMOTE_SYNC_MS = '600000'
  process.env.DSH_WEB_REMOTE_HEALTH_MS = '600000'
  const { createAccessConsole } = await import(LIB_URL)
  let bindFails = 0
  let releaseFails = 0
  let lingeringListen = 0
  const listeningTrail = []
  for (let i = 0; i < 5; i++) {
    const inst = createAccessConsole({
      plugin: { logLevel: 'error', singleInstance: false },
      gateway: { host: '127.0.0.1', port: portCycle },
      access: { public: true },
      routes: { lan: { enabled: false }, relay: { enabled: false } },
    })
    await inst.start()
    if (!(inst.gateway.server && inst.gateway.server.listening)) bindFails++
    await inst.stop()
    if (!(await portFree(portCycle))) releaseFails++
    // Windows: close 之后 TIME_WAIT 不算占用，但 netstat 里还有 LISTENING 就是没关干净
    const residual = await until(() => listeningPids(portCycle).length === 0, 2000, 100)
    const left = listeningPids(portCycle)
    if (residual < 0 || left.length) lingeringListen++
    listeningTrail.push(left.length + (residual >= 0 ? '@' + residual + 'ms' : '@timeout'))
  }
  chk('同端口反复起停 5 次：每次都能绑上', bindFails === 0, portCycle + ' 失败次数=' + bindFails)
  chk('每次 stop() 后端口立即释放（bind 探测可重新绑上）', releaseFails === 0, '释放失败次数=' + releaseFails)
  chk('每次 stop() 后 netstat 里没有该端口的 LISTENING 残留',
    lingeringListen === 0, '第 ' + portCycle + ' 端口：' + listeningTrail.join(' / '))

  // ===================== 13. 状态目录不可写 =====================
  const stateRO = path.join(BASE, 'state-ro')
  fs.mkdirSync(stateRO, { recursive: true })
  stateROPath = stateRO
  const user = (() => { try { return os.userInfo().username } catch (e) { return '' } })()
  let roReady = false
  try {
    execFileSync('icacls', [stateRO, '/deny', user + ':(W)'], { timeout: 15000, stdio: 'ignore' })
    try {
      fs.writeFileSync(path.join(stateRO, '.probe'), 'x')
      roReady = false // 竟然还能写 → 平台不配合，跳过
    } catch (e) { roReady = true }
    try { fs.rmSync(path.join(stateRO, '.probe'), { force: true }) } catch (e) {}
  } catch (e) { roReady = false }

  if (!roReady) {
    doSkip('状态目录不可写（icacls 拒绝写未生效）→ 启动与卡片动作不崩', '当前平台/权限不支持制造只读目录')
  } else {
    await setMode('ok')
    process.env.DSH_WEB_REMOTE_STATE = stateRO
    let roInst = null
    let roErr = ''
    try {
      roInst = createAccessConsole({
        plugin: { logLevel: 'error', singleInstance: false },
        gateway: { host: '127.0.0.1', port: portCycle },
        access: { public: true },
        routes: { lan: { enabled: false }, relay: { enabled: false } },
      })
      await roInst.start()
    } catch (e) { roErr = String((e && e.message) || e) }
    const roListening = Boolean(roInst && roInst.gateway.server && roInst.gateway.server.listening)
    chk('只读状态目录下网关仍能启动（不崩）', roErr === '' && roListening, roErr || ('listening=' + roListening))
    let roCards = null
    try { roCards = await req('http://127.0.0.1:' + portCycle + '/api/access/cards', { headers: H }) } catch (e) {}
    chk('只读状态目录下 cards 仍 200 且是合法 JSON',
      Boolean(roCards) && roCards.status === 200 && (() => { try { return JSON.parse(roCards.body).ok === true } catch (e) { return false } })(),
      roCards ? 'status=' + roCards.status : 'no response')
    const roAct = await reqBounded('http://127.0.0.1:' + portCycle + '/api/access/card/cf-fixed/next', { method: 'POST', headers: JSONH, body: JSON.stringify({ fields: { token: 'test-token-abc' } }) }, 15000)
    const roActJson = (() => { try { return JSON.parse(roAct.body || '{}') } catch (e) { return null } })()
    chk('只读状态目录下卡片动作仍是可读 JSON（不抛未捕获异常）',
      Boolean(roActJson) && typeof roActJson.message === 'string' && roActJson.message.length > 0,
      roActJson ? 'ok=' + roActJson.ok + ' code=' + roActJson.code : String(roAct.error || roAct.status))
    const roTokenOnDisk = (() => { try { return fs.readFileSync(path.join(stateRO, 'cf-token.txt'), 'utf8').trim() } catch (e) { return '' } })()
    // D5 已修：关键文件没落盘时返回 partial + code=STATE_WRITE_FAILED + 「配置未落盘」，不再谎报纯成功
    const roHonest = Boolean(roActJson) && (
      roActJson.ok === false ||
      (roActJson.ok === true && roActJson.partial === true && roActJson.code === 'STATE_WRITE_FAILED' && /配置未落盘/.test(String(roActJson.message || '')))
    )
    chk('写盘失败不再谎报成功：返回 ok=false 或 partial+STATE_WRITE_FAILED+「配置未落盘」',
      roHonest,
      'ok=' + (roActJson && roActJson.ok) + ' code=' + (roActJson && roActJson.code) + ' msg=' + String((roActJson && roActJson.message) || '').slice(0, 60) + ' cf-token.txt=' + (roTokenOnDisk || '(未写入)'))
    try { await roInst.stop() } catch (e) {}
    try { execFileSync('icacls', [stateRO, '/remove:d', user], { timeout: 15000, stdio: 'ignore' }) } catch (e) {}
  }

  // ===================== 4（续）. access.log 里没有 token 明文 =====================
  await wait(2600) // logger 2s 一次落盘
  let logText = ''
  try { logText = fs.readFileSync(path.join(stateMain, 'access.log'), 'utf8') } catch (e) { logText = '(no log: ' + e.code + ')' }
  chk('access.log 里没有 token 明文',
    logText.indexOf(CANARY) < 0 && logText.indexOf('test-token-abc') < 0,
    'logBytes=' + logText.length + ' canary=' + (logText.indexOf(CANARY) >= 0) + ' token=' + (logText.indexOf('test-token-abc') >= 0))

  // ===================== 收尾自清场：假 CF 关掉后端口必须真的放开 =====================
  try { mock.close() } catch (e) {}
  const cfFreed = await until(() => listeningPids(CF_PORT).length === 0, 2000, 100)
  chk('假 CF 关闭后 ' + CF_PORT + ' 端口在 2s 内释放（下一轮不会撞残留）', cfFreed >= 0,
    cfFreed >= 0 ? cfFreed + 'ms' : '仍被占：PID=' + listeningPids(CF_PORT).join(','))
} catch (e) {
  fail++
  console.log('FAIL  测试异常 :: ' + String((e && e.stack) || e).slice(0, 500))
} finally {
  await killGateway(boxMain)
  await killGateway(boxHang)
  await killGateway(boxHole)
  await killGateway(boxRelay)
  if (blackhole) { try { blackhole.close() } catch (e) {} }
  if (relayHolder) { try { relayHolder.close() } catch (e) {} }
  if (stateROPath) {
    // 万一中途异常，别把只读 ACL 留在临时目录上（否则 rm -rf 清不掉）
    try { (await import('node:child_process')).execFileSync('icacls', [stateROPath, '/remove:d', (() => { try { return os.userInfo().username } catch (e) { return '' } })()], { timeout: 15000, stdio: 'ignore' }) } catch (e) {}
  }
  for (const s of hanging) { try { s.destroy() } catch (e) {} }
  try { mock.close() } catch (e) {}
  try { fs.rmSync(BASE, { recursive: true, force: true }) } catch (e) {}
}

if (xfail) console.log('\nKNOWN-DEFECTS xfail=' + xfail + (xpass ? ' xpass=' + xpass : '') + (skip ? ' skip=' + skip : '') +
  '（详见 output 的「实测缺陷」段；要按真实失败计入 exit code 请用 FAULTS_STRICT=1）')
else if (skip) console.log('\nNOTE skip=' + skip)
console.log('\nSUMMARY total=' + (pass + fail) + ' pass=' + pass + ' fail=' + fail + (skip ? ' skipped=' + skip : ''))
if (skip) console.log('注意：' + skip + ' 条断言未真跑（看上面的 SKIP 行）')
process.exit(fail ? 1 : 0)
