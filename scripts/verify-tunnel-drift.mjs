// dsh-web-remote / scripts/verify-tunnel-drift.mjs
// 验收：隧道地址漂移自动同步（FR-3.2 / FR-3.3 / 契约 C）
//   1) primary.txt 从 a → b：≤1s 内把 b PUT 进 KV，且只写一次
//   2) 再写同一个 b：一次都不再写（去重，不能每 200ms 打一次 Cloudflare）
//   3) b → c：再写一次；/api/access/health 的 sync.value 与 tunnel.value 都是 c；cards 的 cf-fixed.link 也是 c
//   4) 只有 primary.txt、没有 cf 三件套：一次网络请求都不许发
//   5) mock 回 403：kv-sync.json 落 ok=false，cf-fixed 卡片 note 出现「已失效」
// 全程离线：Cloudflare 一律走 scripts/mock-cf.mjs（CF_API_BASE=http://127.0.0.1:41903）。
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const LIB_URL = new URL('../lib/index.js', import.meta.url).href
// spawn 要的是真实文件路径，不是 file:// URL（Windows 下 URL 会当成模块名去找）
const MOCK_FILE = path.join(fileURLToPath(new URL('..', import.meta.url)), 'scripts', 'mock-cf.mjs')
// 假 CF 首选 41903（项目约定）；被别的套件占着就自动换 41890-41899 并打印实际端口，
// 绝不复用别人的 mock 状态（PUT 计数/旧值会被串）。
let CF_PORT = 41903
let CF_BASE = 'http://127.0.0.1:' + CF_PORT
const BASE = path.join(os.tmpdir(), 'dsh-verify-tunnel-drift-' + process.pid + '-' + Date.now())
const HOME = path.join(BASE, 'home')
fs.mkdirSync(HOME, { recursive: true })
fs.writeFileSync(path.join(HOME, '.credentials.yaml'),
  'client-connection/browser-session:\n  secret: "verify-only-fake-secret-0123456789"\n')

let pass = 0
let skipped = 0
let fail = 0
const chk = (name, ok, extra) => {
  ok ? pass++ : fail++
  console.log((ok ? 'ok   ' : 'FAIL ') + name + (extra ? '  [' + String(extra).slice(0, 120) + ']' : ''))
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

function req(url, opts) {
  return new Promise((resolve, reject) => {
    const u = new URL(url)
    const r = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      method: (opts && opts.method) || 'GET',
      headers: (opts && opts.headers) || {},
      agent: false,
      timeout: 4000,
    }, (res) => {
      let d = ''
      res.on('data', (c) => (d += c))
      res.on('end', () => resolve({ status: res.statusCode, body: d }))
    })
    r.on('error', reject)
    r.on('timeout', () => { try { r.destroy(new Error('ETIMEDOUT')) } catch (e) {} })
    r.end()
  })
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

async function until(fn, limitMs, stepMs) {
  const t0 = Date.now()
  while (Date.now() - t0 < limitMs) {
    let ok = false
    try { ok = await fn() } catch (e) { ok = false }
    if (ok) return Date.now() - t0
    await wait(stepMs || 30)
  }
  return -1
}

const LAUNCHER = path.join(BASE, 'launch-gw.mjs')
fs.writeFileSync(LAUNCHER, [
  'import { createAccessConsole } from ' + JSON.stringify(LIB_URL),
  'const port = Number(process.env.GW_PORT)',
  'const inst = createAccessConsole({',
  '  plugin: { logLevel: "info", singleInstance: false },',
  '  gateway: { host: "127.0.0.1", port: port },',
  '  access: { key: "k-verify-tunnel-drift-0123456789" },',
  '  routes: { lan: { enabled: false }, relay: { enabled: false } },',
  '})',
  'await inst.start()',
  'process.stdout.write("READY " + JSON.stringify({ port: port, stateDir: inst.gateway.stateDir }) + "\\n")',
  'setInterval(function () {',
  '  const s = inst.gateway.snapshot()',
  '  process.stdout.write("SNAP " + JSON.stringify({ t: Date.now(), sync: s.sync, policy: s.gateway.policy }) + "\\n")',
  '}, 80)',
  '',
].join('\n'))

function startGateway(port, stateDir) {
  const child = spawn(process.execPath, [LAUNCHER], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: Object.assign({}, process.env, {
      GW_PORT: String(port),
      DSH_WEB_REMOTE_STATE: stateDir,
      DSH_HOME: HOME,
      CF_API_BASE: CF_BASE,
      CLOUDFLARE_API_TOKEN: '',
      APPDATA: path.join(BASE, 'appdata'),
      DSH_WEB_REMOTE_SYNC_MS: '200',
      DSH_WEB_REMOTE_HEALTH_MS: '600000',
    }),
  })
  const box = { child: child, snap: null, ready: null, err: '', buf: '' }
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    box.buf += chunk
    const lines = box.buf.split('\n')
    box.buf = lines.pop()
    for (const line of lines) {
      if (line.startsWith('SNAP ')) { try { box.snap = JSON.parse(line.slice(5)) } catch (e) {} }
      else if (line.startsWith('READY ')) { try { box.ready = JSON.parse(line.slice(6)) } catch (e) {} }
    }
  })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (c) => { box.err += String(c).slice(0, 3000) })
  return box
}

async function killGateway(box) {
  if (!box || !box.child || box.child.exitCode !== null) return
  box.child.kill()
  const gone = await until(() => box.child.exitCode !== null, 3000, 30)
  if (gone < 0) { try { box.child.kill('SIGKILL') } catch (e) {} }
}

function seedState(dir, files) {
  fs.mkdirSync(dir, { recursive: true })
  for (const name of Object.keys(files)) fs.writeFileSync(path.join(dir, name), files[name])
  return dir
}
function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch (e) { return null }
}
async function mockCalls() {
  const r = await req(CF_BASE + '/__calls')
  return JSON.parse(r.body)
}
function putCount(calls, key) {
  return (calls || []).filter((c) => /^PUT /.test(c) && c.indexOf('/values/' + key) >= 0).length
}
function otherCalls(calls) {
  return (calls || []).filter((c) => c.indexOf('/__calls') < 0)
}

// ---- 端口占用诊断 + 起跑自检（Windows：netstat -ano / powershell 读命令行）----
// 上一轮跑挂的 mock 会赖在 41903：若不清掉，本脚本要么撞 EADDRINUSE 假红，要么连到旧 mock 上
// 读到上一轮的 PUT 次数和旧值（docs-eng 那轮就是这么假红的）。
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
// 只清「本项目测试残留」（mock / 启动器 / 上一次的验收脚本），不动无关进程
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
      try { execFileSync('taskkill', ['/F', '/PID', pid], { timeout: 20000, stdio: 'ignore' }); killed.push(pid + ':' + cmd.slice(0, 50)) }
      catch (e) { foreign.push(pid + ' ' + cmd.slice(0, 50)) }
    } else if (STALE_ARTIFACT.test(cmd)) foreign.push(pid + ' 正在运行中的并发套件（已 ' + age + 's，不动它）')
    else foreign.push(pid + '  ' + (cmd.slice(0, 70) || '(读不到命令行)'))
  }
  if (killed.length) await until(() => listeningPids(port).length === 0, 2000, 100)
  const still = listeningPids(port)
  if (still.length) return { ok: false, note: label + ' 端口 ' + port + ' 残留 PID=' + still.join(',') + (foreign.length ? '（' + foreign.join('; ') + '）' : '') }
  return { ok: true, note: '已清理残留 ' + killed.join(',') }
}
async function killChild(child) {
  if (!child || child.exitCode !== null) return
  child.kill()
  const gone = await until(() => child.exitCode !== null, 3000, 30)
  if (gone < 0) { try { child.kill('SIGKILL') } catch (e) {} }
}

let mock = null

let mockOut = ''
// 假 CF 用「系统分配的私有端口」（MOCK_CF_PORT=0）：不指定任何固定端口，就不可能和别人的套件撞。
// 必须看到自己打出来的 MOCK_READY <port>，那个 port 才是本次的真实端口。
async function startMock() {
  mockOut = ''
  mock = spawn(process.execPath, [MOCK_FILE], { stdio: ['ignore', 'pipe', 'pipe'], env: Object.assign({}, process.env, { MOCK_CF_PORT: '0' }) })
  mock.stdout.setEncoding('utf8')
  mock.stdout.on('data', (c) => { mockOut += c })
  mock.stderr.setEncoding('utf8')
  mock.stderr.on('data', (c) => { mockOut += c })
  const up = await until(() => /MOCK_READY (\d+)/.test(mockOut), 8000, 40)
  if (up >= 0) {
    CF_PORT = Number(/MOCK_READY (\d+)/.exec(mockOut)[1])
    CF_BASE = 'http://127.0.0.1:' + CF_PORT
  }
  return up
}

let gw1 = null
let gw2 = null
let gw3 = null

try {
  // ---- 假 Cloudflare ----
  // 起跑自检：41903 被上一轮残留的 mock 占着就先清掉，清不掉直接报错退出，
  // 绝不复用别人的 mock 状态（否则 PUT 计数和 primary 值都是上一轮的，假红假绿都不可信）。
  if (process.platform !== 'win32') console.log('SKIP 非 Windows，跳过端口预检（netstat/taskkill 不可用）')
  // 假 CF 用系统分配的私有端口（listen(0)）：不占 41903、不做预检，从根上不存在撞车。
  let mockUp = await startMock()
  if (mockUp < 0) {
    await killChild(mock)
    mock = null
    await wait(800)
    mockUp = await startMock()
  }
  console.log('--   假 CF 端口 = ' + CF_PORT + '（系统分配，非固定 41903）')
  const fresh = await until(async () => {
    const m = await mockCalls()
    return Array.isArray(m.calls) && !m.state.values.primary && m.state.deployed === false
  }, 3000, 60)
  chk('mock Cloudflare 在 ' + CF_PORT + ' 就绪且是全新实例', mockUp >= 0 && fresh >= 0,
    mockUp < 0 ? (mockOut || 'MOCK_READY 未出现（' + CF_PORT + ' 可能被占用）').slice(0, 120) : 'fresh')

  // ================= 用例 1：a → b → b(重复) → c =================
  const state1 = seedState(path.join(BASE, 'state-1'), {
    'cf-token.txt': 'test-token-abc',
    'cf-account.txt': 'acc123',
    'cf-kv.txt': 'kv1',
    'primary.txt': 'https://a.trycloudflare.com',
  })
  const port1 = await pickPort(41836, 41844, new Set())
  gw1 = startGateway(port1, state1)
  await until(() => Boolean(gw1.ready), 8000, 30)
  chk('网关（带 cf 三件套）起在 ' + port1, Boolean(gw1.ready), gw1.ready ? 'READY' : (gw1.err || '').slice(0, 120))

  const first = await until(async () => {
    const m = await mockCalls()
    return m.state.values.primary === 'https://a.trycloudflare.com'
  }, 4000, 40)
  chk('启动即把当前隧道 a 写进 KV', first >= 0, first >= 0 ? first + 'ms' : '超时')

  const callsBefore = await mockCalls()
  const putBefore = putCount(callsBefore.calls, 'primary')

  // b 地址
  fs.writeFileSync(path.join(state1, 'primary.txt'), 'https://b.trycloudflare.com')
  const driftB = await until(async () => {
    const m = await mockCalls()
    return m.state.values.primary === 'https://b.trycloudflare.com'
  }, 2500, 20)
  chk('隧道漂移到 b 后 ≤1s 内自动同步到 KV', driftB >= 0 && driftB <= 1000, driftB >= 0 ? driftB + 'ms' : '超时')
  const afterB = await mockCalls()
  chk('b 地址只写一次（不是刷屏）', putCount(afterB.calls, 'primary') - putBefore === 1,
    'PUT 增量=' + (putCount(afterB.calls, 'primary') - putBefore))
  chk('写进 KV 的内容就是 b 地址本身（没有多余加工）', afterB.state.values.primary === 'https://b.trycloudflare.com',
    afterB.state.values.primary)

  // 同一个值再写一遍：应该一次都不再 PUT
  fs.writeFileSync(path.join(state1, 'primary.txt'), 'https://b.trycloudflare.com')
  await wait(900)
  const afterSame = await mockCalls()
  chk('同值重复写不再打 Cloudflare（去重生效）', putCount(afterSame.calls, 'primary') === putCount(afterB.calls, 'primary'),
    'PUT=' + putCount(afterSame.calls, 'primary') + '（b 时 ' + putCount(afterB.calls, 'primary') + '）')

  // c 地址
  fs.writeFileSync(path.join(state1, 'primary.txt'), 'https://c.trycloudflare.com')
  const driftC = await until(async () => {
    const m = await mockCalls()
    return m.state.values.primary === 'https://c.trycloudflare.com'
  }, 2500, 20)
  const afterC = await mockCalls()
  chk('再漂移到 c 后重新写一次且仅一次', driftC >= 0 && putCount(afterC.calls, 'primary') - putCount(afterSame.calls, 'primary') === 1,
    'PUT 增量=' + (putCount(afterC.calls, 'primary') - putCount(afterSame.calls, 'primary')))

  const health1 = JSON.parse((await req('http://127.0.0.1:' + port1 + '/api/access/health', { headers: { 'x-dsh-panel': '1' } })).body)
  chk('健康端点 sync.value 与 tunnel.value 都是 c',
    health1.sync.value === 'https://c.trycloudflare.com' && health1.tunnel.value === 'https://c.trycloudflare.com' && health1.sync.ok === true,
    JSON.stringify({ sync: health1.sync.value, tunnel: health1.tunnel.value, ok: health1.sync.ok }))

  const cards1 = JSON.parse((await req('http://127.0.0.1:' + port1 + '/api/access/cards', { headers: { 'x-dsh-panel': '1' } })).body)
  const cfCard1 = (cards1.cards || []).find((c) => c.id === 'cf-fixed')
  chk('cf-fixed 卡片 link 已跟随到 c 地址',
    Boolean(cfCard1) && String(cfCard1.link).indexOf('https://c.trycloudflare.com') === 0,
    cfCard1 && cfCard1.link)

  // ================= 用例 2：只有 primary.txt，没有 cf 凭据 → 零网络 =================
  await killGateway(gw1)
  await wait(200)
  const before2 = await mockCalls()
  const baseline2 = otherCalls(before2.calls).length
  const state2 = seedState(path.join(BASE, 'state-2'), { 'primary.txt': 'https://d.trycloudflare.com' })
  const port2 = await pickPort(41845, 41852, new Set())
  gw2 = startGateway(port2, state2)
  await until(() => Boolean(gw2.ready), 8000, 30)
  await wait(1200) // ≥6 个同步周期
  const after2 = await mockCalls()
  chk('没有 cf 凭据时一次网络请求都不发（零 fetch）',
    otherCalls(after2.calls).length === baseline2,
    '新增=' + (otherCalls(after2.calls).length - baseline2) + '（6 个周期内）')
  chk('未配置时 kv-sync.json 不落失败态（不误报已失效）',
    !readJson(path.join(state2, 'kv-sync.json')) || readJson(path.join(state2, 'kv-sync.json')).ok !== false,
    JSON.stringify(readJson(path.join(state2, 'kv-sync.json'))))

  // ================= 用例 3：mock 回 403 → 落失败态 + 卡片提示 =================
  await killGateway(gw2)
  const state3 = seedState(path.join(BASE, 'state-3'), {
    'cf-token.txt': 'bad-token-xyz', // mock 只认 test-token 开头 → 403
    'cf-account.txt': 'acc123',
    'cf-kv.txt': 'kv1',
    'primary.txt': 'https://e.trycloudflare.com',
  })
  const port3 = await pickPort(41853, 41860, new Set())
  gw3 = startGateway(port3, state3)
  await until(() => Boolean(gw3.ready), 8000, 30)
  const failed = await until(() => {
    const s = readJson(path.join(state3, 'kv-sync.json'))
    return Boolean(s && s.ok === false && s.error)
  }, 4000, 40)
  chk('403 时 kv-sync.json 落 ok=false 且带错误原因', failed >= 0,
    JSON.stringify(readJson(path.join(state3, 'kv-sync.json')) || {}).slice(0, 120))

  const cards3 = JSON.parse((await req('http://127.0.0.1:' + port3 + '/api/access/cards', { headers: { 'x-dsh-panel': '1' } })).body)
  const cfCard3 = (cards3.cards || []).find((c) => c.id === 'cf-fixed')
  chk('同步失败时 cf-fixed 卡片 note 说明「已失效」', Boolean(cfCard3) && /已失效/.test(String(cfCard3.note || '')),
    cfCard3 && cfCard3.note)

  const health3 = JSON.parse((await req('http://127.0.0.1:' + port3 + '/api/access/health', { headers: { 'x-dsh-panel': '1' } })).body)
  chk('健康端点如实报 sync.ok=false（面板据此提示重试中）',
    health3.sync.ok === false && health3.tunnel.ok === false && Boolean(health3.sync.error),
    JSON.stringify({ ok: health3.sync.ok, err: String(health3.sync.error || '').slice(0, 60) }))

  // ===================== t42：老用户凭据自愈发现（缺 cf-account/cf-kv） =====================
  // 老用户是脚本部署的：状态目录只有 cf-token.txt + worker-domain.txt。以前 readCfConfig().configured=false，
  // 隧道同步每 5s 静默跳过、面板却显示「可用」—— 正是 R3。这里直接对 createTunnelSync 做单元级验收。
  const { createTunnelSync, readCfConfig, readKvSync } = await import(new URL('../lib/tunnel-sync.js', import.meta.url).href)
  const healDir = path.join(BASE, 'heal')
  fs.mkdirSync(healDir, { recursive: true })
  const HEAL_TUNNEL = 'https://heal-fixture.trycloudflare.com'
  fs.writeFileSync(path.join(healDir, 'primary.txt'), HEAL_TUNNEL + '\n')
  fs.writeFileSync(path.join(healDir, 'cf-token.txt'), 'legacy-token-abc\n')
  fs.writeFileSync(path.join(healDir, 'worker-domain.txt'), 'dsh-relay.example.workers.dev\n')
  chk('t42 前置：只有 token + worker-domain 时 configured=false（老用户现状）',
    readCfConfig(healDir).configured === false, JSON.stringify(readCfConfig(healDir)))

  const healPuts = []
  const healSync = createTunnelSync({
    stateDir: healDir, intervalMs: 200,
    putKvValue: async (args) => { healPuts.push(args) },
    discoverCf: async () => ({ ok: true, accountId: 'acct-heal-01', namespaceId: 'kv-heal-77' }),
    logger: { info: () => {}, warn: () => {}, error: () => {} },
  })
  const healTick = await healSync.tick()
  chk('t42 缺 account/kv → 自动发现并落盘两个文件', (() => {
    try {
      return fs.readFileSync(path.join(healDir, 'cf-account.txt'), 'utf8').trim() === 'acct-heal-01' &&
        fs.readFileSync(path.join(healDir, 'cf-kv.txt'), 'utf8').trim() === 'kv-heal-77'
    } catch (e) { return false }
  })(), 'account/kv 文件=' + (() => { try { return fs.readFileSync(path.join(healDir, 'cf-account.txt'), 'utf8').trim() + '/' + fs.readFileSync(path.join(healDir, 'cf-kv.txt'), 'utf8').trim() } catch (e) { return 'missing' } })())
  chk('t42 发现成功后同一个 tick 就同步（5s 内 sync.value == 隧道值）',
    healTick && healTick.ok === true && healTick.value === HEAL_TUNNEL && healPuts.length === 1 &&
    readKvSync(healDir).value === HEAL_TUNNEL,
    'tick=' + JSON.stringify(healTick) + ' puts=' + healPuts.length + ' kvSync=' + readKvSync(healDir).value)
  let healDiscoverCalls = 1
  const healSync2 = createTunnelSync({
    stateDir: healDir, intervalMs: 200, putKvValue: async () => {},
    discoverCf: async () => { healDiscoverCalls += 1; return { ok: true, accountId: 'x', namespaceId: 'y' } },
    logger: { info: () => {}, warn: () => {}, error: () => {} },
  })
  for (let i = 0; i < 3; i++) await healSync2.tick()
  chk('t42 落盘后不再重复发现（文件存在性短路，discover 只被调 1 次）',
    healDiscoverCalls === 1, 'discover 调用=' + healDiscoverCalls)
  healSync.stop(); healSync2.stop()

  // 发现失败：记可读 error、不删 token、按退避不刷请求
  const noPermDir = path.join(BASE, 'noperm')
  fs.mkdirSync(noPermDir, { recursive: true })
  fs.writeFileSync(path.join(noPermDir, 'primary.txt'), 'https://noperm.trycloudflare.com\n')
  fs.writeFileSync(path.join(noPermDir, 'cf-token.txt'), 'no-perm-token\n')
  fs.writeFileSync(path.join(noPermDir, 'worker-domain.txt'), 'dsh-relay.example.workers.dev\n')
  let noPermCalls = 0
  const noPermSync = createTunnelSync({
    stateDir: noPermDir, intervalMs: 100, putKvValue: async () => { throw new Error('不该写 KV') },
    discoverCf: async () => { noPermCalls += 1; return { ok: false, code: 'CF_NO_ACCOUNT_READ' } },
    discoverBackoffMs: 60000,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
  })
  const noPermTick = await noPermSync.tick()
  for (let i = 0; i < 5; i++) await noPermSync.tick()
  chk('t42 发现失败 → 记 CF_NO_ACCOUNT_READ、不删 token、退避内不重复请求',
    noPermTick && noPermTick.ok === false && noPermTick.error === 'CF_NO_ACCOUNT_READ' &&
    readKvSync(noPermDir).error === 'CF_NO_ACCOUNT_READ' &&
    fs.existsSync(path.join(noPermDir, 'cf-token.txt')) && noPermCalls === 1,
    'tick=' + JSON.stringify(noPermTick) + ' discover调用=' + noPermCalls + ' token存在=' + fs.existsSync(path.join(noPermDir, 'cf-token.txt')))
  noPermSync.stop()

  // ===================== 收尾自清场：假 CF 关掉后 41903 必须真的放开 =====================
  await killChild(mock)
  const mockFreed = await until(() => listeningPids(CF_PORT).length === 0, 2000, 100)
  chk('假 CF（私有端口 ' + CF_PORT + '）关闭后 2s 内释放', mockFreed >= 0,
    mockFreed >= 0 ? mockFreed + 'ms' : '仍被占 PID=' + listeningPids(CF_PORT).join(','))
} catch (e) {
  fail++
  console.log('FAIL 测试异常 :: ' + String((e && e.stack) || e).slice(0, 400))
} finally {
  await killGateway(gw1)
  await killGateway(gw2)
  await killGateway(gw3)
  await killChild(mock)
  try { fs.rmSync(BASE, { recursive: true, force: true }) } catch (e) {}
}

console.log('\nSUMMARY total=' + (pass + fail) + ' pass=' + pass + ' fail=' + fail + (skipped ? ' skipped=' + skipped : ''))
if (skipped) console.log('注意：' + skipped + ' 条断言未真跑（看上面的 SKIP 行）')
process.exit(fail ? 1 : 0)
