// dsh-web-remote / lib/logs.js
// 日志尾巴服务（REQUIREMENTS / docs/panel.md §10.4）：
//   · 数据源只有两份：网关自己的 ring buffer（内存最近 N 行）＋ provider 子进程 stdout/stderr 的尾巴；
//   · 绝不读整份日志文件、不做全文检索（面板只是「看一眼最后几行」）；
//   · 出门前统一脱敏：授权 URL、k=/t=/token 查询参数、dsh-auth-*/dsh_access cookie、PEM、长 base64 串；
//   · 同一 IP 每分钟限次，避免面板抖动把接口打爆。

export const LOGS_DEFAULTS = {
  limit: 200,
  maxLimit: 1000,
  perMinute: 30,
  windowMs: 60000,
  tailBytes: 2000,
}

const PEM_BLOCK = /-----BEGIN[\s\S]*?-----END[^-]*-----/g
const QUERY_SECRET = /([?&](?:k|t|token|key|secret|auth|callback))=[^&\s"']+/gi
const AUTH_COOKIE = /dsh-auth-[A-Za-z0-9_-]+=[^;\s]+/g
const GW_COOKIE = /(dsh_access|dsh-gw|dsh-gw-target)=[^;\s]+/g
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/-]{8,}/gi
const LONG_SECRET = /[A-Za-z0-9_-]{40,}/g

/** 单行脱敏。顺序有讲究：先整段 PEM，再查询参数/ cookie，最后兜底长串。 */
export function redactLine(text) {
  return String(text == null ? '' : text)
    .replace(PEM_BLOCK, '[cert]')
    .replace(QUERY_SECRET, '$1=[redacted]')
    .replace(AUTH_COOKIE, 'dsh-auth-[redacted]')
    .replace(GW_COOKIE, '$1=[redacted]')
    .replace(BEARER, 'Bearer [redacted]')
    .replace(LONG_SECRET, '[redacted]')
}

export function redactBlock(text) {
  return String(text || '').split(/\r?\n/).map(redactLine).join('\n')
}

/**
 * options: { logger, routes(registry), auth(manager), limits? }
 * 返回 { tail(routeId, limit), allow(ip), routes(), stats() }
 */
export function createLogService(options) {
  const opts = options || {}
  const logger = opts.logger || null
  const routes = opts.routes || null
  const auth = opts.auth || null
  const limits = Object.assign({}, LOGS_DEFAULTS, opts.limits || {})
  const hits = new Map()

  function ring() {
    if (!logger || typeof logger.recent !== 'function') return []
    return logger.recent(limits.maxLimit)
  }

  function authTail(provider) {
    if (!auth || typeof auth.childTails !== 'function') return ''
    const tails = auth.childTails()
    return String((tails && tails[provider]) || '')
  }

  function routeOf(id) {
    if (!routes || typeof routes.get !== 'function') return null
    try { return routes.get(id) } catch { return null }
  }

  /** 某条线路的日志：网关 ring 之外，再拼上它自己的子进程尾巴。 */
  function collect(routeId) {
    const id = String(routeId || 'gateway')
    if (id === 'gateway') return { source: 'gateway-ring', text: ring().join('\n') }
    if (id === 'auth') {
      const text = [authTail('tailscale'), authTail('cloudflare')].filter(Boolean).join('\n')
      return { source: 'auth-children', text: text }
    }
    if (id === 'tailscale') return { source: 'auth-children', text: authTail('tailscale') }
    if (id === 'tailnet-direct' || id === 'tailnet-funnel') {
      return { source: 'auth-children', text: authTail('tailscale') }
    }
    if (id === 'cloudflare') {
      const route = routeOf('cloudflare')
      const routeTail = route && typeof route.tailText === 'function' ? String(route.tailText() || '') : ''
      return { source: 'child-stderr', text: [routeTail, authTail('cloudflare')].filter(Boolean).join('\n') }
    }
    const route = routeOf(id)
    if (route) {
      return {
        source: route.kind === 'child' ? 'child-stderr' : 'route-note',
        text: '（线路 ' + id + ' 没有常驻子进程输出；状态：' + String((route.status && route.status().detail) || 'n/a') + '）',
      }
    }
    return null
  }

  function knownIds() {
    const ids = ['gateway', 'auth', 'tailscale']
    if (routes && typeof routes.ids === 'function') {
      for (const id of routes.ids()) if (ids.indexOf(id) === -1) ids.push(id)
    }
    return ids
  }

  function clampLimit(value) {
    const number = Number(value)
    if (!Number.isFinite(number) || number <= 0) return limits.limit
    return Math.min(limits.maxLimit, Math.max(1, Math.floor(number)))
  }

  function tail(routeId, limitInput) {
    const found = collect(routeId)
    if (!found) return { ok: false, reason: 'unknown-route', known: knownIds() }
    const limit = clampLimit(limitInput)
    const text = redactBlock(found.text)
    const lines = text ? text.split('\n') : []
    const sliced = lines.slice(-limit)
    const header = [
      '# route=' + String(routeId || 'gateway') + ' source=' + found.source + ' limit=' + limit + ' lines=' + sliced.length,
      '# ' + new Date().toISOString() + ' 已脱敏：授权 URL / k= t= token 参数 / dsh-auth cookie / PEM / 长串一律打码',
    ].join('\n')
    const body = sliced.length ? sliced.join('\n') : '（最近没有输出）'
    return { ok: true, limit: limit, source: found.source, lines: sliced.length, text: header + '\n' + body + '\n' }
  }

  /** 每 IP 每窗口限次：返回 false 时附 retryAfter（秒）。 */
  function allow(ip) {
    const key = String(ip || 'unknown')
    const now = Date.now()
    let record = hits.get(key)
    if (!record || now - record.windowStart >= limits.windowMs) {
      record = { windowStart: now, count: 0 }
      hits.set(key, record)
    }
    record.count += 1
    if (hits.size > 500) {
      for (const [k, v] of hits) if (now - v.windowStart >= limits.windowMs) hits.delete(k)
    }
    if (record.count > limits.perMinute) {
      return { ok: false, retryAfter: Math.max(1, Math.ceil((record.windowStart + limits.windowMs - now) / 1000)) }
    }
    return { ok: true, remaining: limits.perMinute - record.count }
  }

  return {
    limits: limits,
    tail: tail,
    allow: allow,
    knownIds: knownIds,
    ringSize: function () { return ring().length },
    reset: function () { hits.clear() },
  }
}

