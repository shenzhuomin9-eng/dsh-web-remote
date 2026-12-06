// scripts/verify-json-gzip.mjs — 验收：插件自生成的大 JSON 有 gzip，小响应不加壳
//
// 旧版只是 console.log(JSON.stringify(...))：跑完没崩就算绿，**从来没验收过 gzip 行为**，
// 而且端口写死 41857（并发跑测必撞）。现在：真断言 + 动态端口 + 临时状态目录。
//
// 断言依据（先量过产品实际行为，再按「应该怎样」写死）：
//   - /api/access/entries?qr=1   gzip 993B → 解压 2903B，vary: accept-encoding
//   - /api/access/deploy/plan    gzip 773B → 解压 1502B，vary: accept-encoding
//   - 同两个 URL 用 identity     无 content-encoding，content-length = 原始长度
//   - /api/access/self（134B，< compress.httpThresholdBytes=1024）不加壳
import http from 'node:http'
import net from 'node:net'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'

const BASE = path.join(os.tmpdir(), 'dsh-json-gzip-' + process.pid + '-' + Date.now())
const HOME = path.join(BASE, 'home')
const STATE = path.join(BASE, 'state')
for (const dir of [HOME, STATE]) fs.mkdirSync(dir, { recursive: true })
// 自造 credentials.yaml（lib 的 cookie 签名要读 browser-session secret，缺文件会 ENOENT）
fs.writeFileSync(path.join(HOME, '.credentials.yaml'),
  'client-connection/browser-session:\n  secret: "verify-only-fake-secret-0123456789"\n')
process.env.DSH_HOME = HOME
process.env.DSH_WEB_REMOTE_STATE = STATE
process.env.CF_API_BASE = 'http://127.0.0.1:9'      // 绊线：本套件不该发任何 CF 请求
process.env.DSH_WEB_REMOTE_HEALTH_MS = '600000'
process.env.DSH_WEB_REMOTE_SYNC_MS = '600000'
// 本套件只验 gzip，不验依赖探测。真实环境里 cloudflared 装没装会改变 deploy/plan 的响应体大小，
// 网络慢/被代理拦时还可能把 plan 拖过 20s（全量串行时曾 6/7，单跑 9/9）。
// 固定「没装」：plan 一定带完整 install 方案（大 JSON），且 planInstall 已改成不做 HEAD，耗时只取决于插件自身。
process.env.DSH_ACCESS_CONSOLE_DEP_STUB = 'missing'

let pass = 0
let fail = 0
let skipped = 0
const chk = (name, ok, extra) => {
  ok ? pass++ : fail++
  console.log((ok ? 'ok   ' : 'FAIL ') + name + (extra ? '  [' + String(extra).slice(0, 140) + ']' : ''))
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

// 一次请求：拿到状态码、头、**线上字节**、以及（若是 gzip）解压后的字节
function get(port, pathname, encoding) {
  return new Promise(function (resolve, reject) {
    const req = http.request({
      host: '127.0.0.1', port, path: pathname, agent: false, timeout: 20000,   // deploy/plan?route=cloudflare 会去探测 cloudflared（实测 ~4.5s），留足余量
      headers: { 'accept-encoding': encoding, 'x-dsh-panel': '1' },
    }, function (res) {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', function () {
        const wire = Buffer.concat(chunks)
        let decoded = wire
        let decodeError = ''
        try { if (/gzip/i.test(String(res.headers['content-encoding'] || ''))) decoded = zlib.gunzipSync(wire) } catch (e) { decodeError = String(e.message) }
        resolve({ status: res.statusCode, headers: res.headers, wire: wire.length, decoded: decoded.length, body: decoded.toString('utf8'), decodeError })
      })
    })
    req.on('error', reject)
    req.on('timeout', () => { try { req.destroy(new Error('ETIMEDOUT')) } catch (e) {} })
    req.end()
  })
}
const parse = (text) => { try { return JSON.parse(text) } catch (e) { return null } }

const port = await freePort()
const { createAccessConsole } = await import('../lib/index.js')
const inst = createAccessConsole({
  plugin: { logLevel: 'error', singleInstance: false },
  gateway: { host: '127.0.0.1', port },
  access: { public: true },
  routes: { lan: { enabled: false }, relay: { enabled: false } },
})

try {
  await inst.start()
  const threshold = Number((inst.config && inst.config.compress && inst.config.compress.httpThresholdBytes) || 1024)

  // ---------- 大 JSON：gzip 确实生效、解压后是可解析的 JSON ----------
  const bigGz = await get(port, '/api/access/entries?qr=1', 'gzip')
  const bigIdentity = await get(port, '/api/access/entries?qr=1', 'identity')
  const bigJsonGz = parse(bigGz.body)
  const bigJsonRaw = parse(bigIdentity.body)

  chk('大 JSON（entries?qr=1）带 accept-encoding: gzip → content-encoding: gzip',
    bigGz.status === 200 && /gzip/i.test(String(bigGz.headers['content-encoding'] || '')),
    'status=' + bigGz.status + ' ce=' + bigGz.headers['content-encoding'])
  chk('gzip 解压后是合法 JSON（不是坏壳）',
    bigJsonGz !== null && bigGz.decodeError === '', bigGz.decodeError || ('keys=' + Object.keys(bigJsonGz || {}).join(',')))
  chk('gzip 响应带 vary: accept-encoding（缓存要分编码）',
    /accept-encoding/i.test(String(bigGz.headers['vary'] || '')), 'vary=' + bigGz.headers['vary'])
  chk('gzip 的 content-length 与线上字节自洽，且确实比原文小',
    Number(bigGz.headers['content-length']) === bigGz.wire && bigGz.wire < bigIdentity.wire && bigGz.decoded > threshold,
    'wire=' + bigGz.wire + 'B cl=' + bigGz.headers['content-length'] + ' decoded=' + bigGz.decoded + 'B identity=' + bigIdentity.wire + 'B 阈值=' + threshold)

  chk('同 URL 用 identity → 不加壳，content-length 等于原文长度',
    bigIdentity.status === 200 && !bigIdentity.headers['content-encoding'] &&
    Number(bigIdentity.headers['content-length']) === bigIdentity.wire,
    'ce=' + (bigIdentity.headers['content-encoding'] || '(none)') + ' cl=' + bigIdentity.headers['content-length'] + ' wire=' + bigIdentity.wire)
  chk('identity 正文可以直接解析，且与 gzip 解压后是同一份数据',
    bigJsonRaw !== null && bigJsonGz !== null && JSON.stringify(Object.keys(bigJsonRaw).sort()) === JSON.stringify(Object.keys(bigJsonGz).sort()),
    'rawKeys=' + Object.keys(bigJsonRaw || {}).length + ' gzKeys=' + Object.keys(bigJsonGz || {}).length)

  // ---------- 第二个大 JSON：deploy/plan ----------
  const planGz = await get(port, '/api/access/deploy/plan?route=cloudflare', 'gzip')
  const planJson = parse(planGz.body)
  chk('deploy/plan 带 gzip → content-encoding: gzip 且解压可解析',
    planGz.status === 200 && /gzip/i.test(String(planGz.headers['content-encoding'] || '')) && planJson !== null,
    'status=' + planGz.status + ' ce=' + planGz.headers['content-encoding'] + ' wire=' + planGz.wire + 'B decoded=' + planGz.decoded + 'B')
  chk('deploy/plan 也带 vary: accept-encoding',
    /accept-encoding/i.test(String(planGz.headers['vary'] || '')), 'vary=' + planGz.headers['vary'])

  // ---------- 小响应：不许加壳 ----------
  const smallGz = await get(port, '/api/access/self', 'gzip')
  chk('小响应（/api/access/self ' + smallGz.wire + 'B < 阈值 ' + threshold + '）不加 gzip 壳',
    smallGz.status === 200 && !smallGz.headers['content-encoding'] && smallGz.decoded < threshold && parse(smallGz.body) !== null,
    'ce=' + (smallGz.headers['content-encoding'] || '(none)') + ' bytes=' + smallGz.wire + ' 阈值=' + threshold)
} catch (error) {
  fail++
  console.log('FAIL 测试异常 :: ' + String((error && error.message) || error).slice(0, 300))
} finally {
  try { await inst.stop() } catch (e) {}
  try { fs.rmSync(BASE, { recursive: true, force: true }) } catch (e) {}
}

console.log('\nSUMMARY total=' + (pass + fail) + ' pass=' + pass + ' fail=' + fail + (skipped ? ' skipped=' + skipped : ''))
if (skipped) console.log('注意：' + skipped + ' 条断言未真跑（看上面的 SKIP 行）')
process.exit(fail ? 1 : 0)
