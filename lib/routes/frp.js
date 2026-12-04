// dsh-web-remote / lib/routes/frp.js
// FRP / 自建反代：插件只登记与探测，不碰用户的 VPS 配置。
// start() 做一次 TCP 预检；stop() 只清本地状态。

import net from 'node:net'
import { resolveBinary } from '../support.js'

function parseServer(server) {
  const text = String(server || '').trim()
  if (!text) return null
  const withPort = /^(.+):(\d+)$/.exec(text)
  if (withPort) return { host: withPort[1], port: Number(withPort[2]) }
  return { host: text, port: 7000 }
}

export function createFrpRoute(options) {
  const cfg = options.config.routes.frp
  const handoff = options.handoff
  const log = options.logger
  const state = { binary: null, lastError: '', probing: null, reachable: false }

  function remote() {
    const server = parseServer(cfg.server)
    if (!server) return null
    if (!Number.isFinite(Number(cfg.remotePort)) || Number(cfg.remotePort) === 0) return null
    return { host: server.host, port: Number(cfg.remotePort) }
  }

  function probeTcp(target, timeoutMs) {
    return new Promise(function (resolve, reject) {
      const socket = net.connect(target.port, target.host)
      const timer = setTimeout(function () {
        socket.destroy()
        const error = new Error('连接 ' + target.host + ':' + target.port + ' 超时')
        error.code = 'ROUTE_TIMEOUT'
        reject(error)
      }, timeoutMs)
      if (timer.unref) timer.unref()
      socket.once('connect', function () { clearTimeout(timer); socket.destroy(); resolve() })
      socket.once('error', function (error) {
        clearTimeout(timer)
        const failure = new Error('连接 ' + target.host + ':' + target.port + ' 失败：' + (error.code || error.message))
        failure.code = 'ROUTE_CHILD_EXIT'
        reject(failure)
      })
    })
  }

  const route = {
    id: 'frp',
    title: 'FRP / 自建反代',
    kind: 'static',
    public: true,
    addressDynamic: false,
    needsProxy: false,
    enabled: function () {
      return cfg.enabled === true && Boolean(remote()) && state.binary !== null
    },
    probeUrl: function () {
      const target = remote()
      return target && route.enabled() ? 'http://' + target.host + ':' + target.port + '/ping' : null
    },
    entryUrl: function () {
      const target = remote()
      return target && route.enabled() ? 'http://' + target.host + ':' + target.port + '/?t=' + handoff.sign(route.id) : null
    },
    start: async function () {
      const target = remote()
      if (!target) {
        const error = new Error('routes.frp.server / remotePort 未配置完整')
        error.code = 'ROUTE_UNSUPPORTED'
        throw error
      }
      if (!state.binary) state.binary = await resolveBinary(cfg.bin)
      if (!state.binary) {
        const error = new Error(cfg.bin + ' 不在 PATH 里')
        error.code = 'ROUTE_DEP_MISSING'
        throw error
      }
      if (state.probing) return state.probing
      state.probing = probeTcp(target, 5000).then(function () {
        state.reachable = true
        state.lastError = ''
        log.info('route:frp', 'remote ' + target.host + ':' + target.port + ' 可达')
      }).catch(function (error) {
        state.reachable = false
        state.lastError = error.code + ' ' + error.message
        throw error
      }).finally(function () { state.probing = null })
      return state.probing
    },
    stop: async function () {
      state.reachable = false
    },
    status: function () {
      const target = remote()
      const detail = target
        ? (state.reachable ? target.host + ':' + target.port + ' 可达' : (state.lastError || '未预检'))
        : 'server / remotePort 未配置'
      if (!state.binary) return { up: false, detail: detail + ' · ' + cfg.bin + ' 未安装', public: true }
      return { up: state.reachable, detail: detail, public: true }
    },
  }
  return route
}

