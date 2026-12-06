// dsh-web-remote / test/live-smoke.mjs
// 冒烟：拿到链接就能用 —— 入口页面能打开、门禁按模式工作、面板 API 按信任规则应答、流式通道能透传。
//
// 两条路径：
//   ① 默认（无参数）：**完全离线自包含** —— 自己起一个假 DSH 上游 + 真网关（临时端口、os.tmpdir 状态目录），
//      跑完整断言。CI / npm test 用这条，不依赖本机任何端口、任何已装实例。
//   ② `node test/live-smoke.mjs --live <port>`：连**已经在跑的**网关（宿主里那个真实例），
//      不发新 cookie、不改任何状态，只做只读断言。适合「重启 DSH 后手动确认面板真的活着」。
//      端口上没人监听时给出明确提示并 **exit 2**（区分「宿主没起」和「真失败」）。
//
// 注意：门禁断言（无钥 401 / ?k= 302 / 错钥）验的是 **private 模式**（access.public=false）。
// 产品默认是 public=true（有链接就能打开），所以自起路径显式构造 public:false 的实例。

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

const argv = process.argv.slice(2)
const liveIdx = argv.indexOf('--live')
const LIVE = liveIdx >= 0
const LIVE_PORT = LIVE ? Number(argv[liveIdx + 1]) : 0
const KEY = 'smoke-' + crypto.randomBytes(8).toString('hex')
const UPSTREAM_HTML = '<!doctype html><html><head><title>fake dsh</title></head><body><div id=app>dsh</div></body></html>'

// ---- 隔离：状态目录 / DSH_HOME 全在 os.tmpdir()，绝不碰真实 ~/.dsh/dsh-web-remote ----
const BASE = path.join(os.tmpdir(), 'dsh-live-smoke-' + process.pid + '-' + Date.now())
const HOME = path.join(BASE, 'home')
const STATE = path.join(BASE, 'state')
fs.mkdirSync(HOME, { recursive: true })
fs.mkdirSync(STATE, { recursive: true })
// createAccessConsole 要读 browser-session secret 签 cookie：写一份纯假夹具，不复制真实凭据
fs.writeFileSync(path.join(HOME, '.credentials.yaml'),
  'client-connection/browser-session:\n  secret: "smoke-only-fake-secret-0123456789"\n')
process.env.DSH_HOME = HOME
process.env.DSH_WEB_REMOTE_STATE = STATE
process.env.CF_API_BASE = 'http://127.0.0.1:9'   // 绊线：本脚本不该发任何 CF 请求
process.env.DSH_WEB_REMOTE_HEALTH_MS = '600000'
process.env.DSH_WEB_REMOTE_SYNC_MS = '600000'

let pass = 0
let fail = 0
const chk = (name, ok, extra) => {
  ok ? pass++ : fail++
  console.log((ok ? 'ok   ' : 'FAIL ') + name + (extra ? '  [' + String(extra).slice(0, 130) + ']' : ''))
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

function get(port, pathname, headers) {
  return new Promise(function (resolve, reject) {
    const req = http.request({ host: '127.0.0.1', port, method: 'GET', path: pathname, headers: headers || {}, agent: false, timeout: 8000 }, function (res) {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', reject)
    req.on('timeout', () => { try { req.destroy(new Error('ETIMEDOUT')) } catch (e) {} })
    req.end()
  })
}

function freePort() {
  return new Promise(function (resolve, reject) {
    const probe = net.createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', function () {
      const port = probe.address().port
      probe.close(function () { resolve(port) })
    })
  })
}

// ================= 断言集合（两条路径共用；只有门禁那几条自起才有意义） =================
async function assertSmoke(port, opts) {
  const o = opts || {}
  const H = { 'x-dsh-panel': '1' }

  // 1) 入口页面：能打开、是 HTML、注入了脚本。
  //    live 模式拿不到对方的 access key，如果对端是 private 模式，`/` 只会给 401 钥匙页 ——
  //    那也是「网关活着」的正当证据，所以这里允许两种形态，但都要断言到底拿到了哪一种。
  const page = await get(port, '/', o.cookie ? { cookie: o.cookie } : {})
  if (o.allowKeyPage && page.status === 401) {
    chk('入口页面处于 private 模式：无钥匙 → 401 钥匙页（含「输入访问钥匙」）',
      /输入访问钥匙/.test(page.body), 'status=401 bytes=' + page.body.length)
  } else {
    chk('入口页面 200 且是 HTML', page.status === 200 && /html/.test(String(page.headers['content-type'] || '')),
      'status=' + page.status + ' ct=' + page.headers['content-type'] + ' bytes=' + page.body.length)
    // 注入的是一段内联 <script>（内容随版本变），判据用「比上游原文更长 + 多了 script + </body> 仍在」
    chk('入口页面被注入了脚本（不是上游原样）',
      page.body.length > UPSTREAM_HTML.length && /<script/i.test(page.body) && /<\/body>/i.test(page.body),
      'upstream=' + UPSTREAM_HTML.length + 'B served=' + page.body.length + 'B')
  }

  // 2) 面板 API 的信任规则：无头 401 / 带头 200
  const cardsNo = await get(port, '/api/access/cards', o.cookie ? { cookie: o.cookie } : {})
  const cardsYes = await get(port, '/api/access/cards', Object.assign({}, H, o.cookie ? { cookie: o.cookie } : {}))
  chk('/api/access/cards 无 x-dsh-panel → 401', cardsNo.status === 401, 'status=' + cardsNo.status)
  let cardsJson = null
  try { cardsJson = JSON.parse(cardsYes.body) } catch (e) {}
  chk('/api/access/cards 带 x-dsh-panel → 200 且四张卡',
    cardsYes.status === 200 && Boolean(cardsJson) && Array.isArray(cardsJson.cards) && cardsJson.cards.length === 4,
    'status=' + cardsYes.status + ' cards=' + (cardsJson && cardsJson.cards ? cardsJson.cards.length : 'n/a'))
  chk('/api/access/cards 响应体不含 access key 明文',
    cardsYes.body.indexOf(o.key || '@@never@@') < 0, 'keyLeak=' + (cardsYes.body.indexOf(o.key || '@@never@@') >= 0))

  // 3) 流式通道（SSE）能穿透网关：证明不是「只代理 GET 静态页」
  if (o.sseUrl) {
    const sse = await get(port, o.sseUrl, o.cookie ? { cookie: o.cookie } : {})
    chk('SSE 流式响应穿透网关', sse.status === 200 && /event-stream/.test(String(sse.headers['content-type'] || '')) && sse.body.indexOf('data: hello') >= 0,
      'status=' + sse.status + ' ct=' + sse.headers['content-type'] + ' body=' + sse.body.slice(0, 40))
  }

  // 4) 健康端点（自起 / 已跑网关都应该有）
  const health = await get(port, '/api/access/health', H)
  let healthJson = null
  try { healthJson = JSON.parse(health.body) } catch (e) {}
  chk('/api/access/health 带面板头 200 且 gateway.listening=true',
    health.status === 200 && Boolean(healthJson) && healthJson.gateway && healthJson.gateway.listening === true,
    'status=' + health.status + ' listening=' + (healthJson && healthJson.gateway && healthJson.gateway.listening))
}

// ================= ① 默认：自起假上游 + 真网关 =================
async function runOffline() {
  const dshPort = await freePort()
  const gwPort = await freePort()

  // 假 DSH 上游：HTML 首页 + /ping + 一条 SSE；不写任何真实数据
  const upstream = http.createServer(function (req, res) {
    const url = String(req.url || '/').split('?')[0]
    if (url === '/ping') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('pong'); return }
    if (url === '/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' })
      res.write('data: hello\n\n')
      res.end()
      return
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(UPSTREAM_HTML)
  })
  await new Promise((r) => upstream.listen(dshPort, '127.0.0.1', r))

  const { createAccessConsole } = await import('../lib/index.js')
  const instance = createAccessConsole({
    plugin: { logLevel: 'error', singleInstance: false },
    gateway: { host: '127.0.0.1', port: gwPort },
    dsh: { host: '127.0.0.1', port: dshPort, probePath: '/ping', probeTimeoutMs: 800, refreshMs: 30000 },
    access: { public: false, key: KEY },   // private 模式：下面要验门禁
    routes: { lan: { enabled: false }, relay: { enabled: false } },
  })
  try {
    await instance.start()
    chk('自起网关监听在临时端口 ' + gwPort, Boolean(instance.gateway.server && instance.gateway.server.listening),
      'listening=' + Boolean(instance.gateway.server && instance.gateway.server.listening))

    // 门禁三段：无钥 401 → ?k= 302 换 cookie → 带 cookie 200
    const denied = await get(gwPort, '/')
    chk('private 模式：无钥匙访问 → 401 且是钥匙页', denied.status === 401 && /输入访问钥匙/.test(denied.body),
      'status=' + denied.status)
    const grant = await get(gwPort, '/?k=' + KEY)
    const cookie = String(grant.headers['set-cookie'] || '').split(';')[0]
    chk('?k= 换长期 cookie：302 + Set-Cookie', grant.status === 302 && /dsh_access=/.test(cookie),
      'status=' + grant.status + ' cookie=' + cookie.slice(0, 20))

    await assertSmoke(gwPort, { cookie: cookie, key: KEY, sseUrl: '/events' })
    console.log('LIVE_SMOKE_OK (offline, gw=' + gwPort + ' upstream=' + dshPort + ')')
  } finally {
    await Promise.race([instance.stop().catch(() => {}), wait(5000)])
    try { upstream.closeAllConnections && upstream.closeAllConnections() } catch (e) {}
    await Promise.race([new Promise((r) => upstream.close(r)), wait(5000)])
  }
}

// ================= ② --live <port>：连已存在的网关 =================
async function runLive() {
  if (!Number.isFinite(LIVE_PORT) || LIVE_PORT <= 0) {
    console.log('用法：node test/live-smoke.mjs --live <网关端口>')
    console.log('（自起离线冒烟直接 `node test/live-smoke.mjs`，不需要参数）')
    process.exit(2)
  }
  // 先确认端口上真的是本项目网关；连不上 / 不是网关 → exit 2（「没起」而不是「失败」）
  let self = null
  try { self = JSON.parse((await get(LIVE_PORT, '/api/access/self')).body) } catch (e) { self = null }
  if (!self || self.plugin !== 'dsh-web-remote') {
    // 端口上可能压根没人，也可能蹲着一个**旧版本**网关（它的 /api/access/self 还不存在）。
    let something = false
    try { const ping = await get(LIVE_PORT, '/ping'); something = ping.status > 0 } catch (e) { something = false }
    if (something) {
      console.log('127.0.0.1:' + LIVE_PORT + ' 上有 HTTP 服务，但不是（新版本）dsh-web-remote 网关 —— /api/access/self 没有应答。')
      console.log('  多半是旧版本还在跑：重启 DSH 让新代码加载后再试；')
      console.log('  这也是「内嵌面板要重启才生效」的同一个原因。')
    } else {
      console.log('宿主未就绪：127.0.0.1:' + LIVE_PORT + ' 上没有监听。')
      console.log('  ① 先确认 DSH 与插件已启动（面板 设置 → 远程访问 能打开）；')
      console.log('  ② 或者不带参数跑离线自包含冒烟：node test/live-smoke.mjs')
    }
    process.exit(2)   // 2 = 未就绪（不是断言失败），CI 上可与真失败区分
  }
  console.log('--live target = 127.0.0.1:' + LIVE_PORT + ' instanceId=' + self.instanceId)
  chk('已存在的网关自报 plugin=dsh-web-remote 且 listening', self.listening === true, 'listening=' + self.listening)
  const ping = await get(LIVE_PORT, '/ping')
  chk('/ping 免钥匙可达', ping.status === 200, 'status=' + ping.status)
  // live 模式拿不到这个实例的 access key（也不该去读状态目录），所以门禁与 SSE 跳过，
  // 只验「任何人都能做的只读断言」+ 面板 API 的信任规则。
  await assertSmoke(LIVE_PORT, { key: '@@live-no-key@@', sseUrl: null, allowKeyPage: true })
  console.log('LIVE_SMOKE_OK (live, port=' + LIVE_PORT + ')')
}

try {
  if (LIVE) await runLive()
  else await runOffline()
} catch (error) {
  fail++
  console.log('FAIL 冒烟异常 :: ' + String((error && error.message) || error).slice(0, 300))
} finally {
  try { fs.rmSync(BASE, { recursive: true, force: true }) } catch (e) {}
}

console.log('\nSUMMARY total=' + (pass + fail) + ' pass=' + pass + ' fail=' + fail)
process.exit(fail ? 1 : 0)
