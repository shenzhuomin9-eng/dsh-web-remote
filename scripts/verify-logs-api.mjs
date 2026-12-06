#!/usr/bin/env node
// dsh-web-remote / scripts/verify-logs-api.mjs
// p19 自检：snapshot.gateway/lan + GET /api/access/logs。
// 覆盖：快照字段、text/plain 尾巴、limit 夹取、脱敏（k=/t= 与长串）、未知线路 404、405、每 IP 限速。
// 运行：node scripts/verify-logs-api.mjs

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
  try { record(name, true, await fn()) } catch (error) { record(name, false, error && error.message ? error.message : String(error)) }
}
function freePort() {
  return new Promise(function (resolve) {
    const server = net.createServer()
    server.listen(0, '127.0.0.1', function () {
      const port = server.address().port
      server.close(function () { resolve(port) })
    })
  })
}
function call(port, method, pathname, options) {
  const opts = options || {}
  return new Promise(function (resolve, reject) {
    // t18：面板管理面统一要 x-dsh-panel:1（无头 401）；需要测「无头」时显式传 {'x-dsh-panel': ''} 覆盖
    const headers = Object.assign({ 'x-dsh-panel': '1' }, opts.headers)
    if (opts.cookie) headers.cookie = opts.cookie
    const req = http.request({ host: '127.0.0.1', port, method, path: pathname, headers }, function (res) {
      const chunks = []
      res.on('data', function (c) { chunks.push(c) })
      res.on('end', function () {
        const text = Buffer.concat(chunks).toString('utf8')
        let json = null
        try { json = JSON.parse(text) } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, json })
      })
    })
    req.on('error', reject)
    req.end()
  })
}

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-logs-'))
fs.writeFileSync(path.join(home, '.credentials.yaml'),
  'client-connection/browser-session:\n  secret: "' + crypto.randomBytes(48).toString('base64url') + '"\n')
process.env.DSH_HOME = home

const dshPort = await freePort()
const upstream = http.createServer(function (req, res) { res.writeHead(200); res.end('dsh') })
await new Promise(function (resolve) { upstream.listen(dshPort, '127.0.0.1', resolve) })
const gwPort = await freePort()
const lanPort = await freePort()
const KEY = 'logs-test-' + crypto.randomBytes(9).toString('hex')
const instance = createAccessConsole({
  plugin: { logLevel: 'info', singleInstance: false },
  gateway: { host: '127.0.0.1', port: gwPort },
  dsh: { host: '127.0.0.1', port: dshPort, probePath: '/', probeTimeoutMs: 500, refreshMs: 30000 },
  access: { key: KEY },
  routes: { lan: { enabled: false, host: '0.0.0.0', port: lanPort } },
})
await instance.start()

const grant = await call(gwPort, 'GET', '/?k=' + KEY)
const cookie = String(grant.headers['set-cookie'] || '').split(';')[0]
const logsOf = function (query) { return call(gwPort, 'GET', '/api/access/logs' + (query || ''), { cookie }) }
function contentLines(text) {
  return text.split('\n').filter(function (line) { return line && line[0] !== '#' })
}

await check('GET /api/access/routes：snapshot.gateway 是网关自己，不是 DSH 端口', async function () {
  const res = await call(gwPort, 'GET', '/api/access/routes', { cookie })
  if (res.status !== 200) throw new Error('status=' + res.status)
  const snap = res.json.snapshot
  if (!snap || !snap.gateway) throw new Error('缺 snapshot.gateway：' + JSON.stringify(Object.keys(res.json)))
  if (snap.gateway.port !== gwPort) throw new Error('gateway.port=' + snap.gateway.port + ' 期望 ' + gwPort)
  if (snap.gateway.host !== '127.0.0.1') throw new Error('gateway.host=' + snap.gateway.host)
  if (res.json.target.port === snap.gateway.port) throw new Error('把 DSH 端口当成了网关端口')
  if (!snap.lan || !/^\d+\.\d+\.\d+\.\d+$/.test(String(snap.lan.ip))) throw new Error('lan.ip=' + JSON.stringify(snap.lan))
  return 'gateway=' + snap.gateway.host + ':' + snap.gateway.port + ' lan=' + snap.lan.ip + ' dsh=' + res.json.target.port
})

await check('route=gateway：text/plain 尾巴，带 header 与 ring 状态', async function () {
  const res = await logsOf('?route=gateway')
  if (res.status !== 200) throw new Error('status=' + res.status + ' ' + res.text.slice(0, 120))
  if (!/text\/plain/.test(String(res.headers['content-type']))) throw new Error('content-type=' + res.headers['content-type'])
  if (!/^# route=gateway/.test(res.text)) throw new Error('缺 header：' + res.text.slice(0, 80))
  if (res.headers['x-logs-source'] !== 'gateway-ring') throw new Error('x-logs-source=' + res.headers['x-logs-source'])
  if (contentLines(res.text).length < 3) throw new Error('日志太少：' + contentLines(res.text).length)
  return 'lines=' + contentLines(res.text).length + ' source=' + res.headers['x-logs-source']
})

await check('limit：默认 200、limit=5 截 5 行、limit=99999 夹到 1000', async function () {
  const five = await logsOf('?route=gateway&limit=5')
  const fiveLines = contentLines(five.text)
  if (fiveLines.length !== 5) throw new Error('limit=5 回了 ' + fiveLines.length + ' 行')
  const huge = await logsOf('?route=gateway&limit=99999')
  const hugeLine = huge.text.split('\n').find(function (line) { return line.indexOf('limit=') !== -1 }) || ''
  if (hugeLine.indexOf('limit=1000') === -1) throw new Error('上限没夹住：' + hugeLine)
  if (contentLines(huge.text).length > 1000) throw new Error('超过 1000 行')
  return 'limit=5 → 5 行；limit=99999 → ' + hugeLine.slice(0, 24)
})

await check('脱敏：访问日志里的 k=/t= 与长 token 一律打码', async function () {
  // 先制造两条带密钥的访问记录：?k= 与 ?t=<handoff token>
  await call(gwPort, 'GET', '/?k=' + KEY)
  const token = instance.handoff.sign('lan')
  await call(gwPort, 'GET', '/?t=' + token)
  const res = await logsOf('?route=gateway&limit=200')
  if (res.text.indexOf(KEY) !== -1) throw new Error('日志里出现了明文访问钥匙')
  if (res.text.indexOf(token.slice(0, 24)) !== -1) throw new Error('日志里出现了明文交接令牌')
  if (!/k=\[redacted\]/.test(res.text)) throw new Error('k= 没被打码')
  if (!/t=\[redacted\]/.test(res.text)) throw new Error('t= 没被打码')
  const longSecret = res.text.match(/[A-Za-z0-9_-]{40,}/)
  if (longSecret) throw new Error('还残留长串：' + longSecret[0].slice(0, 16) + '…')
  return 'k=/t= 已打码，无 40+ 长串'
})

await check('route=lan：没有常驻子进程时给线路说明而不是空白', async function () {
  const res = await logsOf('?route=lan')
  if (res.status !== 200) throw new Error('status=' + res.status + ' ' + res.text.slice(0, 120))
  if (res.headers['x-logs-source'] !== 'route-note') throw new Error('source=' + res.headers['x-logs-source'])
  if (!/没有常驻子进程输出/.test(res.text)) throw new Error('正文=' + contentLines(res.text).join('|').slice(0, 80))
  return 'route-note：' + contentLines(res.text)[0].slice(0, 40)
})

await check('route=cloudflare：走子进程 stderr 通道（未运行时说明清楚）', async function () {
  const res = await logsOf('?route=cloudflare')
  if (res.status !== 200) throw new Error('status=' + res.status + ' ' + res.text.slice(0, 120))
  if (res.headers['x-logs-source'] !== 'child-stderr') throw new Error('source=' + res.headers['x-logs-source'])
  return 'child-stderr + ' + contentLines(res.text).length + ' 行'
})

await check('未知线路：404 + 正文 LOGS_UNSUPPORTED（面板据此提示）', async function () {
  const res = await logsOf('?route=nope')
  if (res.status !== 404) throw new Error('status=' + res.status)
  if (res.text.indexOf('LOGS_UNSUPPORTED') === -1) throw new Error('正文=' + res.text.slice(0, 60))
  if (res.text.indexOf('lan') === -1) throw new Error('没给可用列表：' + res.text.slice(0, 120))
  return '404 + LOGS_UNSUPPORTED + 可用列表'
})

await check('POST /api/access/logs → 405 + Allow', async function () {
  const res = await call(gwPort, 'POST', '/api/access/logs?route=gateway', { cookie, headers: { 'content-length': '0' } })
  if (res.status !== 405) throw new Error('status=' + res.status)
  if (String(res.headers.allow || '').indexOf('GET') === -1) throw new Error('allow=' + res.headers.allow)
  return '405 allow=' + res.headers.allow
})

await check('限速：同一 IP 每分钟 30 次，第 31 次 429 + Retry-After', async function () {
  instance.logs.reset()
  let hit429 = null
  for (let i = 0; i < 32; i++) {
    const res = await logsOf('?route=gateway&limit=1')
    if (res.status === 429) { hit429 = { at: i + 1, res: res }; break }
  }
  if (!hit429) throw new Error('32 次都没触发 429')
  if (hit429.at !== 31) throw new Error('第 ' + hit429.at + ' 次才触发，期望第 31 次')
  if (hit429.res.text.indexOf('LOGS_RATE_LIMITED') === -1) throw new Error('正文=' + hit429.res.text.slice(0, 60))
  if (!Number(hit429.res.headers['retry-after']) > 0) throw new Error('缺 retry-after')
  return '第 ' + hit429.at + ' 次 429，retry-after=' + hit429.res.headers['retry-after'] + 's'
})

// t18：面板管理面鉴权回归（无头 401 结构化 / 带头 200 / 非回环 Origin 也拒）
await check('/api/access/logs 缺 x-dsh-panel 时返回 401 且是结构化 PANEL_UNAUTHORIZED', async function () {
  const res = await call(gwPort, 'GET', '/api/access/logs', { headers: { 'x-dsh-panel': '' } })
  if (res.status !== 401) throw new Error('status=' + res.status)
  if (!res.json || res.json.code !== 'PANEL_UNAUTHORIZED') throw new Error('body=' + String(res.text).slice(0, 120))
  return '401 ' + res.json.code
})
await check('/api/access/logs 带 x-dsh-panel 时通过面板闸（200；若已被本套件的限速用例打满则是 429 而非 401）', async function () {
  const res = await call(gwPort, 'GET', '/api/access/logs')
  // 本套件前面已经把每 IP 每分钟 30 次额度打满，这里只要求「不是被闸挡掉」
  const passedGate = res.status === 200 || (res.status === 429 && res.text.indexOf('LOGS_RATE_LIMITED') >= 0)
  if (!passedGate) throw new Error('status=' + res.status + ' body=' + String(res.text).slice(0, 100))
  if (res.text.indexOf('PANEL_UNAUTHORIZED') >= 0) throw new Error('被面板闸挡掉了')
  return 'status=' + res.status
})
await check('/api/access/logs 带面板头但 Origin 非回环仍返回 401', async function () {
  const res = await call(gwPort, 'GET', '/api/access/logs', { headers: { origin: 'https://evil.example' } })
  if (res.status !== 401) throw new Error('status=' + res.status)
  return '401'
})

await instance.stop()
await new Promise(function (resolve) {
  try { upstream.closeAllConnections && upstream.closeAllConnections() } catch {}
  upstream.close(function () { resolve() })
  setTimeout(resolve, 1500)
})

const failed = results.filter(function (item) { return !item.ok })
process.stdout.write('\n' + (results.length - failed.length) + '/' + results.length + ' 通过\n')
if (failed.length) {
  for (const item of failed) process.stdout.write('FAILED: ' + item.name + ' — ' + item.detail + '\n')
  process.exit(1)
}
process.exit(0)

