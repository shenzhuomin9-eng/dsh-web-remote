// dsh-web-remote / scripts/verify-headers.mjs
// 回归套件：响应头里 transfer-encoding 与 content-length 绝不能同时出现（RFC 7230 §3.3.2）。
//
// 背景（真实事故）：网关注入 HTML 时把上游头整体复制过来（含 transfer-encoding: chunked），
// 又补了 content-length，严格客户端直接 `Parse Error: Content-Length can't be present with
// Transfer-Encoding` —— Node 的 http 客户端、fetch、curl -v 全都拒收，面板白屏。
//
// 本套件只用 Node 内置模块：
//   1) 本地 stub 上游（充当 DSH）按 8 种形态回包：chunked / 显式长度 / gzip chunked / 304 /
//      HEAD / 大 body / 可缓存的 JSON-RPC / 上游 500；
//   2) 每条都用 **raw socket** 读原始响应头（不用 fetch —— 双头时 fetch 直接抛，测不出细节）；
//   3) 再用正常 http.Agent 客户端把 body 读完，核对字节数与 content-length 一致；
//   4) 最后用 curl -sD - 做一次真实链路复验（/ 与 /api/access/health 各只能命中一个框架头）。
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import zlib from 'node:zlib'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const { normalizeConfig, createRouteRegistry } = await import(pathToFileURL(path.join(ROOT, 'lib/index.js')).href)
const { createGateway } = await import(pathToFileURL(path.join(ROOT, 'lib/gateway.js')).href)
const { createLogger } = await import(pathToFileURL(path.join(ROOT, 'lib/support.js')).href)

const TMP = path.join(os.tmpdir(), 'wr-headers-' + process.pid + '-' + Date.now())
const STATE = path.join(TMP, 'state')
fs.mkdirSync(STATE, { recursive: true })

let pass = 0
let fail = 0
function chk(name, ok, extra) {
  ok ? pass++ : fail++
  console.log((ok ? 'ok   ' : 'FAIL ') + name + (extra ? '  [' + String(extra).slice(0, 200) + ']' : ''))
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)) })
  })
}

// ---------- stub 上游（扮演 DSH） ----------
const BIG = 'B'.repeat(600 * 1024)
const HTML = '<!doctype html><html><head><title>stub dsh</title></head><body><div id="root">hello</div></body></html>'
const upstream = http.createServer((req, res) => {
  const url = String(req.url || '/')
  if (url === '/__probe') { res.writeHead(204); res.end(); return }
  if (url === '/chunked-html') {
    // 关键情形：没有 content-length，Node 自动 chunked
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.write(HTML.slice(0, 40)); res.end(HTML.slice(40))
    return
  }
  if (url === '/explicit-length') {
    const body = JSON.stringify({ ok: true, note: 'explicit length' })
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-length': String(Buffer.byteLength(body)) })
    res.end(body)
    return
  }
  if (url === '/gzip-chunked') {
    const gz = zlib.gzipSync(Buffer.from(JSON.stringify({ ok: true, gz: true, filler: 'x'.repeat(2000) })))
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-encoding': 'gzip' })
    res.write(gz.slice(0, 10)); res.end(gz.slice(10))
    return
  }
  if (url === '/etag') {
    if (String(req.headers['if-none-match'] || '') === '"stub-1"') {
      res.writeHead(304, { etag: '"stub-1"', 'cache-control': 'max-age=5' })
      res.end()
      return
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', etag: '"stub-1"' })
    res.end(HTML)
    return
  }
  if (url === '/big') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.write(BIG.slice(0, 300000)); res.end(BIG.slice(300000))
    return
  }
  if (url === '/boom') {
    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('stub upstream exploded')
    return
  }
  if (url === '/api/session/list') {
    // 走网关的「可缓存 JSON / 只读 RPC」改写路径（store 分支会重新定长度）
    const body = JSON.stringify({ sessions: [{ id: 's1', title: 'stub session' }], pad: 'y'.repeat(1500) })
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    res.write(body.slice(0, 20)); res.end(body.slice(20))
    return
  }
  // 默认就是 DSH 首页（探活与 HTML 注入都打到这）
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  res.write(HTML.slice(0, 20)); res.end(HTML.slice(20))
})
const upstreamPort = await freePort()
await new Promise((resolve) => upstream.listen(upstreamPort, '127.0.0.1', resolve))

// ---------- 网关（指向 stub 上游） ----------
const gwPort = await freePort()
process.env.DSH_WEB_REMOTE_STATE = STATE
const gateway = createGateway({
  config: normalizeConfig({
    plugin: { logLevel: 'error' },
    gateway: { host: '127.0.0.1', port: gwPort },
    dsh: { port: upstreamPort },
    routes: { lan: { enabled: false }, relay: { host: '127.0.0.1', port: gwPort + 100, enabled: false } },
  }),
  logger: createLogger({ level: 'error', file: path.join(STATE, 'access.log'), ringSize: 50 }),
  routes: createRouteRegistry([]),
  keys: { value: 'k-headers-0123456789abcdef', source: 'auto' },
  handoff: { verify: () => false, sign: () => '' },
  dshCookie: () => 'dsh-auth-stub=1',
  selectFastest: async () => ({ winner: null, timings: [] }),
  stateDir: STATE,
})
await gateway.start()

// ---------- raw socket：读原始响应头 ----------
function rawRequest(pathname, opts) {
  const options = opts || {}
  return new Promise((resolve) => {
    const socket = net.connect(gwPort, '127.0.0.1', () => {
      const host = '127.0.0.1:' + gwPort
      let head = (options.method || 'GET') + ' ' + pathname + ' HTTP/1.1\r\nHost: ' + host + '\r\nConnection: close\r\n'
      if (options.gzip) head += 'Accept-Encoding: gzip\r\n'
      if (options.headers) for (const k of Object.keys(options.headers)) head += k + ': ' + options.headers[k] + '\r\n'
      if (options.body) {
        head += 'Content-Type: application/json\r\nContent-Length: ' + Buffer.byteLength(options.body) + '\r\n'
      }
      head += '\r\n'
      socket.write(head)
      if (options.body) socket.write(options.body)
    })
    const chunks = []
    socket.on('data', (c) => chunks.push(c))
    socket.on('error', () => {})
    socket.on('end', () => {
      const buf = Buffer.concat(chunks)
      const sep = buf.indexOf('\r\n\r\n')
      const headText = sep >= 0 ? buf.slice(0, sep).toString('latin1') : buf.toString('latin1')
      const rawBody = sep >= 0 ? buf.slice(sep + 4) : Buffer.alloc(0)
      const status = Number((/^HTTP\/1\.[01] (\d{3})/.exec(headText) || [])[1] || 0)
      const headers = {}
      for (const line of headText.split('\r\n').slice(1)) {
        const idx = line.indexOf(':')
        if (idx < 0) continue
        const key = line.slice(0, idx).trim().toLowerCase()
        const value = line.slice(idx + 1).trim()
        if (headers[key] === undefined) headers[key] = value
        else headers[key] = headers[key] + ', ' + value
      }
      resolve({ status, headers, body: rawBody, headText })
    })
    socket.setTimeout(15000, () => { try { socket.destroy() } catch (e) {} })
  })
}

function framingOf(headers) {
  const te = headers['transfer-encoding']
  const cl = headers['content-length']
  return { te: te, cl: cl, both: Boolean(te) && Boolean(cl) }
}

function dechunk(body) {
  // 只用于「正常客户端读完」的交叉验证：这里用 http.Agent 客户端，不手写 dechunk
  return body
}

function viaAgent(pathname, opts) {
  const options = opts || {}
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: gwPort, path: pathname, method: options.method || 'GET', headers: options.headers || {}, agent: new http.Agent({ keepAlive: false }) }, (res) => {
      const parts = []
      res.on('data', (c) => parts.push(c))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }))
    })
    req.on('error', reject)
    if (options.body) req.write(options.body)
    req.end()
  })
}

try {
  // ① HTML 注入路径（上游 chunked，无 content-length）——本次事故的主现场
  const html = await rawRequest('/')
  const f1 = framingOf(html.headers)
  chk('① HTML 注入（上游 chunked）：不同时发 transfer-encoding 与 content-length', !f1.both, 'te=' + f1.te + ' cl=' + f1.cl)
  chk('① HTML 注入仍只发 content-length（已知长度）', Boolean(f1.cl) && !f1.te, 'te=' + f1.te + ' cl=' + f1.cl)
  const htmlAgent = await viaAgent('/')
  const htmlText = htmlAgent.body.toString('utf8')
  chk('① 正常 http.Agent 客户端能完整读完注入后的 HTML（长度一致，且确实注入了脚本）',
    htmlAgent.status === 200 && String(htmlAgent.body.length) === String(f1.cl) && /<script>/i.test(htmlText) && htmlText.length > HTML.length,
    'len=' + htmlAgent.body.length + ' cl=' + f1.cl + ' injected=' + (htmlText.length > HTML.length))

  // ② 上游显式 content-length（JSON）
  const explicit = await rawRequest('/explicit-length')
  const f2 = framingOf(explicit.headers)
  chk('② 上游显式 content-length：不同时发两种框架头', !f2.both, 'te=' + f2.te + ' cl=' + f2.cl)

  // ③ gzip + chunked（网关走流式 gzip 分支时必须只留 chunked）
  const gz = await rawRequest('/gzip-chunked', { gzip: true })
  const f3 = framingOf(gz.headers)
  chk('③ gzip chunked：不同时发两种框架头', !f3.both, 'te=' + f3.te + ' cl=' + f3.cl)
  const gzAgent = await viaAgent('/gzip-chunked', { headers: { 'accept-encoding': 'gzip' } })
  chk('③ gzip 链路能被正常客户端读完（且确实压缩）', gzAgent.status === 200 && gzAgent.body.length > 0 && /gzip/.test(String(gzAgent.headers['content-encoding'] || '')),
    'status=' + gzAgent.status + ' len=' + gzAgent.body.length + ' enc=' + gzAgent.headers['content-encoding'])

  // ④ 304（无 body：两个框架头都不该出现）
  const notModified = await rawRequest('/etag', { headers: { 'if-none-match': '"stub-1"' } })
  const f4 = framingOf(notModified.headers)
  chk('④ 304 响应不同时发两种框架头', !f4.both && notModified.status === 304, 'status=' + notModified.status + ' te=' + f4.te + ' cl=' + f4.cl)

  // ⑤ HEAD（无 body）
  const head = await rawRequest('/', { method: 'HEAD' })
  const f5 = framingOf(head.headers)
  chk('⑤ HEAD 响应不同时发两种框架头', !f5.both, 'status=' + head.status + ' te=' + f5.te + ' cl=' + f5.cl)

  // ⑥ 大 body（>512KB，上游 chunked）
  const big = await rawRequest('/big')
  const f6 = framingOf(big.headers)
  chk('⑥ 大 body(600KB)：不同时发两种框架头', !f6.both, 'te=' + f6.te + ' cl=' + f6.cl)
  const bigAgent = await viaAgent('/big')
  chk('⑥ 大 body 能被正常客户端完整读完（字节数 == content-length）',
    bigAgent.status === 200 && String(bigAgent.body.length) === String(f6.cl) && bigAgent.body.length >= 600 * 1024,
    'len=' + bigAgent.body.length + ' cl=' + f6.cl)

  // ⑦ JSON-RPC 改写路径（网关 store 分支会重新定长度）
  const rpc = await rawRequest('/api/session/list', { method: 'POST', body: JSON.stringify({ session: 'x' }) })
  const f7 = framingOf(rpc.headers)
  chk('⑦ JSON-RPC 改写路径：不同时发两种框架头', !f7.both, 'status=' + rpc.status + ' te=' + f7.te + ' cl=' + f7.cl)
  const rpcAgent = await viaAgent('/api/session/list', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session: 'x' }) })
  chk('⑦ JSON-RPC 路径能被正常客户端读完（状态与长度自洽）',
    rpcAgent.status === rpc.status && (rpcAgent.body.length === 0 || String(rpcAgent.body.length) === String(f7.cl || rpcAgent.body.length)),
    'status=' + rpcAgent.status + ' len=' + rpcAgent.body.length + ' cl=' + f7.cl)

  // ⑧ 上游错误页（500 文本）
  const boom = await rawRequest('/boom')
  const f8 = framingOf(boom.headers)
  chk('⑧ 上游 500 错误页：不同时发两种框架头', !f8.both && boom.status === 500, 'status=' + boom.status + ' te=' + f8.te + ' cl=' + f8.cl)

  // ⑨ 网关自己的面板 API（/api/access/health）：同样只能有一个框架头
  const health = await rawRequest('/api/access/health', { headers: { 'x-dsh-panel': '1' } })
  const f9 = framingOf(health.headers)
  chk('⑨ 面板 API /api/access/health：不同时发两种框架头', !f9.both && health.status === 200, 'status=' + health.status + ' te=' + f9.te + ' cl=' + f9.cl)

  // ⑩ 真实链路复验：curl -sD - 的头部块里框架头只能命中一个
  // 注意：网关跑在本进程里，绝对不能 execFileSync（会阻塞事件循环 → curl 必然超时）。
  function curlHeaderFramingCount(pathname) {
    return new Promise((resolve) => {
      const args = ['-s', '-m', '10', '--noproxy', '*', '-D', '-', '-o', os.platform() === 'win32' ? 'NUL' : '/dev/null', 'http://127.0.0.1:' + gwPort + pathname]
      const child = spawn('curl', args, { windowsHide: true })
      let out = ''
      let err = ''
      child.stdout.on('data', (d) => (out += d))
      child.stderr.on('data', (d) => (err += d))
      child.on('error', (e) => resolve({ error: String((e && e.message) || e) }))
      child.on('exit', (code) => {
        if (code !== 0) return resolve({ error: 'curl exit ' + code + ' ' + String(err).slice(0, 120) })
        const headBlock = out.split(/\r?\n\r?\n/)[0].toLowerCase()
        const te = (headBlock.match(/^transfer-encoding:/gm) || []).length
        const cl = (headBlock.match(/^content-length:/gm) || []).length
        resolve({ te: te, cl: cl, total: te + cl })
      })
    })
  }
  const cRoot = await curlHeaderFramingCount('/')
  chk('⑩ curl -sD - 对 / 只命中一个框架头', cRoot.error === undefined && cRoot.total === 1, JSON.stringify(cRoot))
  const cHealth = await curlHeaderFramingCount('/api/access/health')
  chk('⑩ curl -sD - 对 /api/access/health 只命中一个框架头', cHealth.error === undefined && cHealth.total === 1, JSON.stringify(cHealth))
} catch (error) {
  fail++
  console.log('FAIL 测试异常 :: ' + String((error && error.stack) || error).slice(0, 600))
} finally {
  try { await gateway.stop() } catch (e) {}
  try { upstream.close() } catch (e) {}
  try { fs.rmSync(TMP, { recursive: true, force: true }) } catch (e) {}
}
console.log('\nSUMMARY total=' + (pass + fail) + ' pass=' + pass + ' fail=' + fail)
process.exit(fail ? 1 : 0)
