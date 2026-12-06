// dsh-web-remote / scripts/verify-port-conflict.mjs
// 验收：端口冲突让位（NFR-1 / 契约 A）
//   用例 A（外部进程占端口）：网关不许被 EADDRINUSE 打死；后台退避重试、且退避递增；
//                             端口释放后 4s 内自动接管，policy.state 回到 ok
//   用例 B（自己的旧实例占端口）：判成 occupied-by-self + occupant=self，不强杀、不强占，
//                                 旧实例退出后自动接管
// 离线、自建临时状态目录、端口只取 41795-41809；CF 相关路由全关，一个网络请求都不发。
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

// 子进程要 import 的绝对 file URL（仓库路径带空格，必须用 URL 编码后的形式）
const LIB_URL = new URL('../lib/index.js', import.meta.url).href
const BASE = path.join(os.tmpdir(), 'dsh-verify-portconflict-' + process.pid + '-' + Date.now())
const HOME = path.join(BASE, 'home')
const STATE_A = path.join(BASE, 'state-a')
const STATE_B = path.join(BASE, 'state-b')
for (const dir of [HOME, STATE_A, STATE_B]) fs.mkdirSync(dir, { recursive: true })
// 临时的 DSH_HOME 里放自造 credentials.yaml（lib 的 cookie 签名要读 browser-session secret）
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
      timeout: 3000,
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


// ---- 起跑端口自检（Windows：netstat -ano + powershell 读命令行）----
// 上一轮跑挂的本套件会赖在 41795 上：pickPort 会「跳过」它换下一个口，于是泄漏被悄悄掩盖。
// 这里显式清掉「本项目测试残留」，其它进程一律不碰（清不掉就报 PID 并 exit 1）。
// 非 Windows 没有 netstat/taskkill —— 显式 SKIP，不假装做过预检。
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


// 占位服务器绑定：pickPort 与真正 listen 之间存在竞态（别人的套件可能刚好插进来），
// 所以绑失败就换下一个空闲口重试，最多 6 次 —— 不把并发干扰算成产品缺陷。
async function listenWithRetry(server, from, to) {
  let lastErr = null
  for (let i = 0; i < 6; i++) {
    const port = await pickPort(from, to, used)
    used.add(port)
    try {
      await new Promise((res, rej) => { server.once('error', rej); server.listen(port, '127.0.0.1', res) })
      return port
    } catch (e) {
      lastErr = e
      try { server.close() } catch (e2) {}
      if (!/EADDRINUSE/.test(String(e.code || e.message))) throw e
    }
  }
  throw lastErr || new Error('listenWithRetry 用尽')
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
    await wait(stepMs || 40)
  }
  return -1
}

// ---- 子进程启动器：只起网关，把 policy / 日志尾巴按行打给父进程看 ----------------
const LAUNCHER = path.join(BASE, 'launch-gw.mjs')
fs.writeFileSync(LAUNCHER, [
  'import { createAccessConsole } from ' + JSON.stringify(LIB_URL),
  'const port = Number(process.env.GW_PORT)',
  'const inst = createAccessConsole({',
  '  plugin: { logLevel: "info", singleInstance: false },',
  '  gateway: { host: "127.0.0.1", port: port },',
  '  access: { key: "k-verify-portconflict-0123456789" },',
  '  routes: { lan: { enabled: false }, relay: { enabled: false } },',
  '})',
  'await inst.start()',
  'process.stdout.write("READY " + JSON.stringify({ port: port, instanceId: inst.gateway.instanceId, stateDir: inst.gateway.stateDir }) + "\\n")',
  'const dump = function () {',
  '  const s = inst.gateway.snapshot()',
  '  process.stdout.write("SNAP " + JSON.stringify({ t: Date.now(), listening: s.gateway.listening, policy: s.gateway.policy, health: s.health }) + "\\n")',
  '  const lines = inst.logger.recent(900).filter(function (l) { return /退避重试|GW listening|接管|GW error/.test(l) })',
  '  process.stdout.write("LOG " + JSON.stringify(lines) + "\\n")',
  '}',
  'dump()',
  'setInterval(dump, 60)',
  'process.on("uncaughtException", function (e) { process.stdout.write("CRASH " + String(e && e.message) + "\\n") })',
  '',
].join('\n'))

function startGateway(port, stateDir, opts) {
  const extra = (opts && opts.realBackoff)
    // 真实退避（不缩基数）：用于验证「封顶 20s + 释放后 ≤30s 接管」这条对外承诺
    ? { DSH_WEB_REMOTE_PORT_RETRY_BASE_MS: '1200' }
    : { DSH_WEB_REMOTE_PORT_RETRY_BASE_MS: '100' }
  const child = spawn(process.execPath, [LAUNCHER], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: Object.assign({}, process.env, {
      GW_PORT: String(port),
      DSH_WEB_REMOTE_STATE: stateDir,
      DSH_HOME: HOME,
      // 退避基数缩到 100ms：整条 1.2/2/3/5/8... 序列等比缩到毫秒级，3s 内能观察 5+ 次
      ...extra,
      DSH_WEB_REMOTE_SELF_PROBE_MS: '300',
      DSH_WEB_REMOTE_HEALTH_MS: '600000',
      DSH_WEB_REMOTE_SYNC_MS: '600000',
      CF_API_BASE: 'http://127.0.0.1:9',
      CLOUDFLARE_API_TOKEN: '',
      APPDATA: path.join(BASE, 'appdata'),
    }),
  })
  const box = { child: child, out: '', err: '', snaps: [], logs: [] }
  const eat = (chunk) => {
    box.out += chunk
    const lines = box.out.split('\n')
    box.out = lines.pop()
    for (const line of lines) {
      if (line.startsWith('SNAP ')) { try { box.snaps.push(JSON.parse(line.slice(5))) } catch (e) {} }
      else if (line.startsWith('LOG ')) { try { box.logs = JSON.parse(line.slice(4)) } catch (e) {} }
      else if (line.startsWith('CRASH ')) box.crash = line.slice(6)
      else if (line.startsWith('READY ')) { try { box.ready = JSON.parse(line.slice(6)) } catch (e) { box.ready = line } }
    }
  }
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', eat)
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (c) => { box.err += String(c).slice(0, 4000) })
  return box
}

async function killGateway(box) {
  if (!box || !box.child || box.child.exitCode !== null) return
  box.child.kill()
  const gone = await until(() => box.child.exitCode !== null || box.child.signalCode !== null, 3000, 30)
  if (gone < 0) { try { box.child.kill('SIGKILL') } catch (e) {} }
}

function lastSnap(box) { return box.snaps.length ? box.snaps[box.snaps.length - 1] : null }

// 从日志里抽「退避重试第 N 次」的时间序列（ISO 精确到毫秒）
function retrySeries(box) {
  const seen = new Map()
  for (const line of (box.logs || [])) {
    const m = /(\d{4}-\d{2}-\d{2}T[\d:.]+Z).*退避重试第 (\d+) 次/.exec(line)
    if (m && !seen.has(Number(m[2]))) seen.set(Number(m[2]), Date.parse(m[1]))
  }
  return Array.from(seen.entries()).sort((a, b) => a[0] - b[0])
}

function increasing(series) {
  const gaps = []
  for (let i = 1; i < series.length; i++) gaps.push(series[i][1] - series[i - 1][1])
  const grows = gaps.length >= 2 && gaps.every((g, i) => i === 0 || g > gaps[i - 1])
  return { ok: grows, gaps: gaps }
}

const used = new Set()
let boxA = null
let boxB = null
let boxC = null
let holderA = null
let holderB = null
let holderAHits = 0
let holderBHits = 0

try {
  if (!LIB_URL.includes('lib/index.js')) throw new Error('LIB_URL 解析失败: ' + LIB_URL)
  if (process.platform !== 'win32') console.log('SKIP 非 Windows，跳过端口预检（netstat/taskkill 不可用）')
  // 起跑自检：先看区间首号 41795 有没有上一轮跑挂的本套件残留（pickPort 会默默跳过它）
  const pre0 = await preflightPort(41795, '起跑')
  if (pre0.note !== '空闲') console.log('--   41795 预检：' + pre0.note)
  if (!pre0.ok) throw new Error('41795 被占且无法清理：' + pre0.note + '  → 请先 taskkill /F /PID <pid> 后重跑')
  let portA = await pickPort(41795, 41805, used)
  used.add(portA)
  let portB = await pickPort(41795, 41809, used)
  used.add(portB)

  // ================= 用例 A：外部进程占着端口 =================
  let selfHitsA = 0
  holderA = http.createServer((rq, rs) => {
    holderAHits += 1
    if (String(rq.url || '').split('?')[0] === '/api/access/self') selfHitsA += 1
    rs.writeHead(200, { 'content-type': 'application/json' })
    rs.end(JSON.stringify({ who: 'some-other-service', port: portA }))
  })
  const boundA = await listenWithRetry(holderA, 41795, 41809)
  if (boundA !== portA) console.log('--   41795 区间被并发占用，占位端口改用 ' + boundA)
  portA = boundA   // 后续断言全部跟着实际绑定的端口走

  boxA = startGateway(portA, STATE_A)
  await until(() => Boolean(boxA.ready), 5000, 30)
  chk('端口被外部进程占用时，网关进程照常起得来', Boolean(boxA.ready), boxA.ready ? 'READY ' + portA : (boxA.err || boxA.out).slice(0, 120))

  await wait(3000)
  chk('3s 后网关进程仍存活（没被 EADDRINUSE 打死）', boxA.child.exitCode === null && !boxA.crash,
    'exitCode=' + boxA.child.exitCode + (boxA.crash ? ' crash=' + boxA.crash : ''))

  const snapA = lastSnap(boxA)
  chk('policy 判成 occupied-foreign / occupant=foreign',
    Boolean(snapA) && snapA.policy.state === 'occupied-foreign' && snapA.policy.occupant === 'foreign',
    snapA && (snapA.policy.state + '/' + snapA.policy.occupant + ' attempts=' + snapA.policy.attempts))
  chk('被占用期间网关没把自己当成 listening', Boolean(snapA) && snapA.listening === false && snapA.policy.state !== 'ok',
    snapA && ('listening=' + snapA.listening))
  chk('端口仍由占位服务器持有（网关没强占）', holderA.listening === true && holderAHits > 0,
    portA + ' hits=' + holderAHits + ' selfProbe=' + selfHitsA)

  const seriesA = retrySeries(boxA)
  chk('日志里出现 ≥2 次退避重试记录', seriesA.length >= 2, '重试序号=' + seriesA.map((s) => s[0]).join(',') + ' attempts=' + (snapA ? snapA.policy.attempts : '?'))
  const growA = increasing(seriesA)
  // t21：序列改成「1.2/2/3/5/8/13/20s 封顶」——前 6 档严格增长，之后固定在 20s。
  // 缩基数（100/1200）后封顶值 ≈1667ms；这里断言「非递减 且 全部 ≤ 封顶*1.35（含抖动）」。
  const capMs = Math.round(20000 * (100 / 1200))
  const gapsA = growA.gaps
  const capped = gapsA.length > 0 && gapsA.every((g) => g <= Math.round(capMs * 1.35))
  const monotonic = gapsA.every((g, i) => i === 0 || g >= gapsA[i - 1] * 0.9)
  chk('退避间隔非递减且第 5 档后封顶 20s（缩基数后 ≈' + capMs + 'ms，不再出现 30/45/60s）',
    monotonic && capped && gapsA.length >= 2, '间隔ms=' + gapsA.join(',') + ' cap=' + capMs)
  chk('attempts 随重试累加且窗口参数被如实暴露',
    Boolean(snapA) && snapA.policy.attempts >= 2 && snapA.policy.windowMs > 0 && snapA.policy.firstAt > 0,
    snapA && ('attempts=' + snapA.policy.attempts + ' windowMs=' + snapA.policy.windowMs))

  // 释放端口 → 网关应当在 ≤4s 内接管（下一个退避点最迟 ~1.7s 后到）
  await new Promise((res) => holderA.close(res))
  const tookA = await until(async () => {
    const r = await req('http://127.0.0.1:' + portA + '/api/access/self', { headers: { 'x-dsh-panel': '1' } })
    if (r.status !== 200) return false
    return JSON.parse(r.body).plugin === 'dsh-web-remote'
  }, 4000, 50)
  chk('释放端口后 ≤4s 内网关接管并响应 /api/access/self', tookA >= 0, tookA >= 0 ? tookA + 'ms' : '超时')

  const healthA = JSON.parse((await req('http://127.0.0.1:' + portA + '/api/access/health', { headers: { 'x-dsh-panel': '1' } })).body)
  chk('接管后 /api/access/health 的 gateway.policy.state 回到 ok',
    healthA.ok === true && healthA.gateway.policy.state === 'ok' && healthA.gateway.listening === true,
    JSON.stringify({ state: healthA.gateway.policy.state, listening: healthA.gateway.listening, attempts: healthA.gateway.policy.attempts }))
  const selfA = JSON.parse((await req('http://127.0.0.1:' + portA + '/api/access/self', { headers: { 'x-dsh-panel': '1' } })).body)
  let stateJsonA = {}
  try { stateJsonA = JSON.parse(fs.readFileSync(path.join(STATE_A, 'state.json'), 'utf8')) } catch (e) {}
  chk('接管后应答的就是本实例（instanceId 与 state.json 一致）',
    Boolean(selfA.instanceId) && selfA.instanceId === stateJsonA.instanceId,
    selfA.instanceId + ' vs ' + (stateJsonA.instanceId || '?'))
  await killGateway(boxA)
  await wait(150)

  // ================= 用例 B：占端口的其实是自己的旧实例 =================
  holderB = http.createServer((rq, rs) => {
    holderBHits += 1
    rs.writeHead(200, { 'content-type': 'application/json' })
    // 伪装成 dsh-web-remote 的旧实例：instanceId 与本次启动的实例不同
    rs.end(JSON.stringify({ plugin: 'dsh-web-remote', instanceId: 'old-instance', pid: 4242, listening: true }))
  })
  const boundB = await listenWithRetry(holderB, 41795, 41809)
  if (boundB !== portB) console.log('--   占位端口改用 ' + boundB)
  portB = boundB

  boxB = startGateway(portB, STATE_B)
  await until(() => Boolean(boxB.ready), 5000, 30)
  await wait(1500)
  const snapB = lastSnap(boxB)
  chk('自身旧实例占端口时判成 occupied-by-self / occupant=self',
    Boolean(snapB) && snapB.policy.state === 'occupied-by-self' && snapB.policy.occupant === 'self',
    snapB && (snapB.policy.state + '/' + snapB.policy.occupant))
  chk('lastError 指名道姓写出被哪个 instanceId 占着',
    Boolean(snapB) && /old-instance/.test(String(snapB.policy.lastError || '')),
    snapB && snapB.policy.lastError)
  chk('旧实例没被强杀/强占（占位服务器仍在应答）',
    holderB.listening === true && holderBHits > 0 && boxB.child.exitCode === null,
    portB + ' hits=' + holderBHits + ' exitCode=' + boxB.child.exitCode)

  const gwSrc = fs.readFileSync(new URL('../lib/gateway.js', import.meta.url), 'utf8')
  chk('端口冲突路径没有任何杀进程代码（gateway.js 无 process.kill/taskkill/Stop-Process）',
    !/process\.kill|taskkill|Stop-Process/.test(gwSrc), 'static')

  await new Promise((res) => holderB.close(res))
  const tookB = await until(async () => {
    const r = await req('http://127.0.0.1:' + portB + '/api/access/self', { headers: { 'x-dsh-panel': '1' } })
    if (r.status !== 200) return false
    const j = JSON.parse(r.body)
    return j.plugin === 'dsh-web-remote' && j.instanceId !== 'old-instance'
  }, 4000, 50)
  chk('旧实例退出后 ≤4s 内自动接管', tookB >= 0, tookB >= 0 ? tookB + 'ms' : '超时')
  const healthB = JSON.parse((await req('http://127.0.0.1:' + portB + '/api/access/health', { headers: { 'x-dsh-panel': '1' } })).body)
  chk('接管后 policy.state 回到 ok 且 attempts 归零',
    healthB.gateway.policy.state === 'ok' && healthB.gateway.policy.attempts === 0,
    JSON.stringify({ state: healthB.gateway.policy.state, attempts: healthB.gateway.policy.attempts }))
  // ================= 用例 C（t21）：真实退避下的「释放后 ≤30s 接管」 =================
  // 不缩基数、不抄近路：让退避真的走到第 7~8 档（累计 ~52s），验证第 6 档之后封顶在 20s，
  // 再释放端口，证明接管时间 ≤22s（对外承诺 ≤30s）。
  const portC = await pickPort(41795, 41813, used)
  used.add(portC)
  const STATE_C = path.join(BASE, 'state-c')
  fs.mkdirSync(STATE_C, { recursive: true })
  let holderC = null
  // 顺序很关键：必须先让占位服务器真的 listen，再起网关。
  // 反过来写会变成竞态（网关偶尔先绑上，用例 C 前提就不成立，run-all 下已踩过一次）。
  holderC = http.createServer((rq, rs) => {
    rs.writeHead(200, { 'content-type': 'application/json' })
    rs.end(JSON.stringify({ who: 'some-other-service', port: portC }))
  })
  await new Promise((res, rej) => { holderC.once('error', rej); holderC.listen(portC, '127.0.0.1', res) })
  chk('用例 C：占位服务器先占住 ' + portC, holderC.listening === true, 'listening=' + holderC.listening)
  boxC = startGateway(portC, STATE_C, { realBackoff: true })
  await until(() => Boolean(boxC.ready), 8000, 40)
  // 真实退避到第 9 次：1.2+2+3+5+8+13+20+20 = 72.2s（这样能看到**连续两个** 20s 封顶档）
  const reachedC = await until(() => {
    const snap = lastSnap(boxC)
    return Boolean(snap && snap.policy && snap.policy.attempts >= 9)
  }, 95000, 100)
  const snapC = lastSnap(boxC)
  chk('真实退避（不缩基数）走到第 9 次尝试', reachedC >= 0,
    'reachedIn=' + (reachedC >= 0 ? reachedC + 'ms' : '超时') + ' attempts=' + (snapC ? snapC.policy.attempts : '?'))
  const seriesC = retrySeries(boxC)
  const gapsC = seriesC.slice(1).map((row, i) => row[1] - seriesC[i][1])
  // 硬断言（不允许"塌成常数"也不允许"封顶后继续涨"）：
  //   · 增长段（前 6 档 1.2/2/3/5/8/13s）必须**严格递增**；
  //   · 封顶段（第 7 档起）必须**恒等于 20000ms**（±60ms 抖动），不是 ≤、更不能是 30000/45000/60000。
  const growth = gapsC.slice(0, Math.min(6, gapsC.length))
  const cappedC = gapsC.slice(6)
  // 第一档的“间隔”是从进程 ready 到第一次尝试，机器繁忙时会夹带启动耗时（实测 2.6s）；
  // 从第二档起必须严格递增，第一档只要求落在 0.8–4s 的合理窗口，避免把调度抖动算成产品缺陷。
  const growthStrict = growth.length >= 5 && growth[0] >= 800 && growth[0] <= 4000 &&
    growth.slice(1).every((g, i) => g > growth[i])
  // 允许 ±300ms 的计时/日志抖动：关键是「就是 20s」，而不是 30/45/60s
  const capExact = cappedC.length >= 1 && cappedC.every((g) => g >= 19700 && g <= 20300)
  chk('前 6 档严格递增（增长段没塌成常数）', growthStrict, 'growth=' + growth.join(','))
  chk('第 7 档起恒等于 20000ms（封顶精确，不是 ≤20s）', capExact,
    'capped=' + cappedC.join(',') + ' 全序列=' + gapsC.join(','))
  chk('portPolicy 如实暴露 attempts / nextRetryAt（面板据此倒计时）',
    Boolean(snapC) && snapC.policy.attempts >= 8 && Number(snapC.policy.nextRetryAt) > 0 &&
    Number(snapC.policy.nextRetryAt) - Date.now() <= 21000,
    snapC && ('attempts=' + snapC.policy.attempts + ' nextIn=' + (Number(snapC.policy.nextRetryAt) - Date.now()) + 'ms'))

  const releaseAtC = Date.now()
  await new Promise((res) => holderC.close(res))
  // 关掉之后再确认真的不再 listen（否则后面的 /api/access/self 可能还打到占位服务器上）
  await until(() => holderC.listening === false, 3000, 20)
  // 等 30s（比断言阈值 22s 宽），这样偶发慢一拍也能先量出真实 took 再判是否超阈
  const tookC = await until(async () => {
    const r = await req('http://127.0.0.1:' + portC + '/api/access/self', { headers: { 'x-dsh-panel': '1' } })
    if (r.status !== 200) return false
    return JSON.parse(r.body).plugin === 'dsh-web-remote'
  }, 30000, 100)
  const tookMsC = tookC >= 0 ? (Date.now() - releaseAtC) : -1
  chk('释放占用后 ≤22s 自动接管（对外承诺 ≤30s，t21 端到端）',
    tookC >= 0 && tookMsC > 0 && tookMsC <= 22000, 'took=' + (tookC >= 0 ? tookMsC + 'ms' : '超时'))
  const healthCRes = await req('http://127.0.0.1:' + portC + '/api/access/health', { headers: { 'x-dsh-panel': '1' } })
  let healthC = {}
  try { healthC = JSON.parse(healthCRes.body) } catch (e) {}
  chk('用例 C 接管后 policy.state=ok 且 attempts 归零',
    healthC.ok === true && healthC.gateway && healthC.gateway.policy && healthC.gateway.policy.state === 'ok' && healthC.gateway.policy.attempts === 0,
    healthC.gateway ? JSON.stringify({ state: healthC.gateway.policy.state, attempts: healthC.gateway.policy.attempts }) : ('status=' + healthCRes.status + ' body=' + String(healthCRes.body).slice(0, 80)))
  await killGateway(boxC)
  boxC = null
  if (holderC && holderC.listening) await new Promise((res) => holderC.close(res))
  holderC = null
} catch (e) {
  fail++
  console.log('FAIL 测试异常 :: ' + String((e && e.stack) || e).slice(0, 400))
} finally {
  // 子进程一定要杀干净：连跑 3 次不能留僵尸占着端口
  await killGateway(boxA)
  await killGateway(boxB)
  await killGateway(boxC)
  if (holderA && holderA.listening) await new Promise((res) => holderA.close(res))
  if (holderB && holderB.listening) await new Promise((res) => holderB.close(res))
  try { fs.rmSync(BASE, { recursive: true, force: true }) } catch (e) {}
}

console.log('\nSUMMARY total=' + (pass + fail) + ' pass=' + pass + ' fail=' + fail + (skipped ? ' skipped=' + skipped : ''))
if (skipped) console.log('注意：' + skipped + ' 条断言未真跑（看上面的 SKIP 行）')
process.exit(fail ? 1 : 0)
