// dsh-web-remote / lib/routes/cloudflare.js
// Cloudflare Quick Tunnel：spawn cloudflared，从 stderr 抓 https://<random>.trycloudflare.com。
// 地址会变 → addressDynamic；子进程退出后由 index.js 的看门狗按退避重启。
import fs from 'node:fs'
import path from 'node:path'

import { forgetOwnedChild, readOwnedChildren, recordOwnedChild, resolveBinary, spawnCommand, stateDirOf } from '../support.js'
import { resolvePrimary } from '../tunnel-sync.js'
import { cloudflareState } from '../bootstrap.js'

const URL_PATTERN = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/
export const CF_QUICK_MARKER = 'cf-quick.json'

function isQuickTunnel(value) {
  try {
    const host = new URL(String(value || '')).hostname
    return /(^|\.)trycloudflare\.com$/i.test(host)
  } catch (e) { return false }
}

/** 这个状态目录里的 quick tunnel 是否由本插件托管过：标记文件，或 24h 内登记过的 cloudflared 子进程。 */
export function quickTunnelManaged(stateDir) {
  if (!stateDir) return false
  try {
    if (fs.existsSync(path.join(stateDir, CF_QUICK_MARKER))) return true
  } catch (e) {}
  return readOwnedChildren(stateDir, 'cloudflared').length > 0
}

export function writeQuickMarker(stateDir, url) {
  if (!stateDir) return false
  try {
    fs.mkdirSync(stateDir, { recursive: true })
    fs.writeFileSync(path.join(stateDir, CF_QUICK_MARKER), JSON.stringify({ wanted: true, at: Date.now(), url: String(url || '') }) + '\n')
    return true
  } catch (e) { return false }
}

// 子进程「真的还活着」：exitCode/signalCode 已落定或 PID 不存在都算死。
// 只看 state.child 非空会在外部 taskkill 后把僵尸当在线，看门狗永远不拉起。
function childAlive(child) {
  if (!child || !child.pid) return false
  if (child.exitCode !== null || child.signalCode !== null) return false
  try { process.kill(child.pid, 0); return true } catch (e) { return e && e.code === 'EPERM' }
}

export function createCloudflareRoute(options) {
  const cfg = options.config.routes.cloudflare
  const gateway = options.gateway
  const handoff = options.handoff
  const log = options.logger
  const state = { child: null, binary: null, url: null, lastExit: '', starting: null }

  // 「固定域名 + quick tunnel」是一个需要持续在线的组合：Worker 的 KV 指向
  // *.trycloudflare.com，cloudflared 一退出，固定域名就 502。以前只有面板本次进程里
  // 手动启动的隧道会被看门狗托管；DSH 重启后 cfg.routes.cloudflare.enabled 仍是 false，
  // 看门狗不管，卡片却仍显示「可用」——用户只能看到一个永远 502 的域名。
  // 这里把「已部署 Worker 且 primary 是 quick tunnel」视为想要隧道在跑。
  function quickWanted() {
    const dir = stateDirOf(options)
    return isQuickTunnel(resolvePrimary(dir)) && quickTunnelManaged(dir)
  }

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
        if (match && !state.url && state.child === child) {
          state.url = match[0]
          log.info('route:cloudflare', 'tunnel url ' + state.url)
          // 路由自己落盘：以前只有面板动作会写 primary.txt，DSH 重启后由看门狗拉起的新隧道
          // 地址留在内存里，Worker 的 KV 继续指向旧地址 → 固定域名 502。
          // 写盘后 tunnel-sync 会在下个周期把新地址同步进 KV。
          try {
            const dir = stateDirOf(options)
            fs.mkdirSync(dir, { recursive: true })
            fs.writeFileSync(path.join(dir, 'primary.txt'), state.url + '\n')
            fs.rmSync(path.join(dir, 'cf-tunnel-error.json'), { force: true })
            // 持久化「这条 quick tunnel 是本插件在托管」：DSH 重启后靠它决定是否自动拉起。
            writeQuickMarker(dir, state.url)
          } catch (error) {
            log.warn('route:cloudflare', '写 primary.txt 失败 ' + String((error && error.message) || error))
          }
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
        // 旧子进程的迟到 exit 不能把新子进程的 state 清掉：否则看门狗会误判掉线并再起一个，
        // 旧进程变成孤儿，日志里会看到「两个 cloudflared 抢一条 primary」。
        const current = state.child === child
        if (current) {
          state.child = null
          state.url = null
        }
        if (child.pid) forgetOwnedChild(stateDirOf(options), child.pid)
        clearTimeout(timer)
        log.warn('route:cloudflare', 'cloudflared ' + state.lastExit + (current ? '' : '（旧进程）'))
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
      // 手动启动的隧道（配置 enabled=false）也必须在「插件托管过 quick tunnel」时被托管：
      // 否则子进程一退出就没人拉起。外部自行启动的 cloudflared 没有标记，不在此列。
      return cfg.enabled === true || quickWanted()
    },
    // 面板据此区分「本插件托管的 quick tunnel 掉线」与「用户自己写进来的外部隧道」。
    wanted: quickWanted,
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
        if (state.child) {
          if (childAlive(state.child)) return
          // 外部 taskkill / 漏掉的 exit 事件：留下的是僵尸引用，先清掉再重起。
          state.child = null
          state.url = null
        }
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
      const alive = childAlive(state.child)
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

