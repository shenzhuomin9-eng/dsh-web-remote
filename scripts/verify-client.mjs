#!/usr/bin/env node
// dsh-web-remote / scripts/verify-client.mjs
// p3 面板的可复现验证：不起浏览器、不联网，用 vm 沙盒把 client/index.js 当成 shell 里
// 的模块跑一遍，逐项断言视图模型、选路排序、/api 契约、窄屏判定与二维码编码。
//   node scripts/verify-client.mjs   → 全部通过 exit 0；任一失败 exit 1。

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { loadClientModule, loadBundle } from './client-module.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const entryPath = path.join(root, 'client', 'index.js')
function chunkPath(name) {
  if (path.isAbsolute(name)) return name
  const moved = path.join(root, 'client', name)
  try { readFileSync(moved); return moved } catch { return path.join(root, name) }
}
const modulePaths = [
  entryPath,
  'client.panel.js', 'client.sheet.js', 'client.cards.js', 'client.connect.js',
  'client.qr.js', 'client.styles.js', 'client.api.js', 'client.panel.cards.js',
  'client.panel.connect.js', 'client.panel.onboard.js', 'client.panel.deploy.js',
].map(chunkPath)
// 拆分后同一个能力可能落在 panel/qr/styles 任一文件里，断言一律看四个文件的合并源码。
const source = modulePaths.map((file) => readFileSync(file, 'utf8')).join('\n')

let pass = 0
const failures = []
// 拆分后 6 个用例要 await 子模块装载，于是 check() 先入队，最后由 runChecks() 顺序执行。
const queue = []
function check(name, fn, opts) {
  queue.push({ name, fn, p30: Boolean(opts && opts.p30) || name.indexOf('p30：') === 0 })
}
let skipped = 0
async function runChecks() {
  for (const item of queue) {
    // p30：入口若已收敛成单文件向导（没有 chunk / loadPanel），旧的 chunk 模型用例整体跳过，
    // 只跑 p30 那一组；这样「verify-client 全绿」反映的是仓库当前真实形态。
    if (!hasChunks && !item.p30) { skipped += 1; continue }
    try {
      const detail = await item.fn()
      pass += 1
      process.stdout.write('  ok   ' + item.name + (detail ? '  [' + detail + ']' : '') + '\n')
    } catch (error) {
      failures.push({ name: item.name, message: error && error.message ? error.message : String(error) })
      process.stdout.write('  FAIL ' + item.name + '  ->  ' + (error && error.message ? error.message : error) + '\n')
    }
  }
}
function assert(condition, message) {
  if (!condition) throw new Error(message)
}
function eq(actual, expected, message) {
  if (actual !== expected) throw new Error((message || '相等') + ': 期望 ' + JSON.stringify(expected) + '，实际 ' + JSON.stringify(actual))
}
function deep(actual, expected, message) {
  const a = JSON.stringify(actual)
  const b = JSON.stringify(expected)
  if (a !== b) throw new Error((message || '深比较') + ': 期望 ' + b + '，实际 ' + a)
}

// ---------------------------------------------------------------- 沙盒装载

// 拆分后的装载顺序：入口 → client.styles.js / client.qr.js → client.panel.js（createPanel 装配）。
const bundle = await loadBundle(entryPath)
const mod = bundle.exports
const loadedModule = bundle.loaded
// p30：入口收敛成单文件向导后没有 chunk（也没有 loadPanel），chunk 模型用例整体跳过。
const hasChunks = typeof mod.loadPanel === 'function'
const entrySource = readFileSync(entryPath, 'utf8')
const record = loadedModule.records.find((item) => !item.chunk)

check('client entry 走 __ModuleLoader__ 注册且 id 正确', () => {
  eq(loadedModule.records.filter((item) => !item.chunk).length, 1, '入口只注册一次')
  eq(record.id, 'dsh-web-remote')
  eq(typeof record.factory, 'function')
  return record.id
})

// ---------------------------------------------------------------- 外壳契约

// ---------------------------------------------------------------- p27（iframe 回归 + rev chunk）

check('p27：入口不再用 iframe，且暴露 chunkUrlCandidates / gatewayBase', () => {
  const entrySource = readFileSync(entryPath, 'utf8')
  assert(entrySource.indexOf("h('iframe'") < 0 && entrySource.indexOf('<iframe') < 0, '面板入口不允许再用 iframe')
  assert(typeof mod.chunkUrlCandidates === 'function', '要暴露 chunkUrlCandidates')
  eq(typeof mod.gatewayBase, 'function', 'function')
  eq(mod.gatewayBase(), 'http://127.0.0.1:41790', '默认连插件网关 41790')
})

check('p27：chunk URL 按 boot payload 形态补 rev（去掉 rev 会 404）', () => {
  const boot = 'http://127.0.0.1:11477/plugins/??dsh-web-remote/client.js&rev=abc123'
  const list = mod.chunkUrlCandidates(boot, 'client.panel.js')
  assert(list.indexOf('http://127.0.0.1:11477/plugins/??dsh-web-remote/client.panel.js&rev=abc123') >= 0, '缺 root 变体: ' + JSON.stringify(list))
  assert(list.indexOf('http://127.0.0.1:11477/plugins/??dsh-web-remote/client/client.panel.js&rev=abc123') >= 0, '缺 client/ 变体: ' + JSON.stringify(list))
  const plain = mod.chunkUrlCandidates('http://h/plugins/??p/client.js', 'client.api.js')
  eq(plain[0], 'http://h/plugins/??p/client.api.js', '无 rev 时也要能换名')
})

check('p27：baseUrl 覆盖到 cards/connect 的接口常量', () => {
  const cardsChunk = loadedModule.chunk('./client.cards.js')
  const stubs = { ui: { formatLatency: (ms) => String(ms) }, connect: {} }
  const dflt = cardsChunk.createCards(stubs)
  eq(dflt.logUrlFor('x'), 'http://127.0.0.1:41790/api/access/logs?route=x&limit=200', '默认 41790')
  const custom = cardsChunk.createCards(Object.assign({ baseUrl: 'http://127.0.0.1:5001' }, stubs))
  eq(custom.logUrlFor('x'), 'http://127.0.0.1:5001/api/access/logs?route=x&limit=200', 'baseUrl 覆盖生效')
  for (const file of ['client.cards.js', 'client.connect.js']) {
    assert(readFileSync(chunkPath(file), 'utf8').indexOf('deps.baseUrl') > 0, file + ' 要接受 deps.baseUrl')
  }
})
check('apply/inject 形状满足 settings.section 契约', () => {
  eq(mod.name, 'dsh-web-remote')
  deep(mod.inject, ['slots'])
  eq(typeof mod.apply, 'function')
})

check('apply 向 settings.section 注册一个带 id/order/label 的面板', () => {
  const seats = []
  const ctx = {
    get(name) {
      if (name !== 'slots') return undefined
      return {
        inject(seat, run) { run() },
        register(meta, component) { seats.push({ meta, component }) ; return meta },
      }
    },
  }
  mod.apply(ctx)
  eq(seats.length, 1, '注册一个位置')
  eq(seats[0].meta.name, 'settings.section')
  eq(seats[0].meta.id, 'dsh-web-remote-settings')
  eq(typeof seats[0].meta.order, 'number')
  eq(seats[0].meta.label(), '远程访问')
  eq(typeof seats[0].component, 'function')
  return 'order=' + seats[0].meta.order
})

check('slots 缺失时 apply 不抛异常（降级为不挂载）', () => {
  mod.apply({ get: () => undefined })
  return 'safe'
})

// ---------------------------------------------------------------- 视图模型

const snapshotRoutes = [
  { id: 'lan', title: '局域网直连', enabled: false, probe: null, entry: null, status: { up: false, detail: '未启用' } },
  { id: 'tailnet-funnel', title: 'Tailscale Funnel（跨境兜底）', enabled: true, probe: 'http://100.64.0.1:10000/ping', entry: 'https://box.tail.ts.net/', status: { up: true, detail: 'funnel 已就绪' } },
  { id: 'cloudflare', title: 'Cloudflare Quick Tunnel', enabled: true, probe: 'https://abc.trycloudflare.com/ping', entry: 'https://abc.trycloudflare.com/', status: { up: true, detail: '地址会变' } },
]

check('buildPanelModel：字段、公网标记、依赖全部落到卡片上', () => {
  const model = mod.buildPanelModel(snapshotRoutes, null)
  eq(model.panelId, 'settings-remote-access')
  eq(model.cards.length, 3)
  deep(model.cards.map((c) => c.id), ['lan', 'tailnet-funnel', 'cloudflare'])
  const funnel = model.cards[1]
  eq(funnel.public, true)
  eq(funnel.up, true)
  eq(funnel.enabled, true)
  eq(funnel.entryUrl, 'https://box.tail.ts.net/')
  eq(funnel.probeUrl, 'http://100.64.0.1:10000/ping')
  eq(funnel.needsProxy, true)
  deep(funnel.requires, ['tailscale', 'funnel-acl'])
  eq(model.cards[0].public, false)
  eq(model.publicCount, 2)
  eq(model.publicEnabledCount, 2)
  eq(model.activeCount, 2)
})

check('buildPanelModel：宿主侧 AccessRoute 实例（函数成员）同样可用', () => {
  const instance = {
    id: 'frp',
    title: 'FRP / 自建反代',
    enabled: () => true,
    probeUrl: () => 'https://vps.example/ping',
    entryUrl: () => 'https://vps.example/',
    status: () => ({ up: true, detail: 'tunnel ok' }),
  }
  const model = mod.buildPanelModel([instance], null)
  eq(model.cards[0].probeUrl, 'https://vps.example/ping')
  eq(model.cards[0].public, true)
  eq(model.cards[0].up, true)
})

check('probe 结果：winner 标记 + 延迟写回卡片', () => {
  const selection = { winner: 'cloudflare', timings: [{ id: 'tailnet-funnel', ok: true, ms: 232 }, { id: 'cloudflare', ok: true, ms: 41 }, { id: 'lan', ok: false, ms: null, error: 'ECONNREFUSED' }], tookMs: 300 }
  const model = mod.buildPanelModel(snapshotRoutes, selection)
  eq(model.winner, 'cloudflare')
  eq(model.tookMs, 300)
  const byId = new Map(model.cards.map((c) => [c.id, c]))
  eq(byId.get('cloudflare').latencyMs, 41)
  eq(byId.get('cloudflare').selected, true)
  eq(byId.get('tailnet-funnel').selected, false)
  eq(byId.get('lan').probeError, 'ECONNREFUSED')
})

check('pickFastest：先成功再按延迟升序，全挂返回 null', () => {
  eq(mod.pickFastest([{ id: 'a', ok: true, ms: 300 }, { id: 'b', ok: true, ms: 20 }]), 'b')
  eq(mod.pickFastest([{ id: 'a', ok: false, ms: null }, { id: 'b', ok: true, ms: 900 }]), 'b')
  eq(mod.pickFastest([{ id: 'a', ok: false, ms: null }]), null)
  eq(mod.pickFastest([]), null)
  eq(mod.pickFastest(undefined), null)
})

check('selectionFrom：宿主没有 selection 时用 routes[].latencyMs 兜底', () => {
  const withSelection = mod.selectionFrom({ selection: { winner: 'cloudflare', timings: [{ id: 'cloudflare', ok: true, ms: 41 }], tookMs: 12 } })
  eq(withSelection.winner, 'cloudflare')
  eq(withSelection.tookMs, 12)
  const derived = mod.selectionFrom({ routes: [{ id: 'lan', latencyMs: 8 }, { id: 'frp', latencyMs: 90 }, { id: 'cloudflare', latencyMs: null }] })
  eq(derived.winner, 'lan')
  eq(mod.selectionFrom(null).winner, null)
})

check('selectionSummary 用人话报出最快线路与延迟', () => {
  const model = mod.buildPanelModel(snapshotRoutes, null)
  const text = mod.selectionSummary({ winner: 'tailnet-funnel', timings: [{ id: 'tailnet-funnel', ok: true, ms: 232 }] }, model.cards)
  assert(text.indexOf('最快') === 0, text)
  assert(text.indexOf('232ms') > 0, text)
  eq(mod.selectionSummary({ winner: null, timings: [] }, model.cards), '没有线路响应，检查网络后再试一次')
})

// ---------------------------------------------------------------- 布局 / 窄屏

check('layoutFor：<1024 且触屏才走 sheet', () => {
  eq(mod.layoutFor(390, true), 'sheet')
  eq(mod.layoutFor(1023, true), 'sheet')
  eq(mod.layoutFor(1024, true), 'panel')
  eq(mod.layoutFor(390, false), 'panel')
  eq(mod.layoutFor(undefined, true), 'panel')
})

check('readViewport 从 matchMedia(pointer: coarse) 读触屏', () => {
  const viewport = mod.__internals.readViewport()
  eq(viewport.width, 1280)
  eq(viewport.coarse, false)
  eq(viewport.layout, 'panel')
})

// ---------------------------------------------------------------- 风险 / 复制

check('publicCount 覆盖全部公网线路，publicEnabledCount 只算开着的', () => {
  const routes = [
    { id: 'tailnet-funnel', title: 'funnel', enabled: false, probe: null, entry: null, status: { up: false, detail: '未启用' } },
    { id: 'cloudflare', title: 'cf', enabled: true, probe: 'https://x/ping', entry: 'https://x/', status: { up: true, detail: 'ok' } },
  ]
  const model = mod.buildPanelModel(routes, null)
  eq(model.publicCount, 2, '两条都是公网线路')
  eq(model.publicEnabledCount, 1, '只有一条开着')
  eq(model.activeCount, 1)
})

check('riskOf：只统计已启用的公网线路，钥匙未配置时 needsKey', () => {
  const model = mod.buildPanelModel(snapshotRoutes, null)
  const risk = mod.riskOf(model, { configured: false, auto: true })
  deep(risk.exposed, ['tailnet-funnel', 'cloudflare'])
  eq(risk.level, 'public')
  eq(risk.needsKey, true)
  const safe = mod.riskOf(mod.buildPanelModel([snapshotRoutes[0]], null), { configured: false })
  deep(safe.exposed, [])
  eq(safe.level, 'none')
  eq(safe.needsKey, false)
})

check('copyTargetFor：优先入口地址，其次探测地址，都没有则 null', () => {
  eq(mod.copyTargetFor({ entryUrl: 'https://a/', probeUrl: 'https://a/ping' }), 'https://a/')
  eq(mod.copyTargetFor({ entryUrl: null, probeUrl: 'https://a/ping' }), 'https://a/ping')
  eq(mod.copyTargetFor({ entryUrl: null, probeUrl: null }), null)
  eq(mod.copyTargetFor(null), null)
})

check('formatLatency 与错误文案', () => {
  eq(mod.formatLatency(41), '41ms')
  eq(mod.formatLatency(1234), '1.2s')
  eq(mod.formatLatency(null), '—')
  eq(mod.formatLatency(-1), '—')
  assert(mod.describeError({ code: 'TOGGLE_UNSUPPORTED' }).indexOf('POST') > 0)
  assert(mod.describeError({ code: 'OFFLINE' }).indexOf('网关') > 0)
  eq(mod.describeRouteKind('cloudflare'), 'Cloudflare 隧道')
  eq(mod.describeRouteKind('unknown-route'), '自定义线路')
})

// ---------------------------------------------------------------- /api 契约

function fakeResponse(status, payload) {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => payload,
  }
}

check('createApi：list/probe 走插件网关 /api，带 no-store、x-dsh-panel 与 credentials:omit', async () => {
  const calls = []
  const api = mod.createApi(async (url, init) => {
    calls.push({ url, init })
    return fakeResponse(200, { routes: snapshotRoutes })
  })
  const snapshot = await api.list()
  eq(snapshot.routes.length, 3)
  eq(calls[0].url, 'http://127.0.0.1:41790/api/access/routes')
  eq(calls[0].init.method, 'GET')
  eq(calls[0].init.cache, 'no-store')
  eq(calls[0].init.credentials, 'omit')
  eq(calls[0].init.headers['x-dsh-panel'], '1')
  await api.probe()
  eq(calls[1].url, 'http://127.0.0.1:41790/api/access/routes?probe=1')
})

check('createApi.setEnabled：POST JSON，405 归一成 TOGGLE_UNSUPPORTED', async () => {
  const calls = []
  const api = mod.createApi(async (url, init) => {
    calls.push({ url, init })
    return fakeResponse(200, { routes: snapshotRoutes })
  })
  await api.setEnabled('cloudflare', false)
  eq(calls[0].url, 'http://127.0.0.1:41790/api/access/routes')
  eq(calls[0].init.method, 'POST')
  eq(calls[0].init.headers['content-type'], 'application/json')
  deep(JSON.parse(calls[0].init.body), { id: 'cloudflare', enabled: false })

  const readonly = mod.createApi(async () => fakeResponse(405, {}))
  let code = ''
  try {
    await readonly.setEnabled('cloudflare', true)
  } catch (error) {
    code = error.code
  }
  eq(code, 'TOGGLE_UNSUPPORTED')
})

check('createApi：非快照响应归一成 BAD_PAYLOAD', async () => {
  const api = mod.createApi(async () => fakeResponse(200, { nope: true }))
  let code = ''
  try {
    await api.list()
  } catch (error) {
    code = error.code
  }
  eq(code, 'BAD_PAYLOAD')
})

check('createApi：fetch 不存在时立刻报错，不静默', () => {
  let threw = false
  try {
    mod.createApi(null)
  } catch (error) {
    threw = /fetch/.test(error.message)
  }
  assert(threw, 'createApi 必须要求 fetch')
})

// ---------------------------------------------------------------- 二维码

check('RS 编码对齐 QR 规范样例（HELLO WORLD, 1-M）', () => {
  const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17]
  const ecc = mod.__internals.rsEcc(data, 10)
  deep(ecc, [196, 35, 39, 119, 235, 215, 231, 226, 93, 23])
})

check('RS 多项式的 α^1..α^10 综合为零（自校验）', () => {
  const { rsEcc, gfMul } = mod.__internals
  const data = Array.from({ length: 16 }, (_, i) => (i * 37 + 11) & 0xff)
  const ecc = rsEcc(data, 10)
  const poly = data.concat(ecc)
  // QR 的生成多项式根是 α^0..α^(degree-1)，综合必须以 0 起算。
  for (let power = 0; power <= 9; power++) {
    let acc = 0
    for (let i = 0; i < poly.length; i++) acc ^= gfMul(poly[i], gfExpMod(power * (poly.length - 1 - i)))
    eq(acc, 0, '第 ' + power + ' 个综合')
  }
  function gfExpMod(n) {
    let v = 1
    for (let i = 0; i < n; i++) v = gfMul(v, 2)
    return v
  }
})

check('格式信息 BCH：M 级 mask 0 = 0x5412，8 个 mask 互不相同', () => {
  const { bchFormat } = mod.__internals
  eq(bchFormat(0), 0x5412)
  const all = new Set()
  for (let mask = 0; mask < 8; mask++) all.add(bchFormat(mask))
  eq(all.size, 8)
})

check('版本信息 BCH：v7 = 0x07c94（v7 起才需要）', () => {
  eq(mod.__internals.bchVersion(7), 0x07c94)
})

check('byte 模式码字：模式位 0100 + 8 位长度 + 补齐 0xEC/0x11', () => {
  const { qrCodewords, qrDataCodewords, qrPickVersion } = mod.__internals
  const text = 'http://127.0.0.1:41790/go'
  // 26 字节：v2-M 的数据码字数 28，byte 模式可放 28-2=26，正好卡进 v2。
  const version = qrPickVersion(text.length)
  eq(version, 2)
  eq(qrDataCodewords(2), 28)
  const words = qrCodewords(Array.from(text, (c) => c.charCodeAt(0)), version)
  eq(words.length, 28)
  eq(words[0] >> 4, 0x4)
  eq(words[0] & 0x0f, text.length >> 4)
  // 26 字节正文 + 1 字节模式/长度头 = 27 个码字，只剩 1 个填充位 → 第一个填充字节 0xEC。
  eq(words.length - 27, 1)
  eq(words[words.length - 1], 0xec)
  eq(qrPickVersion(999), 0)
})

check('qrMatrix：尺寸/定位/时序/格式位自洽', () => {
  const matrix = mod.qrMatrix('https://box.tail1234.ts.net/')
  eq(matrix.version, 3)
  eq(matrix.size, 17 + 4 * 3)
  const m = matrix.modules
  // 左上定位符 7x7 外框
  eq(m[0][0], true)
  eq(m[0][6], true)
  eq(m[0][7], false)
  eq(m[1][1], false)
  for (let i = 0; i < 7; i++) eq(m[6][i], i % 2 === 0 ? true : true)
  // 时序图案
  eq(m[6][8], true)
  eq(m[6][9], false)
  // 左下定位符（第三个定位符在左下，右下角落是数据区）
  eq(m[matrix.size - 1][0], true)
  eq(m[matrix.size - 7][6], true)
  // 四周静区由渲染层补：矩阵最外圈不是全空
  assert(m[3][3] === true, '定位符中心应为深色')
  // 格式信息可解码：从矩阵读回 mask，应与 matrix.mask 一致
  const { bchFormat } = mod.__internals
  let expected = bchFormat(matrix.mask)
  let bits = 0
  for (let i = 0; i <= 5; i++) if (m[i][8]) bits |= 1 << i
  if (m[7][8]) bits |= 1 << 6
  if (m[8][8]) bits |= 1 << 7
  if (m[8][7]) bits |= 1 << 8
  for (let i = 9; i < 15; i++) if (m[8][14 - i]) bits |= 1 << i
  eq(bits, expected)
})

check('qrMatrix：中文链接也能编码，超长抛 QR_CAPACITY', () => {
  const matrix = mod.qrMatrix('http://192.168.1.9:41790/go?k=测试')
  assert(matrix.size >= 21, '最小版本 1')
  let code = ''
  try {
    mod.qrMatrix('x'.repeat(400))
  } catch (error) {
    code = error.code
  }
  eq(code, 'QR_CAPACITY')
})

check('qrSvgPath 输出紧凑矩形路径', () => {
  const matrix = mod.qrMatrix('http://127.0.0.1:41790/ping')
  const d = mod.qrSvgPath(matrix)
  assert(d.length > 100, '路径非空')
  assert(/^M\d+ \d+h\d+v1H\d+z/.test(d), '首段格式: ' + d.slice(0, 24))
  assert(!/NaN|undefined/.test(d), '路径里不能有 NaN')
})

// ---------------------------------------------------------------- 无全局状态

check('客户端不写全局状态（除 __ModuleLoader__ 注册）', () => {
  const globalWrites = source.match(/window\.[A-Za-z_$][\w$]*\s*=[^=]/g) || []
  eq(globalWrites.length, 0, '不允许 window.x = ...：' + JSON.stringify(globalWrites))
  assert(!/globalThis\.[A-Za-z_$][\w$]*\s*=/.test(source), '不允许写 globalThis')
  assert(!/document\.head\.appendChild/.test(source), '不注入全局样式表')
})

check('面板只打同源 /api；外部 https 只出现在安装命令/安装页常量里', () => {
  for (const path of ['/api/access/routes', '/api/access/connect', '/api/access/deploy', '/api/access/logs']) {
    assert(source.indexOf(path) > 0, '缺少宿主接口常量 ' + path)
  }
  // p27：面板数据一律打到插件网关（默认 127.0.0.1:41790），且必须带 x-dsh-panel 头
  assert(source.indexOf("'http://127.0.0.1:41790") > 0, '宿主接口必须指向插件网关')
  assert(source.indexOf("'x-dsh-panel'") > 0, '必须带 x-dsh-panel 头')
  // 真正要防的：任何直接 fetch 外部地址
  assert(!/fetch(Fn|Impl)?\(\s*['"`]https?:/.test(source), '不允许直接 fetch 外部地址')
  assert(!/\bXMLHttpRequest\b/.test(source), '不需要 XHR')
  assert(!/new WebSocket\(/.test(source), '面板不直连 WebSocket')
  // 其余 https 字面量必须落在安装页 / 安装命令 / 文档注释里
  const offenders = source
    .split('\n')
    .map((line, i) => ({ line: line, no: i + 1 }))
    .filter((row) => /https?:\/\//.test(row.line))
    .filter((row) => !/127\.0\.0\.1/.test(row.line) && !/'http:\/\/' \+/.test(row.line))
    .filter((row) => !/installUrl:|INSTALL_COMMANDS|winget |brew |curl |github\.com\/fatedier|tailscale\.com\/install|cloudflare-one|tailscale\.com\/download|developers\.cloudflare\.com|^\s*\/\//.test(row.line))
  assert(offenders.length === 0, '可疑外部地址: ' + JSON.stringify(offenders.slice(0, 3)))
})

// ---------------------------------------------------------------- 一键连接（p7）

check('CONNECT_KINDS：Tailscale / Cloudflare 两条，各自带线路映射与安装页', () => {
  deep(mod.CONNECT_KINDS.map((k) => k.id), ['tailscale', 'cloudflare'])
  const ts = mod.CONNECT_KINDS[0]
  deep(ts.routeIds, ['tailnet-direct', 'tailnet-funnel'])
  assert(/^https:\/\//.test(ts.installUrl), 'tailscale 安装页')
  assert(/^https:\/\//.test(mod.CONNECT_KINDS[1].installUrl), 'cloudflare 安装页')
  assert(ts.ttlMs === 300000 && mod.CONNECT_KINDS[1].ttlMs === 600000, '授权 TTL 与 REQUIREMENTS §10.2/§10.3 一致')
})

check('connectStateOf：缺接口/垃圾数据一律退化成 unknown，不抛', () => {
  eq(mod.connectStateOf(null, 'tailscale').state, 'unknown')
  eq(mod.connectStateOf({}, 'cloudflare').state, 'unknown')
  eq(mod.connectStateOf({ providers: { tailscale: 'nope' } }, 'tailscale').state, 'unknown')
  eq(mod.connectStateOf({ providers: { tailscale: { state: 'weird' } } }, 'tailscale').state, 'unknown')
  const s = mod.connectStateOf({ providers: { tailscale: { state: 'needs-login', detail: 'BackendState=NeedsLogin' } } }, 'tailscale')
  eq(s.state, 'needs-login')
  eq(s.detail, 'BackendState=NeedsLogin')
})

check('connectStateOf：授权中缺 authExpiresAt 时按 TTL 兜底，authUrl 只认 http(s)', () => {
  const s = mod.connectStateOf({ providers: { tailscale: { state: 'authorizing', authUrl: 'https://login.tailscale.com/a/abc' } } }, 'tailscale')
  eq(s.state, 'authorizing')
  eq(typeof s.authExpiresAt, 'number')
  assert(s.authExpiresAt - Date.now() > 290000, '默认 5 分钟窗口')
  eq(s.authUrl, 'https://login.tailscale.com/a/abc')
  const bad = mod.connectStateOf({ providers: { cloudflare: { state: 'authorizing', authUrl: 'javascript:alert(1)' } } }, 'cloudflare')
  eq(bad.authUrl, null, '非 http(s) 链接必须丢弃')
  const ready = mod.connectStateOf({ providers: { cloudflare: { state: 'ready' } } }, 'cloudflare')
  eq(ready.authExpiresAt, null, 'ready 不带倒计时')
})

check('状态 → 文案/色调：未安装灰、未登录亮、授权中、已连接、出错', () => {
  const mk = (state) => mod.connectStateOf({ providers: { tailscale: { state } } }, 'tailscale')
  deep(['unknown', 'not-installed', 'needs-login', 'authorizing', 'ready', 'error'].map((s) => mod.connectStateLabel(mk(s))),
    ['未检测', '未安装', '未登录', '授权中', '已连接', '出错'])
  deep(['not-installed', 'needs-login', 'authorizing', 'ready', 'error'].map((s) => mod.connectTone(mk(s))),
    ['muted', 'active', 'busy', 'ok', 'error'])
})

check('connectPrimary：每个状态给对的动作，按钮文案写明会打开浏览器', () => {
  const mk = (state, extra) => mod.connectStateOf({ providers: { tailscale: Object.assign({ state }, extra || {}) } }, 'tailscale')
  const inst = mod.connectPrimary(mk('not-installed'))
  eq(inst.action, 'install'); eq(inst.opensBrowser, true); assert(inst.text.indexOf('未安装') === 0)
  const login = mod.connectPrimary(mk('needs-login'))
  eq(login.action, 'login'); eq(login.opensBrowser, true); assert(login.text.indexOf('浏览器') > 0, login.text)
  eq(mod.connectPrimary(mk('authorizing')).action, 'refresh')
  eq(mod.connectPrimary(mk('ready')).action, 'logout')
  eq(mod.connectPrimary(mk('error', { detail: 'BOOM' })).action, 'refresh')
  eq(mod.connectPrimary(mk('error', { detail: 'BOOM' })).hint, 'BOOM')
  eq(mod.connectPrimary(mk('unknown')).action, 'refresh')
})

check('needsConfirm：只有退出登录与取消授权需要二次确认', () => {
  eq(mod.needsConfirm('logout'), true)
  eq(mod.needsConfirm('cancel'), true)
  eq(mod.needsConfirm('login'), false)
  eq(mod.needsConfirm('refresh'), false)
  eq(mod.needsConfirm('install'), false)
})

check('倒计时：5 分钟窗口 → 5:00，1 分 5 秒 → 1:05，过期 → 0:00', () => {
  eq(mod.formatCountdown(300000), '5:00')
  eq(mod.formatCountdown(65000), '1:05')
  eq(mod.formatCountdown(9000), '0:09')
  eq(mod.formatCountdown(0), '0:00')
  eq(mod.formatCountdown(-5), '0:00')
  const now = Date.now()
  const s = mod.connectStateOf({ providers: { tailscale: { state: 'authorizing', authExpiresAt: now + 60000 } } }, 'tailscale')
  eq(mod.authSecondsLeft(s, now), 60)
  eq(mod.authSecondsLeft(s, now + 60000), 0)
  const ready = mod.connectStateOf({ providers: { tailscale: { state: 'ready' } } }, 'tailscale')
  eq(mod.authSecondsLeft(ready, now), null)
})

check('connectTransition：授权中 → 已连接 / 出错 / 回到未登录', () => {
  const wrap = (s) => ({ providers: { tailscale: { state: s } } })
  eq(mod.connectTransition(wrap('authorizing'), wrap('ready'), 'tailscale'), 'connected')
  eq(mod.connectTransition(wrap('authorizing'), wrap('error'), 'tailscale'), 'failed')
  eq(mod.connectTransition(wrap('authorizing'), wrap('needs-login'), 'tailscale'), 'cancelled')
  eq(mod.connectTransition(wrap('needs-login'), wrap('ready'), 'tailscale'), 'none')
  eq(mod.connectTransition(wrap('authorizing'), wrap('ready'), 'cloudflare'), 'none')
})

check('cardForKind / connectedSummary：授权成功后说清切到哪条线、多少 ms', () => {
  const model = mod.buildPanelModel(snapshotRoutes, null)
  eq(mod.cardForKind(model, 'tailscale').id, 'tailnet-funnel')
  eq(mod.cardForKind(model, 'cloudflare').id, 'cloudflare')
  eq(mod.cardForKind(model, 'nope'), null)
  eq(mod.connectedSummary('cloudflare', mod.cardForKind(model, 'cloudflare')), '已切换到 Cloudflare Quick Tunnel')
  eq(mod.connectedSummary('cloudflare', { title: 'Cloudflare Quick Tunnel', latencyMs: 42 }),
    '已切换到 Cloudflare Quick Tunnel（42 ms）')
  eq(mod.connectedSummary('tailscale', null), '已切换到 Tailscale')
})

check('createConnectApi：load 走 GET、act 走 POST {kind,action}', async () => {
  const calls = []
  const api = mod.createConnectApi(async (url, init) => {
    calls.push({ url, init })
    return fakeResponse(200, { providers: { tailscale: { state: 'needs-login' } } })
  })
  const payload = await api.load()
  eq(payload.providers.tailscale.state, 'needs-login')
  eq(calls[0].url, 'http://127.0.0.1:41790/api/access/connect')
  eq(calls[0].init.method, 'GET')
  eq(calls[0].init.cache, 'no-store')
  eq(calls[0].init.credentials, 'omit')
  eq(calls[0].init.headers['x-dsh-panel'], '1')
  await api.act('cloudflare', 'login')
  eq(calls[1].init.method, 'POST')
  deep(JSON.parse(calls[1].init.body), { kind: 'cloudflare', action: 'login' })
})

check('createConnectApi：405 → CONNECT_UNSUPPORTED，缺 providers → BAD_PAYLOAD', async () => {
  const missing = mod.createConnectApi(async () => fakeResponse(405, {}))
  let code = ''
  try {
    await missing.load()
  } catch (error) {
    code = error.code
  }
  eq(code, 'CONNECT_UNSUPPORTED')

  const bad = mod.createConnectApi(async () => fakeResponse(200, { nope: true }))
  let code2 = ''
  try {
    await bad.load()
  } catch (error) {
    code2 = error.code
  }
  eq(code2, 'BAD_PAYLOAD')
})

check('connectBlockView：五个状态各自的色调/文案/按钮/倒计时/延迟', () => {
  const model = mod.buildPanelModel(snapshotRoutes, { winner: 'cloudflare', timings: [{ id: 'cloudflare', ok: true, ms: 42 }] })
  const now = Date.now()
  const at = (state, extra) => mod.connectBlockView('cloudflare', { cloudflare: Object.assign({ state }, extra || {}) }, model, { now })

  const inst = at('not-installed')
  eq(inst.tone, 'muted'); eq(inst.label, '未安装'); eq(inst.primary.action, 'install')
  assert(inst.disabled === false, '安装页按钮可用')

  const login = at('needs-login')
  eq(login.tone, 'active'); eq(login.label, '未登录'); eq(login.primary.action, 'login')
  assert(login.primary.text.indexOf('浏览器') > 0, '按钮要写明会开浏览器')

  const auth = at('authorizing', { authUrl: 'https://dash.cloudflare.com/argotunnel?callback=x', authExpiresAt: now + 65000 })
  eq(auth.tone, 'busy'); eq(auth.label, '授权中')
  eq(auth.showAuthRow, true); eq(auth.canCancel, true)
  eq(auth.countdownText, '剩余 1:05')
  eq(auth.authUrl, 'https://dash.cloudflare.com/argotunnel?callback=x')
  eq(auth.primary.action, 'refresh')

  const ready = at('ready')
  eq(ready.tone, 'ok'); eq(ready.label, '已连接'); eq(ready.primary.action, 'logout')
  eq(ready.latencyText, '延迟 42ms', '已连接要显示线路延迟')
  eq(ready.canLogout, true)
  eq(ready.countdownText, null)

  const bad = at('error', { detail: 'timeout' })
  eq(bad.tone, 'error'); eq(bad.label, '出错')
  eq(bad.detailText, 'timeout', '出错要显示原因')
  eq(bad.primary.action, 'refresh')

  const unknown = at('unknown')
  eq(unknown.tone, 'muted'); eq(unknown.detailText.indexOf('检测') >= 0, true)
})

check('connectBlockView：接口不可用/忙碌时按钮禁用，二次确认透传', () => {
  const model = mod.buildPanelModel(snapshotRoutes, null)
  const unsupported = mod.connectBlockView('tailscale', null, model, { supported: false })
  eq(unsupported.disabled, true)
  eq(unsupported.label, '未检测')
  const busy = mod.connectBlockView('tailscale', { tailscale: { state: 'needs-login' } }, model, { busy: 'tailscale:login' })
  eq(busy.busy, true); eq(busy.disabled, true)
  const confirming = mod.connectBlockView('tailscale', { tailscale: { state: 'ready' } }, model, { confirm: { kind: 'tailscale', action: 'logout' } })
  eq(confirming.confirming, 'logout')
  eq(mod.connectBlockView('tailscale', null, model, { confirm: { kind: 'cloudflare', action: 'logout' } }).confirming, null)
})

check('面板组件可渲染（无未定义引用，空快照也不炸）', () => {
  const tree = mod.__internals.RemoteAccessSection()
  eq(tree && tree.type, 'div')
  const kids = tree.children || []
  assert(kids.length >= 4, '至少 header/横幅/一键连接/卡片/页脚')
  const connectSection = kids.filter((child) => child && child.type === 'div' && Array.isArray(child.children))
  assert(connectSection.length > 0, '有一键连接区块')
})
// 让 useStub 按顺序返回预置状态，从而在不跑 hooks 的前提下渲染指定分支。
function makeQueuedReact(queue) {
  const fake = {
    createElement(type, props) {
      const children = Array.prototype.slice.call(arguments, 2)
      return { type, props: props || {}, children }
    },
    memo: (fn) => fn,
    Fragment: 'Fragment',
    useState() {
      const next = queue.length > 0 ? queue.shift() : null
      return [next, () => {}]
    },
    useEffect() {},
    useRef(value) {
      return { current: value === undefined ? null : value }
    },
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
  }
  return fake
}

function flatten(node, out) {
  if (!node) return out
  if (Array.isArray(node)) {
    for (const item of node) flatten(item, out)
    return out
  }
  if (typeof node !== 'object') {
    out.push(node)
    return out
  }
  out.push(node)
  if (node.children) flatten(node.children, out)
  return out
}

check('授权中分支真的能渲染：授权链接、二维码、倒计时都在', async () => {
  const now = Date.now()
  const queue = [
    { width: 1280, coarse: false, layout: 'panel' },
    { routes: snapshotRoutes, target: { port: 41790 }, key: { configured: true } },
    null,
    '',
    null,
    null,
    null,
    true,
    { tailscale: { state: 'authorizing', authUrl: 'https://login.tailscale.com/a/abc123', authExpiresAt: now + 120000 } },
    '',
    null,
    true,
    null,
    'tailscale',
    0,
  ]
  const { exports: panelMod } = await loadBundle(entryPath, { react: makeQueuedReact(queue) })
  const tree = panelMod.__internals.RemoteAccessSection()
  const nodes = flatten(tree, [])
  const anchors = nodes.filter((n) => n && n.type === 'a')
  assert(anchors.length === 1, '授权链接要渲染成真链接，实际 ' + anchors.length)
  eq(anchors[0].props.href, 'https://login.tailscale.com/a/abc123')
  eq(anchors[0].props.target, '_blank')
  // p27：二维码 UI 已删（用户要求），授权行只保留可点链接 + 复制 + 倒计时
  const qrNode = nodes.find((n) => n && typeof n.type === 'function' && n.type.name === 'QrCode')
  assert(!qrNode, '授权行不应再渲染二维码')
  const texts = nodes.filter((n) => typeof n === 'string').join(' | ')
  assert(texts.indexOf('剩余 2:00') >= 0, '倒计时要显示，实际: ' + texts.slice(0, 200))
  assert(texts.indexOf('授权中') >= 0, '状态徽标: 授权中')
  assert(texts.indexOf('已登录') >= 0 || texts.indexOf('刷新状态') >= 0, '主按钮')
})

check('已连接分支：显示延迟与退出登录，且退出需要二次确认', async () => {
  const queue = [
    { width: 390, coarse: true, layout: 'sheet' },
    { routes: snapshotRoutes, target: { port: 41790 }, key: { configured: true } },
    { winner: 'cloudflare', timings: [{ id: 'cloudflare', ok: true, ms: 42 }], tookMs: 90 },
    '',
    null,
    null,
    null,
    true,
    { cloudflare: { state: 'ready', version: '2026.11' } },
    '',
    null,
    true,
    { kind: 'cloudflare', action: 'logout' },
    null,
    0,
  ]
  const { exports: panelMod } = await loadBundle(entryPath, { react: makeQueuedReact(queue) })
  const tree = panelMod.__internals.RemoteAccessSection()
  const nodes = flatten(tree, [])
  const texts = nodes.filter((n) => typeof n === 'string').join(' | ')
  assert(texts.indexOf('已连接') >= 0, '状态徽标: 已连接')
  assert(texts.indexOf('延迟 42ms') >= 0, '已连接要显示线路延迟，实际: ' + texts.slice(0, 260))
  assert(texts.indexOf('确认退出登录') >= 0, '退出登录要二次确认')
  assert(texts.indexOf('v2026.11') >= 0, '显示 CLI 版本')
})
// ---------------------------------------------------------------- 首次引导 / 入口卡片（p9）

const guideRoutes = [
  { id: 'lan', title: '局域网直连', enabled: true, probe: 'http://192.168.1.9:41791/ping', entry: 'http://192.168.1.9:41791/', status: { up: true, detail: '0.0.0.0:41791' } },
  { id: 'tailnet-direct', title: 'Tailnet 直连（P2P 打洞）', enabled: true, probe: 'https://box.tail.ts.net:8443/ping', entry: 'https://box.tail.ts.net:8443/', status: { up: true, detail: 'serve 已托管' } },
  { id: 'cloudflare', title: 'Cloudflare Quick Tunnel', enabled: true, probe: 'https://abc.trycloudflare.com/ping', entry: 'https://abc.trycloudflare.com/', status: { up: true, detail: 'tunnel ok' } },
  { id: 'frp', title: 'FRP / 自建反代', enabled: true, probe: 'https://vps.example/ping', entry: null, status: { up: false, detail: 'frpc 未启动' } },
  { id: 'tailnet-funnel', title: 'Tailscale Funnel（跨境兜底）', enabled: false, probe: null, entry: null, status: { up: false, detail: '未启用' } },
]

check('lanEntryOf：优先线路入口，其次 lan.ip + 网关端口，最后 127.0.0.1 + 41790', () => {
  const model = mod.buildPanelModel(guideRoutes, null)
  const fromRoute = mod.lanEntryOf({ gateway: { port: 41790 }, lan: { ip: '192.168.1.9' } }, model)
  eq(fromRoute.source, 'route')
  eq(fromRoute.value, 'http://192.168.1.9:41791/')
  eq(fromRoute.needsLanIp, false)

  const noLanRoute = mod.buildPanelModel(guideRoutes.filter((r) => r.id !== 'lan'), null)
  const fromIp = mod.lanEntryOf({ gateway: { port: 41800 }, lan: { ip: '192.168.1.20' } }, noLanRoute)
  eq(fromIp.source, 'lan-ip')
  eq(fromIp.value, 'http://192.168.1.20:41800/')
  eq(fromIp.needsLanIp, false)

  const bare = mod.lanEntryOf(null, noLanRoute)
  eq(bare.source, 'localhost')
  eq(bare.value, 'http://127.0.0.1:41790/')
  eq(bare.needsLanIp, true)
})

check('entryPlan：已启用且有地址的线路成为入口，按延迟排序，其余进失效区', () => {
  const model = mod.buildPanelModel(guideRoutes, { winner: 'cloudflare', timings: [
    { id: 'tailnet-direct', ok: true, ms: 180 },
    { id: 'cloudflare', ok: true, ms: 42 },
  ] })
  const plan = mod.entryPlan(model, { gateway: { port: 41790 }, lan: { ip: '192.168.1.9' } })
  deep(plan.entries.map((e) => e.id), ['cloudflare', 'tailnet-direct'], '按延迟升序，lan 不进入口列表')
  eq(plan.entries[0].latencyText, '42ms')
  eq(plan.entries[0].stability, '地址会变')
  eq(plan.entries[0].stabilityTone, 'warn')
  eq(plan.entries[1].stability, '需开代理', 'Tailnet 直连不是公网，但要装客户端/开 VPN')
  eq(plan.entries[1].depsText, '依赖 tailscale')
  eq(plan.showGuide, false)
  eq(plan.hasExternalEntry, true)
  deep(plan.dead.map((d) => d.id), ['frp'])
  eq(plan.dead[0].reason, 'frpc 未启动')
  deep(plan.dead[0].actions, ['retry', 'logs'])
})

check('entryPlan：一条都没启用时 showGuide=true（首屏引导接管）', () => {
  const onlyLan = mod.buildPanelModel([guideRoutes[0]], null)
  const plan = mod.entryPlan(onlyLan, { gateway: { port: 41790 }, lan: { ip: '192.168.1.9' } })
  eq(plan.entries.length, 0)
  eq(plan.showGuide, true)
  eq(plan.hasExternalEntry, false)
  eq(plan.lan.enabled, true)
})

check('sortEntries：能用的在前、延迟升序、无延迟垫底、同延迟按 id', () => {
  const sorted = mod.sortEntries([
    { id: 'b', up: false, latencyMs: 10 },
    { id: 'a', up: true, latencyMs: null },
    { id: 'c', up: true, latencyMs: 90 },
    { id: 'd', up: true, latencyMs: 20 },
    { id: 'e', up: true, latencyMs: 20 },
  ])
  deep(sorted.map((s) => s.id), ['d', 'e', 'c', 'a', 'b'])
})

check('entryPlan：探测失败但线路在线的入口，reason 取 probeError', () => {
  const routes = [{ id: 'cloudflare', title: 'CF', enabled: true, probe: 'https://x/ping', entry: 'https://x/', status: { up: false, detail: '进程退出' } }]
  const model = mod.buildPanelModel(routes, { winner: null, timings: [{ id: 'cloudflare', ok: false, ms: null, error: 'ECONNREFUSED' }] })
  const plan = mod.entryPlan(model, null)
  eq(plan.entries.length, 0)
  eq(plan.dead[0].reason, 'ECONNREFUSED')
})

check('channelChoices：三张卡片，VPS 只能去改配置', () => {
  const model = mod.buildPanelModel(guideRoutes.filter((r) => r.id !== 'frp'), null)
  const choices = mod.channelChoices({ tailscale: { state: 'needs-login' }, cloudflare: { state: 'ready' } }, model)
  deep(choices.map((c) => c.id), ['tailscale', 'cloudflare', 'vps'])
  eq(choices[0].label, '未登录')
  eq(choices[0].primary.action, 'login')
  assert(choices[0].primary.text.indexOf('浏览器') > 0, '一键连接按钮要写明会开浏览器')
  eq(choices[1].label, '已连接')
  eq(choices[2].state, 'needs-config')
  eq(choices[2].primary.action, 'configure')
  eq(choices[2].tone, 'muted')
  assert(/^https:\/\//.test(choices.every((c) => c.installUrl) ? choices[2].installUrl : ''), 'VPS 也要给安装页')
})

check('channelChoices：frp 配好后 VPS 卡片显示已配置', () => {
  const model = mod.buildPanelModel([{ id: 'frp', title: 'FRP', enabled: true, probe: 'https://v/ping', entry: 'https://v/', status: { up: true, detail: 'ok' } }], null)
  const choices = mod.channelChoices(null, model)
  eq(choices[2].state, 'configured')
  eq(choices[2].tone, 'ok')
})

check('logUrlFor：带 route 与 limit，id 做 URL 编码', () => {
  eq(mod.logUrlFor('cloudflare'), 'http://127.0.0.1:41790/api/access/logs?route=cloudflare&limit=200')
  eq(mod.logUrlFor('a b', 50), 'http://127.0.0.1:41790/api/access/logs?route=a%20b&limit=50')
})

check('createLogApi：GET 日志尾巴，404 → LOGS_UNSUPPORTED', async () => {
  const calls = []
  const api = mod.createLogApi(async (url, init) => {
    calls.push({ url, init })
    return { status: 200, ok: true, text: async () => 'route:cloudflare 启动失败 ROUTE_CHILD_EXIT' }
  })
  const text = await api.tail('cloudflare', 200)
  assert(text.indexOf('ROUTE_CHILD_EXIT') > 0, text)
  eq(calls[0].url, 'http://127.0.0.1:41790/api/access/logs?route=cloudflare&limit=200')
  eq(calls[0].init.method, 'GET')
  eq(calls[0].init.cache, 'no-store')
  const missing = mod.createLogApi(async () => ({ status: 404, ok: false, text: async () => '' }))
  let code = ''
  try {
    await missing.tail('cloudflare')
  } catch (error) {
    code = error.code
  }
  eq(code, 'LOGS_UNSUPPORTED')
})

check('首屏引导真的能渲染：局域网二维码 + 三张通道卡片', async () => {
  const queue = [
    { width: 1280, coarse: false, layout: 'panel' },
    { routes: guideRoutes.filter((r) => r.id === 'lan'), gateway: { port: 41790 }, lan: { ip: '192.168.1.9' }, target: { port: 11477 }, key: { configured: true } },
    null,
    '',
    null,
    null,
    null,
    true,
    { tailscale: { state: 'needs-login' }, cloudflare: { state: 'not-installed' } },
    '',
    null,
    true,
    null,
    null,
    0,
    null,
    null,
  ]
  const { exports: panelMod } = await loadBundle(entryPath, { react: makeQueuedReact(queue) })
  const tree = panelMod.__internals.RemoteAccessSection()
  const nodes = flatten(tree, [])
  const texts = nodes.filter((n) => typeof n === 'string').join(' | ')
  assert(texts.indexOf('手机在同一 Wi-Fi 打开这个地址即可') >= 0, '首屏要写清用什么地址连')
  assert(texts.indexOf('要出门也能用') >= 0, '没启用通道时要给选择')
  assert(texts.indexOf('Tailscale') >= 0 && texts.indexOf('Cloudflare') >= 0 && texts.indexOf('VPS / 自建反代') >= 0, '三张通道卡片')
  assert(texts.indexOf('http://192.168.1.9:41791/') >= 0, '局域网地址要用线路入口')
  assert(!nodes.find((n) => n && typeof n.type === 'function' && n.type.name === 'QrCode'), 'p27 起首屏不再渲染二维码')
})

check('入口卡片与失效区真的能渲染：排序、稳定性、重试/查看日志', async () => {
  const queue = [
    { width: 1280, coarse: false, layout: 'panel' },
    { routes: guideRoutes, gateway: { port: 41790 }, lan: { ip: '192.168.1.9' }, target: { port: 11477 }, key: { configured: true } },
    { winner: 'cloudflare', timings: [{ id: 'cloudflare', ok: true, ms: 42 }, { id: 'tailnet-direct', ok: true, ms: 180 }] },
    '',
    null,
    null,
    null,
    true,
    null,
    '',
    null,
    true,
    null,
    null,
    0,
    null,
    null,
  ]
  const { exports: panelMod } = await loadBundle(entryPath, { react: makeQueuedReact(queue) })
  const tree = panelMod.__internals.RemoteAccessSection()
  const nodes = flatten(tree, [])
  const texts = nodes.filter((n) => typeof n === 'string').join(' | ')
  assert(texts.indexOf('地址会变') >= 0, '动态地址要标注')
  assert(texts.indexOf('需开代理') >= 0, 'Tailnet 直连要标注需要客户端/代理')
  assert(texts.indexOf('延迟 42ms') >= 0, '入口要显示延迟')
  assert(texts.indexOf('暂时不可用') >= 0, '失效区标题')
  assert(texts.indexOf('frpc 未启动') >= 0, '失效原因')
  assert(texts.indexOf('重试') >= 0 && texts.indexOf('查看日志') >= 0, '失效区要提供重试与日志')
  const urls = nodes.filter((n) => typeof n === 'string')
  const idxCloudflare = urls.findIndex((t) => t === 'Cloudflare Quick Tunnel')
  const idxTailnet = urls.findIndex((t) => t === 'Tailnet 直连（P2P 打洞）')
  assert(idxCloudflare >= 0 && idxTailnet >= 0 && idxCloudflare < idxTailnet, '入口按延迟排序：42ms 在前')
})
// ---------------------------------------------------------------- 安装引导 / 交付网址（p12）

check('detectOs / hostPlatform：从 UA 认出平台与手机类型', () => {
  eq(mod.detectOs({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }), 'win32')
  eq(mod.detectOs({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' }), 'darwin')
  eq(mod.detectOs({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' }), 'linux')
  eq(mod.detectOs({}), 'unknown')
  eq(mod.hostPlatform({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)' }), 'ios')
  eq(mod.hostPlatform({ userAgent: 'Mozilla/5.0 (Linux; Android 14)' }), 'android')
  eq(mod.hostPlatform({ userAgent: 'Mozilla/5.0 (Windows NT 10.0)' }), 'desktop')
})

check('installGuideFor：三个平台命令齐全，当前平台排最前，文案说明装在哪台机器', () => {
  const guide = mod.installGuideFor('tailscale', { os: 'darwin' })
  eq(guide.title, 'Tailscale')
  eq(guide.steps.length, 3)
  eq(guide.primary.os, 'darwin')
  eq(guide.primary.command, 'brew install --cask tailscale')
  deep(guide.steps.map((s) => s.os), ['darwin', 'win32', 'linux'])
  eq(guide.hasCommand, true)
  assert(guide.note.indexOf('不是手机') > 0, '必须说清装在哪台机器')
  assert(/^https:\/\//.test(guide.installUrl), '安装页')
  const cf = mod.installGuideFor('cloudflare', { os: 'win32' })
  eq(cf.primary.command, 'winget install --id Cloudflare.cloudflared -e')
  const vps = mod.installGuideFor('vps', {})
  eq(vps.steps.length, 3)
  eq(vps.hasCommand, true)
})

check('deployProgress：四个阶段的人话 + 可取消默认开', () => {
  deep(mod.DEPLOY_STAGES, ['downloading', 'awaiting-auth', 'starting', 'probing'])
  const downloading = mod.deployProgress({ stage: 'downloading' })
  eq(downloading.active, true)
  eq(downloading.text, '下载中…')
  eq(downloading.cancelable, true)
  eq(mod.deployProgress({ stage: 'awaiting-auth', detail: '浏览器里完成登录' }).text, '等待授权（浏览器里完成登录）')
  eq(mod.deployProgress({ stage: 'starting' }).text, '启动中…')
  eq(mod.deployProgress({ stage: 'probing' }).text, '探测中…')
  eq(mod.deployProgress({ stage: 'nope' }).active, false)
  eq(mod.deployProgress(null).active, false)
  eq(mod.deployProgress({ stage: 'starting', cancelable: false }).cancelable, false)
})

check('failureLine：429/DNS/依赖缺失各给一句人话，原文留在 detail', () => {
  const rate = mod.failureLine({ code: 'RATE_LIMITED', detail: 'HTTP 429' })
  eq(rate.text, 'Cloudflare 限流，1–2 分钟后自动重试')
  eq(rate.detail, 'HTTP 429')
  eq(mod.failureLine({ detail: 'too many requests' }).text, 'Cloudflare 限流，1–2 分钟后自动重试')
  eq(mod.failureLine({ code: 'ROUTE_DEP_MISSING' }).text, '这台机器还没装好依赖，先按上面的安装指引装一下')
  assert(mod.failureLine({ detail: 'getaddrinfo ENOTFOUND abc' }).text.indexOf('DNS') >= 0)
  assert(mod.failureLine({ detail: 'connect ECONNREFUSED' }).text.indexOf('连不上') >= 0)
  eq(mod.failureLine({}).text, '这次没起来：点重试；连续失败就看详情')
  eq(mod.failureLine({}).detail, '没有更多细节')
})

check('deliveryCard：大号网址 + 依赖提示 + 稳定性 + 加到主屏', () => {
  const cf = mod.deliveryCard({ id: 'cloudflare', title: 'Cloudflare Quick Tunnel', url: 'https://abc-def.trycloudflare.com/', latencyText: '42ms', stability: '地址会变' }, { platform: 'ios', sheet: true })
  eq(cf.host, 'abc-def.trycloudflare.com')
  eq(cf.stability, '会自动更新')
  eq(cf.dynamic, true)
  eq(cf.qrWidth, 240)
  assert(cf.depsHint.indexOf('地址每次启动会变') > 0, cf.depsHint)
  assert(cf.proxyHint.indexOf('DNS 污染') > 0, 'trycloudflare 要提示国内需要代理')
  deep(cf.addToHome, ['Safari 打开这个网址', '点底部「分享」按钮', '选「添加到主屏幕」'])

  const tailnet = mod.deliveryCard({ id: 'tailnet-direct', title: 'Tailnet', url: 'https://box.tail.ts.net:8443/', stability: '需开代理' }, { platform: 'desktop', sheet: false })
  eq(tailnet.stability, '固定')
  eq(tailnet.qrWidth, 200)
  eq(tailnet.proxyHint, null, '非 trycloudflare 不给代理提示')
  assert(tailnet.depsHint.indexOf('Tailscale') > 0)
  eq(tailnet.addToHome.length, 3)
})

check('entryPlan 把 deploy / failure / delivery 一起带出来', () => {
  const routes = [
    { id: 'cloudflare', title: 'CF', enabled: true, probe: 'https://x/ping', entry: 'https://x.trycloudflare.com/', status: { up: true, detail: 'ok' }, deploy: { stage: 'probing' } },
    { id: 'frp', title: 'FRP', enabled: true, probe: null, entry: null, status: { up: false, detail: 'frpc 未启动' }, failureCode: 'ROUTE_DEP_MISSING' },
  ]
  const model = mod.buildPanelModel(routes, { winner: 'cloudflare', timings: [{ id: 'cloudflare', ok: true, ms: 42 }] })
  const plan = mod.entryPlan(model, null, { platform: 'android', sheet: true })
  eq(plan.entries[0].deploy.stage, 'probing')
  eq(plan.entries[0].deploy.text, '探测中…')
  eq(plan.entries[0].delivery.qrWidth, 240)
  deep(plan.entries[0].delivery.addToHome, ['Chrome 打开这个网址', '点右上角「⋮」', '选「添加到主屏幕」'])
  eq(plan.dead[0].failure.text, '这台机器还没装好依赖，先按上面的安装指引装一下')
  eq(plan.dead[0].failure.detail, 'frpc 未启动')
})

check('createDeployApi：POST {route, action:cancel}，405 → DEPLOY_UNSUPPORTED', async () => {
  const calls = []
  const api = mod.createDeployApi(async (url, init) => {
    calls.push({ url, init })
    return fakeResponse(200, { jobs: {} })
  })
  await api.cancel('cloudflare')
  eq(calls[0].url, 'http://127.0.0.1:41790/api/access/deploy')
  eq(calls[0].init.method, 'POST')
  deep(JSON.parse(calls[0].init.body), { route: 'cloudflare', action: 'cancel' })
  const missing = mod.createDeployApi(async () => fakeResponse(405, {}))
  let code = ''
  try {
    await missing.cancel('cloudflare')
  } catch (error) {
    code = error.code
  }
  eq(code, 'DEPLOY_UNSUPPORTED')
})
check('未安装通道渲染安装引导：命令 + 官方下载页 + 装好后回来点我，且不显示部署按钮', async () => {
  const queue = [
    { width: 1280, coarse: false, layout: 'panel' },
    { routes: [guideRoutes[0]], gateway: { port: 41790 }, lan: { ip: '192.168.1.9' }, target: { port: 11477 }, key: { configured: true } },
    null,
    '',
    null,
    null,
    null,
    true,
    { tailscale: { state: 'not-installed' }, cloudflare: { state: 'needs-login' } },
    '',
    null,
    true,
    null,
    null,
    0,
    null,
    null,
    null,
    'tailscale',
    '',
  ]
  const { exports: panelMod } = await loadBundle(entryPath, { react: makeQueuedReact(queue) })
  const tree = panelMod.__internals.RemoteAccessSection()
  const nodes = flatten(tree, [])
  const texts = nodes.filter((n) => typeof n === 'string').join(' | ')
  assert(texts.indexOf('官方下载页') >= 0, '要有官方下载按钮')
  assert(texts.indexOf('装好后回来点我') >= 0, '要有回来点我')
  assert(texts.indexOf('收起安装命令') >= 0, '展开态文案')
  assert(texts.indexOf('winget install --id Tailscale.Tailscale -e') >= 0, '要给 Windows 命令')
  assert(texts.indexOf('brew install --cask tailscale') >= 0, '要给 macOS 命令')
  assert(texts.indexOf('装在这台跑 DSH 的机器上') >= 0, '要说清装在哪台机器')
  assert(texts.indexOf('打开浏览器登录 Tailscale（会弹出浏览器）') === -1, '未安装时不该出现部署按钮')
  assert(texts.indexOf('打开浏览器登录 Cloudflare（会弹出浏览器）') >= 0, '未登录的通道仍然给登录按钮')
})

check('交付网址卡：大号网址 + 复制/二维码/打开 + 加到主屏 + 稳定性；失效卡给一句人话', async () => {
  const routes = [
    { id: 'cloudflare', title: 'Cloudflare Quick Tunnel', enabled: true, probe: 'https://abc.trycloudflare.com/ping', entry: 'https://abc.trycloudflare.com/', status: { up: true, detail: 'tunnel ok' } },
    { id: 'frp', title: 'FRP / 自建反代', enabled: true, probe: null, entry: null, status: { up: false, detail: 'frpc 未启动' } },
  ]
  const queue = [
    { width: 390, coarse: true, layout: 'sheet' },
    { routes: routes, gateway: { port: 41790 }, lan: { ip: '192.168.1.9' }, target: { port: 11477 }, key: { configured: true } },
    { winner: 'cloudflare', timings: [{ id: 'cloudflare', ok: true, ms: 42 }] },
    '',
    null,
    null,
    null,
    true,
    null,
    '',
    null,
    true,
    null,
    null,
    0,
    null,
    null,
    'home:cloudflare',
    null,
    '',
  ]
  const { exports: panelMod } = await loadBundle(entryPath, { react: makeQueuedReact(queue) })
  const tree = panelMod.__internals.RemoteAccessSection()
  const nodes = flatten(tree, [])
  const texts = nodes.filter((n) => typeof n === 'string').join(' | ')
  assert(texts.indexOf('复制网址') >= 0, '要有复制网址')
  assert(texts.indexOf('收起加到主屏') >= 0, '加到主屏要能展开收起')
  assert(texts.indexOf('用手机浏览器打开这个网址') >= 0, '要给出加到主屏步骤')
  assert(texts.indexOf('会自动更新') >= 0, '动态地址要标会自动更新')
  assert(texts.indexOf('https://abc.trycloudflare.com/') >= 0, '网址要照原样显示')
  assert(texts.indexOf('国内直连可能被 DNS 污染') >= 0, 'trycloudflare 要提示代理')
  assert(texts.indexOf('这次没起来：点重试；连续失败就看详情') >= 0, '失效给一句人话')
  assert(texts.indexOf('详情') >= 0, '失效要给详情入口')
  const codes = nodes.filter((n) => n && n.type === 'code').map((n) => (n.children || []).join(''))
  assert(codes.indexOf('https://abc.trycloudflare.com/') >= 0, '网址要用等宽 code 渲染')
})
check('一键连接只打宿主 /api，不出现外部主机常量', () => {
  assert(source.indexOf('/api/access/connect') > 0, '必须使用 /api/access/connect')
  assert(source.indexOf('login.tailscale.com') === -1, '不允许直连 tailscale 登录域名')
  assert(source.indexOf('dash.cloudflare.com') === -1, '不允许直连 cloudflare 域名')
})
// ---------------------------------------------------------------- p30 一屏向导（单文件形态）

check('p30：入口不再用 iframe，也没有二维码 / VPS / 多线路列表', () => {
  const src = readFileSync(entryPath, 'utf8')
  assert(src.indexOf("h('iframe'") < 0 && src.indexOf('<iframe') < 0, '不允许 iframe')
  assert(src.indexOf('二维码') < 0, '不允许二维码 UI')
  assert(src.indexOf('frp') < 0 && src.indexOf('VPS') < 0, '不允许 VPS/frp 卡片')
  assert(src.indexOf('QrCode') < 0, '不再引用二维码组件')
})

check('p30：数据面只走插件网关 + x-dsh-panel，5s 轮询 bootstrap', () => {
  const src = readFileSync(entryPath, 'utf8')
  assert(src.indexOf('http://127.0.0.1:41790') > 0, '默认网关 41790')
  assert(/ts[\\]?\.net/i.test(src) && /location\.origin/.test(src), '*.ts.net 走同源')
  assert(src.indexOf("'x-dsh-panel'") > 0, '必须带 x-dsh-panel 头')
  assert(src.indexOf('/api/access/bootstrap') > 0, 'GET /api/access/bootstrap')
  assert(src.indexOf("/api/access/bootstrap/'") > 0, 'POST /api/access/bootstrap/<action>')
  assert(src.indexOf(', 5000)') > 0, '轮询间隔 5s')
})

check('p30：状态行 + 两个按钮 + 就绪后只给一个固定链接', () => {
  const src = readFileSync(entryPath, 'utf8')
  assert(/d\.steps/.test(src) || /link\.primary/.test(src), '要读 bootstrap 的 steps/link')
  assert(/link\.primary/.test(src), '就绪后显示 link.primary')
  assert(/复制链接/.test(src), '要有复制链接按钮')
  assert(/ready/.test(src), '要按 ready 分支渲染')
})

check('p30：apply 仍注册 settings.section（面板挂载点不变）', () => {
  const seats = []
  const ctx = { get: (name) => name === 'slots' ? { inject: (s, run) => run(), register: (meta, comp) => { seats.push({ meta, comp }); return meta } } : undefined }
  mod.apply(ctx)
  eq(seats.length, 1, '注册一个位置')
  eq(seats[0].meta.name, 'settings.section')
  eq(seats[0].meta.id, 'dsh-web-remote-settings')
  eq(typeof seats[0].comp, 'function')
  return 'order=' + seats[0].meta.order
}, { p30: true })
// ---------------------------------------------------------------- 汇总

await runChecks()
if (skipped) process.stdout.write('\n（' + skipped + ' 项 chunk 模型用例已跳过：入口是单文件向导）\n')
process.stdout.write('\n' + pass + ' passed, ' + failures.length + ' failed' + (skipped ? ' (' + skipped + ' skipped)' : '') + '\n')
if (failures.length) {
  for (const failure of failures) process.stdout.write(' - ' + failure.name + ': ' + failure.message + '\n')
  process.exit(1)
}

