// dsh-web-remote / lib/entries.js
// 入口卡片与零依赖配对（REQUIREMENTS 第 11 节）：
//   · 把「enabled 的线路」变成面板能直接展示的卡片（地址 / 依赖 / 可达 / 延迟 / 地址是否会变）；
//   · 可达性探测带缓存（默认 30s），连续 3 次失败标灰并给原因码；
//   · localhost 入口永远可达，不依赖任何外部线路；
//   · 全部不可用时给「可执行的下一步」而不是错误码；
//   · 局域网配对：http://<LAN_IP>:<port>/?t=<一次性令牌> + 内联二维码（lib/qr.js，零依赖）。

import { selectLanAddress } from './lan-ip.js'
import { qrPngDataUrl, qrSvg } from './qr.js'

export const DEFAULT_REACHABILITY_MS = 30000
export const FAIL_THRESHOLD = 3

/** 原因码：面板按这个上色/给建议，文案由 reasonText() 给。 */
export const REASON = {
  OK: 'ok',
  NOT_INSTALLED: 'not-installed',
  NOT_LOGGED_IN: 'not-logged-in',
  PROCESS_EXITED: 'process-exited',
  ADDRESS_UNKNOWN: 'address-unknown',
  DNS_POLLUTION: 'dns-pollution',
  RATE_LIMITED: 'rate-limited',
  TIMEOUT: 'timeout',
  UNREACHABLE: 'unreachable',
  NOT_PROBED: 'not-probed',
}

const PROBE_TIMEOUTS = {
  lan: 800,
  'tailnet-direct': 1200,
  'tailnet-funnel': 2000,
  cloudflare: 2000,
  frp: 2000,
  custom: 2000,
}

function timeoutFor(id) {
  return PROBE_TIMEOUTS[id] || 2000
}

function reasonFromError(error) {
  const code = String((error && error.code) || '')
  const message = String((error && error.message) || '')
  if (code === 'PROBE_TIMEOUT') return REASON.TIMEOUT
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'PROBE_DNS') return REASON.DNS_POLLUTION
  if (code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return REASON.PROCESS_EXITED
  if (code === 'CERT_HAS_EXPIRED' || code === 'DEPTH_ZERO_SELF_SIGNED_CERT' || code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE') return REASON.NOT_LOGGED_IN
  if (/HTTP 429/.test(message)) return REASON.RATE_LIMITED
  if (/HTTP 401|HTTP 403/.test(message)) return REASON.NOT_LOGGED_IN
  if (/HTTP 5\d\d/.test(message)) return REASON.PROCESS_EXITED
  return REASON.UNREACHABLE
}

/** 原因码 → 可执行的一句话（11.3 要求「给原因」，12.2 要求「给下一步」）。 */
export function reasonText(reason, context) {
  const ctx = context || {}
  switch (reason) {
    case REASON.OK: return '可达'
    case REASON.NOT_INSTALLED: return '未安装依赖' + (ctx.bin ? '（' + ctx.bin + '）' : '') + '：先按面板给的官方链接安装'
    case REASON.NOT_LOGGED_IN: return '需要登录：点「一键连接」完成授权'
    case REASON.PROCESS_EXITED: return '线路进程已退出：看门狗会自动重启，或点「重新部署」'
    case REASON.ADDRESS_UNKNOWN: return '地址还没回填：quick tunnel 启动后由看门狗写入，稍等 5 秒刷新'
    case REASON.DNS_POLLUTION: return 'DNS 解析失败：*.trycloudflare.com / *.ts.net 可能被污染，挂上 Clash 或改用局域网入口'
    case REASON.RATE_LIMITED: return 'Cloudflare 限流（429）：等 1–2 分钟会自动重试'
    case REASON.TIMEOUT: return '探测超时：检查手机是否在同一网络、VPN 是否抢槽'
    case REASON.UNREACHABLE: return '连不上：确认对端没关机、防火墙没拦'
    case REASON.NOT_PROBED: return '尚未探测'
    default: return '状态未知'
  }
}

function safeCall(fn, fallback) {
  try { return fn() } catch { return fallback }
}

/**
 * 创建入口服务。options:
 *   config, logger, routes(registry), handoff, gateway{host,port}, auth?, probe?, reachabilityMs?
 */
export function createEntryService(options) {
  const opts = options || {}
  const config = opts.config || {}
  const logger = opts.logger || { info: function () {}, warn: function () {} }
  const routes = opts.routes
  const handoff = opts.handoff
  const gateway = opts.gateway || { host: '127.0.0.1', port: 0 }
  const auth = opts.auth || null
  const probe = opts.probe || null
  const reachabilityMs = Math.max(1000, Number(
    opts.reachabilityMs ||
    process.env.DSH_ACCESS_CONSOLE_REACHABILITY_MS ||
    DEFAULT_REACHABILITY_MS,
  ) || DEFAULT_REACHABILITY_MS)

  const state = new Map()
  let lastRun = 0
  let running = null
  let timer = null

  function record(id) {
    let entry = state.get(id)
    if (!entry) {
      entry = { id: id, ok: null, ms: null, at: 0, fails: 0, reason: REASON.NOT_PROBED, error: null, addressUnknown: false }
      state.set(id, entry)
    }
    return entry
  }

  function authFor(id) {
    if (!auth) return null
    const map = { 'tailnet-direct': 'tailscale', 'tailnet-funnel': 'tailscale', cloudflare: 'cloudflare' }
    const provider = map[id]
    if (!provider) return null
    return safeCall(function () { return auth.providerSnapshot(provider) }, null)
  }

  function dependencies(id) {
    const provider = (opts.providers || []).find(function (item) { return item.id === id })
    if (provider && Array.isArray(provider.requires)) return provider.requires.slice()
    if (id === 'lan') return []
    if (id.indexOf('tailnet') === 0) return ['tailscale']
    if (id === 'cloudflare') return ['cloudflared']
    if (id === 'frp') return ['frpc', 'server']
    return []
  }

  function classifyNoProbeUrl(id) {
    const deps = dependencies(id)
    const provider = authFor(id)
    if (provider && provider.state === 'not-installed') return { reason: REASON.NOT_INSTALLED, bin: deps[0] }
    if (provider && (provider.state === 'needs-login' || provider.state === 'authorizing')) return { reason: REASON.NOT_LOGGED_IN }
    if (id === 'cloudflare') {
      const route = safeCall(function () { return routes.get('cloudflare') }, null)
      const status = route ? safeCall(function () { return route.status() }, null) : null
      if (status && /未运行|exit /.test(String(status.detail))) return { reason: REASON.ADDRESS_UNKNOWN }
    }
    return { reason: REASON.ADDRESS_UNKNOWN }
  }

  async function probeOne(route) {
    const id = route.id
    const entry = record(id)
    const url = safeCall(function () { return route.probeUrl() }, null)
    if (!url) {
      const verdict = classifyNoProbeUrl(id)
      entry.ok = false
      entry.ms = null
      entry.at = Date.now()
      entry.reason = verdict.reason
      entry.error = { code: 'NO_PROBE_URL', message: reasonText(verdict.reason, verdict) }
      entry.fails += 1
      entry.addressUnknown = true
      return entry
    }
    const started = Date.now()
    try {
      const measured = await probe(url, timeoutFor(id))
      const ms = typeof measured === 'number' ? measured : Date.now() - started
      entry.ok = true
      entry.ms = ms
      entry.fails = 0
      entry.reason = REASON.OK
      entry.error = null
      entry.addressUnknown = false
    } catch (error) {
      entry.ok = false
      entry.ms = null
      entry.fails += 1
      entry.reason = reasonFromError(error)
      entry.error = { code: error.code || 'PROBE_FAIL', message: String(error.message || '').slice(0, 200) }
    }
    entry.at = Date.now()
    return entry
  }

  async function probeAll(force) {
    if (running && !force) return running
    running = (async function () {
      const list = routes.list().filter(function (route) {
        return safeCall(function () { return route.enabled() === true }, false)
      })
      await Promise.all(list.map(function (route) {
        return probeOne(route).catch(function (error) {
          logger.warn('entries', route.id + ' 探测异常：' + error.message)
        })
      }))
      lastRun = Date.now()
      return snapshot()
    })().finally(function () { running = null })
    return running
  }

  function card(route, includeQr) {
    const entry = record(route.id)
    const enabled = safeCall(function () { return route.enabled() === true }, false)
    const url = enabled ? safeCall(function () { return route.entryUrl() }, null) : null
    const status = safeCall(function () { return route.status() }, { up: false, detail: 'n/a' })
    const reachable = entry.ok === true && entry.fails < FAIL_THRESHOLD
    const reason = enabled ? (reachable ? REASON.OK : (entry.fails >= FAIL_THRESHOLD || entry.ok === false ? entry.reason : (entry.ok === null ? REASON.NOT_PROBED : entry.reason))) : REASON.NOT_INSTALLED
    const provider = authFor(route.id)
    const bin = provider && provider.binary && !provider.binary.found ? provider.binary.path : null
    const value = {
      id: route.id,
      title: route.title,
      url: url,
      enabled: enabled,
      reachable: reachable,
      latencyMs: entry.ms,
      lastProbeAt: entry.at || null,
      misses: entry.fails,
      reasonCode: reason,
      reasonText: reasonText(reason, { bin: bin }),
      depends: dependencies(route.id),
      addressDynamic: route.addressDynamic === true,
      public: route.public === true,
      needsProxy: route.needsProxy === true,
      probeUrl: enabled ? safeCall(function () { return route.probeUrl() }, null) : null,
      statusDetail: String(status && status.detail ? status.detail : ''),
    }
    if (includeQr && url) {
      value.qr = { svg: qrSvg(url, { scale: 4 }), pngDataUrl: qrPngDataUrl(url, { scale: 4 }) }
    }
    return value
  }

  function cards(includeQr) {
    return routes.list().map(function (route) { return card(route, includeQr) })
  }

  function localhostEntry() {
    const url = 'http://' + (gateway.host === '0.0.0.0' ? '127.0.0.1' : gateway.host) + ':' + gateway.port + '/'
    return {
      id: 'localhost',
      title: '本机控制台',
      url: url,
      enabled: true,
      reachable: true,
      latencyMs: 0,
      reasonCode: REASON.OK,
      reasonText: '本机永远可达，不依赖任何外部线路',
      depends: [],
      addressDynamic: false,
      public: false,
      needsProxy: false,
    }
  }

  /** 局域网配对卡：地址 + 一次性令牌 + 二维码（11.2 第 1、2 条）。 */
  function pairing() {
    const route = safeCall(function () { return routes.get('lan') }, null)
    const lanEnabled = route ? safeCall(function () { return route.enabled() === true }, false) : false
    const info = selectLanAddress()
    const ip = info.ip
    if (!ip) {
      // F4：只有 Tailscale（100.64/10）或全是虚拟网卡时，绝不假装可用 —— 手机扫了也打不开。
      return {
        available: false,
        ip: null,
        iface: info.iface || null,
        source: info.source || 'auto',
        reasonCode: info.onlyCgnat ? 'cgnat-only' : REASON.UNREACHABLE,
        reasonText: info.onlyCgnat
          ? '只找到 Tailscale 地址（100.64/10），手机在内网扫不到它'
          : '本机没有可用的内网 IPv4 地址（只接受 10/8、172.16/12、192.168/16）',
        hint: info.hint || '连上同一局域网后刷新',
        rejected: info.rejected || [],
      }
    }
    if (!route || !lanEnabled) {
      return {
        available: false,
        ip: ip,
        reasonCode: REASON.NOT_INSTALLED,
        reasonText: '局域网线路未启用',
        hint: '在配置里打开 routes.lan.enabled（端口默认 41791），或在面板点「启用局域网」',
        fallbackUrl: 'http://' + ip + ':' + gateway.port + '/',
      }
    }
    const port = safeCall(function () { return config.routes.lan.port }, 41791)
    const token = safeCall(function () { return handoff.sign('lan') }, null)
    const url = 'http://' + ip + ':' + port + '/?t=' + token
    return {
      available: true,
      ip: ip,
      iface: info.iface || null,
      source: info.source || 'auto',
      port: port,
      token: token,
      url: url,
      qr: { svg: qrSvg(url, { scale: 6 }), pngDataUrl: qrPngDataUrl(url, { scale: 6 }) },
      hint: '手机连同一个 Wi-Fi 后扫码，令牌 90 秒内一次性有效',
    }
  }

  function repairSuggestions(list) {
    if (!list.length) return []
    const out = []
    const seen = new Set()
    for (const item of list) {
      if (seen.has(item.reasonCode)) continue
      seen.add(item.reasonCode)
      out.push({ id: item.id, reasonCode: item.reasonCode, text: item.reasonText })
    }
    if (out.length === 0) return []
    return out
  }

  function snapshot() {
    const list = cards(false)
    const entries = list.filter(function (item) { return item.enabled })
    const reachable = entries.filter(function (item) { return item.reachable })
    const down = entries.filter(function (item) { return !item.reachable && item.misses >= FAIL_THRESHOLD })
    const allDown = entries.length > 0 && reachable.length === 0
    return {
      generatedAt: Date.now(),
      cacheMs: reachabilityMs,
      failThreshold: FAIL_THRESHOLD,
      localhost: localhostEntry(),
      pairing: pairing(),
      entries: list,
      counts: { enabled: entries.length, reachable: reachable.length, down: down.length },
      allDown: allDown,
      repair: allDown || reachable.length === 0
        ? repairSuggestions(entries)
        : [],
      note: allDown
        ? '所有外部线路都不可达，但本机控制台（localhost）依然可用；按 repair 里的建议逐条修'
        : '',
    }
  }

  function tick() {
    probeAll(false).catch(function (error) { logger.warn('entries', '定时探测失败：' + error.message) })
  }

  return {
    reachabilityMs: reachabilityMs,
    failThreshold: FAIL_THRESHOLD,
    snapshot: snapshot,
    cards: cards,
    pairing: pairing,
    async refresh() { return probeAll(true) },
    /** 已经被 snapshot() 调过就不用再等：面板拿到的永远是缓存 + 后台刷新。 */
    async ensure(force) {
      if (force) return probeAll(true)
      if (Date.now() - lastRun < reachabilityMs) return snapshot()
      return probeAll(false)
    },
    start() {
      if (timer) return
      tick()
      timer = setInterval(tick, reachabilityMs)
      if (timer.unref) timer.unref()
    },
    stop() {
      if (timer) clearInterval(timer)
      timer = null
    },
  }
}

