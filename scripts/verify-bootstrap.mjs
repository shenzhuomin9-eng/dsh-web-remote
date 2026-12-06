// dsh-web-remote / scripts/verify-bootstrap.mjs
// 一屏向导自检（GET /api/access/bootstrap + POST 动作 + 面板鉴权）。
// 覆盖：bootstrap 数据面形状、无头 401 / 带头 200、非回环 Origin 401、
// 响应体里绝不出现明文 access key（t18）、动作端点同样要面板头、/api/access/self 保持无鉴权。
// 运行：node scripts/verify-bootstrap.mjs
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

import { createAccessConsole } from '../lib/index.js'

const results = []
function record(name, ok, detail) {
  results.push({ name, ok, detail: detail || '' })
  process.stdout.write((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : '') + '\n')
}
async function check(name, fn) {
  try { record(name, true, await fn()) } catch (error) { record(name, false, (error && error.message) || String(error)) }
}

const TMP = path.join(os.tmpdir(), 'wr-bootstrap-' + process.pid + '-' + Date.now())
const HOME = path.join(TMP, 'home')
const STATE = path.join(TMP, 'state')
for (const dir of [HOME, STATE]) fs.mkdirSync(dir, { recursive: true })
fs.writeFileSync(path.join(HOME, '.credentials.yaml'),
  'client-connection/browser-session:\n  secret: "bootstrap-fixture-secret-0123456789"\n')
process.env.DSH_HOME = HOME
process.env.DSH_WEB_REMOTE_STATE = STATE
process.env.DSH_WEB_REMOTE_HEALTH_MS = '600000'
process.env.DSH_WEB_REMOTE_SYNC_MS = '600000'
process.env.DSH_WEB_REMOTE_LEGACY_TUNNEL_DIRS = ''

const KEY = 'k-bootstrap-' + crypto.randomBytes(6).toString('hex')
const PANEL = { 'x-dsh-panel': '1' }

function freePort() {
  return new Promise((resolve) => {
    const srv = net.createServer()
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)) })
  })
}
function call(port, method, pathname, options) {
  const opts = options || {}
  return new Promise((resolve, reject) => {
    const headers = Object.assign({}, PANEL, opts.headers)
    const payload = opts.body === undefined ? null : String(opts.body)
    if (payload !== null) headers['content-length'] = String(Buffer.byteLength(payload))
    const req = http.request({ host: '127.0.0.1', port: port, method: method, path: pathname, headers: headers }, function (res) {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (c) => (text += c))
      res.on('end', () => {
        let json = null
        try { json = JSON.parse(text) } catch (e) {}
        resolve({ status: res.statusCode, headers: res.headers, text: text, json: json })
      })
    })
    req.on('error', reject)
    if (payload !== null) req.write(payload)
    req.end()
  })
}

const port = await freePort()
const instance = createAccessConsole({
  plugin: { logLevel: 'error', singleInstance: false },
  gateway: { host: '127.0.0.1', port: port },
  access: { public: false, key: KEY },
  routes: { lan: { enabled: false }, relay: { enabled: false } },
})
await instance.start()

try {
  // ---------- 数据面 ----------
  await check('bootstrap 带面板头返回 200 且数据面形状正确', async function () {
    const res = await call(port, 'GET', '/api/access/bootstrap')
    if (res.status !== 200) throw new Error('status=' + res.status)
    const j = res.json
    if (!j || typeof j !== 'object') throw new Error('body 不是 JSON')
    if (typeof j.ready !== 'boolean') throw new Error('缺 ready')
    if (!Array.isArray(j.steps) || !j.steps.length) throw new Error('缺 steps')
    return 'ready=' + j.ready + ' steps=' + j.steps.length + ' len=' + res.text.length
  })

  await check('bootstrap 响应里没有明文 access key（grep k=<8+> 为空）', async function () {
    const res = await call(port, 'GET', '/api/access/bootstrap')
    if (res.text.indexOf(KEY) >= 0) throw new Error('body 里出现了完整 key')
    const hits = res.text.match(/k=[A-Za-z0-9_-]{8}/g) || []
    if (hits.length) throw new Error('命中 ' + hits.length + ' 处：' + hits[0])
    return 'hits=0 len=' + res.text.length
  })

  await check('bootstrap 以打码形式给出钥匙（keyMasked + keyLength）', async function () {
    const res = await call(port, 'GET', '/api/access/bootstrap')
    const j = res.json || {}
    if (typeof j.keyMasked !== 'string' || !j.keyMasked) throw new Error('缺 keyMasked')
    if (j.keyMasked.indexOf(KEY) >= 0) throw new Error('keyMasked 就是明文')
    if (Number(j.keyLength) !== KEY.length) throw new Error('keyLength=' + j.keyLength)
    return 'masked=' + j.keyMasked + ' len=' + j.keyLength
  })

  // ---------- 鉴权（t18）----------
  await check('GET /api/access/bootstrap 无 x-dsh-panel → 401 结构化 PANEL_UNAUTHORIZED', async function () {
    const res = await call(port, 'GET', '/api/access/bootstrap', { headers: { 'x-dsh-panel': '' } })
    if (res.status !== 401) throw new Error('status=' + res.status)
    if (!res.json || res.json.code !== 'PANEL_UNAUTHORIZED') throw new Error('body=' + res.text.slice(0, 120))
    return '401 ' + res.json.code + ' / ' + res.json.error
  })

  await check('GET /api/access/bootstrap 带面板头但 Origin 非回环 → 401', async function () {
    const res = await call(port, 'GET', '/api/access/bootstrap', { headers: { origin: 'https://evil.example' } })
    if (res.status !== 401) throw new Error('status=' + res.status)
    return '401'
  })

  await check('POST /api/access/bootstrap/ts-login 无 x-dsh-panel → 401', async function () {
    const res = await call(port, 'POST', '/api/access/bootstrap/ts-login', { headers: { 'x-dsh-panel': '' }, body: '{}' })
    if (res.status !== 401) throw new Error('status=' + res.status + ' body=' + res.text.slice(0, 120))
    const j = res.json || {}
    if (j.code !== 'PANEL_UNAUTHORIZED') throw new Error('body=' + res.text.slice(0, 120))
    return '401 ' + j.code
  })

  await check('POST /api/access/bootstrap/ts-login 带面板头可进入业务分支（非 401）', async function () {
    const res = await call(port, 'POST', '/api/access/bootstrap/ts-login', { body: '{}' })
    if (res.status === 401) throw new Error('不该被面板闸挡掉')
    if (res.text.indexOf('PANEL_UNAUTHORIZED') >= 0) throw new Error('仍然是 PANEL_UNAUTHORIZED')
    return 'status=' + res.status + ' body=' + res.text.slice(0, 60)
  })

  // ---------- t27/P1：pair / auth-* 混合闸（已授权放行、未授权过面板闸） ----------
  await check('pair 无头 → 401 且不含交接令牌/配对 URL', async function () {
    const res = await call(port, 'GET', '/api/access/pair', { headers: { 'x-dsh-panel': '' } })
    if (res.status !== 401) throw new Error('status=' + res.status)
    if (res.text.indexOf('"token"') >= 0 || res.text.indexOf('?t=') >= 0) throw new Error('body 含令牌：' + res.text.slice(0, 100))
    return '401 ' + (res.json && res.json.code)
  })
  await check('pair 带面板头 → 200', async function () {
    const res = await call(port, 'GET', '/api/access/pair')
    if (res.status !== 200) throw new Error('status=' + res.status)
    return 'len=' + res.text.length
  })
  await check('pair 带 LAN cookie（手机 ?k= 打开过）→ 200，不误伤设备配对', async function () {
    // 本套件是 public:false + 显式 key：先用 ?k= 换 cookie（模拟手机第一次打开）
    const grant = await call(port, 'GET', '/?k=' + KEY, { headers: { 'x-dsh-panel': '' } })
    const jar = String((grant.headers && grant.headers['set-cookie']) || '').split(';')[0]
    if (!/dsh_access=/.test(jar)) throw new Error('没拿到 LAN cookie：' + grant.status)
    // 注意：本套件的 call() 只认 headers/body，cookie 要放进 headers 里
    const res = await call(port, 'GET', '/api/access/pair', { headers: { cookie: jar, 'x-dsh-panel': '' } })
    if (res.status !== 200) throw new Error('status=' + res.status + ' body=' + String(res.text).slice(0, 100))
    return 'len=' + res.text.length
  })

  // ---------- t27 纵深防御：bootstrap 不吐本机绝对路径 ----------
  await check('bootstrap 响应体里没有 Windows 盘符路径（C:\\ / D:/ 形态）', async function () {
    const res = await call(port, 'GET', '/api/access/bootstrap')
    // 精确判据：盘符 + 分隔符，且后面不是另一个斜杠（排除 https:// 里的 "p:/"）
    const hits = res.text.match(/\b[A-Za-z]:[\\/](?![\\/])/g) || []
    if (hits.length) throw new Error('命中 ' + hits.length + ' 处：' + hits.slice(0, 3).join(' '))
    return 'hits=0 len=' + res.text.length
  })
  await check('paths 的 vendor/tailscale/cloudflared 已收敛为相对名', async function () {
    const res = await call(port, 'GET', '/api/access/bootstrap')
    const paths = (res.json && res.json.paths) || {}
    const bad = ['vendorDir', 'tailscale', 'cloudflared'].filter((k) => /^[A-Za-z]:[\\/]/.test(String(paths[k] || '')))
    if (bad.length) throw new Error('仍是绝对路径：' + JSON.stringify(paths))
    return JSON.stringify(paths)
  })

  // ---------- t27/F3：relay 未启用时健康自检不误报 ----------
  await check('relay 未启用（enabled:false）时 health.state=ok、failStreak=0、relayListening=null', async function () {
    // 本套件实例就是 relay:{enabled:false}；healthMs=600000 所以要手动多等几拍不现实，
    // 直接看快照字段语义（relayListening 必须是 null="不适用"，而不是 false="坏了"）。
    const res = await call(port, 'GET', '/api/access/health')
    const h = (res.json && res.json.health) || {}
    if (h.relayListening !== null) throw new Error('relayListening=' + JSON.stringify(h.relayListening))
    if (h.state !== 'ok') throw new Error('state=' + h.state)
    if (Number(h.failStreak) !== 0) throw new Error('failStreak=' + h.failStreak)
    return JSON.stringify({ state: h.state, relayListening: h.relayListening, failStreak: h.failStreak })
  })

  // ---------- self 保持无鉴权 ----------
  await check('/api/access/self 无鉴权仍 200，且只回身份字段', async function () {
    const res = await call(port, 'GET', '/api/access/self', { headers: { 'x-dsh-panel': '' } })
    if (res.status !== 200) throw new Error('status=' + res.status)
    const j = res.json || {}
    const allowed = ['plugin', 'instanceId', 'pid', 'startedAt', 'version', 'listening']
    const extra = Object.keys(j).filter((k) => allowed.indexOf(k) < 0)
    if (extra.length) throw new Error('多了字段：' + extra.join(','))
    if (res.text.indexOf(KEY) >= 0) throw new Error('body 里出现了 key')
    return 'plugin=' + j.plugin + ' pid=' + j.pid
  })

  // ---------- 面板复制链路：已鉴权的 /api/access/key ----------
  await check('/api/access/key 无头 401、带头才给真钥匙（面板复制用）', async function () {
    const noHead = await call(port, 'GET', '/api/access/key', { headers: { 'x-dsh-panel': '' } })
    const head = await call(port, 'GET', '/api/access/key')
    if (noHead.status !== 401) throw new Error('无头 status=' + noHead.status)
    if (head.status !== 200 || !head.json || head.json.key !== KEY) throw new Error('带头 status=' + head.status)
    return 'nohead=401 head=' + head.json.masked
  })
} finally {
  try { await instance.stop() } catch (e) {}
  try { fs.rmSync(TMP, { recursive: true, force: true }) } catch (e) {}
}

const failed = results.filter(function (item) { return !item.ok })
process.stdout.write('\n' + (results.length - failed.length) + '/' + results.length + ' 通过\n')
if (failed.length) {
  for (const item of failed) process.stdout.write('FAILED: ' + item.name + ' — ' + item.detail + '\n')
  process.exit(1)
}
process.exit(0)
