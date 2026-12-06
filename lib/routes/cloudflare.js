// dsh-web-remote / lib/routes/cloudflare.js
// Cloudflare Quick Tunnel：spawn cloudflared，从 stderr 抓 https://<random>.trycloudflare.com。
// 地址会变 → addressDynamic；子进程退出后由 index.js 的看门狗按退避重启。

import { forgetOwnedChild, recordOwnedChild, resolveBinary, spawnCommand, stateDirOf } from '../support.js'
import { cloudflareState } from '../bootstrap.js'

const URL_PATTERN = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/

export function createCloudflareRoute(options) {
  const cfg = options.config.routes.cloudflare
  const gateway = options.gateway
  const handoff = options.handoff
  const log = options.logger
  const state = { child: null, binary: null, url: null, lastExit: '', starting: null }

  function base() {
    return state.url ? state.url.replace(/\/$/, '') : null
  }

  function spawnTunnel() {
    return new Promise(function (resolve, reject) {
      const child = spawnCommand(state.binary || cfg.bin, ['tunnel', '--no-autoupdate', '--protocol', cfg.protocol || 'quic', '--url', 'http://' + gateway.host + ':' + gateway.port], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })
      state.child = child
      // 记下「这个 cloudflared 是本插件起的」：cf-stop 只按这份名单停进程（P3，不广域 kill）
      recordOwnedChild(stateDirOf(options), 'cloudflared', child.pid)
      let settled = false
      state.tail = ''
      const readTail = function () { return state.tail }
      const timer = setTimeout(function () {
        if (settled) return
        settled = true
        const error = new Error('cloudflared 启动超时（30s 内没给出域名）: ' + readTail().slice(-200))
        error.code = 'ROUTE_TIMEOUT'
        try { child.kill() } catch {}
        reject(error)
      }, 30000)
      if (timer.unref) timer.unref()

      const onChunk = function (chunk) {
        const text = chunk.toString('utf8')
        state.tail = (readTail() + text).slice(-2000)
        const match = URL_PATTERN.exec(text)
        if (match && !state.url) {
          state.url = match[0]
          log.info('route:cloudflare', 'tunnel url ' + state.url)
          if (!settled) { settled = true; clearTimeout(timer); resolve() }
        }
      }
      child.stderr.on('data', onChunk)
      child.stdout.on('data', onChunk)

      child.on('error', function (error) {
        state.lastExit = error.code || error.message
        if (!settled) {
          settled = true
          clearTimeout(timer)
          const failure = new Error('cloudflared 启动失败：' + state.lastExit)
          failure.code = error.code === 'ENOENT' ? 'ROUTE_DEP_MISSING' : 'ROUTE_CHILD_EXIT'
          reject(failure)
        }
      })

      child.on('exit', function (code, signal) {
        state.lastExit = 'exit ' + (code === null ? signal : code)
        state.child = null
        if (child.pid) forgetOwnedChild(stateDirOf(options), child.pid)
        state.url = null
        clearTimeout(timer)
        log.warn('route:cloudflare', 'cloudflared ' + state.lastExit)
        if (!settled) {
          settled = true
          const failure = new Error('cloudflared 提前退出：' + state.lastExit + ' ' + readTail().slice(-200))
          failure.code = 'ROUTE_CHILD_EXIT'
          reject(failure)
        }
      })
    })
  }

  const route = {
    id: 'cloudflare',
    title: 'Cloudflare Quick Tunnel',
    kind: 'child',
    public: true,
    addressDynamic: true,
    needsProxy: false,
    enabled: function () {
      return cfg.enabled === true && (state.binary !== null || Boolean(state.url))
    },
    probeUrl: function () {
      const url = base()
      return url && route.enabled() ? url + '/ping' : null
    },
    entryUrl: function () {
      const url = base()
      return url && route.enabled() ? url + '/?t=' + handoff.sign(route.id) : null
    },
    // 面板/部署管线要拿「裸隧道地址」：entryUrl 带一次性 handoff，probeUrl 带 /ping。
    // enabled() 取决于 cfg.routes.cloudflare.enabled；手动从面板启动时这个开关可能还是 false，
    // 所以这里不能复用 enabled() 判断，否则刚启动的隧道拿不到地址。
    url: function () { return base() },
    start: function () {
      if (state.starting) return state.starting
      state.starting = (async function () {
        if (!state.binary) {
          // 先看插件的 vendor / $DSH_HOME/bin（cloudflareState 的探测顺序），再退回 PATH。
          // 只查 PATH 会漏掉面板自己下载到状态目录的 cloudflared。
          const detected = cloudflareState(stateDirOf(options))
          state.binary = (detected && detected.bin) || await resolveBinary(cfg.bin)
        }
        if (!state.binary) {
          const error = new Error(cfg.bin + ' 不在 PATH / vendor / $DSH_HOME/bin 里（未安装 cloudflared）')
          error.code = 'ROUTE_DEP_MISSING'
          throw error
        }
        if (state.child) return
        await spawnTunnel()
      })().finally(function () { state.starting = null })
      return state.starting
    },
    stop: function () {
      const child = state.child
      if (!child) return Promise.resolve()
      return new Promise(function (resolve) {
        let done = false
        const finish = function () { if (done) return; done = true; resolve() }
        child.once('exit', finish)
        try { child.kill('SIGTERM') } catch { return finish() }
        setTimeout(function () {
          try { child.kill('SIGKILL') } catch {}
          finish()
        }, 3000).unref()
        state.child = null
        state.url = null
      })
    },
    /** quick tunnel 子进程的 stderr 尾巴（/api/access/logs 用）。 */
    tailText: function () { return String(state.tail || '') },
    status: function () {
      const alive = Boolean(state.child)
      const parts = []
      parts.push(alive ? 'child pid ' + (state.child && state.child.pid ? state.child.pid : '?') : '未运行')
      if (state.url) parts.push(state.url)
      if (state.lastExit) parts.push(state.lastExit)
      parts.push('重启后链接会变，需重新扫码；*.trycloudflare.com 在部分地区 DNS 污染且 quick tunnel 会 429')
      return { up: alive && Boolean(state.url), detail: parts.join(' · '), public: true }
    },
  }
  return route
}

