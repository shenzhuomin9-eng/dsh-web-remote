// dsh-web-remote / scripts/verify-health.mjs
// 验收：健康自愈（NFR-2 / 契约 B）
//   - 主网关 server 被优雅 close()（不掉 error 事件，只看标志位会漏）后，healthMs 内自动重绑
//   - 中转端口同样的路径重绑
//   - stop() 之后三个新定时器（端口退避 / 健康自检 / 隧道同步）都清干净，rebinds 不再增长
// 全程离线、进程内、自建临时状态目录；端口只取 41810-41835，绝不碰 41790/41794/41901。
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

const BASE = path.join(os.tmpdir(), 'dsh-verify-health-' + process.pid + '-' + Date.now())
const HOME = path.join(BASE, 'home')
const STATE = path.join(BASE, 'state')
fs.mkdirSync(HOME, { recursive: true })
fs.mkdirSync(STATE, { recursive: true })
// 临时 DSH_HOME 里放一份自造的 credentials.yaml：lib 的 cookie 签名要读 browser-session secret，
// 缺文件会 ENOENT。这里只写一个纯假的固定值，绝不复制真实凭据。
fs.writeFileSync(path.join(HOME, '.credentials.yaml'),
  'client-connection/browser-session:\n  secret: "verify-only-fake-secret-0123456789"\n')
// 隔离：状态目录 + DSH_HOME 都指到临时目录，真实 ~/.dsh/dsh-web-remote 一个字节都不碰
process.env.DSH_WEB_REMOTE_STATE = STATE
process.env.DSH_HOME = HOME
process.env.DSH_WEB_REMOTE_HEALTH_MS = '200'
process.env.DSH_WEB_REMOTE_SYNC_MS = '600000'
// 本脚本没有 cf 凭据：隧道同步理应零请求，这个不可达基址只当绊线
process.env.CF_API_BASE = 'http://127.0.0.1:9'

let pass = 0
let skipped = 0
let fail = 0
const chk = (name, ok, extra) => {
  ok ? pass++ : fail++
  console.log((ok ? 'ok   ' : 'FAIL ') + name + (extra ? '  [' + String(extra).slice(0, 110) + ']' : ''))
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
      agent: false, // 不复用 socket：close() 之后不留 keep-alive 尾巴，重绑才干净
    }, (res) => {
      let d = ''
      res.on('data', (c) => (d += c))
      res.on('end', () => resolve({ status: res.statusCode, body: d }))
    })
    r.on('error', reject)
    if (opts && opts.body) r.write(opts.body)
    r.end()
  })
}

// 在给定区间里挑一个真能独占绑上的端口（Windows 下 libuv 用 SO_EXCLUSIVEADDRUSE，绑不上就是绑不上）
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

// 轮询直到条件成立，返回耗时（ms）；超时返回 -1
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

const gwPort = await pickPort(41810, 41832)
const relayPort = await pickPort(gwPort + 1, 41835)
const { createAccessConsole } = await import(new URL('../lib/index.js', import.meta.url).href)

const inst = createAccessConsole({
  plugin: { logLevel: 'error', singleInstance: false },
  gateway: { host: '127.0.0.1', port: gwPort },
  access: { key: 'k-verify-health-0123456789abcdef' },
  routes: { lan: { enabled: false }, relay: { enabled: true, host: '127.0.0.1', port: relayPort } },
})

// 说明：state.servers 的 push 顺序是「中转先、主网关后」，所以脚本用 gateway.server /
// gateway.relayServer 两个 getter 直取真实 server（它们就是生产代码里给验收脚本留的钩子）。
const G = inst.gateway

try {
  await inst.start()
  chk('主网关启动即监听', Boolean(G.server && G.server.listening) && G.health.listening === true,
    'listening=' + (G.server && G.server.listening) + ' health.listening=' + G.health.listening)
  chk('中转端口启动即监听', Boolean(G.relayServer && G.relayServer.listening),
    relayPort + ' listening=' + (G.relayServer && G.relayServer.listening))

  const cards0 = await req('http://127.0.0.1:' + gwPort + '/api/access/cards', { headers: { 'x-dsh-panel': '1' } })
  chk('面板首屏 cards 可读', cards0.status === 200 && (JSON.parse(cards0.body).cards || []).length === 4,
    'status=' + cards0.status)

  const health0 = JSON.parse((await req('http://127.0.0.1:' + gwPort + '/api/access/health', { headers: { 'x-dsh-panel': '1' } })).body)
  chk('健康端点与真实 listening 同源', health0.ok === true && health0.gateway.listening === true && health0.health.listening === true,
    JSON.stringify({ gw: health0.gateway.listening, h: health0.health.listening }))
  chk('健康端点缺 x-dsh-panel 时 401', (await req('http://127.0.0.1:' + gwPort + '/api/access/health')).status === 401, '401')

  const rebinds0 = G.health.rebinds
  // 模拟掉线：主动 close()。优雅关闭不会触发 error 事件，所以实现必须看 server.listening。
  G.server.close()
  const took = await until(() => Boolean(G.server && G.server.listening), 1500)
  chk('主网关掉线后 ≤1.5s 自动重绑', took >= 0, took >= 0 ? took + 'ms' : '超时')
  chk('重绑计入 health.rebinds', G.health.rebinds > rebinds0, rebinds0 + '→' + G.health.rebinds)
  chk('重绑后 health.listening 恢复', G.health.listening === true && G.health.state === 'ok',
    G.health.state + ' failStreak=' + G.health.failStreak)

  const cards1 = await req('http://127.0.0.1:' + gwPort + '/api/access/cards', { headers: { 'x-dsh-panel': '1' } })
  chk('重绑后 cards 仍 200', cards1.status === 200 && (JSON.parse(cards1.body).gateway || {}).listening === true, 'status=' + cards1.status)

  const rebinds1 = G.health.rebinds
  G.relayServer.close()
  const tookRelay = await until(() => Boolean(G.relayServer && G.relayServer.listening), 1500)
  chk('中转端口掉线后 ≤1.5s 自动重绑', tookRelay >= 0, tookRelay >= 0 ? tookRelay + 'ms' : '超时')
  chk('中转重绑也计入 health.rebinds', G.health.rebinds > rebinds1, rebinds1 + '→' + G.health.rebinds)
  const relayProbe = await req('http://127.0.0.1:' + relayPort + '/api/access/health', { headers: { 'x-dsh-panel': '1' } })
  chk('重绑后的中转端口真能应答', relayProbe.status === 200 && JSON.parse(relayProbe.body).ok === true, 'status=' + relayProbe.status)

  // stop()：清定时器 + 关两个 server
  const rebinds2 = G.health.rebinds
  await inst.stop()
  await wait(1000)
  chk('stop() 后 1s 内不再有重绑（定时器已清）', G.health.rebinds === rebinds2, rebinds2 + '→' + G.health.rebinds)
  chk('stop() 后网关 server 引用已释放', G.server === null && G.relayServer === null,
    String(G.server) + '/' + String(G.relayServer))
  let refused = false
  try { await req('http://127.0.0.1:' + gwPort + '/api/access/health', { headers: { 'x-dsh-panel': '1' } }) } catch (e) { refused = /ECONNREFUSED|ECONNRESET|socket hang up/.test(String((e && e.code) || e.message)) }
  chk('stop() 后端口已关闭（连接被拒）', refused, 'ECONNREFUSED')
} catch (e) {
  fail++
  console.log('FAIL 测试异常 :: ' + String((e && e.stack) || e).slice(0, 400))
} finally {
  try { await inst.stop() } catch (e) {}
  try { fs.rmSync(BASE, { recursive: true, force: true }) } catch (e) {}
}

console.log('\nSUMMARY total=' + (pass + fail) + ' pass=' + pass + ' fail=' + fail + (skipped ? ' skipped=' + skipped : ''))
if (skipped) console.log('注意：' + skipped + ' 条断言未真跑（看上面的 SKIP 行）')
process.exit(fail ? 1 : 0)
