// dsh-web-remote / lib/routes/lan.js
// 局域网直连：插件自己在本机私网网卡上再开一个入口，裸 TCP 转发到网关。
// 不做任何协议处理，所以 HTTP / WebSocket 都原样通过。

import net from 'node:net'
// 选地址的规则集中在 lib/lan-ip.js（RFC1918 + 排除 CGNAT/虚拟网卡 + 默认路由优先 + env 覆盖）。
// 这里保留同名导出，老调用点（entries / gateway）不用改。
import { firstLanIPv4, selectLanAddress } from '../lan-ip.js'

export { firstLanIPv4, selectLanAddress }

export function createLanRoute(options) {
  const cfg = options.config.routes.lan
  const gateway = options.gateway
  const handoff = options.handoff
  const log = options.logger
  let server = null
  let starting = null
  let listening = false
  let lastError = ''

  function relay(socket) {
    const upstream = net.connect({ host: gateway.host, port: gateway.port }, function () {
      socket.setNoDelay(true)
      upstream.setNoDelay(true)
      socket.pipe(upstream)
      upstream.pipe(socket)
    })
    upstream.on('error', function () { socket.destroy() })
    socket.on('error', function () { upstream.destroy() })
    socket.on('close', function () { upstream.destroy() })
  }

  const route = {
    id: 'lan',
    title: '局域网直连',
    kind: 'listen',
    public: false,
    addressDynamic: false,
    needsProxy: false,
    enabled: function () { return cfg.enabled === true },
    probeUrl: function () {
      const ip = firstLanIPv4()
      if (!ip || !route.enabled()) return null
      return 'http://' + ip + ':' + cfg.port + '/ping'
    },
    entryUrl: function () {
      const ip = firstLanIPv4()
      if (!ip || !route.enabled()) return null
      // 令牌每次现签：跨 origin 跳转靠它换 cookie，90 秒过期且一次性。
      return 'http://' + ip + ':' + cfg.port + '/?t=' + handoff.sign(route.id)
    },
    start: function () {
      if (listening) return Promise.resolve()
      if (starting) return starting
      starting = new Promise(function (resolve, reject) {
        const created = net.createServer(relay)
        created.once('error', function (error) {
          starting = null
          lastError = error.code === 'EADDRINUSE' ? '端口 ' + cfg.port + ' 已被占用' : error.message
          const failure = new Error(lastError)
          failure.code = error.code === 'EADDRINUSE' ? 'ROUTE_PORT_BUSY' : 'ROUTE_CHILD_EXIT'
          reject(failure)
        })
        created.listen(cfg.port, cfg.host, function () {
          server = created
          listening = true
          starting = null
          lastError = ''
          log.info('route:lan', 'listening on ' + cfg.host + ':' + cfg.port)
          resolve()
        })
      })
      return starting
    },
    stop: function () {
      if (!server) return Promise.resolve()
      const closing = server
      server = null
      listening = false
      return new Promise(function (resolve) {
        try { closing.close(function () { resolve() }) } catch { resolve() }
        setTimeout(resolve, 3000).unref()
      })
    },
    status: function () {
      return {
        up: listening,
        detail: listening ? cfg.host + ':' + cfg.port + ' 已监听' : (lastError || '未启动'),
        public: false,
      }
    },
  }
  return route
}

