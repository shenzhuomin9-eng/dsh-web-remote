// dsh-web-remote / lib/index.js
// 阶段：p1 —— 接口与骨架定稿（contract v1）。
// 本文件只做四件事：默认配置、provider 清单、契约校验、选路骨架。
// 端口监听 / 子进程拉起 / 凭证注入属于 p2 的 lib/routes/*.js，本文件打开任何 socket 的次数为 0。
// 契约文档：docs/provider-api.md（线路接口）、docs/config-schema.md（配置）。

import os from 'node:os'
import path from 'node:path'
import { tailscaleState, cloudflareState, refreshSnapshot } from './bootstrap.js'
import { spawn } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createAuthManager } from './auth.js'
import { createDeployService } from './deploy.js'
import { createEntryService } from './entries.js'
import { refreshDefaultRoutes, selectLanAddress } from './lan-ip.js'
import { createLogService } from './logs.js'
import { createGateway } from './gateway.js'
import { installDir } from './install.js'
import { createCloudflareRoute } from './routes/cloudflare.js'
import { createFrpRoute } from './routes/frp.js'
import { createLanRoute } from './routes/lan.js'
import { createTailnetRoute } from './routes/tailnet.js'
import {
  acquireInstanceLock,
  createCookieSigner,
  createHandoff,
  createLogger,
  ensureDir,
  loadAccessKey,
  loadState,
  probeHttp,
  readBrowserSessionSecret,
  resolveHome,
  runCommand,
  watchdogDescriptor,
  writeWatchdogFile,
} from './support.js'

export const PLUGIN_ID = 'dsh-web-remote'
export const PLUGIN_VERSION = '0.6.2'
export const CONTRACT_VERSION = 1

/** AccessRoute 必须实现的方法，顺序无关；缺一个即契约失败（ROUTE_CONTRACT）。 */
export const ROUTE_METHODS = ['enabled', 'probeUrl', 'entryUrl', 'start', 'stop', 'status']

/** 内置 provider 清单：与 docs/provider-api.md 第 4 节表格逐行对应。 */
export const PROVIDERS = [
  {
    id: 'lan',
    title: '局域网直连',
    kind: 'listen',
    requires: [],
    public: false,
    addressDynamic: false,
    needsProxy: false,
    defaultEnabled: false,
    probeTimeoutMs: 800,
  },
  {
    id: 'tailnet-direct',
    title: 'Tailnet 直连（P2P 打洞）',
    kind: 'serve',
    requires: ['tailscale'],
    public: false,
    addressDynamic: false,
    needsProxy: false,
    defaultEnabled: false,
    probeTimeoutMs: 1200,
  },
  {
    id: 'tailnet-funnel',
    title: 'Tailscale Funnel（跨境兜底）',
    kind: 'serve',
    requires: ['tailscale', 'funnel-acl'],
    public: true,
    addressDynamic: false,
    needsProxy: false,
    defaultEnabled: false,
    probeTimeoutMs: 2000,
  },
  {
    id: 'cloudflare',
    title: 'Cloudflare Quick Tunnel',
    kind: 'child',
    requires: ['cloudflared'],
    public: true,
    addressDynamic: true,
    needsProxy: false,
    defaultEnabled: false,
    probeTimeoutMs: 2000,
  },
  {
    id: 'frp',
    title: 'FRP / 自建反代',
    kind: 'static',
    requires: ['frpc', 'server'],
    public: true,
    addressDynamic: false,
    needsProxy: false,
    defaultEnabled: false,
    probeTimeoutMs: 2000,
  },
]

export const PROVIDER_IDS = PROVIDERS.map(function (p) { return p.id })

/** 默认配置。与 cordis.patch.yml 的 config、docs/config-schema.md 的默认值表三处一致。 */
export const DEFAULT_CONFIG = {
  plugin: { logLevel: 'info', singleInstance: true },
  gateway: {
    host: '127.0.0.1',
    port: 41790,
    // 端口让位（NFR-1）：1200ms 起步的退避基数、≥120s 的累计重试窗口、600ms 的自身探测超时。
    // 三个数都可被环境变量临时覆盖（DSH_WEB_REMOTE_PORT_RETRY_BASE_MS / _WINDOW_MS / _SELF_PROBE_MS），
    // 验收脚本靠把基数缩到毫秒级来观察整条退避曲线。
    portPolicy: { retryBaseMs: 1200, retryWindowMs: 120000, selfProbeTimeoutMs: 600 },
    // 网关健康自检（NFR-2）：15s 一次，定时器 unref，掉线自动重绑。
    healthMs: 15000,
  },
  dsh: { host: '127.0.0.1', port: null, probePath: '/', probeTimeoutMs: 800, refreshMs: 30000 },
  access: {
    key: 'auto',
    // true = 只要有链接就能打开（默认）；false = 需要 access.key 才进
    public: true,
    cookieName: 'dsh_access',
    cookieMaxAgeMs: 315360000000,
    secureCookie: 'auto',
    keyPage: true,
    failLimit: 10,
    failWindowMs: 60000,
    lockoutMs: 300000,
    handoff: { enabled: true, ttlMs: 90000, alg: 'sha256' },
  },
  routes: {
    lan: { enabled: false, host: '0.0.0.0', port: 41791 },
    'tailnet-direct': { enabled: false, bin: 'tailscale', servePort: 8443, targetHost: '127.0.0.1' },
    'tailnet-funnel': { enabled: false, bin: 'tailscale', funnelPort: 10000, targetHost: '127.0.0.1' },
    cloudflare: { enabled: false, bin: 'cloudflared', protocol: 'quic', addressRefreshMs: 5000 },
    frp: { enabled: false, bin: 'frpc', server: '', token: '', remotePort: 0 },
    worker: { enabled: false, accountId: '', scriptName: 'dsh-relay', syncMs: 5000 },
    relay: { enabled: true, host: '127.0.0.1', port: 41901 },
  },
  cache: {
    immutableMaxAgeMs: 315360000000,
    pollTtlMs: 3000,
    maxEntryBytes: 2097152,
    maxEntries: 40,
    skipBodyOver: 524288,
    rules: [
      { id: 'settings', method: 'POST', path: '/api/settings/describe', freshMs: 30000, staleMs: 120000 },
      { id: 'teams', method: 'GET', path: '/plugins/dsh-agent-teams/state', freshMs: 15000, staleMs: 60000 },
    ],
  },
  compress: { httpThresholdBytes: 1024, wsThresholdBytes: 64, minGainRatio: 0.9, contextTakeover: false },
  watchdog: {
    enabled: true,
    intervalMs: 5000,
    backoffMs: [5000, 10000, 30000, 60000],
    maxRestarts: 0,
    crashWindowMs: 600000,
  },
  stats: { intervalMs: 60000, includeRouteBytes: true },
}

export class ConfigError extends Error {
  constructor(errors) {
    super('dsh-web-remote: 配置校验失败（' + errors.length + ' 项）')
    this.name = 'ConfigError'
    this.code = 'CFG_INVALID'
    this.errors = errors
  }
}

export class RouteContractError extends TypeError {
  constructor(id, problems) {
    super('dsh-web-remote: 线路 ' + id + ' 未满足 AccessRoute 契约：' + problems.join('; '))
    this.name = 'RouteContractError'
    this.code = 'ROUTE_CONTRACT'
    this.routeId = id
    this.problems = problems
  }
}

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function kindOf(v) {
  if (Array.isArray(v)) return 'array'
  if (v === null) return 'null'
  return typeof v
}

function sameKind(expected, actual) {
  if (expected === null) return actual === null || typeof actual === 'string' || typeof actual === 'number'
  return kindOf(expected) === kindOf(actual)
}

function deepMerge(base, patch) {
  if (!isObject(base) || !isObject(patch)) return patch === undefined ? base : patch
  const out = {}
  for (const key of Object.keys(base)) out[key] = base[key]
  for (const key of Object.keys(patch)) {
    const a = base[key]
    const b = patch[key]
    out[key] = isObject(a) && isObject(b) ? deepMerge(a, b) : b
  }
  return out
}

function walkTypes(defaults, actual, path, errors) {
  if (!isObject(actual)) {
    errors.push({ code: 'CFG_TYPE', path: path || '<root>', expected: 'object', actual: kindOf(actual) })
    return
  }
  const allowUnknown = path === 'routes'
  for (const key of Object.keys(actual)) {
    const p = path ? path + '.' + key : key
    const def = defaults ? defaults[key] : undefined
    if (def === undefined && !allowUnknown) {
      errors.push({ code: 'CFG_UNKNOWN_KEY', path: p })
      continue
    }
    if (def === undefined) continue
    const value = actual[key]
    if (Array.isArray(def)) {
      if (!Array.isArray(value)) {
        errors.push({ code: 'CFG_TYPE', path: p, expected: 'array', actual: kindOf(value) })
        continue
      }
      if (def.length === 1 && isObject(def[0])) {
        value.forEach(function (item, i) {
          walkTypes(def[0], item, p + '[' + i + ']', errors)
        })
      } else if (def.length === value.length) {
        value.forEach(function (item, i) {
          if (!sameKind(def[i], item)) errors.push({ code: 'CFG_TYPE', path: p + '[' + i + ']', expected: kindOf(def[i]), actual: kindOf(item) })
        })
      }
      continue
    }
    if (isObject(def)) {
      walkTypes(def, value, p, errors)
      continue
    }
    if (!sameKind(def, value)) errors.push({ code: 'CFG_TYPE', path: p, expected: kindOf(def), actual: kindOf(value) })
  }
}

function inRange(v, lo, hi) {
  return typeof v === 'number' && v >= lo && v <= hi
}

/** 语义校验：单键类型对了以后再查跨字段规则。 */
export function validateConfig(cfg) {
  const errors = []
  walkTypes(DEFAULT_CONFIG, cfg, '', errors)

  const gateway = cfg.gateway || {}
  if (!inRange(gateway.port, 1, 65535)) errors.push({ code: 'CFG_RANGE', path: 'gateway.port', rule: '1..65535' })
  // 端口让位与健康自检的几个旋钮：范围写宽一点，只挡住会算出负数/死循环的值。
  const portPolicy = gateway.portPolicy || {}
  if (!inRange(portPolicy.retryBaseMs, 100, 60000)) errors.push({ code: 'CFG_RANGE', path: 'gateway.portPolicy.retryBaseMs', rule: '100..60000' })
  if (!inRange(portPolicy.retryWindowMs, 60000, 3600000)) errors.push({ code: 'CFG_RANGE', path: 'gateway.portPolicy.retryWindowMs', rule: '60000..3600000' })
  if (!inRange(portPolicy.selfProbeTimeoutMs, 100, 10000)) errors.push({ code: 'CFG_RANGE', path: 'gateway.portPolicy.selfProbeTimeoutMs', rule: '100..10000' })
  if (!inRange(gateway.healthMs, 200, 600000)) errors.push({ code: 'CFG_RANGE', path: 'gateway.healthMs', rule: '200..600000' })

  const lan = (cfg.routes || {}).lan || {}
  if (!inRange(lan.port, 1, 65535)) errors.push({ code: 'CFG_RANGE', path: 'routes.lan.port', rule: '1..65535' })

  const access = cfg.access || {}
  if (!inRange(access.cookieMaxAgeMs, 60000, 315360000000)) {
    errors.push({ code: 'CFG_RANGE', path: 'access.cookieMaxAgeMs', rule: '60000..315360000000' })
  }
  if (typeof access.key === 'string' && access.key !== 'auto' && access.key.length < 16) {
    errors.push({ code: 'CFG_KEY_TOO_SHORT', path: 'access.key', rule: '空串或 auto 之外至少 16 字符' })
  }
  const handoff = access.handoff || {}
  if (!inRange(handoff.ttlMs, 5000, 300000)) errors.push({ code: 'CFG_RANGE', path: 'access.handoff.ttlMs', rule: '5000..300000' })
  if (handoff.alg !== 'sha256') errors.push({ code: 'CFG_ENUM', path: 'access.handoff.alg', rule: 'sha256' })

  const routes = cfg.routes || {}
  for (const provider of PROVIDERS) {
    const enabled = routes[provider.id] && routes[provider.id].enabled === true
    if (enabled && provider.public && access.key === '') {
      errors.push({ code: 'CFG_PUBLIC_NEEDS_KEY', path: 'routes.' + provider.id + '.enabled', rule: '公网线路必须启用访问钥匙' })
    }
  }
  if (routes.frp && routes.frp.enabled === true && !String(routes.frp.server || '').trim()) {
    errors.push({ code: 'CFG_FRP_SERVER', path: 'routes.frp.server', rule: '启用 frp 时 server 必填（host:port）' })
  }
  // 隧道漂移自动同步的周期（FR-3.2）：太小会把 Cloudflare 打爆，太大跟不上漂移。
  const workerRoute = routes.worker || {}
  if (!inRange(workerRoute.syncMs, 500, 600000)) errors.push({ code: 'CFG_RANGE', path: 'routes.worker.syncMs', rule: '500..600000' })

  const cache = cfg.cache || {}
  if (!inRange(cache.immutableMaxAgeMs, 60000, 315360000000)) {
    errors.push({ code: 'CFG_RANGE', path: 'cache.immutableMaxAgeMs', rule: '60000..315360000000' })
  }
  if (!inRange(cache.pollTtlMs, 0, 60000)) errors.push({ code: 'CFG_RANGE', path: 'cache.pollTtlMs', rule: '0..60000' })
  if (!inRange(cache.maxEntryBytes, 65536, 16777216)) errors.push({ code: 'CFG_RANGE', path: 'cache.maxEntryBytes', rule: '65536..16777216' })
  if (!inRange(cache.maxEntries, 1, 500)) errors.push({ code: 'CFG_RANGE', path: 'cache.maxEntries', rule: '1..500' })
  const rules = Array.isArray(cache.rules) ? cache.rules : []
  const seen = new Set()
  for (const rule of rules) {
    if (!rule || typeof rule.id !== 'string' || !rule.id) {
      errors.push({ code: 'CFG_CACHE_RULE', path: 'cache.rules', rule: '每条规则需要非空 id' })
      continue
    }
    if (seen.has(rule.id)) errors.push({ code: 'CFG_CACHE_RULE', path: 'cache.rules.' + rule.id, rule: 'id 重复' })
    seen.add(rule.id)
    if (!(rule.staleMs >= rule.freshMs)) {
      errors.push({ code: 'CFG_CACHE_RULE', path: 'cache.rules.' + rule.id, rule: 'staleMs 必须 >= freshMs' })
    }
  }

  const compress = cfg.compress || {}
  if (!inRange(compress.minGainRatio, 0, 1)) errors.push({ code: 'CFG_RANGE', path: 'compress.minGainRatio', rule: '0..1' })

  const watchdog = cfg.watchdog || {}
  if (!inRange(watchdog.intervalMs, 1000, 120000)) errors.push({ code: 'CFG_RANGE', path: 'watchdog.intervalMs', rule: '1000..120000' })

  return { ok: errors.length === 0, errors: errors, config: cfg }
}

/** 合并默认值并校验；失败抛 ConfigError（带 errors 数组，逐项含 code/path）。 */
export function normalizeConfig(input) {
  const merged = deepMerge(DEFAULT_CONFIG, isObject(input) ? input : {})
  const result = validateConfig(merged)
  if (!result.ok) throw new ConfigError(result.errors)
  return result.config
}

function call(fn, self) {
  try {
    return fn.call(self)
  } catch (error) {
    return null
  }
}

/** 校验一个 provider 实例是否满足 AccessRoute 契约；返回该实例，失败抛 RouteContractError。 */
export function assertRoute(route) {
  const problems = []
  if (!route || typeof route !== 'object') throw new RouteContractError(String(route), ['不是对象'])
  if (typeof route.id !== 'string' || !route.id) problems.push('id 必须是非空字符串')
  if (typeof route.title !== 'string' || !route.title) problems.push('title 必须是非空字符串')
  for (const name of ROUTE_METHODS) {
    if (typeof route[name] !== 'function') problems.push(name + ' 必须是函数')
  }
  if (problems.length) throw new RouteContractError(String(route.id), problems)

  const enabled = route.enabled()
  if (typeof enabled !== 'boolean') problems.push('enabled() 必须返回 boolean')
  const probe = route.probeUrl()
  if (probe !== null && typeof probe !== 'string') problems.push('probeUrl() 必须返回 string | null')
  if (typeof probe === 'string' && !/^https?:\/\//.test(probe)) problems.push('probeUrl() 返回的必须是绝对 http(s) URL')
  const entry = route.entryUrl()
  if (entry !== null && typeof entry !== 'string') problems.push('entryUrl() 必须返回 string | null')
  if (typeof entry === 'string' && !/^https?:\/\//.test(entry)) problems.push('entryUrl() 返回的必须是绝对 http(s) URL')
  const status = route.status()
  if (!isObject(status) || typeof status.up !== 'boolean' || typeof status.detail !== 'string') {
    problems.push('status() 必须返回 { up: boolean, detail: string, ... }')
  }
  if (problems.length) throw new RouteContractError(String(route.id), problems)
  return route
}

/** 线路表：p2 装配线路后注册进来；同时是 /go、面板测速、/ping 的唯一数据源。 */
export function createRouteRegistry(initial) {
  const map = new Map()
  const registry = {
    add(route) {
      assertRoute(route)
      map.set(route.id, route)
      return route
    },
    get(id) {
      return map.get(id) || null
    },
    has(id) {
      return map.has(id)
    },
    list() {
      return Array.from(map.values())
    },
    ids() {
      return Array.from(map.keys())
    },
    remove(id) {
      const route = map.get(id)
      if (route) map.delete(id)
      return route || null
    },
  }
  for (const route of initial || []) registry.add(route)
  return registry
}

/**
 * 选路骨架：/go 与面板「测速并选路」共用。
 * opts.probe(route, url, timeoutMs) 由 p2 注入（真实 HTTP 探测），本函数不做 IO。
 * 返回 { winner, timings[], skipped[], tookMs }，永远不抛探测失败。
 */
export async function selectFastest(routes, opts) {
  const options = opts || {}
  if (typeof options.probe !== 'function') {
    throw new TypeError('selectFastest: opts.probe(route, url, timeoutMs) 是必需注入项')
  }
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 2000
  const candidates = []
  const skipped = []
  for (const route of routes) {
    const enabled = call(route.enabled, route) === true
    const url = enabled ? call(route.probeUrl, route) : null
    if (!url) {
      skipped.push({ id: route.id, reason: enabled ? 'no-probe-url' : 'disabled' })
      continue
    }
    candidates.push({ route: route, url: url })
  }
  const started = Date.now()
  const timings = await Promise.all(
    candidates.map(async function (c) {
      const t0 = Date.now()
      try {
        const value = await options.probe(c.route, c.url, timeoutMs)
        const ms = typeof value === 'number' && Number.isFinite(value) ? value : Date.now() - t0
        return { id: c.route.id, ok: true, ms: ms }
      } catch (error) {
        return { id: c.route.id, ok: false, ms: null, error: (error && (error.code || error.message)) || 'probe-failed' }
      }
    }),
  )
  timings.sort(function (a, b) {
    if (a.ok !== b.ok) return a.ok ? -1 : 1
    return a.ms - b.ms
  })
  const winner = timings.find(function (t) { return t.ok })
  return { winner: winner ? winner.id : null, timings: timings, skipped: skipped, tookMs: Date.now() - started }
}

/**
 * 宿主入口（p2）：配置归一化 → 状态目录 → 钥匙/交接密钥 → 线路注册 → 网关启动 → 看门狗。
 * 所有 IO 编排都收在这里，lib/gateway.js 只认端口，lib/routes/* 只认自己的线路。
 */
export function stateDirFor(config) {
  // 允许用环境变量指定状态目录：便于多实例/测试隔离，不污染真实配置
  const override = String(process.env.DSH_WEB_REMOTE_STATE || '').trim()
  if (override) return override
  return path.join(resolveHome(), PLUGIN_ID)
}

export function createAccessConsole(userConfig) {
  const config = normalizeConfig(userConfig)
  const dir = stateDirFor(config)
  ensureDir(dir)

  // ring 是 /api/access/logs 的唯一数据源：内存留最近 2000 行，接口不读日志文件
  const logger = createLogger({ level: config.plugin.logLevel, file: path.join(dir, 'access.log'), ringSize: 2000 })
  const keys = loadAccessKey(config.access, dir, logger)
  const state = loadState(dir, logger)
  const handoff = createHandoff({ secret: state.data.handoffSecret, ttlMs: config.access.handoff.ttlMs })

  // 注入凭证：$DSH_HOME/.credentials.yaml 的 client-connection/browser-session。
  const credentialsPath = path.join(resolveHome(), '.credentials.yaml')
  const dshCookie = createCookieSigner(readBrowserSessionSecret(credentialsPath), 29 * 86400000)

  const registry = createRouteRegistry([])
  // 授权编排要拿到网关端口，网关又要暴露授权 API：用 ref 打破构造顺序。
  const authRef = { current: null }
  const entriesRef = { current: null }
  const deployRef = { current: null }
  const logsRef = { current: null }
  // 便携安装目录（p11）：$DSH_HOME/bin，可用 DSH_ACCESS_CONSOLE_BIN_DIR 覆盖。
  // auth 与 deploy 必须用同一个目录，否则装好的 cloudflared 探测不到。
  const binDir = installDir()
  const gateway = createGateway({
    config: config,
    logger: logger,
    routes: registry,
    keys: keys,
    handoff: handoff,
    dshCookie: dshCookie,
    selectFastest: selectFastest,
    auth: authRef,
    entries: entriesRef,
    deploy: deployRef,
    logs: logsRef,
    stateDir: dir,
  })

  const routeOptions = {
    config: config,
    logger: logger,
    handoff: handoff,
    gateway: { host: gateway.host, port: gateway.port },
  }
  for (const route of [
    createLanRoute(routeOptions),
    createTailnetRoute(routeOptions, 'tailnet-direct'),
    createTailnetRoute(routeOptions, 'tailnet-funnel'),
    createCloudflareRoute(routeOptions),
    createFrpRoute(routeOptions),
  ]) {
    registry.add(route)
  }

  // 授权完成后（REQUIREMENTS 10.5 第 5 条）自动做一次全线路探测，结果回给面板。
  const auth = createAuthManager({
    config: config,
    logger: logger,
    routes: registry,
    gateway: { host: gateway.host, port: gateway.port },
    binDir: binDir,
    onReady: async function (providerId) {
      logger.info('auth', providerId + ' 授权完成，跑一次全线路探测')
      await Promise.all(registry.list().map(function (route) {
        return typeof route.warm === 'function' ? route.warm().catch(function () {}) : null
      }))
      const selection = await selectFastest(registry.list(), {
        probe: function (route, probeUrl, timeoutMs) { return probeHttp(probeUrl, timeoutMs) },
        timeoutMs: 2500,
      }).catch(function (error) {
        logger.warn('auth', '授权后探测失败：' + error.message)
        return null
      })
      api.lastSelection = selection
      return selection
    },
  })
  authRef.current = auth

  // 入口卡片 + 局域网配对（REQUIREMENTS 第 11 节）：可达性探测走缓存，默认 30s。
  const entries = createEntryService({
    config: config,
    logger: logger,
    routes: registry,
    handoff: handoff,
    gateway: { host: gateway.host, port: gateway.port },
    auth: auth,
    probe: function (probeUrl, timeoutMs) { return probeHttp(probeUrl, timeoutMs) },
    providers: PROVIDERS,
  })
  entriesRef.current = entries

  // 日志尾巴（p19）：网关 ring + 线路子进程 stdout/stderr 尾巴，按 IP 限速。
  const logs = createLogService({ config: config, logger: logger, routes: registry, auth: auth })
  logsRef.current = logs

  // 一键部署（REQUIREMENTS 12.2）：依赖 → 授权 → 起线路 → 探测 → 交付网址 + 二维码。
  const deploy = createDeployService({
    config: config,
    logger: logger,
    routes: registry,
    auth: auth,
    handoff: handoff,
    // 测试钩子：DSH_ACCESS_CONSOLE_PROBE_STUB=ok 时部署管线的探测直接算通，
    // 用来在离线机器上验证「部署→交付网址」全链路（与 DSH_ACCESS_CONSOLE_* 其它测试钩子同风格）。
    probe: function (probeUrl, timeoutMs) {
      if (process.env.DSH_ACCESS_CONSOLE_PROBE_STUB === 'ok') return Promise.resolve(1)
      return probeHttp(probeUrl, timeoutMs)
    },
    // 测试钩子：DSH_ACCESS_CONSOLE_DEP_STUB=missing 时依赖探测固定返回「没装」。
    // 只给离线验收用（例如 verify-json-gzip 要一个稳定的「大 JSON plan」来验 gzip），
    // 避免机器上装没装 cloudflared 改变 plan 响应体大小，让断言随环境漂移。
    detect: process.env.DSH_ACCESS_CONSOLE_DEP_STUB === 'missing'
      ? function () { return Promise.resolve({ found: false, path: null, version: '', origin: null }) }
      : undefined,
    binDir: binDir,
  })
  deployRef.current = deploy

  const watchdog = { timer: null, backoffIndex: 0, lastStart: 0 }
  let lock = null
  let running = false

  async function startRoutes() {
    const list = registry.list()
    // tailnet 的 enabled() 依赖 tailscale status 的缓存，先 warm 再决定托管谁。
    await Promise.all(list.map(function (route) {
      return typeof route.warm === 'function' ? route.warm().catch(function () {}) : null
    }))
    await Promise.all(list.filter(function (route) {
      try { return route.enabled() === true } catch { return false }
    }).map(function (route) {
      return Promise.resolve().then(function () { return route.start() }).catch(function (error) {
        logger.error('route:' + route.id, '启动失败 ' + (error.code || '') + ' ' + error.message)
      })
    }))
  }

  function startWatchdog() {
    if (config.watchdog.enabled === false || watchdog.timer) return
    const backoff = Array.isArray(config.watchdog.backoffMs) && config.watchdog.backoffMs.length
      ? config.watchdog.backoffMs
      : [5000, 10000, 30000, 60000]
    watchdog.timer = setInterval(function () {
      const now = Date.now()
      for (const route of registry.list()) {
        if (route.kind !== 'child') continue
        let enabled = false
        try { enabled = route.enabled() === true } catch {}
        if (!enabled) continue
        let up = false
        try { up = route.status().up === true } catch {}
        if (up) { watchdog.backoffIndex = 0; continue }
        const wait = backoff[Math.min(watchdog.backoffIndex, backoff.length - 1)]
        if (now - watchdog.lastStart < wait) continue
        watchdog.lastStart = now
        watchdog.backoffIndex += 1
        logger.warn('watchdog', '拉起 ' + route.id + '（第 ' + watchdog.backoffIndex + ' 次）')
        Promise.resolve().then(function () { return route.start() }).catch(function (error) {
          logger.error('watchdog', route.id + ' 拉起失败 ' + (error.code || '') + ' ' + error.message)
        })
      }
    }, config.watchdog.intervalMs)
    if (watchdog.timer.unref) watchdog.timer.unref()
  }

  async function start() {
    if (running) return api
    if (config.plugin.singleInstance !== false) {
      lock = await acquireInstanceLock(PLUGIN_ID, dir, logger)
      if (!lock.ok) {
        api.duplicate = true
        logger.warn('lock', '已有实例在跑，本进程让位：' + lock.reason)
        return api
      }
    }
    const listening = await gateway.start()
    running = true
    api.startedAt = Date.now()
    api.endpoint = 'http://' + listening.host + ':' + listening.port
    await startRoutes()
    startWatchdog()
    entries.start()
    // 只读探测：不触发任何授权，纯粹把「装没装 / 登没登」反映到面板。
    auth.refresh().catch(function (error) { logger.warn('auth', '状态探测失败：' + error.message) })
    // F4：先刷一次默认路由（决定内网地址优先级），再把最终选中的地址写进日志，真机排障一眼可见。
    refreshDefaultRoutes().then(function () {
      const lan = selectLanAddress()
      logger.info('plugin', 'lan 入口地址=' + (lan.ip || '(无)') + (lan.iface ? ' via ' + lan.iface : '') +
        ' source=' + lan.source + (lan.ip ? '' : ' hint=' + (lan.hint || '')))
    }).catch(function () {})
    logger.info('plugin', 'ready at ' + api.endpoint + ' target=' + (listening.target || 'discovering'))
    return api
  }

  async function stop() {
    if (watchdog.timer) { clearInterval(watchdog.timer); watchdog.timer = null }
    await Promise.all(registry.list().map(function (route) {
      return Promise.resolve().then(function () { return route.stop() }).catch(function () {})
    }))
    // 先停授权编排里挂着的子进程（tailscale up / cloudflared login / named tunnel），
    // 再关网关——否则 stop 之后可能留下孤儿进程（REQUIREMENTS 10.4 第 3 条）。
    try { entries.stop() } catch {}
    await deploy.dispose().catch(function () {})
    await auth.dispose().catch(function () {})
    await gateway.stop()
    if (lock && typeof lock.release === 'function') lock.release()
    lock = null
    running = false
    logger.stop()
  }

  function status() {
    return {
      id: PLUGIN_ID,
      version: PLUGIN_VERSION,
      running: running,
      duplicate: api.duplicate === true,
      endpoint: api.endpoint || null,
      keySource: keys.source,
      auth: auth.snapshot(),
      entries: entries.snapshot(),
      deploy: deploy.snapshot(),
      gateway: gateway.snapshot(),
      routes: registry.list().map(function (route) {
        let enabled = false
        let statusValue = { up: false, detail: 'n/a' }
        try { enabled = route.enabled() === true } catch {}
        try { statusValue = route.status() } catch (error) { statusValue = { up: false, detail: error.message } }
        return {
          id: route.id,
          title: route.title,
          kind: route.kind || null,
          public: route.public === true,
          addressDynamic: route.addressDynamic === true,
          enabled: enabled,
          probeUrl: enabled ? route.probeUrl() : null,
          status: statusValue,
        }
      }),
    }
  }

  const api = {
    id: PLUGIN_ID,
    version: PLUGIN_VERSION,
    contract: CONTRACT_VERSION,
    config: config,
    stateDir: dir,
    routes: registry,
    gateway: gateway,
    logger: logger,
    handoff: handoff,
    auth: auth,
    entries: entries,
    deploy: deploy,
    logs: logs,
    watchdog: watchdog,
    keys: { source: keys.source },
    start: start,
    stop: stop,
    status: status,
    startedAt: null,
    endpoint: null,
    duplicate: false,
  }
  return api
}

/** 平台守护描述：只生成命令/文件，不执行；安装必须显式调用 installWatchdog 或 CLI。 */
export function describeWatchdog(config, options) {
  const opts = options || {}
  return watchdogDescriptor({
    entry: opts.entry || fileURLToPath(import.meta.url),
    nodePath: opts.nodePath || process.execPath,
    taskName: opts.taskName || 'DSH-AccessConsole',
    home: opts.home || resolveHome(),
    mode: opts.mode || 'serve',
    platform: opts.platform || process.platform,
  })
}

export async function installWatchdog(config, options) {
  const opts = options || {}
  const plan = describeWatchdog(config, opts)
  const written = writeWatchdogFile(plan)
  if (opts.apply !== true) return { descriptor: plan, file: written, applied: false }
  const result = await runCommand(plan.bin, plan.install, { timeoutMs: 20000 })
  return { descriptor: plan, file: written, applied: result.ok, stdout: result.stdout, stderr: result.stderr }
}

/** 崩溃重启器：Windows 计划任务 / launchd / systemd 只负责拉起这个进程。 */
export async function supervise(options) {
  const opts = options || {}
  const entry = opts.entry || fileURLToPath(import.meta.url)
  const backoff = Array.isArray(opts.backoffMs) ? opts.backoffMs : [5000, 10000, 30000, 60000]
  let index = 0
  const runOnce = function () {
    return new Promise(function (resolve) {
      const child = spawn(process.execPath, [entry, '--serve'], { stdio: 'inherit', windowsHide: true })
      const startedAt = Date.now()
      let settled = false
      const finish = function (code, signal) {
        if (settled) return
        settled = true
        resolve({ code: code, signal: signal, life: Date.now() - startedAt })
      }
      child.on('exit', finish)
      child.on('error', function () { finish(1, null) })
    })
  }
  for (;;) {
    const result = await runOnce()
    index = result.life > 60000 ? 0 : Math.min(index + 1, backoff.length - 1)
    const wait = backoff[index]
    process.stdout.write('[supervise] child exit code=' + result.code + ' life=' + result.life + 'ms, restart in ' + wait + 'ms\n')
    await new Promise(function (resolve) { setTimeout(resolve, wait) })
  }
}

/** cordis 宿主入口：装配即启动；卸载时停线路、关网关、释放单实例锁。 */
export function apply(ctx, userConfig) {
  // 预热：先把 tailscale/cloudflared 状态探一遍写进缓存，用户打开面板时无需等待
  try {
    setImmediate(function () {
      // F1：预热用的状态目录与实例本身同一套（stateDirFor 内含 DSH_WEB_REMOTE_STATE / $DSH_HOME 优先级）
      try { refreshSnapshot(stateDirFor(userConfig || {})) } catch (e) {}
    })
  } catch (e) {}
  const instance = createAccessConsole(userConfig)
  instance.ready = instance.start().catch(function (error) {
    instance.logger.error('plugin', '启动失败：' + error.message)
  })
  // 预热：把 tailscale / cloudflared 状态先探一遍并写进缓存，
  // 这样用户第一次打开面板时不必等状态查询（冷启动曾要 2 秒）。
  if (typeof instance.refreshState === 'function') {
    try { instance.refreshState().catch(function () {}) } catch (e) {}
  }
  const hostRouteDisposers = []
  // 宿主路由表：M1 新增 /api/access/health（面板健康读数）与 /api/access/self（端口占用探测）。
  // 两者都必须登记，否则设置页直连宿主端口时它们会 404，面板永远显示"网关未就绪"。
  const ACCESS_PATHS = ['/api/access/routes', '/api/access/entries', '/api/access/pair', '/api/access/connect', '/api/access/deploy', '/api/access/logs', '/api/access/health', '/api/access/self']
  if (ctx && typeof ctx.inject === 'function') {
    try {
      ctx.inject(['webServer'], function (sctx) {
        const server = sctx.get('webServer')
        if (!server || typeof server.register !== 'function') return
        for (const path of ACCESS_PATHS) {
          hostRouteDisposers.push(server.register({ kind: 'exact', path: path, handler: function (req, res) { return instance.handleAccess(req, res) } }))
        }
      })
    } catch (e) { try { instance.logger.warn('plugin', 'webServer 注册失败: ' + e.message) } catch {} }
  }
  const dispose = function () {
    for (const d of hostRouteDisposers) { try { if (typeof d === 'function') d() } catch {} }
    hostRouteDisposers.length = 0
    return instance.stop().catch(function () {})
  }
  if (ctx && typeof ctx.effect === 'function') {
    try { ctx.effect(function () { return dispose }) } catch {}
  } else if (ctx && typeof ctx.on === 'function') {
    try { ctx.on('dispose', dispose) } catch {}
  }
  return instance
}

export async function main(argv) {
  const args = argv || process.argv.slice(2)
  const has = function (name) { return args.indexOf(name) !== -1 }
  if (has('--supervise')) return supervise()
  const instance = createAccessConsole({})
  if (has('--status')) {
    await instance.gateway.refreshTarget().catch(function () {})
    process.stdout.write(JSON.stringify(instance.status(), null, 2) + '\n')
    return instance
  }
  if (has('--print-watchdog') || has('--install-watchdog')) {
    const result = await installWatchdog(instance.config, { apply: has('--install-watchdog') })
    process.stdout.write(JSON.stringify({
      kind: result.descriptor.kind,
      description: result.descriptor.description,
      commandLine: result.descriptor.commandLine,
      file: result.file,
      install: result.descriptor.install,
      applied: result.applied,
    }, null, 2) + '\n')
    return instance
  }
  await instance.start()
  const shutdown = function () {
    instance.stop().then(function () { process.exit(0) }).catch(function () { process.exit(1) })
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
  return instance
}

const invokedDirectly = (function () {
  if (!process.argv[1]) return false
  try { return pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url } catch { return false }
})()

if (invokedDirectly) {
  main().catch(function (error) {
    process.stderr.write('dsh-web-remote: ' + error.message + '\n')
    process.exit(1)
  })
}

// 面板与自测直接用得到的门面（授权编排）
export { AUTH_DEFAULTS, AUTH_STATES, createAuthManager, detectBinary, sanitize as sanitizeAuthOutput } from './auth.js'
export { FAIL_THRESHOLD as ENTRY_FAIL_THRESHOLD, REASON as ENTRY_REASONS, createEntryService, reasonText as entryReasonText } from './entries.js'
export { qrAscii, qrMatrix, qrPng, qrPngDataUrl, qrSvg } from './qr.js'
export { LOGS_DEFAULTS, createLogService, redactLine as redactLogLine } from './logs.js'
export { LAN_ENV, collectCandidates, firstLanIPv4, isCgnat, isRfc1918, isVirtualIface, parseDefaultRoute, selectLanAddress, selectLanAddressLive } from './lan-ip.js'
export { DEPLOY_STAGES, FAILURE_CODES, STATUS_STAGES, createDeployService, failureCodeOf, failureOf } from './deploy.js'

export default {
  name: PLUGIN_ID,
  version: PLUGIN_VERSION,
  apply: apply,
  createAccessConsole: createAccessConsole,
  describeWatchdog: describeWatchdog,
  installWatchdog: installWatchdog,
}

