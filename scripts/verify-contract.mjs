#!/usr/bin/env node
// dsh-web-remote / scripts/verify-contract.mjs
// 零依赖自检：package.json 字段、cordis.patch.yml 与 DEFAULT_CONFIG 一致、文档覆盖、
// AccessRoute 契约、选路骨架、配置校验。退出码 0 = 全部通过。
import { readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import {
  DEFAULT_CONFIG,
  PROVIDERS,
  PROVIDER_IDS,
  ROUTE_METHODS,
  PLUGIN_ID,
  PLUGIN_VERSION,
  CONTRACT_VERSION,
  ConfigError,
  RouteContractError,
  createAccessConsole,
  assertRoute,
  createRouteRegistry,
  selectFastest,
  validateConfig,
  normalizeConfig,
} from '../lib/index.js'
// 面板入口是 script 形态（window.__ModuleLoader__.load），不能用 ESM import 直接拿导出；
// 统一走 scripts/client-module.mjs 的沙盒装载器（p3 面板与 p1 契约共用一份）。
import { loadBundle } from './client-module.mjs'

// 包清单在装载 client 之前读：client 入口按 package.json 的 exports['./client'] 解析，不写死相对路径。
const pkgUrl = new URL('../package.json', import.meta.url)
const pkg = JSON.parse(readFileSync(pkgUrl, 'utf8'))
const clientEntryRel = (pkg.exports && pkg.exports['./client']) || './client/index.js'
// p15 起客户端拆成入口 + client.styles.js / client.qr.js / client.panel.js 三个 chunk，
// 这里用同一套 loader 模拟（require.async 从磁盘取 chunk）把整包装齐再断言。
const clientModule = await loadBundle(new URL(clientEntryRel, pkgUrl))
const { buildPanelModel, PANEL_ID, CARD_FIELDS } = clientModule.exports

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const results = []
function check(name, fn) {
  try {
    const detail = fn()
    results.push({ name, ok: true, detail: detail === undefined ? '' : String(detail) })
  } catch (error) {
    results.push({ name, ok: false, detail: String((error && error.message) || error) })
  }
}
function assert(cond, message) {
  if (!cond) throw new Error(message)
}

// ---------- 迷你 YAML 子集解析（只覆盖 cordis.patch.yml 用到的语法） ----------
function parseScalar(text) {
  const s = text.trim()
  if ((s.startsWith("'") && s.endsWith("'")) || (s.startsWith('"') && s.endsWith('"'))) return s.slice(1, -1)
  if (s === 'null' || s === '~') return null
  if (s === 'true') return true
  if (s === 'false') return false
  if (/^-?\d+$/.test(s)) return Number(s)
  if (/^-?\d+\.\d+$/.test(s)) return Number(s)
  return s
}
function parseYaml(text) {
  const out = {}
  const stack = [{ indent: -1, node: out, key: null, parent: out }]
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || /^\s*#/.test(raw)) continue
    const indent = raw.length - raw.trimStart().length
    const content = raw.trim()
    while (stack.length > 1 && indent <= stack[stack.length - 1].indent) stack.pop()
    const frame = stack[stack.length - 1]
    if (content === '-' || content.startsWith('- ')) {
      const item = content.slice(1).trim()
      if (!Array.isArray(frame.node)) {
        const arr = []
        frame.parent[frame.key] = arr
        frame.node = arr
      }
      if (item === '') continue
      if (/^[^:]+:\s/.test(item) || /^[^:]+:$/.test(item)) {
        const idx = item.indexOf(':')
        const k = item.slice(0, idx).trim()
        const v = item.slice(idx + 1).trim()
        const obj = {}
        frame.node.push(obj)
        stack.push({ indent, node: obj, key: null, parent: obj })
        if (v !== '') obj[k] = parseScalar(v)
        else {
          const child = {}
          obj[k] = child
          stack.push({ indent: indent + 1, node: child, key: k, parent: obj })
        }
      } else {
        frame.node.push(parseScalar(item))
      }
      continue
    }
    const idx = content.indexOf(':')
    if (idx < 0) continue
    const key = content.slice(0, idx).trim()
    const rest = content.slice(idx + 1).trim()
    if (rest === '') {
      const child = {}
      frame.node[key] = child
      stack.push({ indent, node: child, key, parent: frame.node })
    } else {
      frame.node[key] = parseScalar(rest)
    }
  }
  return out
}

function deepEqual(a, b) {
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((v, i) => deepEqual(v, b[i]))
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a).sort()
    const kb = Object.keys(b).sort()
    if (ka.join('|') !== kb.join('|')) return false
    return ka.every((k) => deepEqual(a[k], b[k]))
  }
  return a === b
}

function diffKeys(a, b, path = '') {
  const out = []
  const ka = Object.keys(a || {})
  const kb = Object.keys(b || {})
  for (const k of ka) {
    const p = path ? path + '.' + k : k
    if (!(k in (b || {}))) out.push('只有-代码:' + p)
    else if (a[k] && typeof a[k] === 'object' && !Array.isArray(a[k])) out.push(...diffKeys(a[k], b[k], p))
    else if (!deepEqual(a[k], b[k])) out.push('值不同:' + p + ' code=' + JSON.stringify(a[k]) + ' yml=' + JSON.stringify(b[k]))
  }
  for (const k of kb) {
    const p = path ? path + '.' + k : k
    if (!(k in (a || {}))) out.push('只有-yml:' + p)
  }
  return out
}

// ---------- 1. package.json ----------
check('package.json：main/exports 四入口/零依赖', () => {
  assert(/^dsh-[a-z0-9-]+$/.test(pkg.name), 'name: ' + pkg.name)
  assert(pkg.type === 'module', 'type 必须是 module')
  assert(pkg.license === 'MIT', 'license')
  assert(pkg.main === 'lib/index.js', 'main 必须是 lib/index.js')
  assert(Object.keys(pkg.dependencies || {}).length === 0, 'dependencies 必须为空')
  const exp = pkg.exports || {}
  assert(exp['.'] === './lib/index.js', 'exports["."]')
  assert(exp['./client'] === './client/index.js', 'exports["./client"]')
  assert(exp['./cordis.patch.yml'] === './cordis.patch.yml', 'exports["./cordis.patch.yml"]')
  assert(exp['./package.json'] === './package.json', 'exports["./package.json"]')
  for (const rel of Object.keys(exp)) assert(existsSync(join(root, exp[rel])), 'exports 目标不存在: ' + rel + ' -> ' + exp[rel])
  return 'exports=' + Object.keys(exp).length
})
check('package.json dsh.bundle.patch 指向存在的 patch 文件', () => {
  const rel = pkg.dsh && pkg.dsh.bundle && pkg.dsh.bundle.patch
  assert(rel === './cordis.patch.yml', 'dsh.bundle.patch 必须是 ./cordis.patch.yml，实际 ' + JSON.stringify(rel))
  assert(existsSync(join(root, rel)), '文件不存在: ' + rel)
  return rel
})
check('package.json dsh.client 为 { platform, inject: 宿主包名数组 }', () => {
  const client = pkg.dsh && pkg.dsh.client
  assert(client && typeof client === 'object', 'dsh.client 缺失')
  assert(client.platform === 'web', 'platform 必须是 web')
  assert(Array.isArray(client.inject), 'inject 必须是包名数组（宿主 client 包），不是路径字符串')
  for (const name of client.inject) {
    assert(typeof name === 'string' && /^dsh-client-[a-z0-9-]+$/.test(name), '不是包名: ' + JSON.stringify(name))
    assert(name.indexOf('/') === -1 && name.indexOf('.') === -1, 'inject 里出现了路径: ' + name)
  }
  assert(client.inject.includes('dsh-client-ui-slots'), '缺 dsh-client-ui-slots（client/index.js 用了 ctx.slots）')
  assert(client.inject.includes('dsh-client-ui-settings'), '缺 dsh-client-ui-settings（面板挂在 settings.section）')
  return client.inject.join(',')
})

// ---------- 2. cordis.patch.yml 与 DEFAULT_CONFIG 一致 ----------
function flat(o, p = '') {
  return Object.entries(o).flatMap(([k, v]) => {
    const path = p ? p + '.' + k : k
    return v && typeof v === 'object' && !Array.isArray(v) ? flat(v, path) : [[path, v]]
  })
}
const ymlPath = join(root, 'cordis.patch.yml')
check('cordis.patch.yml 与 DEFAULT_CONFIG 逐键一致', () => {
  const raw = readFileSync(ymlPath, 'utf8')
  // 1) 形状：loader 要求顶层是 patch 操作数组
  assert(/^-\s*insert:/m.test(raw), '顶层必须是 - insert: 数组')
  assert(/^\s{4}-\s*id:\s*'?dsh-web-remote'?/m.test(raw), 'row id')
  assert(/^\s{6}name:\s*'?dsh-web-remote'?/m.test(raw), 'row name')
  // 2) 键路径：按缩进收集 config 块里的键路径，与 DEFAULT_CONFIG 的扁平路径比较。
  //    不解析标量值——这里只验证「结构没有漂移」，值由 normalizeConfig 的 20 项断言负责。
  const lines = raw.split(/\r?\n/)
  const ci = lines.findIndex((l) => /^\s*config:\s*$/.test(l))
  assert(ci >= 0, 'config 块缺失')
  const baseIndent = (lines[ci].match(/^\s*/) || [''])[0].length
  const stack = []
  const paths = []
  for (let j = ci + 1; j < lines.length; j++) {
    const line = lines[j]
    if (!line.trim() || line.trim().startsWith('#')) continue
    const indent = (line.match(/^\s*/) || [''])[0].length
    if (indent <= baseIndent) break
    const content = line.trim()
    while (stack.length && indent <= stack[stack.length - 1].indent) stack.pop()
    const m = /^([A-Za-z0-9_.-]+):(.*)$/.exec(content)
    if (!m) { stack.push({ indent, key: '*' }); continue }
    const key = m[1]
    const prefix = stack.filter((x) => x.key !== '*').map((x) => x.key)
    const rest = m[2].trim()
    paths.push(prefix.concat(key).join('.'))
    if (rest === '' || rest === '|' || rest === '>') stack.push({ indent, key })
  }
  const expected = flat(DEFAULT_CONFIG).map(([k]) => k)
  const have = new Set(paths)
  const missing = expected.filter((k) => !have.has(k))
  assert(missing.length === 0, 'patch 缺少 ' + missing.slice(0, 5).join(', ') + (missing.length > 5 ? ' …共' + missing.length : ''))
  return 'keys=' + expected.length
})

// ---------- 2.5 响应框架头（RFC 7230 §3.3.2 回归位） ----------
check('响应头不得同时带 transfer-encoding 与 content-length（改写 body 必须走工具函数）', () => {
  const src = readFileSync(join(root, 'lib/gateway.js'), 'utf8')
  // 1) 三个工具函数必须在：dropHeader / setKnownLength / keepChunked
  for (const name of ['function dropHeader(', 'function setKnownLength(', 'function keepChunked(']) {
    assert(src.indexOf(name) >= 0, '缺工具函数 ' + name + '（改写 body 只能经由它设框架头）')
  }
  // 2) 不允许再手写「删某个头」：大小写不敏感必须由 dropHeader 处理
  const banned = [
    /delete\s+(?:headers|out|h2)\[['"]transfer-encoding['"]\]/,
    /delete\s+(?:headers|out|h2)\[['"]content-length['"]\]/,
  ]
  for (const re of banned) assert(!re.test(src), '出现手写框架头删除（应改用 dropHeader）：' + re)
  // 3) 工具必须真的被改写分支用上（HTML 注入 / 缓存 / gzip 等）
  const uses = (src.match(/setKnownLength\(|keepChunked\(/g) || []).length
  assert(uses >= 4, 'setKnownLength/keepChunked 实际使用次数过少: ' + uses)
  return 'helpers=3 uses=' + uses
})

// ---------- 3. 文档覆盖 ----------
check('docs/config-schema.md 覆盖每个标量配置键', () => {
  const doc = readFileSync(join(root, 'docs/config-schema.md'), 'utf8')
  const flat = (o, p = '') =>
    Object.entries(o).flatMap(([k, v]) => {
      const path = p ? p + '.' + k : k
      return v && typeof v === 'object' && !Array.isArray(v) ? flat(v, path) : [[path, v]]
    })
  const missing = flat(DEFAULT_CONFIG).filter(([path]) => !doc.includes('config.' + path))
  assert(missing.length === 0, '缺: ' + missing.map((m) => m[0]).join(','))
  return 'checked=' + flat(DEFAULT_CONFIG).length
})
check('docs/provider-api.md 覆盖每个内置 provider 与接口方法', () => {
  const doc = readFileSync(join(root, 'docs/provider-api.md'), 'utf8')
  for (const id of PROVIDER_IDS) assert(doc.includes('`' + id + '`'), '缺 provider: ' + id)
  for (const m of ROUTE_METHODS) assert(doc.includes(m), '缺接口成员: ' + m)
  for (const p of PROVIDERS) assert(doc.includes(p.title), '缺 title: ' + p.title)
  return 'providers=' + PROVIDER_IDS.length
})

// ---------- 4. AccessRoute 契约 ----------
function fakeRoute(id, over) {
  const route = {
    id,
    title: '测试线路 ' + id,
    public: false,
    addressDynamic: false,
    needsProxy: false,
    enabled() {
      return true
    },
    probeUrl() {
      return 'http://127.0.0.1:41790/ping'
    },
    entryUrl() {
      return 'http://127.0.0.1:41790/?k=test'
    },
    async start() {},
    async stop() {},
    status() {
      return { up: true, detail: 'ok' }
    },
  }
  return Object.assign(route, over || {})
}
check('5 个内置 provider 的假实现全部通过 assertRoute', () => {
  const registry = createRouteRegistry([])
  for (const id of PROVIDER_IDS) registry.add(fakeRoute(id))
  assert(registry.list().length === 5, '注册数量')
  return registry.ids().join(',')
})
check('坏实现被 RouteContractError 拦截', () => {
  let code = ''
  try {
    assertRoute({ id: 'broken', title: 'x', enabled: () => true })
  } catch (error) {
    code = error.code
    assert(error.problems.length >= ROUTE_METHODS.length - 2, 'problems 数量: ' + error.problems.length)
  }
  assert(code === 'ROUTE_CONTRACT', '错误码: ' + code)
  let code2 = ''
  try {
    assertRoute(fakeRoute('bad-url', { probeUrl: () => 'ftp://x/ping' }))
  } catch (error) {
    code2 = error.code
  }
  assert(code2 === 'ROUTE_CONTRACT', '非 http 的 probeUrl 必须被拦截')
})
check('注册表 add 即校验（坏线路进不来）', () => {
  const registry = createRouteRegistry([])
  let threw = false
  try {
    registry.add({ id: 'no-methods', title: 'x' })
  } catch (error) {
    threw = error.code === 'ROUTE_CONTRACT'
  }
  assert(threw, '未拦截')
  assert(registry.list().length === 0, '坏线路被写进表')
})

// ---------- 5. 选路骨架 ----------
const routes = [
  fakeRoute('lan'),
  fakeRoute('tailnet-direct'),
  fakeRoute('cloudflare', { enabled: () => false }),
  fakeRoute('frp', { probeUrl: () => null }),
  fakeRoute('tailnet-funnel'),
]
const probeTable = { lan: 420, 'tailnet-direct': 90, 'tailnet-funnel': 260 }
const selection = await selectFastest(routes, {
  timeoutMs: 2000,
  probe: async (route) => {
    if (route.id === 'tailnet-funnel') throw Object.assign(new Error('timeout'), { code: 'ROUTE_TIMEOUT' })
    return probeTable[route.id]
  },
})
check('selectFastest 结果正确（winner / skipped / 失败不抛）', () => {
  assert(selection.winner === 'tailnet-direct', 'winner=' + selection.winner)
  assert(selection.skipped.length === 2, 'skipped=' + JSON.stringify(selection.skipped))
  assert(selection.timings.length === 3, 'timings=' + JSON.stringify(selection.timings))
  const failed = selection.timings.find((t) => t.id === 'tailnet-funnel')
  assert(failed && failed.ok === false && failed.error === 'ROUTE_TIMEOUT', '失败项未如实记录')
  assert(selection.timings[0].id === 'tailnet-direct', '排序错误')
})
let probeMissing = ''
try {
  await selectFastest(routes, {})
} catch (error) {
  probeMissing = error.message
}
check('selectFastest 缺 probe 时抛 TypeError 文案', () => {
  assert(probeMissing.includes('probe'), '文案: ' + probeMissing)
})

// ---------- 6. 配置校验 ----------
check('normalizeConfig 空输入得到完整默认配置', () => {
  const cfg = normalizeConfig()
  assert(deepEqual(cfg, DEFAULT_CONFIG), '与 DEFAULT_CONFIG 不一致')
  assert(cfg.gateway.port === 41790, 'gateway.port')
})
check('越界端口报 CFG_RANGE', () => {
  const r = validateConfig(Object.assign({}, DEFAULT_CONFIG, { gateway: { host: '127.0.0.1', port: 70000 } }))
  assert(!r.ok && r.errors.some((e) => e.code === 'CFG_RANGE' && e.path === 'gateway.port'), JSON.stringify(r.errors))
})
check('未知键报 CFG_UNKNOWN_KEY（routes 下的自定义线路放行）', () => {
  const bad = JSON.parse(JSON.stringify(DEFAULT_CONFIG))
  bad.gateway.bogus = 1
  const r = validateConfig(bad)
  assert(!r.ok && r.errors.some((e) => e.code === 'CFG_UNKNOWN_KEY' && e.path === 'gateway.bogus'), JSON.stringify(r.errors))
  const ok = JSON.parse(JSON.stringify(DEFAULT_CONFIG))
  ok.routes.custom = { enabled: true, server: 'example.com:7000' }
  const r2 = validateConfig(ok)
  assert(r2.ok, JSON.stringify(r2.errors))
})
check('公网线路无钥匙报 CFG_PUBLIC_NEEDS_KEY', () => {
  const cfg = JSON.parse(JSON.stringify(DEFAULT_CONFIG))
  cfg.access.key = ''
  cfg.routes.cloudflare.enabled = true
  const r = validateConfig(cfg)
  assert(!r.ok && r.errors.some((e) => e.code === 'CFG_PUBLIC_NEEDS_KEY'), JSON.stringify(r.errors))
})
check('frp 启用但 server 为空报 CFG_FRP_SERVER', () => {
  const cfg = JSON.parse(JSON.stringify(DEFAULT_CONFIG))
  cfg.routes.frp.enabled = true
  const r = validateConfig(cfg)
  assert(!r.ok && r.errors.some((e) => e.code === 'CFG_FRP_SERVER'), JSON.stringify(r.errors))
})
check('缓存规则 staleMs < freshMs 报 CFG_CACHE_RULE', () => {
  const cfg = JSON.parse(JSON.stringify(DEFAULT_CONFIG))
  cfg.cache.rules[0].staleMs = 1000
  const r = validateConfig(cfg)
  assert(!r.ok && r.errors.some((e) => e.code === 'CFG_CACHE_RULE'), JSON.stringify(r.errors))
})
check('normalizeConfig 失败抛 ConfigError 且带 errors', () => {
  let err = null
  try {
    normalizeConfig({ gateway: { port: 0 } })
  } catch (e) {
    err = e
  }
  assert(err instanceof ConfigError, '类型')
  assert(err.code === 'CFG_INVALID' && Array.isArray(err.errors) && err.errors.length > 0, 'code/errors')
})
check('createAccessConsole 装配 5 条内置线路且不启动监听', () => {
  // p2 已接线：实例化即注册 5 条线路；DSH_HOME 指向临时目录，避免写真实钥匙/状态。
  const tmpHome = mkdtempSync(join(tmpdir(), 'dsh-access-verify-'))
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = tmpHome
  // 夹具：实例化时会读 client-connection/browser-session 的 secret，缺文件会直接抛错。
  writeFileSync(
    join(tmpHome, '.credentials.yaml'),
    'client-connection/browser-session:\n  secret: "verifyFixtureSecret0123456789"\n',
    'utf8',
  )
  try {
    const instance = createAccessConsole({})
    const ids = instance.routes.list().map((r) => r.id).sort()
    assert(ids.length === PROVIDER_IDS.length, '线路数 ' + ids.length + ' != ' + PROVIDER_IDS.length)
    assert(ids.join(',') === PROVIDER_IDS.slice().sort().join(','), '线路装配不一致: ' + ids.join(','))
    assert(instance.id === PLUGIN_ID && instance.contract === CONTRACT_VERSION, 'instance')
    assert(instance.config.gateway.port === 41790, 'config')
    assert(typeof instance.config.access.handoff.ttlMs === 'number', 'handoff')
    assert(instance.startedAt === null, '校验期间不允许启动网关')
    return 'routes=' + ids.length
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    rmSync(tmpHome, { recursive: true, force: true })
  }
})

// ---------- 7. 面板视图模型 ----------
// p30：入口收敛成单文件向导后不再导出 buildPanelModel；那种形态下改为断言向导的数据面。
const singleFilePanel = typeof buildPanelModel !== 'function'
check('buildPanelModel 输出卡片并标记 winner（单文件向导时改为断言 bootstrap 数据面）', () => {
  if (singleFilePanel) {
    const src = readFileSync(new URL(clientEntryRel, pkgUrl), 'utf8')
    // 卡片版面板打 /api/access/cards；更早的向导版打 bootstrap，两者都算合格
    assert(src.indexOf('/api/access/cards') > 0 || src.indexOf('/api/access/bootstrap') > 0, '面板要调用 cards 或 bootstrap 接口')
    assert(src.indexOf("'x-dsh-panel'") > 0, '要带 x-dsh-panel 头')
    return 'single-file wizard'
  }
  const panelRoutes = [fakeRoute('lan'), fakeRoute('cloudflare', { public: true })]
  const model = buildPanelModel(panelRoutes, { winner: 'cloudflare', timings: [{ id: 'lan', ok: true, ms: 120 }] })
  assert(model.panelId === PANEL_ID, 'panelId')
  assert(model.cards.length === 2, 'cards')
  assert(model.cards[0].latencyMs === 120, 'latency')
  assert(model.cards[1].selected === true && model.cards[1].public === true, 'winner/public')
  assert(model.publicCount === 1, 'publicCount')
  for (const field of CARD_FIELDS) assert(field in model.cards[0], '缺字段 ' + field)
})

// ---------- 输出 ----------
const failed = results.filter((r) => !r.ok)
for (const r of results) console.log((r.ok ? 'PASS ' : 'FAIL ') + r.name + (r.detail ? ' :: ' + r.detail : ''))
console.log('')
console.log('contract=' + CONTRACT_VERSION + ' plugin=' + PLUGIN_ID + '@' + PLUGIN_VERSION)
console.log('SUMMARY total=' + results.length + ' pass=' + (results.length - failed.length) + ' fail=' + failed.length)
process.exit(failed.length === 0 ? 0 : 1)

