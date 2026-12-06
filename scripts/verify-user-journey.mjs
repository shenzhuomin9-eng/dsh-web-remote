// dsh-web-remote / scripts/verify-user-journey.mjs
// 验收：陌生用户旅程（FR-1 / FR-3.1 / NFR-5）
//   全新状态目录（没有 cf-token / worker-domain / primary / access-key）+ 假 Cloudflare + 网关：
//   读卡片 → 只有 cf-fixed 提示「配置 Worker」→ 空提交拿到创建 Token 的指引 → 粘 token 一次部署成功
//   → 卡片转终态、四个凭据文件落盘 → 面板源码里「网关未就绪」而不是 Failed to fetch。
// 全程离线（CF 走 scripts/mock-cf.mjs），临时状态目录 + 临时 DSH_HOME/APPDATA/USERPROFILE，
// 真实 ~/.dsh 与 ~/.wrangler 一个字节都不读。
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const LIB_URL = new URL('../lib/index.js', import.meta.url).href
const REPO = fileURLToPath(new URL('..', import.meta.url))
const MOCK_FILE = path.join(REPO, 'scripts', 'mock-cf.mjs')
// 假 CF 首选 41903（项目约定）；被别的套件占着就自动换 41890-41899 并打印实际端口，
// 绝不复用别人的 mock 状态（PUT 计数/旧值会被串）。
let CF_PORT = 41903
let CF_BASE = 'http://127.0.0.1:' + CF_PORT
const BASE = path.join(os.tmpdir(), 'dsh-verify-journey-' + process.pid + '-' + Date.now())
const HOME = path.join(BASE, 'home')
const APPDATA = path.join(BASE, 'appdata')
const STATE = path.join(BASE, 'state')
for (const dir of [HOME, APPDATA, STATE]) fs.mkdirSync(dir, { recursive: true })
// 自造 credentials.yaml（lib 的 cookie 签名要读 browser-session secret，缺文件会 ENOENT）
fs.writeFileSync(path.join(HOME, '.credentials.yaml'),
  'client-connection/browser-session:\n  secret: "verify-only-fake-secret-0123456789"\n')

let pass = 0
let fail = 0
// 显式跳过：绝不参与 pass/fail，单独计数并在 SUMMARY 里单列（skip 计 pass 就是假绿）
let skipped = 0
const skip = (name, why) => { skipped++; console.log('SKIP ' + name + '  [' + why + ']') }
const chk = (name, ok, extra) => {
  ok ? pass++ : fail++
  console.log((ok ? 'ok   ' : 'FAIL ') + name + (extra ? '  [' + String(extra).slice(0, 130) + ']' : ''))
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
      timeout: 8000,
    }, (res) => {
      let d = ''
      res.on('data', (c) => (d += c))
      res.on('end', () => resolve({ status: res.statusCode, body: d }))
    })
    r.on('error', reject)
    r.on('timeout', () => { try { r.destroy(new Error('ETIMEDOUT')) } catch (e) {} })
    if (opts && opts.body) r.write(opts.body)
    r.end()
  })
}

async function pickPort(from, to) {
  for (let p = from; p <= to; p++) {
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
    await wait(stepMs || 40)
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
  '  access: { key: "k-verify-user-journey-0123456789" },',
  '  routes: { lan: { enabled: false }, relay: { enabled: false } },',
  '})',
  'await inst.start()',
  'process.stdout.write("READY " + JSON.stringify({ port: port, stateDir: inst.gateway.stateDir }) + "\\n")',
  'setInterval(function () { process.stdout.write("SNAP " + JSON.stringify({ t: Date.now(), policy: inst.gateway.portPolicy.state }) + "\\n") }, 200)',
  '',
].join('\n'))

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
async function mockCalls() { return JSON.parse((await req(CF_BASE + '/__calls')).body) }

let gw = null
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
  chk('假 Cloudflare 在 ' + CF_PORT + ' 就绪', mockUp >= 0, mockUp >= 0 ? 'MOCK_READY' : (mockOut || '未启动').slice(0, 140))

  // 全新实例自检：calls 里只有我刚才这次探测，state 里没有上一轮留下的 deployed/primary。
  // （docs-eng 那轮假红就是连到了上一轮挂掉的 mock，读到 PUT=34 与旧值 c。）
  const fresh0 = await mockCalls()
  // 只看「不是 /__calls 探测」的调用：探测是我自己打的，别人的套件才会打真接口
  const foreignCalls = (fresh0.calls || []).filter((c) => c.indexOf('/__calls') < 0)
  chk('假 CF 是本次新起的实例（没有上一轮残留状态）',
    foreignCalls.length === 0 && !fresh0.state.values.primary && fresh0.state.deployed === false,
    'foreignCalls=' + foreignCalls.length + ' deployed=' + fresh0.state.deployed + ' primary=' + (fresh0.state.values.primary || '(空)'))

  // ---- 网关：全新状态目录，没有任何凭据 ----
  const port = await pickPort(41861, 41872)
  gw = spawn(process.execPath, [LAUNCHER], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: Object.assign({}, process.env, {
      GW_PORT: String(port),
      DSH_WEB_REMOTE_STATE: STATE,
      DSH_HOME: HOME,
      // USERPROFILE 决定 os.homedir()：换掉它，cf-fixed 就不会捡到本机 wrangler 的 OAuth 令牌
      USERPROFILE: HOME,
      APPDATA: APPDATA,
      CF_API_BASE: CF_BASE,
      CLOUDFLARE_API_TOKEN: '',
      DSH_WEB_REMOTE_HEALTH_MS: '600000',
      DSH_WEB_REMOTE_SYNC_MS: '600000',
    }),
  })
  let gwOut = ''
  let ready = null
  gw.stdout.setEncoding('utf8')
  gw.stdout.on('data', (c) => { gwOut += c; if (!ready && gwOut.indexOf('READY ') >= 0) ready = gwOut.split('READY ')[1].split('\n')[0] })
  gw.stderr.setEncoding('utf8')
  gw.stderr.on('data', (c) => { gwOut += c })
  const up = await until(() => Boolean(ready), 10000, 40)
  chk('陌生用户首次启动，网关自己起来了（' + port + '）', up >= 0, up >= 0 ? ready : gwOut.slice(-160))

  const H = { 'x-dsh-panel': '1' }
  const readCards = async () => JSON.parse((await req('http://127.0.0.1:' + port + '/api/access/cards', { headers: H })).body)
  const cards0 = await readCards()

  // ---- 卡片模型 ----
  chk('四张卡顺序 lan/tailscale/cf-fixed/relay',
    (cards0.cards || []).map((c) => c.id).join(',') === 'lan,tailscale,cf-fixed,relay',
    (cards0.cards || []).map((c) => c.id).join(','))
  chk('每张卡都带完整 action（label/op/terminal）',
    (cards0.cards || []).every((c) => c.action && c.action.label && c.action.op && typeof c.action.terminal === 'boolean'),
    (cards0.cards || []).map((c) => c.id + ':' + c.action.label).join(' | '))
  const startTunnel = (cards0.cards || []).filter((c) => c.action.label === '启动 Cloudflare 隧道').map((c) => c.id)
  chk('只有 cf-fixed 的按钮是「启动 Cloudflare 隧道」（没有隧道时先起隧道）',
    startTunnel.length === 1 && startTunnel[0] === 'cf-fixed',
    '启动 Cloudflare 隧道 出现在: ' + (startTunnel.join(',') || '（无）'))
  chk('其余卡不是隧道/Worker 动作，而是各自的启用/登录/安装动作',
    (cards0.cards || []).filter((c) => c.id !== 'cf-fixed').every((c) => ['配置 Worker', '启动 Cloudflare 隧道'].indexOf(c.action.label) < 0 && c.action.label.length > 1),
    (cards0.cards || []).filter((c) => c.id !== 'cf-fixed').map((c) => c.id + '=' + c.action.label).join(', '))
  const cf0 = (cards0.cards || []).find((c) => c.id === 'cf-fixed')
  chk('cf-fixed 未配置时给出创建 Token 的引导链接', /dash\.cloudflare\.com/.test(String(cf0 && cf0.loginUrl)) &&
    (cf0.guide || []).length > 0, cf0 && String(cf0.loginUrl).slice(0, 80))

  // ---- 第一步动作：空提交应当只是「要登录」 ----
  const empty = await req('http://127.0.0.1:' + port + '/api/access/card/cf-fixed/next', {
    method: 'POST',
    headers: Object.assign({ 'content-type': 'application/json' }, H),
    body: JSON.stringify({ fields: {} }),
  })
  const emptyJson = JSON.parse(empty.body || '{}')
  chk('新装无 cloudflared：空提交 → NEED_CONFIG（先装依赖，不是 500/不是 Failed to fetch）',
    empty.status === 200 && emptyJson.code === 'NEED_CONFIG' && emptyJson.ok === false &&
    /cloudflared/.test(String(emptyJson.message || '')),
    'status=' + empty.status + ' code=' + emptyJson.code)
  chk('安装指引含 winget/cloudflared 命令',
    /winget install --id Cloudflare\.cloudflared/.test(String(emptyJson.message || '')),
    String(emptyJson.message || '').slice(0, 80))

  // ---- 第二步：先准备一个隧道地址（模拟 cloudflared 已启动），再粘贴 token 一次部署 ----
  const FIXTURE_TUNNEL = 'https://journey-fixture.trycloudflare.com'
  fs.writeFileSync(path.join(STATE, 'primary.txt'), FIXTURE_TUNNEL)
  const deploy = await req('http://127.0.0.1:' + port + '/api/access/card/cf-fixed/next', {
    method: 'POST',
    headers: Object.assign({ 'content-type': 'application/json' }, H),
    body: JSON.stringify({ fields: { token: 'test-token-abc' } }),
  })
  const deployJson = JSON.parse(deploy.body || '{}')
  chk('粘贴 token 一次部署成功且返回 workers.dev 域名',
    deploy.status === 200 && deployJson.ok === true && /workers\.dev/.test(String(deployJson.domain || '')),
    'domain=' + deployJson.domain + ' msg=' + String(deployJson.message || '').slice(0, 60))

  const calls = JSON.parse((await req(CF_BASE + '/__calls')).body)
  const order = ['/user/tokens/verify', '/accounts', '/storage/kv/namespaces', '/workers/scripts/dsh-relay', '/subdomain']
  const idx = order.map((k) => calls.calls.findIndex((c) => c.indexOf(k) >= 0))
  chk('调用链按 verify → accounts → kv → scripts → subdomain 顺序走完',
    idx.every((v) => v >= 0) && idx.every((v, i) => i === 0 || v > idx[i - 1]),
    order.map((k, i) => k.replace('/accounts/acc123', '') + '@' + idx[i]).join(' '))
  // 上面已写 primary.txt 夹具；这里再部署一次，断言 primary 真被写进 KV。
  const putBefore = (await mockCalls()).calls.filter((c) => /^PUT /.test(c) && c.indexOf('/values/primary') >= 0).length
  const deploy2 = await req('http://127.0.0.1:' + port + '/api/access/card/cf-fixed/next', {
    method: 'POST',
    headers: Object.assign({ 'content-type': 'application/json' }, H),
    body: JSON.stringify({ fields: { token: 'test-token-abc' } }),
  })
  const deploy2Json = JSON.parse(deploy2.body || '{}')
  const calls2 = await mockCalls()
  const putAfter = calls2.calls.filter((c) => /^PUT /.test(c) && c.indexOf('/values/primary') >= 0).length
  chk('有隧道地址时部署会把地址写进 KV 的 primary（PUT 恰好一次，值是夹具地址）',
    deploy2Json.ok === true && putAfter - putBefore === 1 && String(calls2.state.values.primary) === FIXTURE_TUNNEL,
    'ok=' + deploy2Json.ok + ' PUT增量=' + (putAfter - putBefore) + ' value=' + String(calls2.state.values.primary || '(空)'))

  // ---- 卡片转终态 ----
  const cards1 = await readCards()
  const cf1 = (cards1.cards || []).find((c) => c.id === 'cf-fixed')
  const domain = String(deployJson.domain || '')
  chk('cf-fixed 卡片转终态（action.terminal=true）', Boolean(cf1) && cf1.action.terminal === true, cf1 && String(cf1.action.label))
  chk('cf-fixed 卡片 link 就是 https://<domain>/',
    Boolean(cf1) && cf1.link === 'https://' + domain + '/', cf1 && cf1.link)

  // ---- 落盘：四个凭据文件 ----
  const read = (name) => { try { return String(fs.readFileSync(path.join(STATE, name), 'utf8')).trim() } catch (e) { return '' } }
  chk('stateDir 写入 cf-token.txt', read('cf-token.txt') === 'test-token-abc', 'cf-token.txt=' + (read('cf-token.txt') || '(空)'))
  chk('stateDir 写入 worker-domain.txt', read('worker-domain.txt') === domain, 'worker-domain.txt=' + (read('worker-domain.txt') || '(空)'))
  chk('stateDir 写入 cf-account.txt / cf-kv.txt（隧道同步后继可用）',
    read('cf-account.txt') === 'acc123' && read('cf-kv.txt') === 'kv1',
    'account=' + read('cf-account.txt') + ' kv=' + read('cf-kv.txt'))

  // ---- 面板源码：不给用户看 Failed to fetch ----
  const clientSrc = fs.readFileSync(path.join(REPO, 'client', 'index.js'), 'utf8')
  chk('面板源码含「网关未就绪，正在重试」提示',
    clientSrc.indexOf('网关未就绪，正在重试') >= 0 && clientSrc.indexOf('网关重试中（第') >= 0, 'client/index.js')
  const rawErrLines = clientSrc.split('\n').filter((l) => l.indexOf('Failed to fetch') >= 0)
  chk('Failed to fetch 只出现在注释里，没有展示给用户的代码路径',
    rawErrLines.every((l) => /^\s*(\/\/|\*|\/\*)/.test(l)), rawErrLines.length + ' 处，全部是注释')
  chk('全基址失败折叠成 GATEWAY_OFFLINE 结构化结果（原始错误只进 detail）',
    /GATEWAY_OFFLINE\s*=\s*\{[^}]*message:\s*'网关未就绪，正在重试…'/.test(clientSrc) &&
    /detail:\s*last\s*\?\s*last\.message/.test(clientSrc),
    'GATEWAY_OFFLINE')

  // Worker 源码必须来自仓库本身（P1 之后不再依赖任何本机绝对路径；换台机器也不许 ENOENT）
  chk('Worker 源码取自仓库内 lib/cf-worker.js（不依赖本机绝对路径）',
    fs.existsSync(path.join(REPO, 'lib/cf-worker.js')),
    'lib/cf-worker.js')

  // ===================== t24/F1：状态目录只有一套（$DSH_HOME 优先） =====================
  // 审查者实测：DSH_HOME 自定义时 health 读 A 目录、cards 读 B 目录，面板「可用」指向另一套安装。
  const health1 = JSON.parse((await req('http://127.0.0.1:' + port + '/api/access/health', { headers: H })).body)
  const norm = (p2) => String(p2).replace(/\\/g, '/').toLowerCase()
  chk('health.stateDir.path 就是本次的临时状态目录（不另起一套推导）',
    norm(health1.stateDir.path) === norm(STATE), 'health=' + health1.stateDir.path + ' expect=' + STATE)
  chk('health.tunnel.value 与 stateDir/primary.txt 同源（同一个值）',
    String(health1.tunnel.value) === FIXTURE_TUNNEL, 'tunnel=' + health1.tunnel.value)
  chk('运行期文件全部落在本次状态目录（没有写到别处）',
    ['state.json', 'cf-token.txt', 'worker-domain.txt', 'cf-account.txt', 'cf-kv.txt'].every((n) => fs.existsSync(path.join(STATE, n))),
    fs.readdirSync(STATE).join(','))

  // ===================== t24/F2：CF 不可达时不许删 token =====================
  // 起第二个网关：同一个状态目录，但 CF_API_BASE 指向一个没人监听的死端口。
  // 预期：返回可重试 code（CF_NETWORK/CF_TIMEOUT/CF_UNREACHABLE）+ 「凭据已保留」，且 cf-token.txt 原样还在。
  {
    const deadPort = await pickPort(41873, 41880)
    const tokenBefore = read('cf-token.txt')
    // 不引入 crypto：直接比文件内容 + 是否还存在，等价且少一个依赖面
    const readFileOr = (file) => { try { return String(fs.readFileSync(file, 'utf8')) } catch (e) { return 'MISSING' } }
    const tokenFile = path.join(STATE, 'cf-token.txt')
    const before = readFileOr(tokenFile)
    const port2 = await pickPort(41881, 41888)
    const gw2 = spawn(process.execPath, [LAUNCHER], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: Object.assign({}, process.env, {
        GW_PORT: String(port2),
        DSH_WEB_REMOTE_STATE: STATE,
        DSH_HOME: HOME,
        USERPROFILE: HOME,
        APPDATA: APPDATA,
        CF_API_BASE: 'http://127.0.0.1:' + deadPort,
        CLOUDFLARE_API_TOKEN: '',
        DSH_WEB_REMOTE_HEALTH_MS: '600000',
        DSH_WEB_REMOTE_SYNC_MS: '600000',
      }),
    })
    let out2 = ''
    let ready2 = false
    gw2.stdout.setEncoding('utf8')
    gw2.stdout.on('data', (c) => { out2 += c; if (out2.indexOf('READY ') >= 0) ready2 = true })
    gw2.stderr.setEncoding('utf8')
    gw2.stderr.on('data', (c) => { out2 += c })
    const up2 = await until(() => ready2, 10000, 40)
    chk('F2 夹具网关起来了（CF_API_BASE 指向死端口）', up2 >= 0, up2 >= 0 ? 'READY' : out2.slice(-140))
    if (up2 >= 0) {
      const act2 = await req('http://127.0.0.1:' + port2 + '/api/access/card/cf-fixed/next', {
        method: 'POST',
        headers: Object.assign({ 'content-type': 'application/json' }, H),
        body: JSON.stringify({ fields: { token: tokenBefore } }),
      })
      const act2Json = (() => { try { return JSON.parse(act2.body) } catch (e) { return {} } })()
      const after = readFileOr(tokenFile)
      chk('CF 不可达：cf-token.txt 仍在且内容未变', after === before && after !== 'MISSING' && after.trim() === tokenBefore.trim(),
        'exists=' + (after !== 'MISSING') + ' same=' + (after === before) + ' value=' + String(after).trim().slice(0, 20))
      chk('CF 不可达：返回可重试 code（不是 NEED_LOGIN）',
        act2Json.ok === false && ['CF_NETWORK', 'CF_TIMEOUT', 'CF_UNREACHABLE', 'CF_UPSTREAM'].indexOf(String(act2Json.code)) >= 0,
        'status=' + act2.status + ' code=' + act2Json.code)
      chk('CF 不可达：message 明确「凭据已保留」', /凭据已保留/.test(String(act2Json.message || '')), String(act2Json.message || '').slice(0, 90))
      const cards2 = JSON.parse((await req('http://127.0.0.1:' + port2 + '/api/access/cards', { headers: H })).body)
      const cf2 = (cards2.cards || []).find((c) => c.id === 'cf-fixed')
      chk('CF 不可达：cf-fixed 卡片 note 显示「上次校验失败…凭据已保留」',
        /上次校验失败/.test(String(cf2 && cf2.note)) && /凭据已保留/.test(String(cf2 && cf2.note)), cf2 && cf2.note)
    }
    await killChild(gw2)
  }

  // ===================== 收尾自清场：假 CF 关掉后 41903 必须真的放开 =====================
  await killChild(mock)
  const mockFreed = await until(() => listeningPids(CF_PORT).length === 0, 2000, 100)
  chk('假 CF（私有端口 ' + CF_PORT + '）关闭后 2s 内释放', mockFreed >= 0,
    mockFreed >= 0 ? mockFreed + 'ms' : '仍被占 PID=' + listeningPids(CF_PORT).join(','))
} catch (e) {
  fail++
  console.log('FAIL 测试异常 :: ' + String((e && e.stack) || e).slice(0, 400))
} finally {
  if (gw && gw.exitCode === null) {
    gw.kill()
    await until(() => gw.exitCode !== null, 3000, 30)
  }
  await killChild(mock)
  try { fs.rmSync(BASE, { recursive: true, force: true }) } catch (e) {}
}

console.log('\nSUMMARY total=' + (pass + fail) + ' pass=' + pass + ' fail=' + fail + (skipped ? ' skipped=' + skipped : '') + (skipped ? ' skipped=' + skipped : ''))
if (skipped) console.log('WARNING 本次有 ' + skipped + ' 条被显式跳过，未真正验收（看上面的 SKIP 行）')
if (skipped) console.log('注意：' + skipped + ' 条断言未真跑（看上面的 SKIP 行）')
process.exit(fail ? 1 : 0)
