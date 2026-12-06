#!/usr/bin/env node
// dsh-web-remote / scripts/verify-lan-ip.mjs
// p26 / F4 自检：局域网入口必须选 RFC1918 物理网卡（排除 100.64/10 与虚拟网卡）。
// 单元部分全部用「注入的 interfaces」跑，不依赖本机网卡；最后再做一次真机 + HTTP 集成校验。
// 运行：node scripts/verify-lan-ip.mjs

import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {
  createAccessConsole,
  LAN_ENV,
  collectCandidates,
  isCgnat,
  isRfc1918,
  parseDefaultRoute,
  selectLanAddress,
  selectLanAddressLive,
} from '../lib/index.js'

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
    // 面板口（entries/cards/…）信任规则要求 x-dsh-panel:1；opts.headers 显式给了就尊重它
    const headers = Object.assign({ 'x-dsh-panel': '1' }, opts.headers)
    if (opts.cookie) headers.cookie = opts.cookie
    const req = http.request({ host: '127.0.0.1', port: port, method: method, path: pathname, headers: headers }, function (res) {
      const chunks = []
      res.on('data', function (c) { chunks.push(c) })
      res.on('end', function () {
        const text = Buffer.concat(chunks).toString('utf8')
        let json = null
        try { json = JSON.parse(text) } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text: text, json: json })
      })
    })
    req.on('error', reject)
    req.end()
  })
}
function iface(address, options) {
  return Object.assign({ address: address, family: 'IPv4', internal: false }, options || {})
}

// 真机上的典型形态：Tailscale 100.x + 以太网 192.168.x + WSL 虚拟网卡
const REAL_LIKE = {
  'Tailscale': [iface('100.70.141.25', { netmask: '255.192.0.0' })],
  '以太网 2': [iface('192.168.1.11'), iface('fe80::1', { family: 'IPv6' })],
  'Loopback Pseudo-Interface 1': [iface('127.0.0.1', { internal: true })],
  'vEthernet (WSL (Hyper-V firewall))': [iface('172.23.16.1')],
  'VMware Network Adapter VMnet8': [iface('192.168.220.1')],
  'utun4': [iface('10.9.0.2')],
}

await check('RFC1918 / CGNAT 边界判定', async function () {
  const cases = [
    ['10.0.0.1', true], ['10.255.255.255', true],
    ['172.15.0.1', false], ['172.16.0.1', true], ['172.31.255.255', true], ['172.32.0.1', false],
    ['192.168.0.1', true], ['192.169.0.1', false], ['8.8.8.8', false],
  ]
  for (const [ip, expected] of cases) {
    if (isRfc1918(ip) !== expected) throw new Error(ip + ' rfc1918=' + isRfc1918(ip))
  }
  const cgnat = [['100.63.255.255', false], ['100.64.0.1', true], ['100.127.255.255', true], ['100.128.0.1', false], ['192.168.1.11', false]]
  for (const [ip, expected] of cgnat) {
    if (isCgnat(ip) !== expected) throw new Error(ip + ' cgnat=' + isCgnat(ip))
  }
  return cases.length + '+' + cgnat.length + ' 条边界全对'
})

await check('同时有 100.x 与 192.168.1.11 → 必须选后者（F4 核心用例）', async function () {
  const picked = selectLanAddress({ interfaces: REAL_LIKE, defaultIfaces: new Set(), env: {} })
  if (picked.ip !== '192.168.1.11') throw new Error('选中 ' + picked.ip + '（iface=' + picked.iface + '）')
  if (picked.iface !== '以太网 2') throw new Error('iface=' + picked.iface)
  const cgnatRejected = picked.rejected.find(function (item) { return item.ip === '100.70.141.25' })
  if (!cgnatRejected || cgnatRejected.reason !== 'cgnat') throw new Error('100.x 没被标成 cgnat：' + JSON.stringify(cgnatRejected))
  return 'ip=192.168.1.11 via ' + picked.iface + '，100.x 记 cgnat'
})

await check('虚拟网卡全部排除（VMware / WSL / utun / Loopback）', async function () {
  const picked = selectLanAddress({ interfaces: REAL_LIKE, defaultIfaces: new Set(), env: {} })
  const reasons = {}
  for (const item of picked.rejected) reasons[item.ip] = item.reason
  if (reasons['172.23.16.1'] !== 'virtual') throw new Error('WSL 没被排除：' + reasons['172.23.16.1'])
  if (reasons['192.168.220.1'] !== 'virtual') throw new Error('VMware 没被排除：' + reasons['192.168.220.1'])
  if (reasons['10.9.0.2'] !== 'virtual') throw new Error('utun 没被排除：' + reasons['10.9.0.2'])
  if (reasons['127.0.0.1'] !== 'internal') throw new Error('loopback 没被排除：' + reasons['127.0.0.1'])
  const acceptedIps = picked.accepted.map(function (item) { return item.ip })
  if (acceptedIps.length !== 1 || acceptedIps[0] !== '192.168.1.11') throw new Error('accepted=' + acceptedIps.join(','))
  return 'accepted 只剩 192.168.1.11，其余按 virtual/internal 记录'
})

await check('只有 100.x → available:false 的语义：ip=null + onlyCgnat + 人话 hint', async function () {
  const picked = selectLanAddress({ interfaces: { 'Tailscale': [iface('100.70.141.25')] }, defaultIfaces: new Set(), env: {} })
  if (picked.ip !== null) throw new Error('仍然选中了 ' + picked.ip)
  if (picked.onlyCgnat !== true) throw new Error('onlyCgnat=' + picked.onlyCgnat)
  if (!/Tailscale/.test(picked.hint) || !/DSH_ACCESS_CONSOLE_LAN_IP/.test(picked.hint)) throw new Error('hint=' + picked.hint)
  return picked.hint.slice(0, 48) + '…'
})

await check('env 覆盖优先（' + LAN_ENV + '）', async function () {
  const env = {}
  env[LAN_ENV] = '192.168.1.11'
  const a = selectLanAddress({ interfaces: { 'Tailscale': [iface('100.70.141.25')] }, defaultIfaces: new Set(), env })
  if (a.ip !== '192.168.1.11' || a.source !== 'env') throw new Error('env 没生效：' + JSON.stringify({ ip: a.ip, source: a.source }))
  const odd = {}
  odd[LAN_ENV] = '10.123.4.5'
  const b = selectLanAddress({ interfaces: REAL_LIKE, defaultIfaces: new Set(), env: odd })
  if (b.ip !== '10.123.4.5' || b.source !== 'env') throw new Error('显式覆盖被忽略：' + b.ip)
  const bad = {}
  bad[LAN_ENV] = 'not-an-ip'
  const c = selectLanAddress({ interfaces: REAL_LIKE, defaultIfaces: new Set(), env: bad })
  if (c.ip !== null || !/不是合法 IPv4/.test(c.hint)) throw new Error('非法 env 没报错：' + JSON.stringify({ ip: c.ip, hint: c.hint }))
  return 'env 生效 + 非法值给 hint'
})

await check('排序：默认路由优先 → Ethernet > Wi-Fi → 名称稳定', async function () {
  const interfaces = {
    'Wi-Fi': [iface('192.168.1.10')],
    'Ethernet 3': [iface('192.168.1.20')],
    '以太网 2': [iface('192.168.1.11')],
  }
  const noDefault = selectLanAddress({ interfaces: interfaces, defaultIfaces: new Set(), env: {} })
  // 两条都是 Ethernet，类型并列 → 按名称字典序，只要求「稳定 + 不是 Wi-Fi」
  if (noDefault.kind !== 'ethernet') throw new Error('没有优先 Ethernet：' + noDefault.kind + ' via ' + noDefault.iface)
  if (noDefault.iface === 'Wi-Fi') throw new Error('选中了 Wi-Fi')
  const again = selectLanAddress({ interfaces: interfaces, defaultIfaces: new Set(), env: {} })
  if (again.ip !== noDefault.ip) throw new Error('排序不稳定：' + noDefault.ip + ' vs ' + again.ip)
  const withDefault = selectLanAddress({ interfaces: interfaces, defaultIfaces: new Set(['Wi-Fi']), env: {} })
  if (withDefault.ip !== '192.168.1.10') throw new Error('默认路由优先失败：' + withDefault.ip)
  return '无默认路由→' + noDefault.iface + '(ethernet，稳定)；默认路由在 Wi-Fi→' + withDefault.iface
})

await check('默认路由解析：win32 / linux / darwin 三种输出', async function () {
  const interfaces = { '以太网 2': [iface('192.168.1.11')], 'eth0': [iface('192.168.1.9')], 'en0': [iface('192.168.1.10')] }
  const win = parseDefaultRoute('          0.0.0.0          0.0.0.0     192.168.1.1    192.168.1.11     35', 'win32', interfaces)
  if (!win.has('以太网 2')) throw new Error('win32 解析失败：' + JSON.stringify(Array.from(win)))
  const linux = parseDefaultRoute('default via 192.168.1.1 dev eth0 proto dhcp metric 100', 'linux', interfaces)
  if (!linux.has('eth0')) throw new Error('linux 解析失败')
  const mac = parseDefaultRoute('route to: default\ninterface: en0', 'darwin', interfaces)
  if (!mac.has('en0')) throw new Error('darwin 解析失败')
  return 'win32=以太网 2 / linux=eth0 / darwin=en0'
})

await check('真机：选出的地址不是 100.64/10，也不是虚拟网卡', async function () {
  const picked = await selectLanAddressLive()
  if (!picked.ip) return '本机没有 RFC1918 地址（hint=' + (picked.hint || '').slice(0, 40) + '），跳过'
  if (isCgnat(picked.ip)) throw new Error('选中了 CGNAT：' + picked.ip)
  if (!isRfc1918(picked.ip)) throw new Error('不是 RFC1918：' + picked.ip)
  if (/tailscale|utun|vmware|vethernet/i.test(String(picked.iface))) throw new Error('选中了虚拟网卡：' + picked.iface)
  return picked.ip + ' via ' + picked.iface + ' (' + picked.kind + ')'
})

// ---- HTTP 集成：entries/pair 与 snapshot.lan 必须同步换地址 ----------------------
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-lan-ip-'))
fs.writeFileSync(path.join(home, '.credentials.yaml'),
  'client-connection/browser-session:\n  secret: "' + crypto.randomBytes(48).toString('base64url') + '"\n')
process.env.DSH_HOME = home
const dshPort = await freePort()
const upstream = http.createServer(function (req, res) { res.writeHead(200); res.end('dsh') })
await new Promise(function (resolve) { upstream.listen(dshPort, '127.0.0.1', resolve) })
const gwPort = await freePort()
const lanPort = await freePort()
const KEY = 'lanip-test-' + crypto.randomBytes(8).toString('hex')
const instance = createAccessConsole({
  plugin: { logLevel: 'error', singleInstance: false },
  gateway: { host: '127.0.0.1', port: gwPort },
  dsh: { host: '127.0.0.1', port: dshPort, probePath: '/', probeTimeoutMs: 500, refreshMs: 30000 },
  access: { key: KEY },
  routes: { lan: { enabled: true, host: '0.0.0.0', port: lanPort } },
})
await instance.start()
const grant = await call(gwPort, 'GET', '/?k=' + KEY)
const cookie = String(grant.headers['set-cookie'] || '').split(';')[0]

await check('HTTP：pair 与 snapshot.lan 用同一个（非 100.x）地址', async function () {
  const pair = await call(gwPort, 'GET', '/api/access/pair', { cookie })
  const routes = await call(gwPort, 'GET', '/api/access/routes', { cookie })
  const pairing = pair.json.pairing
  const snapLan = routes.json.snapshot && routes.json.snapshot.lan
  if (!snapLan || !snapLan.ip) throw new Error('snapshot.lan 缺失：' + JSON.stringify(routes.json.snapshot))
  if (isCgnat(snapLan.ip)) throw new Error('snapshot.lan 是 CGNAT：' + snapLan.ip)
  if (!pairing.available) return '本机没有内网地址，pair 正确降级：' + String(pairing.hint).slice(0, 40)
  const host = String(pairing.url).replace(/^http:\/\//, '').split(':')[0]
  if (host !== snapLan.ip) throw new Error('pair host=' + host + ' 与 snapshot=' + snapLan.ip + ' 不一致')
  if (isCgnat(host)) throw new Error('pair 用了 CGNAT：' + host)
  return 'pair=' + host + ' snapshot=' + snapLan.ip + ' iface=' + snapLan.iface
})

await check('HTTP：env 覆盖后 pair 地址与二维码同步变化', async function () {
  const before = await call(gwPort, 'GET', '/api/access/pair', { cookie })
  const previous = process.env[LAN_ENV]
  process.env[LAN_ENV] = '192.168.99.99'
  try {
    const after = await call(gwPort, 'GET', '/api/access/pair', { cookie })
    if (!after.json.pairing.available) throw new Error('覆盖后不可用：' + after.json.pairing.hint)
    if (String(after.json.pairing.url).indexOf('192.168.99.99') === -1) throw new Error('url=' + after.json.pairing.url)
    const beforeSvg = before.json.pairing.qr ? before.json.pairing.qr.svg : ''
    const afterSvg = after.json.pairing.qr.svg
    if (beforeSvg === afterSvg) throw new Error('二维码没跟着换')
    const routes = await call(gwPort, 'GET', '/api/access/routes', { cookie })
    if (routes.json.snapshot.lan.ip !== '192.168.99.99') throw new Error('snapshot 没跟上：' + routes.json.snapshot.lan.ip)
    return 'ip=192.168.99.99，二维码已变（' + String(after.json.pairing.url).replace(/t=.*/, 't=***') + '）'
  } finally {
    if (previous === undefined) delete process.env[LAN_ENV]
    else process.env[LAN_ENV] = previous
  }
})

await instance.stop()
await new Promise(function (resolve) {
  try { upstream.closeAllConnections && upstream.closeAllConnections() } catch {}
  upstream.close(function () { resolve() })
  setTimeout(resolve, 1200)
})

const failed = results.filter(function (item) { return !item.ok })
process.stdout.write('\n' + (results.length - failed.length) + '/' + results.length + ' 通过\n')
if (failed.length) {
  for (const item of failed) process.stdout.write('FAILED: ' + item.name + ' — ' + item.detail + '\n')
  process.exit(1)
}
process.exit(0)
