// dsh-web-remote / lib/routes/tailnet.js
// Tailnet 的两种暴露方式共用同一份实现：
//   serve   → tailscale serve  --bg --https=<port> http://127.0.0.1:<gw>
//   funnel  → tailscale funnel --bg --https=<port> http://127.0.0.1:<gw>
// MagicDNS 名从 tailscale status --json 取，缓存 60 秒，status() 只用缓存不发起 IO。

import { execCommand, resolveBinary, runCommand } from '../support.js'

function stripDot(name) {
  return String(name || '').replace(/\.$/, '')
}

export function createTailnetRoute(options, variant) {
  const isFunnel = variant === 'tailnet-funnel'
  const id = variant
  const cfg = options.config.routes[id]
  const gateway = options.gateway
  const handoff = options.handoff
  const log = options.logger
  const servePort = isFunnel ? cfg.funnelPort : cfg.servePort

  const cache = { nodeName: null, backendState: 'unknown', binary: null, lastServeOk: false, checkedAt: 0, warming: null }

  async function warm() {
    if (cache.warming) return cache.warming
    cache.warming = (async function () {
      cache.binary = await resolveBinary(cfg.bin)
      if (!cache.binary) {
        cache.backendState = 'missing-binary'
        cache.checkedAt = Date.now()
        return
      }
      const status = await execCommand(cache.binary, ['status', '--json'])
      if (status.ok) {
        try {
          const parsed = JSON.parse(status.stdout)
          cache.backendState = parsed.BackendState || 'unknown'
          const self = parsed.Self || {}
          cache.nodeName = stripDot(self.DNSName || '') || (self.HostName ? stripDot(self.HostName) : null)
        } catch {
          cache.backendState = 'unparsable'
        }
      } else {
        cache.backendState = 'down'
      }
      cache.checkedAt = Date.now()
    })().catch(function (error) {
      cache.backendState = 'error:' + error.message
    })
    try { return await cache.warming } finally { cache.warming = null }
  }

  function httpBase() {
    if (!cache.nodeName) return null
    return 'https://' + cache.nodeName + (isFunnel ? '' : ':' + servePort)
  }

  const route = {
    id: id,
    title: isFunnel ? 'Tailscale Funnel（跨境兜底）' : 'Tailnet 直连（P2P 打洞）',
    kind: 'serve',
    public: isFunnel,
    addressDynamic: false,
    needsProxy: false,
    enabled: function () {
      return cfg.enabled === true && cache.backendState === 'Running' && Boolean(cache.nodeName)
    },
    probeUrl: function () {
      const base = httpBase()
      if (!base || !route.enabled()) return null
      return base + '/ping'
    },
    entryUrl: function () {
      const base = httpBase()
      if (!base || !route.enabled()) return null
      return base + '/?t=' + handoff.sign(route.id)
    },
    start: async function () {
      await warm()
      if (!cache.binary) {
        const error = new Error(cfg.bin + ' 不在 PATH 里')
        error.code = 'ROUTE_DEP_MISSING'
        throw error
      }
      const verb = isFunnel ? 'funnel' : 'serve'
      const args = [verb, '--bg', '--https=' + servePort, 'http://' + gateway.host + ':' + gateway.port]
      const result = await execCommand(cache.binary, args, { timeoutMs: 15000 })
      if (!result.ok) {
        cache.lastServeOk = false
        const error = new Error(cfg.bin + ' ' + verb + ' 失败：' + (result.stderr || result.stdout || String(result.code))
          .trim().split(/\r?\n/).slice(-2).join(' '))
        error.code = 'ROUTE_CHILD_EXIT'
        error.cause = result
        throw error
      }
      cache.lastServeOk = true
      log.info('route:' + id, cfg.bin + ' ' + verb + ' --https=' + servePort + ' -> ' + gateway.port)
    },
    stop: async function () {
      if (!cache.binary) return
      const verb = isFunnel ? 'funnel' : 'serve'
      const result = await execCommand(cache.binary, [verb, '--https=' + servePort, 'off'], { timeoutMs: 10000 })
      if (result.ok) cache.lastServeOk = false
    },
    status: function () {
      const parts = []
      if (!cache.binary) parts.push(cfg.bin + ' 未安装')
      else parts.push('backend=' + cache.backendState)
      if (cache.nodeName) parts.push('node=' + cache.nodeName)
      if (cache.lastServeOk) parts.push((isFunnel ? 'funnel' : 'serve') + ' 已托管 :' + servePort)
      return {
        up: route.enabled() && cache.lastServeOk,
        detail: parts.join(' · '),
        public: isFunnel,
        lastProbeAt: cache.checkedAt || undefined,
      }
    },
    warm: warm,
  }
  return route
}

