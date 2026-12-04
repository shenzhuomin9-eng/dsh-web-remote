import { listJobs } from './jobs.js'
import { bootstrapAction, bootstrapState, pickFastest, selectRootRoute, tailscaleState, vendorDirOf } from './bootstrap.js'
import fs from 'node:fs'

// /assets 静态资源内存缓存（进程内，键为路径）
import { injectHtml, lanBase } from './inject.js'
import { buildCards, downloadPayload } from './cards.js'
import { deployWorker, enableSubdomain, putKv, workerSource, listAccounts, verifyToken, ensureKv } from './worker-deploy.js'
import { execFileSync } from 'node:child_process'

function runCardOp(id, fields, ctx) {
  const stateDir = ctx.stateDir
  const cfg = ctx.cfg || {}
  const gwPort = Number(ctx.gatewayPort) || 41790
  const write = function (name, text) {
    try { fs.mkdirSync(stateDir, { recursive: true }); fs.writeFileSync(path.join(stateDir, name), text) } catch (e) {}
  }
  const read = function (name) {
    try { return String(fs.readFileSync(path.join(stateDir, name), 'utf8')).trim() } catch (e) { return '' }
  }
  const read2 = function (dir, name) {
    try { return String(fs.readFileSync(path.join(dir, name), 'utf8')).trim() } catch (e) { return '' }
  }
  const tail = function (args) {
    try { return String(execFileSync('tailscale', args, { timeout: 20000, encoding: 'utf8' })).trim() } catch (e) { return '' }
  }

  if (id === 'lan') {
    if (!(cfg.routes && cfg.routes.lan && cfg.routes.lan.enabled)) {
      return { ok: false, code: 'NEED_RESTART', message: '局域网路由已在配置里开启，但需要重启一次 DSH 才会绑定 ' + ((cfg.routes && cfg.routes.lan && cfg.routes.lan.port) || 41794) }
    }
    return { ok: true, message: '局域网已在监听' }
  }

  if (id === 'tailscale') {
    const st = tailscaleState()
    if (!st.loggedIn) {
      const up = tail(['up', '--timeout=5s'])
      const m = /(https:\/\/login\.tailscale\.com\/[^\s]+)/.exec(up || '')
      return { ok: false, code: 'NEED_LOGIN', message: '需要登录 Tailscale', loginUrl: m ? m[1] : 'https://login.tailscale.com/start' }
    }
    tail(['funnel', '--bg', String(gwPort)])
    return { ok: true, message: 'Tailscale 已就绪：https://' + st.hostname + '/（手机也装 Tailscale 走 P2P 最快）' }
  }

  if (id === 'tailnet-direct') {
    const st = tailscaleState()
    if (!st.loggedIn) {
      const url = tail(['status', '--json']) ? '' : ''
      const up = tail(['up', '--timeout=5s'])
      const m = /(https:\/\/login\.tailscale\.com\/[^\s]+)/.exec(up || '')
      return { ok: false, code: 'NEED_LOGIN', message: '需要登录 Tailscale', loginUrl: m ? m[1] : 'https://login.tailscale.com/start' }
    }
    // 只做连通性检查：tailscaled 的 tailnet 直连走 443，8443 是否监听取决于版本，不再强依赖
    const host = String((st && st.hostname) || '')
    if (!host) return { ok: false, code: 'NO_HOST', message: '还没拿到 Tailscale 主机名' }
    return { ok: true, message: 'tailnet 直连地址：https://' + host + '/（手机开着 Tailscale 时会走 P2P，不走中继）' }
  }

  if (id === 'tailnet-funnel') {
    tail(['funnel', '--bg', String(gwPort)])
    return { ok: true, message: '已开启 funnel 443' }
  }

  if (id === 'relay') {
    const rc = (cfg.routes && cfg.routes.relay) || {}
    const port = Number(rc.port) || 41901
    try {
      if (typeof ctx.startRelay === 'function') ctx.startRelay()
      return { ok: true, message: '中转端口已在监听 127.0.0.1:' + port }
    } catch (e) {
      return { ok: false, code: 'RELAY_FAILED', message: '端口 ' + port + ' 启动失败：' + String((e && e.message) || e) }
    }
  }

  if (id === 'frp') {
    const cur = {}
    try { Object.assign(cur, JSON.parse(read('frp.json') || '{}')) } catch (e) {}
    const next = {
      server: String(fields.server || cur.server || ''),
      remotePort: Number(fields.remotePort || cur.remotePort || 0),
      token: String(fields.token || cur.token || ''),
      localPort: Number(fields.localPort || cur.localPort || gwPort),
    }
    if (!next.server || !next.remotePort) return { ok: false, code: 'NEED_CONFIG', message: '先填 server 和远端端口' }
    write('frp.json', JSON.stringify(next, null, 2))
    return { ok: true, message: '配置已保存，点「下载 frpc.toml」拿到文件', field: next }
  }

  if (id === 'cf-fixed') {
    // 凭据来源优先级：卡片里粘贴 > 本地已保存 > 环境变量 > wrangler login 留下的 OAuth 令牌
    const wranglerToken = (function () {
      const bases = [
        process.env.APPDATA && path.join(process.env.APPDATA, '.wrangler', 'config', 'default.toml'),
        path.join(os.homedir(), '.wrangler', 'config', 'default.toml'),
      ].filter(Boolean)
      for (const f of bases) {
        const raw = read2(path.dirname(f), path.basename(f))
        const m = /oauth_token\s*=\s*"([^"]+)"/.exec(raw || '')
        if (m) return m[1]
      }
      return ''
    })()
    const token = String(fields.token || read('cf-token.txt') || process.env.CLOUDFLARE_API_TOKEN || wranglerToken || '')
    if (!token) {
      return {
        ok: false, code: 'NEED_LOGIN',
        message: '需要 Cloudflare 凭据：① 已经 wrangler login 过的机器会直接复用；② 否则点下面链接创建 Token（权限已预选：Workers Scripts:Edit、Workers KV Storage:Edit、Account Settings:Read）→ 创建 → 复制粘贴回来',
        loginUrl: 'https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=%5B%7B%22key%22%3A%22workers_scripts%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22workers_kv_storage%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22account_settings%22%2C%22type%22%3A%22read%22%7D%5D&accountId=*&zoneId=all&name=dsh-web-remote',
      }
    }
    const typedAccount = String(fields.accountId || '')
    const tunnel = (function () {
      const dirs = [stateDir, 'D:/dsh-home/dsh-web-remote', 'D:/dsh-home/cf-relay']
      for (let i = 0; i < dirs.length; i++) {
        const v = read2(dirs[i], 'primary.txt')
        if (/^https?:/.test(v)) return v
      }
      return ''
    })()
    return verifyToken(token)
      .catch(function () {
        // Token 无效/过期：清掉本地缓存，避免下次继续拿坏 token 撞 403
        try { fs.rmSync(path.join(stateDir, 'cf-token.txt'), { force: true }) } catch (e) {}
        const err = new Error('Token 无效或权限不足（需要 Workers Scripts:Edit 与 Workers KV Storage:Edit）')
        err.code = 'NEED_LOGIN'
        throw err
      })
      .then(function () { write('cf-token.txt', token); return listAccounts(token).catch(function () { return [] }) })
      .then(function (accounts) {
        const accountId = typedAccount || (cfg.routes && cfg.routes.worker && cfg.routes.worker.accountId) || (accounts[0] && accounts[0].id) || ''
        if (!accountId) {
          return { ok: false, code: 'NEED_ACCOUNT', message: 'Token 有效，但读不到账号列表：请在卡片的 Account ID 里填 Dashboard 首页右侧那串 32 位 ID' }
        }
        const scriptName = (cfg.routes && cfg.routes.worker && cfg.routes.worker.scriptName) || 'dsh-relay'
        return ensureKv(token, accountId, 'dsh-relay-upstream').then(function (kv) {
          return deployWorker({ token: token, accountId: accountId, scriptName: scriptName, workerSource: workerSource('D:/dsh-home/cf-relay'), kvNamespaceId: kv.id })
            .then(function () { return enableSubdomain({ token: token, accountId: accountId, scriptName: scriptName }) })
            .then(function (r) {
              const host = String((tailscaleState() || {}).hostname || '')
              const jobs = []
              if (tunnel) jobs.push(putKv({ token: token, accountId: accountId, namespaceId: kv.id, key: 'primary', value: tunnel }))
              if (host) jobs.push(putKv({ token: token, accountId: accountId, namespaceId: kv.id, key: 'fallback', value: 'https://' + host + '/' }))
              return Promise.all(jobs).then(function () {
                const domain = r.domain || (scriptName + '.workers.dev')
                write('worker-domain.txt', domain)
                return { ok: true, message: '已部署：https://' + domain + '（KV 已写入当前隧道' + (tunnel ? ' ' + tunnel : '') + '）', domain: domain }
              })
            })
        })
      })
      .catch(function (e) {
        const msg = String((e && e.message) || e)
        const code = (e && e.code && e.code !== 'CF_FAILED') ? e.code : (/401|403/.test(msg) ? 'CF_AUTH' : 'CF_FAILED')
        return { ok: false, code: code, message: msg }
      })
  }

  return { ok: false, code: 'UNKNOWN_CARD' }
}

const ASSET_CACHE = new Map()

import os from 'node:os'
import path from 'node:path'
const CONSOLE_HTML = `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>远程访问</title>
<style>body{margin:0;padding:16px;background:#151517;color:#e6e6e6;font:14px/1.6 system-ui,-apple-system}h3{margin:0 0 4px;font-size:15px}.sub{opacity:.6;font-size:12px;margin:0 0 14px}.card{background:#1c1c20;border:1px solid #2a2a30;border-radius:10px;padding:12px 14px;margin:0 0 10px}.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.badge{font-size:11px;padding:1px 7px;border-radius:99px;border:1px solid #3a3a42;opacity:.85}.ok{color:#4ade80;border-color:#26603a}.bad{color:#f87171;border-color:#6b2626}.url{font-family:ui-monospace,Consolas,monospace;font-size:12px;word-break:break-all;background:#101013;border:1px solid #2a2a30;border-radius:8px;padding:7px 9px;margin-top:8px}button{background:#3b82f6;color:#fff;border:0;border-radius:8px;padding:6px 11px;font:inherit;cursor:pointer}</style>
<h3>远程访问</h3><p class=sub>复制地址到手机浏览器打开即可，不需要二维码。</p><div id=app>加载中…</div>
<script>
function refresh(){fetch('/api/access/routes').then(function(r){return r.json()}).then(function(j){var rows=j.routes||[];var out=[];for(var i=0;i<rows.length;i++){var r=rows[i];out.push('<div class=card><div class=row><b>'+r.id+'</b><span class="badge '+(r.reachable?'ok':'bad')+'">'+(r.reachable?'可用':'不可用')+'</span></div>');if(r.url){out.push('<div class=url id="u'+i+'">'+r.url+'</div><div class=row style="margin-top:6px"><button onclick="navigator.clipboard.writeText(document.getElementById(\'u'+i+'\').textContent);this.textContent=\'已复制\';var b=this;setTimeout(function(){b.textContent=\'复制地址\'},900)">复制地址</button></div>')}else{out.push('<div class=sub>'+(r.statusDetail||r.reasonText||'未就绪')+'</div>')}out.push('</div>')}document.getElementById('app').innerHTML=out.join('')}).catch(function(e){document.getElementById('app').textContent='读取失败：'+e.message})}
refresh();setInterval(refresh,8000)
</script>`;
// dsh-web-remote / lib/gateway.js
// 网关本体：端口发现 + 凭证注入 + HTTP 分级缓存 + WebSocket 透传 + 钥匙门禁 + /go 选路页 + 面板 API。
// 只监听 gateway.host:gateway.port（默认 127.0.0.1），外部流量一律由 lib/routes/* 导进来。

import crypto from 'node:crypto'
import http from 'node:http'
import net from 'node:net'
import zlib from 'node:zlib'
import { selectLanAddress } from './lan-ip.js'
import { cookieOf, htmlEscape, probeHttp, safeEqual } from './support.js'

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const PUBLIC_PREFIXES = ['/assets/', '/plugins/', '/favicon', '/apple-touch-icon', '/manifest.webmanifest', '/ping', '/go']

// 只读 RPC：切会话时客户端会重复打这些接口，几秒复用能省掉大多数往返。
const READ_ONLY_RPC = /^\/api\/(session\/list|session\/modelCatalog|agentPresets\/list|commands\/list|web\/listProviders|messageFeedback\/list|account\/getProfile|account\/getBalance|credentials\/describe|schedule\/catalog|cotTranslation\/limits|dshMnemon\/read)$/
// 后台轮询：实测客户端约 1.1 s 一轮，3 s 窗口能吞掉一半。
const POLL_RPC = /^\/(dsh-purge\/rewind|dsh-market\/update-notifications|plugins\/(dsh-agent-teams\/state|agy-link\/status|agy-link\/orchestration|dsh-connect-workbuddy\/cli-live|dsh-connect-workbuddy\/state))/
const WRITE_INVALIDATES = [
  [/^\/api\/settings\/(?!describe$)/, 'settings'],
  [/^\/plugins\/dsh-agent-teams\/(?!state$)/, 'teams'],
]
const VOLATILE_QUERY = /^(_|_t|t|ts|now|rnd|cb|cache)$/i

function countDown(res) {
  const state = { out: 0 }
  const write = res.write
  const end = res.end
  const add = function (chunk, enc) {
    if (!chunk) return
    if (typeof chunk === 'string') state.out += Buffer.byteLength(chunk, typeof enc === 'string' ? enc : 'utf8')
    else if (typeof chunk.length === 'number') state.out += chunk.length
  }
  res.write = function (chunk, enc, cb) { add(chunk, enc); return write.call(this, chunk, enc, cb) }
  res.end = function (chunk, enc, cb) {
    if (typeof chunk !== 'function') add(chunk, enc)
    return end.call(this, chunk, enc, cb)
  }
  return state
}

function normalizeUrl(raw) {
  try {
    const url = new URL(String(raw), 'http://gw.invalid')
    const kept = []
    for (const pair of url.searchParams) if (!VOLATILE_QUERY.test(pair[0])) kept.push(pair)
    kept.sort(function (a, b) { return a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : (a[0] < b[0] ? -1 : 1) })
    const query = kept.map(function (p) { return encodeURIComponent(p[0]) + '=' + encodeURIComponent(p[1]) }).join('&')
    return url.pathname + (query ? '?' + query : '')
  } catch { return String(raw) }
}

export function createGateway(options) {
  const cfg = options.config
  const log = options.logger
  const registry = options.routes
  const keys = options.keys
  const handoff = options.handoff
  const dshCookie = options.dshCookie
  const selectFastest = options.selectFastest
  // ---- 根路径选路（p29）：定时探测各线路，访问 / 时 302 到最快那条 -----------------
  const rootPick = {
    at: 0, winner: null, entry: '', timings: [], running: null,
    gwPort: cfg.gateway.port,
    funnelPort: Number(cfg.routes && cfg.routes['tailnet-funnel'] && cfg.routes['tailnet-funnel'].funnelPort) || 10000,
    lanPort: Number(cfg.routes && cfg.routes.lan && cfg.routes.lan.port) || 41791,
    stateDir: options.stateDir || cfg.__stateDir || path.join(os.homedir(), '.dsh', 'dsh-web-remote'),
  }
  // 客户端视角可达性：公网来的请求不能用局域网/tailnet 直连地址（手机在 4G 上打不开 192.168.x）。
  function isPrivateHost(hostHeader) {
    const host = String(hostHeader || '').split(':')[0].toLowerCase()
    if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1') return true
    return /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(host)
  }
  function pickForClient(timings, hostHeader) {
    const priv = isPrivateHost(hostHeader)
    const ok = (timings || []).filter(function (t) {
      if (!t || !t.ok || !t.url) return false
      if (priv) return true
      return t.id !== 'lan' && t.id !== 'tailnet-direct'
    })
    ok.sort(function (a, b) { return a.ms - b.ms })
    return ok[0] || null
  }

  function refreshRootPick() {
    if (rootPick.running) return rootPick.running
    rootPick.running = selectRootRoute(registry.list(), {
      probe: function (route, url, timeoutMs) { return probeHttp(url, timeoutMs) },
      timeoutMs: 1500,
    }).then(function (pick) {
      rootPick.at = Date.now()
      rootPick.winner = pick.winner
      rootPick.entry = pick.entry || ''
      rootPick.timings = pick.timings
      return pick
    }).catch(function () { return null }).then(function (value) { rootPick.running = null; return value })
    return rootPick.running
  }
  function parseEntry(entry) {
    try { return new URL(String(entry)) } catch { return null }
  }
  // 授权编排在 index.js 里晚于网关创建，用 ref 占位，避免循环依赖。
  const authRef = options.auth && typeof options.auth === 'object' && 'current' in options.auth
    ? options.auth
    : { current: options.auth || null }
  const entriesRef = options.entries && typeof options.entries === 'object' && 'current' in options.entries
    ? options.entries
    : { current: options.entries || null }
  const logsRef = options.logs && typeof options.logs === 'object' && 'current' in options.logs
    ? options.logs
    : { current: options.logs || null }
  // 部署服务同样晚于网关创建（它要拿 routes/auth/entries），继续用 ref 占位。
  const deployRef = options.deploy && typeof options.deploy === 'object' && 'current' in options.deploy
    ? options.deploy
    : { current: options.deploy || null }

  const host = cfg.gateway.host || '127.0.0.1'
  const port = cfg.gateway.port
  // 用户要求：只要有链接就能打开——默认不设钥匙门禁。
  // 想重新加钥匙：配置 access.key 且 access.public=false。
  const publicMode = cfg.access.public !== false
  const gateEnabled = !publicMode && String(cfg.access.key || '') !== ''
  const selfPorts = new Set([port])
  for (const route of registry.list()) {
    const routeCfg = (cfg.routes || {})[route.id]
    if (routeCfg && Number.isFinite(routeCfg.port)) selfPorts.add(routeCfg.port)
  }
  // 排除名单：同机还跑着别的代理（例如旧的 mobile-web-gateway）时，它也会对 / 返回 200，
  // 会被误判成 DSH；用 DSH_ACCESS_CONSOLE_EXCLUDE_PORTS=40790,40791 直接拉黑。
  for (const item of String(process.env.DSH_ACCESS_CONSOLE_EXCLUDE_PORTS || '').split(',')) {
    const value = Number(item.trim())
    if (Number.isFinite(value) && value > 0) selfPorts.add(value)
  }

  const state = {
    targetPort: 0,
    authority: '',
    discovery: null,
    lastDiscoverAt: 0,
    lastDiscoverError: '',
    servers: [],
    timers: [],
    children: new Map(),
    startedAt: Date.now(),
  }
  const stats = {
    http: 0, out: 0, cacheHit: 0, cacheMiss: 0, pollHit: 0, pollTotal: 0,
    wsSessions: 0, wsUp: 0, wsDown: 0, wsRawDown: 0, compressBreaks: 0,
  }
  const cache = new Map()
  const failures = new Map()
  const inflight = new Map()
  const agent = new http.Agent({ keepAlive: true, maxSockets: 64, maxFreeSockets: 24, keepAliveMsecs: 20000 })
  let compressFails = 0
  let compressDisabledUntil = 0

  // ---- 访问日志 ---------------------------------------------------------------
  function note(message) { log.info('gw', message) }
  function access(req, res, started, outBytes, mark) {
    stats.http += 1
    stats.out += outBytes || 0
    log.info('access', (req.socket && req.socket.remoteAddress || '?') + ' ' + req.method + ' ' +
      String(req.url).slice(0, 160) + ' ' + res.statusCode + ' ' + (Date.now() - started) + 'ms out=' + (outBytes || 0) +
      ' cache=' + (mark || '-'))
  }

  // ---- 端口发现 ---------------------------------------------------------------
  async function candidatePorts() {
    const found = new Set()
    if (process.platform === 'win32') {
      const { runCommand } = await import('./support.js')
      const results = await Promise.all([
        runCommand('tasklist', ['/FO', 'CSV', '/NH']),
        runCommand('netstat', ['-ano']),
      ])
      // 进程镜像名分组：Electron 宿主（DeepSeek Harness.exe）优先，node.exe 兜底。
      // 只看 node.exe 会把同机的其他 node 代理一起算进来，所以按 rank 排序后逐个探活。
      const pids = new Map()
      for (const line of results[0].stdout.split(/\r?\n/)) {
        const match = /^"([^"]+)","(\d+)"/.exec(line)
        if (!match) continue
        const image = match[1]
        let rank = null
        if (/deepseek harness|dsh-desktop|dsh\.exe/i.test(image)) rank = 0
        else if (/^node(\.exe)?$/i.test(image)) rank = 2
        if (rank !== null) pids.set(Number(match[2]), rank)
      }
      const scored = new Map()
      for (const line of results[1].stdout.split(/\r?\n/)) {
        const match = /^\s*TCP\s+(?:127\.0\.0\.1|0\.0\.0\.0|\[::1\]|\[::\]):(\d+)\s+\S+\s+LISTENING\s+(\d+)/.exec(line)
        if (!match) continue
        const p = Number(match[1])
        if (p < 1024 || selfPorts.has(p)) continue
        const rank = pids.get(Number(match[2]))
        if (rank === undefined) continue
        const previous = scored.get(p)
        if (previous === undefined || rank < previous) scored.set(p, rank)
      }
      for (const port of Array.from(scored.entries()).sort(function (a, b) { return a[1] - b[1] }).map(function (entry) { return entry[0] })) found.add(port)
    } else {
      const { runCommand } = await import('./support.js')
      const lsof = await runCommand('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpn'], { timeoutMs: 6000 })
      let pid = 0
      for (const line of lsof.stdout.split(/\r?\n/)) {
        if (line[0] === 'p') pid = Number(line.slice(1))
        else if (line[0] === 'n' && pid) {
          const p = Number(line.slice(line.lastIndexOf(':') + 1))
          if (Number.isFinite(p) && p > 1024 && !selfPorts.has(p)) found.add(p)
        }
      }
      if (!found.size) {
        const ss = await runCommand('ss', ['-ltn'], { timeoutMs: 6000 })
        for (const line of ss.stdout.split(/\r?\n/)) {
          const match = /\s(\S+):(\d+)\s/.exec(line)
          if (!match) continue
          const p = Number(match[2])
          if (Number.isFinite(p) && p > 1024 && !selfPorts.has(p)) found.add(p)
        }
      }
    }
    return Array.from(found)
  }

  function probeTarget(p) {
    return new Promise(function (resolve) {
      const authority = cfg.dsh.host + ':' + p
      let settled = false
      const done = function (value) {
        if (settled) return
        settled = true
        resolve(value)
      }
      let request
      try {
        request = http.request({
          host: cfg.dsh.host,
          port: p,
          path: cfg.dsh.probePath || '/',
          method: 'GET',
          timeout: cfg.dsh.probeTimeoutMs || 800,
          headers: { cookie: dshCookie(authority), 'user-agent': 'dsh-web-remote-probe' },
        }, function (res) {
          res.resume()
          // DSH 开了鉴权时根路径会回 401/403；那也说明端口上确实是 DSH
          done(res.statusCode && res.statusCode < 500 ? p : null)
        })
      } catch { return done(null) }
      request.on('timeout', function () { request.destroy(); done(null) })
      request.on('error', function () { done(null) })
      request.end()
    })
  }

  async function refreshTarget() {
    if (state.discovery) return state.discovery
    state.discovery = (async function () {
      const fixed = Number(cfg.dsh.port)
      if (Number.isFinite(fixed) && fixed > 0) {
        if (await probeTarget(fixed)) {
          if (state.targetPort !== fixed) note('TARGET fixed ' + fixed)
          state.targetPort = fixed
          state.authority = cfg.dsh.host + ':' + fixed
          return fixed
        }
        state.lastDiscoverError = 'configured dsh.port ' + fixed + ' 未通过探测'
      }
      if (state.targetPort && await probeTarget(state.targetPort)) return state.targetPort
      let candidates = []
      try { candidates = await candidatePorts() } catch (error) {
        state.lastDiscoverError = error.message
        note('DISCOVER_ERROR ' + error.message)
      }
      state.lastDiscoverAt = Date.now()
      for (const candidate of candidates) {
        if (await probeTarget(candidate)) {
          if (state.targetPort !== candidate) note('TARGET discovered ' + candidate)
          state.targetPort = candidate
          state.authority = cfg.dsh.host + ':' + candidate
          state.lastDiscoverError = ''
          return candidate
        }
      }
      return state.targetPort
    })()
    try { return await state.discovery } finally { state.discovery = null }
  }

  // ---- 凭证注入 ---------------------------------------------------------------
  const STRIP = ['host', 'cookie', 'origin', 'referer', 'forwarded', 'sec-fetch-site', 'sec-fetch-mode',
    'sec-fetch-dest', 'sec-fetch-user', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip',
    'tailscale-user-login', 'tailscale-user-name', 'tailscale-user-profile-pic']

  function forwardHeaders(req) {
    const headers = Object.assign({}, req.headers)
    for (const key of STRIP) delete headers[key]
    headers.host = state.authority || cfg.dsh.host + ':0'
    const kept = String(req.headers.cookie || '').split(';').map(function (s) { return s.trim() })
      .filter(function (s) { return s && !s.startsWith('dsh-auth-') && !s.startsWith(cfg.access.cookieName + '=') })
    headers.cookie = [dshCookie(state.authority || headers.host)].concat(kept).join('; ')
    return headers
  }

  // ---- 门禁 -------------------------------------------------------------------
  function cookieFlags(req) {
    const proto = String(req.headers['x-forwarded-proto'] || '').toLowerCase()
    const secure = cfg.access.secureCookie === 'auto'
      ? (req.socket && req.socket.encrypted) || proto === 'https'
      : cfg.access.secureCookie === true
    return '; Path=/; HttpOnly; SameSite=Lax' + (secure ? '; Secure' : '')
  }

  function throttled(ip) {
    const rec = failures.get(ip)
    if (!rec) return false
    if (Date.now() - rec.at > cfg.access.failWindowMs) { failures.delete(ip); return false }
    return rec.count >= cfg.access.failLimit
  }

  function recordFailure(ip) {
    const rec = failures.get(ip)
    if (!rec || Date.now() - rec.at > cfg.access.failWindowMs) failures.set(ip, { at: Date.now(), count: 1 })
    else rec.count += 1
  }

  function authorized(req) {
    const value = cookieOf(req.headers.cookie, cfg.access.cookieName)
    return value !== undefined && safeEqual(value, keys.value)
  }

  // 本机面板（设置页）直连网关时免钥匙：同机回环 + 回环 Origin + 面板自定义头。
  // 公网入口（cloudflared/funnel 反代）的请求 Origin 是外部域名，不满足条件，仍要钥匙。
  function panelTrusted(req) {
    const peer = String((req.socket && req.socket.remoteAddress) || '')
    const isLoop = peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1'
    if (!isLoop) return false
    if (String(req.headers['x-dsh-panel'] || '') !== '1') return false
    const origin = String(req.headers.origin || '')
    if (!origin) return true
    try {
      const u = new URL(origin)
      return u.hostname === '127.0.0.1' || u.hostname === 'localhost'
    } catch { return false }
  }
  function applyCors(req, res) {
    const origin = String(req.headers.origin || '')
    if (!origin) return
    res.setHeader('access-control-allow-origin', origin)
    res.setHeader('access-control-allow-credentials', 'true')
    res.setHeader('access-control-allow-headers', 'content-type, x-dsh-panel')
    res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS')
    res.setHeader('vary', 'Origin')
  }
  function deny(res, status, body) {
    res.writeHead(status, { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8', 'x-robots-tag': 'noindex' })
    res.end(body + '\n')
  }

  function keyPage(res) {
    res.writeHead(401, { 'cache-control': 'no-store', 'content-type': 'text/html; charset=utf-8', 'x-robots-tag': 'noindex' })
    res.end('<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">' +
      '<title>DSH</title><body style="font:16px/1.6 system-ui,-apple-system;margin:0;padding:2rem;background:#151517;color:#e6e6e6">' +
      '<h3 style="margin:0 0 .6rem">输入访问钥匙</h3>' +
      '<p style="opacity:.75;margin:0 0 1.2rem">粘贴一次，之后长期免密。</p>' +
      '<form method=get action="/" style="display:flex;gap:.6rem;flex-wrap:wrap">' +
      '<input name=k autofocus autocomplete=off spellcheck=false placeholder="access key" ' +
      'style="flex:1 1 16rem;min-height:44px;padding:0 .8rem;border-radius:10px;border:1px solid #3a3a3f;background:#1e1e21;color:inherit;font:inherit">' +
      '<button style="min-height:44px;padding:0 1.2rem;border-radius:10px;border:0;background:#3b82f6;color:#fff;font:inherit">进入</button></form></body>')
  }

  function grantCookie(req, res, extraQuery) {
    const url = new URL(req.url || '/', 'http://gw.invalid')
    if (extraQuery) url.searchParams.delete(extraQuery)
    const location = (url.pathname + (url.search || '')) || '/'
    res.writeHead(302, {
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      location: location,
      'set-cookie': cfg.access.cookieName + '=' + keys.value + '; Max-Age=' + Math.floor(cfg.access.cookieMaxAgeMs / 1000) + cookieFlags(req),
    })
    res.end()
  }

  function gate(req, res) {
    const url = new URL(req.url || '/', 'http://gw.invalid')
    if (PUBLIC_PREFIXES.some(function (p) { return url.pathname.startsWith(p) })) return false
    const ip = (req.socket && req.socket.remoteAddress) || '?'

    if (cfg.access.handoff.enabled) {
      const token = url.searchParams.get('t')
      if (token && handoff.verify(token, null)) { grantCookie(req, res, 't'); return true }
    }

    if (url.searchParams.has('k')) {
      const given = url.searchParams.get('k') || ''
      if (safeEqual(given, keys.value)) { grantCookie(req, res, 'k'); return true }
      if (throttled(ip)) { deny(res, 429, 'too many failed attempts, wait ' + Math.round(cfg.access.lockoutMs / 60000) + ' min'); return true }
      recordFailure(ip)
      if (cfg.access.keyPage) { keyPage(res) } else { deny(res, 401, 'invalid access key') }
      return true
    }

    if (!authorized(req) && !panelTrusted(req)) {
      if (cfg.access.keyPage) { keyPage(res) } else { deny(res, 401, 'access key required') }
      return true
    }
    return false
  }

  // ---- 缓存 -------------------------------------------------------------------
  function ruleFor(method, pathname) {
    const rules = cfg.cache.rules || []
    for (const rule of rules) {
      const samePath = pathname === rule.path || pathname === rule.path + '/'
      if (rule.method === method && samePath) {
        return { id: rule.id, kind: 'heavy', freshMs: rule.freshMs, staleMs: rule.staleMs, maxAge: rule.maxAge || 15, normalizeQuery: rule.id === 'teams', maxBody: cfg.cache.maxEntryBytes }
      }
    }
    if (method === 'GET' && POLL_RPC.test(pathname)) {
      return { id: 'poll', kind: 'poll', freshMs: cfg.cache.pollTtlMs, staleMs: cfg.cache.pollTtlMs, maxBody: cfg.cache.skipBodyOver, normalizeQuery: false }
    }
    if (method === 'POST' && READ_ONLY_RPC.test(pathname)) {
      return { id: 'read', kind: 'read', freshMs: 6000, staleMs: 6000, maxBody: cfg.cache.skipBodyOver, normalizeQuery: false }
    }
    return null
  }

  function cacheKeyOf(rule, req, body) {
    const target = rule.normalizeQuery ? normalizeUrl(req.url) : String(req.url)
    const bodyHash = body ? crypto.createHash('sha1').update(body).digest('base64url') : '-'
    return rule.id + '|' + target + '|' + bodyHash + '|' + String(req.headers['accept-encoding'] || '')
  }

  function storeEntry(key, rule, status, headers, body) {
    cache.set(key, { at: Date.now(), rule: rule.id, status: status, headers: headers, body: body, etag: headers && headers.etag })
    if (cache.size > cfg.cache.maxEntries) cache.delete(cache.keys().next().value)
  }

  function serveEntry(res, entry, mark, maxAge) {
    res.__gwMark = mark
    const headers = Object.assign({}, entry.headers, { 'x-gw-cache': mark, 'content-length': String(entry.body.length) })
    delete headers['transfer-encoding']
    if (maxAge) headers['cache-control'] = 'private, max-age=' + maxAge
    res.writeHead(entry.status, headers)
    res.end(entry.body)
  }

  function invalidateFor(method, pathname) {
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return
    for (const pair of WRITE_INVALIDATES) {
      if (!pair[0].test(pathname)) continue
      for (const entry of Array.from(cache.entries())) if (entry[1].rule === pair[1]) cache.delete(entry[0])
    }
  }

  // ---- 代理 -------------------------------------------------------------------
  function shapeResponseHeaders(req, headers, pathname) {
    const out = Object.assign({}, headers)
    delete out['content-security-policy-report-only']
    const immutable = cfg.cache.immutableMaxAgeMs > 0 && (pathname.startsWith('/assets/') || pathname.startsWith('/plugins/'))
    if (immutable) out['cache-control'] = 'public, max-age=' + Math.floor(cfg.cache.immutableMaxAgeMs / 1000) + ', immutable'
    if (out['set-cookie']) {
      const list = Array.isArray(out['set-cookie']) ? out['set-cookie'] : [out['set-cookie']]
      const kept = list.filter(function (cookie) { return !String(cookie).startsWith('dsh-auth-') })
      if (kept.length) out['set-cookie'] = kept
      else delete out['set-cookie']
    }
    return out
  }

  function proxy(req, res, pathname, opts) {
    const body = opts && opts.body
    const store = opts && opts.store
    const label = (opts && opts.label) || 'proxy'
    const headers = forwardHeaders(req)
    if (body) headers['content-length'] = String(body.length)
    log.debug('proxy', req.method + ' ' + String(req.url).slice(0, 80) + ' body=' + (body ? body.length : 0) + ' target=' + state.targetPort)
    const up = http.request({
      host: cfg.dsh.host, port: state.targetPort, method: req.method, path: req.url, headers: headers, agent: agent,
    }, function (upRes) {
      const out = shapeResponseHeaders(req, upRes.headers, pathname)
      // /assets 命中后写进内存缓存（上限 2MB/条，最多 60 条）
      const assetPath = String(req.url || '').split('?')[0]
      if (req.method === 'GET' && upRes.statusCode === 200 && assetPath.indexOf('/assets/') === 0) {
        const abufs = []
        let asize = 0
        upRes.on('data', function (chunk) {
          asize += chunk.length
          if (asize <= 2097152) abufs.push(chunk)
        })
        upRes.on('end', function () {
          if (asize > 2097152) return
          if (ASSET_CACHE.size >= 60) ASSET_CACHE.clear()
          const merged = Buffer.concat(abufs)
          ASSET_CACHE.set(assetPath, {
            buf: merged,
            type: String(upRes.headers['content-type'] || 'application/octet-stream'),
            etag: String(upRes.headers['etag'] || ('"wr-' + merged.length + '"')),
          })
        })
      }
      if (store && upRes.statusCode === 200) {
        const parts = []
        let total = 0
        let tooBig = false
        upRes.on('data', function (chunk) {
          total += chunk.length
          if (total <= cfg.cache.maxEntryBytes) parts.push(chunk)
          else tooBig = true
        })
        upRes.on('end', function () {
          if (tooBig) return
          const buffer = Buffer.concat(parts)
          if (!out['content-length']) out['content-length'] = String(buffer.length)
          store(upRes.statusCode, out, buffer)
        })
      }
      // HTML 注入：主屏幕提示（一次）+ 后台选路脚本
      if (/text\/html/i.test(String(upRes.headers['content-type'] || '')) && req.method === 'GET' && upRes.statusCode === 200) {
        const bufs = []
        upRes.on('data', function (c) { bufs.push(c) })
        upRes.on('end', function () {
          try {
            let raw = Buffer.concat(bufs)
            // 上游可能已经 gzip 过，先解开再注入，否则会往压缩流里拼文本
            if (/gzip/i.test(String(upRes.headers['content-encoding'] || ''))) {
              try { raw = zlib.gunzipSync(raw) } catch (e4) {}
            }
            let doc = raw.toString('utf8')
            doc = injectHtml(doc, req)
            let buf = Buffer.from(doc, 'utf8')
            const h2 = Object.assign({}, out)
            delete h2['content-encoding']
            h2['content-type'] = 'text/html; charset=utf-8'
            if (res.__acceptGzip) { buf = zlib.gzipSync(buf, { level: 6 }); h2['content-encoding'] = 'gzip'; h2['vary'] = 'accept-encoding' }
            // DSH 默认给 HTML 发 no-store，Service Worker 就存不下页面 → 每次冷启动都要重拉。
            // 改成可被 SW 缓存但不长期驻留的策略。
            h2['cache-control'] = 'max-age=0, must-revalidate'
            h2['content-length'] = String(buf.length)
            res.writeHead(upRes.statusCode, h2)
            res.end(buf)
          } catch (e2) { try { res.end() } catch (e3) {} }
        })
        upRes.on('error', function () { try { res.end() } catch (e2) {} })
        return
      }
      // 走公网（funnel/隧道）时链路很慢，JS/CSS/HTML 不压缩会拖到几秒一个文件。
      const ctype = String(upRes.headers['content-type'] || '')
      const compressible = /text\/|javascript|json|css|svg|wasm/i.test(ctype)
      const alreadyEncoded = Boolean(upRes.headers['content-encoding'])
      if (res.__acceptGzip && compressible && !alreadyEncoded && req.method === 'GET') {
        delete out['content-length']
        out['content-encoding'] = 'gzip'
        out['vary'] = 'accept-encoding'
        res.writeHead(upRes.statusCode || 502, out)
        const gz = zlib.createGzip({ level: 6 })
        upRes.pipe(gz).pipe(res)
        upRes.on('error', function () { try { gz.end() } catch (e) {} })
        gz.on('error', function () { try { res.end() } catch (e) {} })
        return
      }
      res.writeHead(upRes.statusCode || 502, out)
      upRes.pipe(res)
    })
    up.on('error', function (error) {
      note('UPSTREAM_ERROR ' + label + ' ' + (error.code || error.message) + ' target=' + state.targetPort)
      refreshTarget().catch(function () {})
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
      res.end('dsh-web-remote: DSH 上游不可用（' + (error.code || 'error') + '），正在重新发现端口\n')
    })
    if (body) up.end(body)
    else req.pipe(up)
  }

  function revalidate(key, rule, req, body) {
    if (inflight.has(key)) return
    inflight.set(key, true)
    const headers = forwardHeaders(req)
    if (body) headers['content-length'] = String(body.length)
    const up = http.request({
      host: cfg.dsh.host, port: state.targetPort, method: req.method, path: req.url, headers: headers, agent: agent,
    }, function (upRes) {
      const parts = []
      let total = 0
      upRes.on('data', function (chunk) { total += chunk.length; if (total <= cfg.cache.maxEntryBytes) parts.push(chunk) })
      upRes.on('end', function () {
        inflight.delete(key)
        if (total > cfg.cache.maxEntryBytes || upRes.statusCode !== 200) return
        storeEntry(key, rule, upRes.statusCode, shapeResponseHeaders(req, upRes.headers, new URL(req.url || '/', 'http://x').pathname), Buffer.concat(parts))
      })
    })
    up.on('error', function () { inflight.delete(key) })
    up.setTimeout(20000, function () { inflight.delete(key); up.destroy() })
    if (body) up.end(body)
    else up.end()
  }

  function dispatch(req, res, pathname) {
    invalidateFor(req.method, pathname)
    const rule = ruleFor(req.method, pathname)
    if (!rule) return proxy(req, res, pathname, { label: 'direct' })

    const execute = function (body) {
      const key = cacheKeyOf(rule, req, body)
      log.debug('execute', rule.id + ' body=' + (body ? body.length : 0) + ' key=' + key.slice(0, 60))
      const entry = cache.get(key)
      const now = Date.now()
      if (entry) {
        const inm = String(req.headers['if-none-match'] || '')
        if (entry.etag && inm && inm.split(',').map(function (s) { return s.trim() }).includes(entry.etag)) {
          stats.cacheHit += 1
          res.__gwMark = '304'
          res.writeHead(304, { etag: entry.etag, 'cache-control': 'private, max-age=' + (rule.maxAge || 5), 'x-gw-cache': '304' })
          res.end()
          return
        }
        const age = now - entry.at
        if (age < rule.freshMs) {
          stats.cacheHit += 1
          if (rule.kind === 'poll') stats.pollHit += 1
          serveEntry(res, entry, rule.kind === 'poll' ? 'poll' : 'fresh', rule.maxAge)
          return
        }
        if (age < rule.staleMs) {
          stats.cacheHit += 1
          serveEntry(res, entry, 'swr', rule.maxAge)
          revalidate(key, rule, req, body)
          return
        }
        cache.delete(key)
      }
      if (rule.kind === 'poll') stats.pollTotal += 1
      stats.cacheMiss += 1
      const store = function (status, headers, buffer) { storeEntry(key, rule, status, headers, buffer) }
      // body 必须带下去：请求体已经在上面被读空，再走 req.pipe(up) 上游会永远等不到 end。
      proxy(req, res, pathname, { label: rule.id, store: store, body: body })
    }

    if (req.method === 'POST') {
      const declared = Number(req.headers['content-length'] || 0)
      log.debug('dispatch', 'POST ' + pathname + ' declared=' + declared + ' rule=' + rule.id)
      if (declared > cfg.cache.skipBodyOver) return proxy(req, res, pathname, { label: rule.id + ':large' })
      const parts = []
      let total = 0
      req.on('data', function (chunk) { total += chunk.length; parts.push(chunk) })
      req.on('error', function () { proxy(req, res, pathname, { label: rule.id + ':abort' }) })
      req.on('end', function () { execute(Buffer.concat(parts, total)) })
      return
    }
    execute(null)
  }

  // ---- /go 选路页 ---------------------------------------------------------------
  function routeList() {
    return registry.list().map(function (route) {
      const enabled = (function () { try { return route.enabled() === true } catch { return false } })()
      const status = (function () { try { return route.status() } catch { return { up: false, detail: 'status 调用失败' } } })()
      let probe = null
      let entry = null
      try { probe = enabled ? route.probeUrl() : null } catch {}
      try { entry = enabled ? route.entryUrl() : null } catch {}
      return { id: route.id, title: route.title, enabled: enabled, probe: probe, entry: entry, status: status }
    })
  }

  // 「这条线路为什么没出现在候选里」——/go 页面上要写出来，别让用户以为线路凭空消失。
  function skipReasonFor(item) {
    const detail = String((item.status && item.status.detail) || '')
    if (item.enabled !== true) {
      if (/未安装|not installed|ENOENT|missing|不在 PATH/i.test(detail)) return '未安装'
      if (/未启用|disabled|未就绪/i.test(detail)) return '未启用'
      return detail ? '未就绪：' + detail : '未启用'
    }
    if (!item.probe) return '缺少探测地址'
    if (!item.entry) return '缺少入口地址'
    return '未就绪'
  }

  function goPage(req, res) {
    const all = routeList()
    const candidates = all.filter(function (item) { return item.enabled && item.probe && item.entry })
    const skipped = all
      .filter(function (item) { return candidates.indexOf(item) < 0 })
      .map(function (item) { return { id: item.id, title: item.title, reason: skipReasonFor(item) } })
      // 配置里就没开的线路（reason=未启用）不算「被跳过」——那是用户主动关掉的，列出来只会淹没有用信息。
      .filter(function (item) { return item.reason !== '未启用' })
    const skippedLine = skipped.length === 0 ? '' :
      '<p id=skip data-skipped="' + htmlEscape(skipped.map(function (s) { return s.id + ':' + s.reason }).join(',')) +
      '" style="margin:.35rem 0 0;font-size:.85em;opacity:.55">已跳过：' +
      skipped.map(function (s) {
        return '<span title="' + htmlEscape(s.title) + '">' + htmlEscape(s.id) + '（' + htmlEscape(s.reason) + '）</span>'
      }).join('、') +
      '</p>'
    const payload = JSON.stringify(candidates.map(function (item) {
      return { id: item.id, title: item.title, probe: item.probe, entry: item.entry }
    }))
    const manual = candidates.map(function (item) {
      return '<a style="color:#7aa7ff" href="' + htmlEscape(item.entry) + '">' + htmlEscape(item.title) + '</a>'
    }).join(' · ')
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    res.end('<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">' +
      '<title>DSH</title><body style="font:16px/1.6 system-ui,-apple-system;margin:0;padding:2rem;background:#151517;color:#e6e6e6">' +
      '<h3 style="margin:0 0 .6rem">正在选择最快线路…</h3>' +
      '<p id=s style="opacity:.7">并行探测 ' + candidates.length + ' 条线路</p>' +
      skippedLine +
      '<p style="margin-top:1.6rem;font-size:.9em;opacity:.6">手动：' + (manual || '当前没有可用线路，请先在控制台启用一条') + '</p>' +
      '<script>(function(){var C=' + payload + ';var S=document.getElementById("s");' +
      'function P(c){return new Promise(function(r){var t0=performance.now(),a=new AbortController(),' +
      'id=setTimeout(function(){a.abort();r(null)},2500);' +
      'fetch(c.probe,{mode:"no-cors",cache:"no-store",signal:a.signal}).then(function(){clearTimeout(id);r({c:c,ms:performance.now()-t0})})' +
      '.catch(function(){clearTimeout(id);r(null)})})}' +
      'Promise.all(C.map(P)).then(function(rs){rs=rs.filter(Boolean);' +
      'if(!rs.length){S.textContent="没有线路响应，检查网络后再刷新";return}' +
      'rs.sort(function(a,b){return a.ms-b.ms});var b=rs[0];' +
      'try{var cur=location.origin;var tgt=new URL(b.c.entry);' +
      'if(cur===tgt.origin){S.textContent="已在最快线路："+b.c.title+"（"+Math.round(b.ms)+"ms）";return}' +
      '}catch(e){}' +
      'S.textContent="切换到 "+b.c.title+"（"+Math.round(b.ms)+"ms）";location.replace(b.c.entry)})})();</script></body>')
  }

  // ---- 授权编排 API（REQUIREMENTS 第 10 节）------------------------------------
  // 插件自己生成的 JSON（entries?qr=1、deploy 交付页等）可能几十 KB，这里补 gzip；
  // 上游 DSH 的响应本来就按客户端的 accept-encoding 压过，不要二次压缩。
  const JSON_GZIP_MIN = 1024
  function sendJson(res, status, payload) {
    let body = Buffer.from(JSON.stringify(payload), 'utf8')
    const headers = {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    }
    if (res.__acceptGzip === true && body.length >= JSON_GZIP_MIN) {
      try {
        body = zlib.gzipSync(body, { level: 6 })
        headers['content-encoding'] = 'gzip'
        headers['vary'] = 'accept-encoding'
      } catch (error) { /* 压不了就发原文 */ }
    }
    headers['content-length'] = String(body.length)
    res.writeHead(status, headers)
    res.end(body)
  }

  function readJsonBody(req) {
    return new Promise(function (resolve, reject) {
      const limit = 65536
      const parts = []
      let total = 0
      req.on('data', function (chunk) {
        total += chunk.length
        if (total > limit) { req.destroy(); reject(new Error('请求体超过 64KiB')); return }
        parts.push(chunk)
      })
      req.on('error', reject)
      req.on('end', function () {
        const raw = Buffer.concat(parts).toString('utf8').trim()
        if (!raw) return resolve({})
        try { resolve(JSON.parse(raw)) } catch { reject(new Error('请求体不是合法 JSON')) }
      })
    })
  }

  function authApi(req, res, url) {
    const auth = authRef.current
    if (!auth) return sendJson(res, 503, { error: 'AUTH_UNAVAILABLE', detail: '授权编排未装配' })
    const isState = url.pathname === '/api/access/auth-state' || url.pathname === '/api/access/auth/state'
    if (req.method === 'GET' && isState) {
      return sendJson(res, 200, { auth: auth.snapshot(), routes: routeList() })
    }
    const tail = url.pathname.replace('/api/access/auth/', '').replace('/api/access/auth-state', 'state')
    if (req.method !== 'POST') {
      return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED', detail: '只支持 GET /api/access/auth-state 与 POST /api/access/auth/{start,cancel,logout,refresh}' })
    }
    readJsonBody(req).then(async function (body) {
      const provider = String(body.provider || '')
      try {
        if (tail === 'start') return sendJson(res, 200, { auth: await auth.begin(provider, body) })
        if (tail === 'cancel') return sendJson(res, 200, { auth: await auth.cancel(provider) })
        if (tail === 'logout') return sendJson(res, 200, { auth: await auth.logout(provider, body) })
        if (tail === 'refresh') return sendJson(res, 200, { auth: await auth.refresh() })
        return sendJson(res, 404, { error: 'UNKNOWN_ACTION', action: tail })
      } catch (error) {
        sendJson(res, 400, { error: error.code || 'AUTH_ERROR', detail: String(error.message || '').slice(0, 300), auth: auth.snapshot() })
      }
    }).catch(function (error) {
      sendJson(res, 400, { error: 'BAD_REQUEST', detail: String(error.message || '').slice(0, 200) })
    })
  }

  // ---- 一键连接状态机 API（p17：GET/POST /api/access/connect）------------------
  // 契约见 docs/panel.md §9 / docs/connect-api.md：State = { state, detail, authUrl, authExpiresAt, installUrl, version }。
  // 状态机本体在 lib/auth.js（t10 那份），这里只做形状适配与按 kind 串行化，绝不复刻第二套。
  const connectChains = new Map()

  function connectState() {
    const manager = authRef.current
    if (!manager) return { providers: { tailscale: null, cloudflare: null } }
    const snap = manager.snapshot()
    const shape = function (provider) {
      if (!provider) return null
      const detail = provider.error && provider.error.message ? provider.error.message : provider.detail
      return {
        state: provider.state,
        detail: String(detail || ''),
        authUrl: provider.authUrl || null,
        // 只有 authorizing 期间倒计时才有意义；其余状态给 null，面板按 TTL 兜底
        authExpiresAt: provider.state === 'authorizing' ? (provider.deadline || null) : null,
        installUrl: provider.installUrl || null,
        version: provider.binary && provider.binary.version ? String(provider.binary.version) : null,
      }
    }
    return { providers: { tailscale: shape(snap.providers.tailscale), cloudflare: shape(snap.providers.cloudflare) } }
  }

  function humanConnectError(error, kind, action) {
    const code = String((error && error.code) || '')
    const message = String((error && error.message) || '').slice(0, 240)
    if (code === 'AUTH_DEP_MISSING' || /not-installed/.test(code)) {
      return '这台机器还没装 ' + kind + '：先点安装链接去下载（要装在这台跑 DSH 的机器上，不是手机）。'
    }
    if (code === 'AUTH_TIMEOUT') return '等了太久还没完成登录：点重试，或确认浏览器没有被拦、登录页已经走完。'
    if (code === 'AUTH_LOGIN_FAILED' || code === 'AUTH_CHILD_EXIT') return '登录进程提前退出了：看详情（常见是没选 zone，或浏览器回调没回到本机）。'
    if (code === 'AUTH_CONFIRM_REQUIRED') return '退出登录需要先确认：面板上再点一次「确认退出」。'
    if (action === 'cancel') return '取消授权时出了点问题：' + message
    return '这次没成功：' + message
  }

  function enqueueConnect(kind, task) {
    const previous = connectChains.get(kind) || Promise.resolve()
    const promise = previous.catch(function () {}).then(task)
    const tail = promise.catch(function () {})
    connectChains.set(kind, tail)
    tail.then(function () {
      if (connectChains.get(kind) === tail) connectChains.delete(kind)
    })
    return promise
  }

  function connectApi(req, res) {
    const manager = authRef.current
    if (!manager) {
      return sendJson(res, 503, { error: 'CONNECT_UNAVAILABLE', detail: '宿主还没装配授权编排，面板请保持只读' })
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      // 惰性刷新：进程刚起来或状态陈旧（>5s）时先探一次再回，GET 永远给「当前真相」而不是 unknown
      const last = typeof manager.lastRefreshAt === 'function' ? manager.lastRefreshAt() : 0
      const stale = Date.now() - last > 5000
      const ready = stale ? manager.refresh().catch(function () { return null }) : Promise.resolve(null)
      return ready.then(function () { sendJson(res, 200, connectState()) })
    }
    if (req.method !== 'POST') {
      res.setHeader('allow', 'GET, HEAD, POST')
      return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED', detail: '只有 GET（读状态）和 POST（login/cancel/logout/refresh）' })
    }
    readJsonBody(req).then(function (body) {
      const kind = String(body.kind === undefined ? '' : body.kind).trim()
      const action = String(body.action === undefined ? '' : body.action).trim()
      if (kind !== 'tailscale' && kind !== 'cloudflare') {
        return sendJson(res, 400, { error: 'UNKNOWN_KIND', detail: 'kind 只支持 tailscale / cloudflare（收到 ' + JSON.stringify(body.kind) + '）' })
      }
      if (['login', 'cancel', 'logout', 'refresh'].indexOf(action) === -1) {
        return sendJson(res, 400, { error: 'UNKNOWN_ACTION', detail: 'action 只支持 login / cancel / logout / refresh（收到 ' + JSON.stringify(body.action) + '）' })
      }
      enqueueConnect(kind, function () {
        if (action === 'login') return manager.begin(kind, {})
        if (action === 'cancel') return manager.cancel(kind)
        // 二次确认在客户端（docs/panel.md §9.5），接口本身拿到请求就执行
        if (action === 'logout') return manager.logout(kind, { confirm: true })
        return manager.refresh()
      }).then(function () {
        note('CONNECT ' + kind + ' ' + action)
        sendJson(res, 200, connectState())
      }).catch(function (error) {
        note('CONNECT_FAIL ' + kind + ' ' + action + ' ' + String((error && error.code) || (error && error.message)))
        sendJson(res, 400, {
          error: String((error && error.code) || 'CONNECT_FAILED'),
          detail: humanConnectError(error, kind, action),
          providers: connectState().providers,
        })
      })
    }).catch(function (error) {
      sendJson(res, 400, { error: 'BAD_REQUEST', detail: '请求体不是合法 JSON：' + String(error.message || '').slice(0, 120) })
    })
  }

  // ---- 入口卡片 / 配对 API（REQUIREMENTS 第 11 节）------------------------------
  function entriesApi(req, res, url) {
    const service = entriesRef.current
    if (!service) return sendJson(res, 503, { error: 'ENTRIES_UNAVAILABLE', detail: '入口服务未装配' })
    if (url.pathname === '/api/access/pair') {
      return sendJson(res, 200, {
        pairing: service.pairing(),
        localhost: service.snapshot().localhost,
        cacheMs: service.reachabilityMs,
      })
    }
    const format = String(url.searchParams.get('format') || 'json')
    const force = url.searchParams.get('probe') === '1' || url.searchParams.get('refresh') === '1'
    const withQr = url.searchParams.get('qr') === '1'
    service.ensure(force).then(function (snap) {
      if (format === 'json' || format === '') {
        const cards = withQr ? service.cards(true) : (snap.entries || [])
        return sendJson(res, 200, Object.assign({}, snap, { entries: annotate(cards) }))
      }
      const id = String(url.searchParams.get('id') || '')
      const target = service.cards(true).find(function (item) { return item.id === id }) || null
      if (!target || !target.qr) return sendJson(res, 404, { error: 'ENTRY_QR_UNAVAILABLE', id: id })
      if (format === 'svg') {
        const body = Buffer.from(target.qr.svg, 'utf8')
        res.writeHead(200, { 'content-type': 'image/svg+xml; charset=utf-8', 'cache-control': 'no-store', 'content-length': String(body.length) })
        return res.end(body)
      }
      if (format === 'png') {
        const png = Buffer.from(String(target.qr.pngDataUrl).split(',')[1] || '', 'base64')
        res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store', 'content-length': String(png.length) })
        return res.end(png)
      }
      return sendJson(res, 400, { error: 'UNKNOWN_FORMAT', format: format })
    }).catch(function (error) {
      sendJson(res, 500, { error: 'ENTRIES_FAILED', detail: String(error.message || '').slice(0, 200) })
    })
  }

  // ---- 一键部署 → 交付网址（REQUIREMENTS 12.2，p11）--------------------------
  // 客户端契约（client.cards.js）：GET 回 { jobs: { [routeId]: { stage, detail, cancelable, startedAt } } }，
  // POST { route, action } 回同样的 jobs；线路 payload 里带 deploy / failureCode 就能直接渲染进度。
  function annotate(items) {
    const service = deployRef.current
    if (!service || !Array.isArray(items)) return items
    return items.map(function (item) {
      const job = service.jobFor(item.id)
      const code = service.failureFor(item.id)
      const patch = { failureCode: code || '' }
      if (job) patch.deploy = job
      return Object.assign({}, item, patch)
    })
  }

  // p20：同一 route 的 start 幂等（重复点击不产生第二个进程）——按 route 记 in-flight Promise。
  const deployStarts = new Map()

  function deployStatusOf(service, routeId) {
    const status = service.status(routeId)
    return Object.assign({}, status, { jobs: service.jobs(), last: service.last() })
  }

  function knownDeployRoute(service, routeId) {
    if (!routeId) return false
    if (Array.isArray(service.deployable) && service.deployable.indexOf(routeId) !== -1) return true
    return Boolean(registry.get(routeId))
  }

  function deployApi(req, res, url) {
    const service = deployRef.current
    if (!service) return sendJson(res, 503, { error: 'DEPLOY_UNSUPPORTED', reason: '宿主还没有装配部署服务', jobs: {} })
    const tail = url.pathname.replace('/api/access/deploy', '').replace(/^\//, '')
    if (req.method === 'GET' || req.method === 'HEAD') {
      const wanted = String(url.searchParams.get('route') || url.searchParams.get('routeId') || '').trim()
      // 只有基路径 /api/access/deploy 与 /state 才走「单线路状态」；/plan 仍走预检分支
      if (wanted && (tail === '' || tail === 'state')) {
        // p20 契约：GET ?route=<id> 直接回单条线路的 { stage, detail, failureCode, url, qr, dependency, stable, nextStep }
        if (!knownDeployRoute(service, wanted)) {
          return sendJson(res, 404, {
            error: 'UNKNOWN_ROUTE',
            route: wanted,
            stage: 'failed',
            failureCode: 'UNKNOWN',
            detail: '没有这条线路：' + wanted,
            deployable: service.deployable,
            jobs: service.jobs(),
          })
        }
        return sendJson(res, 200, deployStatusOf(service, wanted))
      }
      if (tail === '' || tail === 'state') {
        return sendJson(res, 200, Object.assign({}, service.snapshot(), { jobs: service.jobs(), last: service.last() }))
      }
      if (tail === 'plan') {
        const id = String(url.searchParams.get('route') || url.searchParams.get('routeId') || '')
        return service.plan(id).then(function (plan) {
          sendJson(res, 200, { plan: plan, jobs: service.jobs() })
        }).catch(function (error) {
          sendJson(res, 400, { error: error.code || 'DEPLOY_PLAN_FAILED', reason: String(error.message || '').slice(0, 240) })
        })
      }
      return sendJson(res, 404, { error: 'UNKNOWN_ACTION', reason: '只支持 GET /api/access/deploy、/api/access/deploy/state、/api/access/deploy/plan?route=<id>', jobs: service.jobs() })
    }
    if (req.method !== 'POST') {
      res.setHeader('allow', 'GET, HEAD, POST')
      return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED', reason: '只有 GET（读部署状态）和 POST（部署/取消/预检）' })
    }
    readJsonBody(req).then(async function (body) {
      const routeId = String(body.route || body.routeId || body.id || '').trim()
      const action = String(body.action || 'deploy')
      try {
        if (action === 'cancel') {
          if (!routeId) return sendJson(res, 400, { error: 'BAD_REQUEST', detail: 'cancel 需要 route' })
          await service.cancel(routeId)
          // 契约：cancel 之后状态回 idle，不留在 failed
          return sendJson(res, 200, deployStatusOf(service, routeId))
        }
        if (action === 'plan' || body.dryRun === true) {
          return sendJson(res, 200, { plan: await service.plan(routeId), jobs: service.jobs() })
        }
        if (!routeId) {
          return sendJson(res, 400, {
            error: 'BAD_REQUEST',
            reason: '请求体缺少 route（或 routeId）。可一键部署的线路：' + service.deployable.join(' / '),
            deployable: service.deployable,
            jobs: service.jobs(),
          })
        }
        // 幂等：同一 route 已有在飞的 start，直接回当前状态，不产生第二个进程/第二份下载
        const inflight = deployStarts.get(routeId)
        if (action === 'start' || action === 'deploy') {
          if (inflight) {
            return sendJson(res, 200, Object.assign(deployStatusOf(service, routeId), { alreadyRunning: true }))
          }
          if (service.jobFor(routeId)) {
            return sendJson(res, 200, Object.assign(deployStatusOf(service, routeId), { alreadyRunning: true }))
          }
        }
        // 下载确认只认显式 true；下载地址永远由宿主按平台算，请求体不能改（防 SSRF）。
        const task = service.deploy(routeId, {
          confirmDownload: body.confirmDownload === true || body.confirm === true,
          hostname: body.hostname ? String(body.hostname) : '',
          tunnelName: body.tunnelName ? String(body.tunnelName) : '',
        })
        deployStarts.set(routeId, task)
        const result = await task.finally(function () {
          if (deployStarts.get(routeId) === task) deployStarts.delete(routeId)
        })
        const status = result.code === 'UNKNOWN_ROUTE' ? 404 : 200
        note('DEPLOY ' + routeId + ' ok=' + (result.ok === true) + ' code=' + (result.code || '-') +
          ' url=' + (result.url ? String(result.url).replace(/\?t=.*$/, '?t=[redacted]') : '-'))
        // 契约形状优先（stage/failureCode/...），原始 result 的字段一并带上，老面板不会丢信息
        return sendJson(res, status, Object.assign({}, deployStatusOf(service, routeId), result, { jobs: service.jobs(), last: service.last() }))
      } catch (error) {
        note('DEPLOY_FAIL ' + routeId + ' ' + String(error.code || error.message))
        return sendJson(res, 400, {
          error: error.code || 'DEPLOY_FAILED',
          reason: String(error.message || '').slice(0, 240),
          jobs: service.jobs(),
        })
      }
    }).catch(function (error) {
      sendJson(res, 400, { error: 'BAD_REQUEST', reason: '请求体不是合法 JSON：' + String(error.message || '').slice(0, 120) })
    })
  }

  // ---- 线路开关（POST /api/access/routes，p13）--------------------------------
  // 写操作按 id 串行化：同一 id 的并发请求要么合并（目标一致），要么排队（目标相反），
  // 不会出现 start()/stop() 交叉执行把监听打结。
  const toggles = new Map()

  function cardFor(id) {
    const service = entriesRef.current
    if (service) {
      const card = service.cards(false).find(function (item) { return item.id === id })
      if (card) return card
    }
    const route = registry.get(id)
    if (!route) return null
    const enabled = (function () { try { return route.enabled() === true } catch { return false } })()
    const status = (function () { try { return route.status() } catch (error) { return { up: false, detail: error.message } } })()
    let url = null
    try { url = enabled && route.entryUrl ? route.entryUrl() : null } catch {}
    return {
      id: route.id,
      title: route.title,
      enabled: enabled,
      url: url,
      reachable: status.up === true,
      latencyMs: null,
      reasonCode: enabled ? (status.up ? 'ok' : 'unknown') : 'not-installed',
      reasonText: String(status.detail || ''),
      depends: [],
      addressDynamic: route.addressDynamic === true,
      public: route.public === true,
      statusDetail: String(status.detail || ''),
    }
  }

  function entriesSummary() {
    const service = entriesRef.current
    if (!service) return null
    const snap = service.snapshot()
    return { counts: snap.counts, allDown: snap.allDown, cacheMs: snap.cacheMs, localhost: snap.localhost.url }
  }

  function humanToggleError(error) {
    const code = String((error && error.code) || 'ROUTE_ERROR')
    const detail = String((error && error.message) || '').slice(0, 240)
    if (code === 'ROUTE_DEP_MISSING') return { status: 409, reason: '这条线路的依赖还没装：' + detail + '。面板「一键连接」里有官方安装链接，装完再开。' }
    if (code === 'ROUTE_PORT_BUSY') return { status: 409, reason: '端口被别的程序占着：' + detail + '。先关掉占用者，或到配置里换端口。' }
    if (code === 'ROUTE_TIMEOUT') return { status: 409, reason: '启动超时：' + detail + '。等几秒重试，或看线路日志。' }
    if (code === 'ROUTE_CHILD_EXIT') return { status: 409, reason: '线路进程启动后又退出了：' + detail + '。看门狗会重试；也可以点「重新部署」。' }
    if (code === 'ROUTE_UNSUPPORTED') return { status: 409, reason: '当前平台/配置还不支持这条线路：' + detail }
    if (code === 'ROUTE_NOT_TOGGLEABLE') return { status: 409, reason: '这条线路的开关不由配置控制（第三方线路），请改它自己的配置后再试。' }
    return { status: 409, reason: '开关失败（' + code + '）：' + detail }
  }

  async function applyToggle(id, enabled) {
    const route = registry.get(id)
    const routeCfg = cfg.routes && cfg.routes[id]
    let configToggled = false
    if (routeCfg && typeof routeCfg === 'object' && 'enabled' in routeCfg) {
      // 线路的 enabled() 读的就是这份归一化配置，写回即刻生效
      routeCfg.enabled = enabled
      configToggled = true
    }
    if (enabled) {
      // 刻意不先问 enabled()：cloudflare 这类线路在 start() 之前解析不到二进制，enabled() 必然 false，
      // 先问就会把「依赖缺失」误报成「不可开关」。start() 按契约幂等，直接调。
      await route.start()
    } else {
      await route.stop()
    }
    const after = (function () { try { return route.enabled() === true } catch { return false } })()
    return { after: after, configToggled: configToggled }
  }

  async function runToggle(id, enabled) {
    const started = Date.now()
    const result = await applyToggle(id, enabled)
    if (result.after !== enabled) {
      const error = new Error('enabled() 仍然是 ' + result.after + '，配置写回没生效')
      error.code = 'ROUTE_NOT_TOGGLEABLE'
      throw error
    }
    // 第 4 条：开关成功后立刻重探一次，面板拿到的卡片就是新的
    try {
      if (entriesRef.current) await entriesRef.current.ensure(true)
    } catch (error) {
      note('ROUTE_TOGGLE refresh failed ' + error.message)
    }
    note('ROUTE_TOGGLE ' + id + '=' + enabled + ' took=' + (Date.now() - started) + 'ms')
    return { id: id, enabled: enabled, tookMs: Date.now() - started, configToggled: result.configToggled }
  }

  function enqueueToggle(id, enabled) {
    const current = toggles.get(id)
    if (current && current.target === enabled) return current.promise
    const base = current ? current.promise.catch(function () {}) : Promise.resolve()
    const promise = base.then(function () { return runToggle(id, enabled) })
    const record = { target: enabled, promise: promise }
    toggles.set(id, record)
    const clear = function () { if (toggles.get(id) === record) toggles.delete(id) }
    promise.then(clear, clear)
    return promise
  }

  function toggleRoute(req, res) {
    readJsonBody(req).then(function (body) {
      const id = String(body.id === undefined ? '' : body.id).trim()
      if (!id) {
        return sendJson(res, 400, { error: 'BAD_REQUEST', reason: '请求体缺少 id。可用的 id：' + registry.ids().join(' / ') })
      }
      if (typeof body.enabled !== 'boolean') {
        return sendJson(res, 400, { error: 'BAD_REQUEST', reason: 'enabled 必须显式传 true 或 false（收到：' + JSON.stringify(body.enabled) + '）' })
      }
      if (!registry.get(id)) {
        return sendJson(res, 404, { error: 'UNKNOWN_ROUTE', id: id, reason: '没有这条线路：' + id + '。已注册：' + registry.ids().join(' / ') })
      }
      enqueueToggle(id, body.enabled).then(function (result) {
        sendJson(res, 200, {
          ok: true,
          route: cardFor(id),
          toggled: { id: result.id, enabled: result.enabled, tookMs: result.tookMs, configToggled: result.configToggled },
          entries: entriesSummary(),
        })
      }).catch(function (error) {
        const verdict = humanToggleError(error)
        note('ROUTE_TOGGLE_FAIL ' + id + ' ' + String(error.code || error.message))
        sendJson(res, verdict.status, {
          error: String(error.code || 'ROUTE_ERROR'),
          reason: verdict.reason,
          route: cardFor(id),
          toggled: { id: id, enabled: body.enabled, ok: false },
        })
      })
    }).catch(function (error) {
      sendJson(res, 400, { error: 'BAD_REQUEST', reason: '请求体不是合法 JSON：' + String(error.message || '').slice(0, 120) })
    })
  }

  // ---- 日志尾巴 API（p19：GET /api/access/logs）---------------------------------
  function sendText(res, status, text, headers) {
    const body = Buffer.from(String(text), 'utf8')
    res.writeHead(status, Object.assign({
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': String(body.length),
      'x-robots-tag': 'noindex',
    }, headers || {}))
    res.end(body)
  }

  function logsApi(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('allow', 'GET, HEAD')
      return sendText(res, 405, 'METHOD_NOT_ALLOWED\n只有 GET /api/access/logs?route=<id>&limit=<n>\n')
    }
    const service = logsRef.current
    if (!service) return sendText(res, 503, 'LOGS_UNAVAILABLE\n宿主还没装配日志服务\n')
    const ip = (req.socket && req.socket.remoteAddress) || 'unknown'
    const verdict = service.allow(ip)
    if (!verdict.ok) {
      return sendText(res, 429, 'LOGS_RATE_LIMITED\n同一 IP 每分钟最多 ' + service.limits.perMinute + ' 次，请 ' + verdict.retryAfter + ' 秒后再试\n', {
        'retry-after': String(verdict.retryAfter),
      })
    }
    // route 缺省给 gateway（面板总会带上，但手敲 curl 时更友好）
    const routeId = String(url.searchParams.get('route') || 'gateway')
    const result = service.tail(routeId, url.searchParams.get('limit'))
    if (!result.ok) {
      return sendText(res, 404, 'LOGS_UNSUPPORTED\n没有这条线路的日志：' + routeId + '\n可用：' + result.known.join(' / ') + '\n')
    }
    note('LOGS tail route=' + routeId + ' lines=' + result.lines + ' source=' + result.source)
    return sendText(res, 200, result.text, { 'x-logs-source': result.source, 'x-logs-lines': String(result.lines) })
  }

  // ---- 面板 API ---------------------------------------------------------------
  function accessApi(req, res, url) {
    if (req.method === 'POST') return toggleRoute(req, res)
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('allow', 'GET, HEAD, POST')
      return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED', reason: '只有 GET（读线路表）和 POST（开关线路）' })
    }
    const withProbe = url.searchParams.get('probe') === '1'
    const build = function (timings) {
      const list = annotate(routeList()).map(function (item) {
        const timing = timings && timings.find(function (t) { return t.id === item.id })
        return Object.assign({}, item, {
          latencyMs: timing && timing.ok ? timing.ms : null,
          probeError: timing && !timing.ok ? timing.error : null,
        })
      })
      return {
        plugin: 'dsh-web-remote',
        contract: 1,
        target: { port: state.targetPort, authority: state.authority, error: state.lastDiscoverError || null },
        // 面板首屏要用：网关自己的监听（不是 DSH 的端口）+ 局域网 IPv4（探测不到时省略）
        snapshot: (function () {
          // F4：内网地址只认 RFC1918 物理网卡（排除 Tailscale 100.64/10 与虚拟网卡），选不到就不给
          const lanInfo = selectLanAddress()
          return {
            gateway: { host: host, port: port },
            lan: lanInfo.ip ? { ip: lanInfo.ip, iface: lanInfo.iface || null, source: lanInfo.source || 'auto' } : null,
            lanHint: lanInfo.ip ? '' : (lanInfo.hint || ''),
            target: { port: state.targetPort, authority: state.authority },
          }
        })(),
        key: { configured: keys.source !== 'generated', source: keys.source },
        auth: authRef.current ? authRef.current.snapshot() : null,
        entries: entriesRef.current ? entriesRef.current.snapshot() : null,
        routes: list,
        stats: Object.assign({}, stats, { startedAt: state.startedAt }),
      }
    }
    const send = function (payload) {
      const body = Buffer.from(JSON.stringify(payload), 'utf8')
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': String(body.length) })
      res.end(body)
    }
    if (!withProbe) return send(build(null))
    selectFastest(registry.list(), {
      probe: function (route, probeUrl, timeoutMs) { return probeHttp(probeUrl, timeoutMs) },
      timeoutMs: 2500,
    }).then(function (result) { send(Object.assign(build(result.timings), { selection: result })) })
      .catch(function (error) { send(Object.assign(build(null), { selectionError: error.message })) })
  }

  // ---- WebSocket --------------------------------------------------------------
  function acceptKey(key) {
    return crypto.createHash('sha1').update(String(key) + WS_GUID).digest('base64')
  }

  function encodeFrame(opcode, payload, rsv1) {
    const len = payload.length
    let header
    if (len < 126) {
      header = Buffer.alloc(2)
      header[1] = len
    } else if (len < 65536) {
      header = Buffer.alloc(4)
      header[1] = 126
      header.writeUInt16BE(len, 2)
    } else {
      header = Buffer.alloc(10)
      header[1] = 127
      header.writeBigUInt64BE(BigInt(len), 2)
    }
    header[0] = 0x80 | (rsv1 ? 0x40 : 0) | (opcode & 0x0f)
    return Buffer.concat([header, payload])
  }

  function deflateMessage(buffer) {
    const out = zlib.deflateRawSync(buffer, { finishFlush: zlib.constants.Z_SYNC_FLUSH })
    return out.length >= 4 ? out.subarray(0, out.length - 4) : out
  }

  function inflateMessage(buffer) {
    return zlib.inflateRawSync(buffer, { finishFlush: zlib.constants.Z_SYNC_FLUSH })
  }

  function compressionUsable() {
    return cfg.compress && cfg.compress.wsThresholdBytes >= 0 && Date.now() > compressDisabledUntil && typeof WebSocket === 'function'
  }

  function noteCompress(ok) {
    if (ok) { compressFails = 0; return }
    compressFails += 1
    if (compressFails >= 3 && cfg.compress) {
      compressDisabledUntil = Date.now() + 60000
      compressFails = 0
      stats.compressBreaks += 1
      note('WS COMPRESS_BREAKER off for 60s')
    }
  }

  function tunnelRaw(req, socket, head) {
    const upstream = net.connect({ port: state.targetPort, host: cfg.dsh.host, keepAlive: true }, function () {
      upstream.setNoDelay(true)
      socket.setNoDelay(true)
      socket.setKeepAlive(true, 30000)
      const headers = forwardHeaders(req)
      // DSH 的 WS 也要鉴权；raw 通道之前漏了这行，浏览器不带扩展头时会被 401 断开
      try {
        const authority = state.authority || (cfg.dsh.host + ':' + String(state.targetPort))
        headers.cookie = dshCookie(authority)
      } catch (e) {}
      headers.connection = 'Upgrade'
      headers.upgrade = req.headers.upgrade || 'websocket'
      let raw = req.method + ' ' + req.url + ' HTTP/1.1\r\n'
      for (const key of Object.keys(headers)) {
        const value = headers[key]
        if (value === undefined) continue
        if (Array.isArray(value)) for (const item of value) raw += key + ': ' + item + '\r\n'
        else raw += key + ': ' + value + '\r\n'
      }
      upstream.write(raw + '\r\n')
      if (head && head.length) upstream.write(head)
      upstream.pipe(socket)
      socket.pipe(upstream)
    })
    upstream.on('error', function (e) { try { note('WS_RAW_UP_ERR ' + String((e && e.message) || e).slice(0, 100)) } catch (e2) {} ; socket.destroy() })
    socket.on('error', function () { upstream.destroy() })
    socket.on('close', function () { upstream.destroy() })
  }

  function tunnelCompressed(req, socket, head) {
    const url = 'ws://' + cfg.dsh.host + ':' + state.targetPort + String(req.url || '/')
    const proto = String(req.headers['sec-websocket-protocol'] || '').split(',')[0].trim()
    let upstream
    try {
      // ws 的签名是 (url, protocols, options)；之前把 options 当 protocols 传，握手必然失败
      const wsOptions = { headers: { cookie: dshCookie(state.authority) }, handshakeTimeout: 8000 }
      upstream = proto ? new WebSocket(url, [proto], wsOptions) : new WebSocket(url, wsOptions)
    } catch (error) {
      note('WS COMPRESS_FAIL ' + error.message)
      socket.destroy()
      return
    }
    let closed = false
    const shutdown = function () {
      if (closed) return
      closed = true
      try { socket.destroy() } catch {}
      try { upstream.close() } catch {}
    }
    socket.setNoDelay(true)
    socket.setKeepAlive(true, 30000)
    let buffered = Buffer.alloc(0)
    let frags = []
    let fragOpcode = 0
    let fragCompressed = false
    let inBytes = 0
    let outBytes = 0
    let rawBytes = 0
    let messages = 0
    let counted = false
    const count = function () {
      if (counted) return
      counted = true
      stats.wsSessions += 1
      stats.wsUp += inBytes
    }
    const pump = function (opcode, payload, compressed) {
      let body = payload
      if (compressed) {
        try { body = inflateMessage(payload) } catch { note('WS INFLATE_FAIL'); shutdown(); return }
      }
      if (upstream.readyState !== 1) { shutdown(); return }
      try { upstream.send(opcode === 0x2 ? body : body.toString('utf8')) } catch { shutdown() }
    }
    const drain = function () {
      for (;;) {
        if (buffered.length < 2) return
        const b0 = buffered[0]
        const b1 = buffered[1]
        const fin = (b0 & 0x80) !== 0
        const rsv1 = (b0 & 0x40) !== 0
        const opcode = b0 & 0x0f
        const masked = (b1 & 0x80) !== 0
        let len = b1 & 0x7f
        let offset = 2
        if (len === 126) {
          if (buffered.length < 4) return
          len = buffered.readUInt16BE(2)
          offset = 4
        } else if (len === 127) {
          if (buffered.length < 10) return
          len = Number(buffered.readBigUInt64BE(2))
          offset = 10
        }
        const need = offset + (masked ? 4 : 0) + len
        if (buffered.length < need) return
        let payload = buffered.subarray(offset + (masked ? 4 : 0), need)
        if (masked) {
          const mask = buffered.subarray(offset, offset + 4)
          const copy = Buffer.allocUnsafe(len)
          for (let i = 0; i < len; i++) copy[i] = payload[i] ^ mask[i & 3]
          payload = copy
        }
        buffered = buffered.subarray(need)
        inBytes += len
        if (opcode === 0x8) { shutdown(); return }
        if (opcode === 0x9) { try { socket.write(encodeFrame(0xa, payload, false)) } catch {} continue }
        if (opcode === 0xa) continue
        if (opcode === 0x0) {
          frags.push(payload)
          if (fin) { const all = Buffer.concat(frags); frags = []; pump(fragOpcode, all, fragCompressed) }
          continue
        }
        fragOpcode = opcode
        fragCompressed = rsv1
        if (fin) { pump(opcode, payload, rsv1); frags = [] } else frags = [payload]
      }
    }
    upstream.addEventListener('open', function () {
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        'Sec-WebSocket-Accept: ' + acceptKey(req.headers['sec-websocket-key']) + '\r\n' +
        (proto ? 'Sec-WebSocket-Protocol: ' + proto + '\r\n' : '') +
        'Sec-WebSocket-Extensions: permessage-deflate; server_no_context_takeover; client_no_context_takeover\r\n\r\n')
      if (head && head.length) { buffered = Buffer.concat([buffered, head]); drain() }
      socket.on('data', function (chunk) { buffered = Buffer.concat([buffered, chunk]); drain() })
    })
    upstream.addEventListener('message', function (event) {
      const isText = typeof event.data === 'string'
      let payload
      if (isText) payload = Buffer.from(event.data, 'utf8')
      else if (event.data instanceof ArrayBuffer) payload = Buffer.from(event.data)
      else if (ArrayBuffer.isView(event.data)) payload = Buffer.from(event.data.buffer, event.data.byteOffset, event.data.byteLength)
      else { note('WS UNSUPPORTED_FRAME'); return }
      let body = payload
      let rsv1 = false
      const threshold = cfg.compress.wsThresholdBytes
      if (payload.length >= threshold) {
        try {
          const packed = deflateMessage(payload)
          const ratio = payload.length ? packed.length / payload.length : 1
          if (packed.length < payload.length && ratio <= cfg.compress.minGainRatio) { body = packed; rsv1 = true }
        } catch { body = payload; rsv1 = false }
      }
      outBytes += body.length
      rawBytes += payload.length
      // 下行字节实时累加：面板与自测在流未关闭时就要能算压缩比
      stats.wsDown += body.length
      stats.wsRawDown += payload.length
      messages += 1
      try { socket.write(encodeFrame(isText ? 0x1 : 0x2, body, rsv1)) } catch { shutdown() }
    })
    const startedAt = Date.now()
    upstream.addEventListener('close', function () {
      const life = Date.now() - startedAt
      const ratio = outBytes ? Math.round((rawBytes / outBytes) * 100) / 100 : 0
      note('WS close compr in=' + inBytes + ' out=' + outBytes + ' rawout=' + rawBytes + ' ratio=' + ratio + ' msgs=' + messages + ' life=' + life)
      noteCompress(outBytes > 0 || life < 1500 || life > 8000)
      count()
      shutdown()
    })
    upstream.addEventListener('error', function (event) { note('WS COMPRESS_UP_ERROR ' + (event && event.message ? event.message : 'error')); shutdown() })
    socket.on('error', shutdown)
    socket.on('close', function () { count(); shutdown() })
  }

  function upgrade(requireKey) {
    return function (req, socket, head) {
      let allowed = !requireKey
      if (!allowed) {
        if (authorized(req)) allowed = true
        else {
          const url = new URL(req.url || '/', 'http://gw.invalid')
          const token = url.searchParams.get('t')
          if (token && cfg.access.handoff.enabled && handoff.verify(token, null)) allowed = true
        }
      }
      if (!allowed) { note('WS DENY ' + String(req.url).slice(0, 80)); socket.destroy(); return }
      if (!state.targetPort) { socket.destroy(); return }
      const extensions = String(req.headers['sec-websocket-extensions'] || '')
      // 上游需要鉴权 cookie，而 Node 内置 WebSocket 不支持自定义 headers →
      // 压缩通道拿不到 cookie 会被 DSH 拒绝（日志里的 COMPRESS_UP_ERROR）。
      // 所以默认走 raw 通道（能注入 cookie），压缩需显式开启 cfg.compress.wsUpstreamAuth=false。
      if (compressionUsable() && /permessage-deflate/i.test(extensions) && cfg.compress && cfg.compress.wsUpstreamAuth === false) {
        note('WS compress ' + String(req.url).slice(0, 60) + ' target=' + state.targetPort)
        tunnelCompressed(req, socket, head)
        return
      }
      note('WS raw ' + String(req.url).slice(0, 60) + ' target=' + state.targetPort)
      tunnelRaw(req, socket, head)
    }
  }

  // ---- 请求入口 ---------------------------------------------------------------
  // 客户端选路页：按优先级在手机侧探测，谁先通用谁
  const ROUTE_PRIORITY = { lan: 0, 'tailnet-direct': 1, cloudflare: 2, 'tailnet-funnel': 3, frp: 4 }
  function priorityCandidates(timings, currentHost) {
    const list = (timings || []).filter(function (t) { return t && t.ok && t.url })
    list.sort(function (a, b) {
      const ra = ROUTE_PRIORITY[a.id] === undefined ? 9 : ROUTE_PRIORITY[a.id]
      const rb = ROUTE_PRIORITY[b.id] === undefined ? 9 : ROUTE_PRIORITY[b.id]
      if (ra !== rb) return ra - rb
      return (a.ms || 9999) - (b.ms || 9999)
    })
    return list.filter(function (t) {
      try { return new URL(t.url).host.toLowerCase() !== String(currentHost || '').toLowerCase() } catch (e) { return false }
    })
  }

  // 实时候选：不从过期探测结果里取，而是每次请求现算（Cloudflare 地址可能刚变）
  function buildLiveCandidates(req, keyValue) {
    const out = []
    const hostHeader = String((req && req.headers && req.headers.host) || '').toLowerCase()
    const hostOnly = hostHeader.split(':')[0]
    try {
      const lanCfg = (cfg.routes && cfg.routes.lan) || {}
      const lanPort = Number(lanCfg.port) || 41793
      const lan = lanFallback({ key: keyValue, lanPort: lanPort }) || ''
      if (lan) out.push({ id: 'lan', url: lan })
    } catch (e) {}
    if (/\.ts\.net$/.test(hostOnly)) {
      out.push({ id: 'tailnet-direct', url: 'https://' + hostOnly + ':8443/' })
    }
    const dirs = [cfg.__stateDir, path.join(os.homedir(), '.dsh', 'dsh-web-remote'), 'D:/dsh-home/dsh-web-remote'].filter(Boolean)
    if (!out.some(function (x) { return x.id === 'lan' })) {
      try {
        const nets = os.networkInterfaces()
        let ip = ''
        for (const name of Object.keys(nets)) {
          if (/tailscale|wireguard|utun|tun|tap|vmware|vethernet|vbox|docker|wsl|loopback|br-/i.test(name)) continue
          for (const info of nets[name] || []) {
            if (info.family !== 'IPv4' || info.internal) continue
            if (!/^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(info.address)) continue
            ip = info.address
            break
          }
          if (ip) break
        }
        if (ip) out.unshift({ id: 'lan', url: 'http://' + ip + ':41794' + (keyValue ? '/?k=' + encodeURIComponent(keyValue) : '/') })
      } catch (e) {}
    }
    for (const d of dirs) {
      try {
        const cfUrl = String(fs.readFileSync(path.join(d, 'primary.txt'), 'utf8')).trim()
        if (/^https?:\/\//.test(cfUrl)) { out.push({ id: 'cloudflare', url: cfUrl }); break }
      } catch (e) {}
    }
    out.push({ id: 'funnel', url: '?stay=1', fallback: true })
    return out
  }

  function serveChooser(res, cands, keyValue) {
    const META = {
      lan: { label: '局域网', note: '手机和电脑在同一个 Wi-Fi 时最快；在外面用流量打不开' },
      'tailnet-direct': { label: 'Tailscale 直连', note: '手机装了 Tailscale 并登录同一账号才可用，速度最快' },
      cloudflare: { label: 'Cloudflare 隧道', note: '用蜂窝网络时通常最快；地址由电脑自动维护' },
      funnel: { label: 'Tailscale 公网（兜底）', note: '最慢但最稳，就是你现在进的这条；选它等于不换线路' },
    }
    const list = (cands || []).map(function (c) {
      let url = c.url
      if (keyValue && url.indexOf('k=') === -1) url += (url.indexOf('?') === -1 ? '?' : '&') + 'k=' + encodeURIComponent(keyValue)
      const meta = META[c.id] || { label: c.id, note: '' }
      return { id: c.id, label: meta.label, note: meta.note, url: url, fallback: Boolean(c.fallback) }
    })
    const payload = JSON.stringify(list)
    const html = `<!doctype html><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>进入 DSH</title>
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="DSH">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="theme-color" content="#151517">
<link rel="manifest" href="/app.webmanifest">
<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="icon" type="image/png" sizes="192x192" href="/icon-192.png">
<style>
  :root{color-scheme:dark}
  body{margin:0;padding:22px 18px 40px;background:#151517;color:#e8e8ea;font:15px/1.65 system-ui,-apple-system,"Segoe UI",sans-serif}
  h1{margin:0 0 4px;font-size:19px;letter-spacing:.2px}
  .sub{margin:0 0 18px;font-size:13px;opacity:.6}
  .auto{display:block;width:100%;padding:16px;border:0;border-radius:14px;background:#3b82f6;color:#fff;
        font-size:16px;font-weight:700;letter-spacing:.3px;cursor:pointer}
  .auto:disabled{opacity:.65;cursor:default}
  .status{margin:10px 2px 20px;font-size:13px;min-height:20px;opacity:.85}
  .row{display:block;width:100%;text-align:left;margin:0 0 10px;padding:13px 15px;border-radius:12px;
       border:1px solid #2f2f36;background:#1c1c21;color:inherit;font:inherit;cursor:pointer}
  .row:active{background:#24242b}
  .row b{display:block;font-size:15px;margin-bottom:3px}
  .row span{display:block;font-size:12.5px;opacity:.62;line-height:1.5}
  .row.off{opacity:.45;cursor:default}
  .warn{margin:0 0 16px;padding:11px 13px;border-radius:12px;border:1px solid #6b4b1f;background:#241d12}
  .warn b{display:block;font-size:13px;color:#fbbf24;margin-bottom:4px}
  .warn span{display:block;font-size:12.5px;opacity:.72;line-height:1.6}
  .tip{margin-top:18px;padding:12px 14px;border:1px solid #2f2f36;border-radius:12px;background:#191920}
  .tip b{display:block;font-size:13px;margin-bottom:5px}
  .tip span{display:block;font-size:12.5px;opacity:.7;line-height:1.6}
  .foot{margin-top:18px;font-size:12.5px;opacity:.6}
  .foot a{color:#60a5fa;text-decoration:none}
</style>
<h1>进入 DSH</h1>
<p class="sub">推荐直接点下面的「自动选择」；也可以按你的网络情况手动挑一条。</p>
<div class="warn"><b>要存到主屏幕，就在这一页存</b><span>此时地址栏是固定地址（ts.net）；一旦点了下面的线路进入 DSH，地址会变，那时候再「添加到主屏幕」存的就是临时地址，下次可能打不开。</span></div>
<button id="auto" class="auto">自动选择（推荐）</button>
<div id="status" class="status">点一下就开始，约 1 秒内出结果。</div>
<div id="list"></div>
<div class="tip" id="tip">
  <b>存到手机主屏幕，下次一点就开</b>
  <span id="tipios">iPhone：Safari 底部「分享」→「添加到主屏幕」→ 添加</span>
  <span id="tipandroid">Android：浏览器右上「⋮」→「添加到主屏幕 / 安装应用」</span>
</div>
<p class="foot">都不合适？<a href="?stay=1">直接用当前这条线路打开</a></p>
<script>
(function () {
  var ua = navigator.userAgent || '';
  var ios = document.getElementById('tipios'), and = document.getElementById('tipandroid');
  if (/iPhone|iPad|iPod/i.test(ua)) { if (and) and.style.display = 'none'; }
  else { if (ios) ios.style.display = 'none'; }
})();
var C = ${payload};
var st = document.getElementById('status');
var auto = document.getElementById('auto');
var box = document.getElementById('list');

C.forEach(function (c) {
  var b = document.createElement('button');
  b.className = 'row';
  b.innerHTML = '<b>' + c.label + '</b><span>' + (c.note || '') + '</span>';
  b.onclick = function () { st.textContent = '正在打开 ' + c.label + ' …'; location.replace(c.url); };
  box.appendChild(b);
});

function probe(url) {
  return new Promise(function (resolve) {
    var ctl = new AbortController();
    var t = setTimeout(function () { ctl.abort(); resolve(false); }, 900);
    fetch(url + (url.indexOf('?') >= 0 ? '&' : '?') + '_probe=1', { mode: 'no-cors', cache: 'no-store', signal: ctl.signal })
      .then(function () { clearTimeout(t); resolve(true); })
      .catch(function () { clearTimeout(t); resolve(false); });
  });
}

auto.onclick = function () {
  if (!C.length) { st.textContent = '电脑还没准备好任何线路，先用当前这条打开吧。'; return; }
  auto.disabled = true;
  st.textContent = '正在同时测试 ' + C.length + ' 条线路…';
  var real = C.filter(function (c) { return !c.fallback; });
  Promise.all(real.map(function (c) { return probe(c.url).then(function (ok) { return { c: c, ok: ok }; }); }))
    .then(function (rs) {
      var hit = rs.filter(function (r) { return r.ok; })[0];
      if (hit) { st.textContent = '已选中：' + hit.c.label + '，正在打开…'; location.replace(hit.c.url); return; }
      var fb = C.filter(function (c) { return c.fallback; })[0];
      st.textContent = '自动测试都没通，改用兜底线路…';
      if (fb) { location.replace(fb.url); return; }
      auto.disabled = false;
      st.textContent = '所有线路都没通，请手动选一条。';
    });
};
</script>`
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    res.end(html)
  }

  function handler(requireKey) {
    return function (req, res) {
      applyCors(req, res)
      res.__acceptGzip = /gzip/i.test(String(req.headers['accept-encoding'] || ''))
      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }
      // ---- 一屏向导：状态 / 动作 / 唯一入口 ----
      {
        const rawPath = String(req.url || '').split('?')[0]
        if (rawPath === '/api/access/jobs') {
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify({ jobs: listJobs() }))
          return
        }
        if (rawPath === '/api/access/chooser.json') {
          const chHost = String(req.headers.host || '').toLowerCase()
          Promise.resolve()
            .then(function () { return (rootPick.at && Date.now() - rootPick.at < 15000) ? null : refreshRootPick() })
            .then(function () {
              const cands = buildLiveCandidates(req, keys && keys.value).map(function (c) {
                let url = c.url
                if (url.indexOf('k=') === -1) url += (url.indexOf('?') === -1 ? '?' : '&') + 'k=' + encodeURIComponent(keys.value)
                return { id: c.id, url: url }
              })
              res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
              res.end(JSON.stringify({ candidates: cands }))
            })
            .catch(function (e) { res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: String((e && e.message) || e) })) })
          return
        }
        const stateDir = process.env.DSH_WEB_REMOTE_STATE || cfg.__stateDir || path.join(os.homedir(), '.dsh', 'dsh-web-remote')
        const gwPort = cfg.gateway.port
        const dirFromQuery = String((new URL('http://x' + String(req.url || ''))).searchParams.get('dir') || '')
        // ROUTE_SELECT: 按后台探测结果 302 到最快线路（?stay=1 / ?k= / ?t= 跳过；localhost 不参与）。
        // 探测在 refreshRootPick() 里每 15 s 跑一次并缓存，请求路径上不做 IO；跳过一次后 8 s 内不再跳，避免两条线路互踢。
        if ((rawPath === '/' || rawPath === '') && req.method === 'GET' && (!requireKey || authorized(req) || panelTrusted(req)) &&
            !/[?&]stay=1/.test(String(req.url || '')) && !/[?&]k=/.test(String(req.url || '')) && !/[?&]t=/.test(String(req.url || ''))) {
          const hostHeader = String(req.headers.host || '').toLowerCase()
          const accept = String(req.headers.accept || '')
          const isLocal = /^(127\.0\.0\.1|localhost|\[::1\])(:|$)/.test(hostHeader)
          const wantsHtml = !accept || accept.indexOf('text/html') >= 0
          const hop = /(?:^|;\s*)dsh-route-hop=(\d+)/.exec(String(req.headers.cookie || ''))
          const cooled = hop ? Date.now() - Number(hop[1]) < 8000 : false
          // funnel/隧道会把 Host 改写成 127.0.0.1，靠 Host 判公网不可靠；
          // 只要不是面板 API、且客户端要 HTML，就先给选路页（本机 8 秒冷却避免来回跳）。
          // 默认直达 DSH；只有显式 ?pick=1 才出现选路页（调试用）
          if (wantsHtml && !cooled && /[?&]pick=1/.test(String(req.url || ''))) {
            if (!rootPick.at || Date.now() - rootPick.at > 15000) refreshRootPick()
            const cands = buildLiveCandidates(req, keys && keys.value)
            // 候选为空也要给页面：页面自己会 fallback 到 ?stay=1，不会白屏
            serveChooser(res, cands, keys.value)
            return
            const chosen = pickForClient(rootPick.timings, hostHeader)
            const target = chosen && chosen.url ? parseEntry(chosen.url) : null
            if (target && target.host.toLowerCase() !== hostHeader) {
              res.writeHead(302, {
                location: rootPick.entry,
                'cache-control': 'no-store',
                'referrer-policy': 'no-referrer',
                'set-cookie': 'dsh-route-hop=' + Date.now() + '; Max-Age=8; Path=/; SameSite=Lax',
              })
              res.end()
              return
            }
          }
        }
        // 旧实现（保留但不生效：routeList() 的元素没有 url/reachable 字段，pickFastest 恒为 null）
        if ((rawPath === '/' || rawPath === '') && req.method === 'GET' && (!requireKey || authorized(req)) && !/[?&]stay=1/.test(String(req.url || '')) && !/[?&]k=/.test(String(req.url || ''))) {
          let best = null
          try { best = pickFastest(routeList()) } catch (e) { best = null }
          if (best && best.url) { res.writeHead(302, { location: best.url, 'cache-control': 'no-store' }); res.end(); return }
        }
        // ---- 卡片模型 / 阶段推进 / 配置下载 ----
        if (rawPath === '/api/access/cards' && req.method === 'GET') {
          const cardsDeps = {
            stateDir: stateDir,
            key: keys && keys.value,
            lanIp: function () { const b = lanBase(); const m = /^http:\/\/([^:]+)/.exec(b || ''); return m ? m[1] : '' },
            lanPort: Number(cfg.routes && cfg.routes.lan && cfg.routes.lan.port) || 0,
            lanListening: Boolean(cfg.routes && cfg.routes.lan && cfg.routes.lan.enabled),
            tailscale: tailscaleState(),
            frp: Object.assign({}, (cfg.routes && cfg.routes.frp) || {}, { running: false }),
            worker: (cfg.routes && cfg.routes.worker) || {},
            relay: { port: Number(cfg.routes && cfg.routes.relay && cfg.routes.relay.port) || 41901, listening: relayListening },
          }
          const body = { ok: true, cards: buildCards(cardsDeps), vendorDir: vendorDirOf(stateDir) }
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify(body))
          return
        }
        if (rawPath.indexOf('/api/access/card/') === 0) {
          const rest = rawPath.slice('/api/access/card/'.length)
          const seg = rest.split('/')
          const cardId = seg[0]
          const op = seg[1] || ''
          if (op === 'download') {
            const q = new URL('http://x' + String(req.url || '')).searchParams
            const out = downloadPayload(cardId, q.get('file') || '', { stateDir: stateDir, lanIp: function () {}, lanPort: cfg.routes && cfg.routes.lan && cfg.routes.lan.port, key: keys && keys.value, frp: cfg.routes && cfg.routes.frp, tailscale: tailscaleState() })
            if (!out.ok) { res.writeHead(404, { 'content-type': 'application/json' }); res.end(JSON.stringify(out)); return }
            res.writeHead(200, {
              'content-type': out.contentType,
              'content-disposition': 'attachment; filename="' + out.filename + '"',
              'cache-control': 'no-store',
            })
            res.end(out.body)
            return
          }
          let raw2 = ''
          req.on('data', function (c) { raw2 += c })
          req.on('end', function () {
            let fields = {}
            try { fields = JSON.parse(raw2 || '{}').fields || {} } catch (e) {}
            Promise.resolve()
              .then(function () { return runCardOp(cardId, fields, { stateDir: stateDir, cfg: cfg, keys: keys, startRelay: startRelayOnce }) })
              .then(function (out) {
                // 需要用户登录/填 token 属于"待办"，不是"报错"，一律 200 让面板按提示样式展示
                const soft = out.code === 'NEED_LOGIN' || out.code === 'NEED_CONFIG' || out.code === 'NEED_ACCOUNT' || out.code === 'NEED_RESTART'
                res.writeHead(out.ok === false && !soft ? 400 : 200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
                res.end(JSON.stringify(out))
              })
              .catch(function (e) {
                res.writeHead(500, { 'content-type': 'application/json' })
                res.end(JSON.stringify({ ok: false, code: 'CARD_OP_FAILED', message: String((e && e.message) || e) }))
              })
          })
          return
        }
        if (rawPath === '/api/access/bootstrap' && req.method === 'GET') {
          Promise.resolve()
            .then(function () { return bootstrapState({ stateDir: stateDir, port: gwPort, dir: dirFromQuery, funnelPort: rootPick.funnelPort, lanPort: (cfg.routes && cfg.routes.lan && cfg.routes.lan.enabled) ? (Number(cfg.routes.lan.port) || 0) : 0, key: keys && keys.value }) })
            .then(function (body) { res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)) })
            .catch(function (e) { res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: String((e && e.message) || e) })) })
          return
        }
        if (rawPath.indexOf('/api/access/bootstrap/') === 0 && req.method === 'POST') {
          const act = rawPath.slice('/api/access/bootstrap/'.length)
          Promise.resolve()
            .then(function () {
              const q = new URL('http://x' + String(req.url || '')).searchParams
              return bootstrapAction(act, {
                stateDir: stateDir, port: gwPort,
                dir: q.get('dir') || '',
                mirror: q.get('mirror') || '',
                funnelPort: rootPick.funnelPort, lanPort: (cfg.routes && cfg.routes.lan && cfg.routes.lan.enabled) ? (Number(cfg.routes.lan.port) || 0) : 0, key: keys && keys.value,
              })
            })
            .then(function (out) { res.writeHead(out.ok ? 200 : 400, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(out)) })
            .catch(function (e) { res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: String((e && e.message) || e) })) })
          return
        }
      }
      // ---- Service Worker：让主屏幕打开时先用本地缓存渲染，再后台更新 ----
      if (String(req.url || '').split('?')[0] === '/sw.js') {
        const swCode = [
          "const CACHE='wr-v5';",
          "self.addEventListener('install',e=>{self.skipWaiting();e.waitUntil(caches.open(CACHE).then(c=>c.add('/').catch(()=>{})).catch(()=>{}))});",
          "self.addEventListener('activate',e=>{e.waitUntil((async()=>{const ks=await caches.keys();await Promise.all(ks.filter(k=>k!==CACHE).map(k=>caches.delete(k)));await self.clients.claim()})())});",
          "self.addEventListener('fetch',e=>{const req=e.request;if(req.method!=='GET')return;const u=new URL(req.url);if(u.origin!==location.origin)return;",
          "const isAsset=u.pathname.indexOf('/assets/')===0;",
          "const isNav=req.mode==='navigate';",
          "if(isAsset){e.respondWith((async()=>{const c=await caches.open(CACHE);const hit=await c.match(req);if(hit)return hit;const r=await fetch(req);if(r&&r.ok){try{await c.put(req,r.clone())}catch(err){}}return r})());return}",
          "if(isNav){e.respondWith((async()=>{const c=await caches.open(CACHE);try{const ctl=new AbortController();const t=setTimeout(()=>ctl.abort(),2500);const r=await fetch(req,{signal:ctl.signal});clearTimeout(t);if(r&&r.ok){try{await c.put(req,r.clone())}catch(err){}}return r}catch(err){const hit=await c.match(req);if(hit)return hit;return fetch(req)}})())}",
          "});",
        ].join('')
        res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' })
        res.end(swCode)
        return
      }
      // ---- 轻量探活端点：只证明"这条线路通"，不碰上游 ----
      if (String(req.url || '').split('?')[0] === '/__probe') {
        res.writeHead(204, { 'cache-control': 'no-store', 'access-control-allow-origin': '*' })
        res.end()
        return
      }
      // ---- /assets 内存缓存：换域名/清缓存/新设备时不必回源，直接从内存吐 ----
      if (req.method === 'GET') {
        const cp = String(req.url || '').split('?')[0]
        if (cp.indexOf('/assets/') === 0) {
          const hit = ASSET_CACHE.get(cp)
          if (hit) {
            // 命中缓存：带上 ETag，客户端再请求同一文件时直接 304（0 字节）
            const etag = hit.etag || ('"wr-' + String(hit.buf.length) + '"')
            if (String(req.headers['if-none-match'] || '') === etag) {
              res.writeHead(304, { etag: etag, 'cache-control': 'public, max-age=315360000, immutable' })
              res.end()
              return
            }
            // 缓存里可能是 gzip 过的字节：必须带上 content-encoding，否则浏览器把压缩流当 JS 解析 → 白屏
            let buf = hit.buf
            const isGzip = buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b
            const h2 = { 'content-type': hit.type, 'cache-control': 'public, max-age=315360000, immutable' }
            if (isGzip) {
              if (res.__acceptGzip) h2['content-encoding'] = 'gzip'
              else { try { buf = zlib.gunzipSync(buf) } catch (e) {} }
            }
            h2['etag'] = etag
            h2['content-length'] = String(buf.length)
            res.writeHead(200, h2)
            res.end(buf)
            return
          }
        }
      }
      // ---- 主屏幕图标 / PWA 清单 ----
      {
        const p2 = String(req.url || '').split('?')[0]
        const iconMap = { '/icon-192.png': 'icon-192.png', '/icon-512.png': 'icon-512.png', '/icon-180.png': 'icon-180.png', '/apple-touch-icon.png': 'icon-180.png', '/apple-touch-icon-precomposed.png': 'icon-180.png' }
        if (iconMap[p2]) {
          // 主屏幕图标直接用 DSH 自己的图标（上游 /apple-touch-icon.png），保持一致
          const sendFallback = function () {
            const dirs2 = [cfg.__stateDir, path.join(os.homedir(), '.dsh', 'dsh-web-remote'), 'D:/dsh-home/dsh-web-remote'].filter(Boolean)
            for (const d of dirs2) {
              try {
                const buf = fs.readFileSync(path.join(d, iconMap[p2]))
                res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' })
                res.end(buf)
                return
              } catch (e) {}
            }
            res.writeHead(404, { 'content-type': 'text/plain' }); res.end('no icon')
          }
          if (!state.targetPort) return sendFallback()
          const up2 = http.request({ host: cfg.dsh.host, port: state.targetPort, path: '/apple-touch-icon.png', method: 'GET', timeout: 4000 }, function (r2) {
            if (r2.statusCode !== 200) { r2.resume(); return sendFallback() }
            const chunks = []
            r2.on('data', function (c) { chunks.push(c) })
            r2.on('end', function () {
              const buf = Buffer.concat(chunks)
              if (!buf.length) return sendFallback()
              res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' })
              res.end(buf)
            })
          })
          up2.on('error', sendFallback)
          up2.on('timeout', function () { try { up2.destroy() } catch (e) {} ; sendFallback() })
          up2.end()
          return
        }
        if (p2 === '/app.webmanifest') {
          const manifest = {
            name: 'DSH web remote', short_name: 'DSH', start_url: '/?stay=1', display: 'standalone',
            background_color: '#151517', theme_color: '#151517',
            icons: [
              { src: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' },
              { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
              { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
            ],
          }
          res.writeHead(200, { 'content-type': 'application/manifest+json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify(manifest))
          return
        }
      }
      // 面板 iframe 用：插件网关自带的只读控制台（无二维码，只有可复制的地址）
      if ((req.url || '').split('?')[0] === '/console') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
        res.end(CONSOLE_HTML)
        return
      }
      const started = Date.now()
      const counter = countDown(res)
      res.on('finish', function () { access(req, res, started, counter.out, res.__gwMark) })
      let url
      try { url = new URL(req.url || '/', 'http://gw.invalid') } catch { return deny(res, 400, 'bad request') }
      const pathname = url.pathname

      if (pathname === '/ping') {
        const body = 'pong'
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'content-length': String(body.length), 'cache-control': 'no-store' })
        return res.end(body)
      }
      if (requireKey && gate(req, res)) return
      if (pathname === '/go') return goPage(req, res)
      if (pathname === '/api/access/routes') return accessApi(req, res, url)
      if (pathname === '/api/access/auth-state' || pathname.indexOf('/api/access/auth/') === 0) return authApi(req, res, url)
      if (pathname === '/api/access/entries' || pathname === '/api/access/pair') return entriesApi(req, res, url)
      if (pathname === '/api/access/connect') return connectApi(req, res)
      if (pathname === '/api/access/logs') return logsApi(req, res, url)
      if (pathname === '/api/access/deploy' || pathname.indexOf('/api/access/deploy/') === 0) return deployApi(req, res, url)

      if (!state.targetPort) {
        refreshTarget().then(function () {
          if (!state.targetPort) {
            if (res.headersSent) return
            res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
            res.end('dsh-web-remote: 还没找到 DSH 的监听端口（' + (state.lastDiscoverError || '探测中') + '）\n')
            return
          }
          dispatch(req, res, pathname)
        }).catch(function () {
          if (!res.headersSent) res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
          res.end('dsh-web-remote: 端口发现失败\n')
        })
        return
      }
      dispatch(req, res, pathname)
    }
  }

  // ---- 中转端口状态 -----------------------------------------------------------
  let relayListening = false
  let startRelayOnce = null

  // ---- 生命周期 ---------------------------------------------------------------
  async function start() {
    await refreshTarget()
    // 兜底：插件里的任何同步异常都只影响这一次请求，绝不冒泡成进程崩溃
    const rawHandler = handler(gateEnabled)
    const server = http.createServer(function (req, res) {
      try {
        rawHandler(req, res)
      } catch (error) {
        try {
          res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
          res.end('web remote 插件内部错误：' + String((error && error.message) || error))
        } catch (e2) {}
      }
    })
    // 中转端口：给外部内网穿透客户端（frpc/ngrok/其它）一个稳定的本机目标
    function startRelay() {
      const rc = (cfg.routes && cfg.routes.relay) || {}
      if (relayListening || startRelayOnce === startRelay && relayListening) return
      const host = String(rc.host || '127.0.0.1')
      const port = Number(rc.port) || 41901
      try {
        const rs = http.createServer(function (req, res) {
          try { rawHandler(req, res) } catch (e) { try { res.writeHead(500); res.end('relay error') } catch (e2) {} }
        })
        rs.on('upgrade', function (req, socket, head) {
          try { rawUpgrade(req, socket, head) } catch (e) { try { socket.destroy() } catch (e2) {} }
        })
        rs.on('error', function (e) { relayListening = false; try { note('RELAY error ' + String((e && e.message) || e).slice(0, 90)) } catch (e2) {} })
        rs.listen(port, host, function () { relayListening = true; try { note('RELAY listening ' + host + ':' + port) } catch (e) {} })
      } catch (e) { relayListening = false }
    }
    startRelayOnce = startRelay
    if (!(cfg.routes && cfg.routes.relay && cfg.routes.relay.enabled === false)) startRelay()

    // 同理：WS 升级路径也要兜底，插件异常不允许掀翻宿主
    const rawUpgrade = upgrade(gateEnabled)
    server.on('upgrade', function (req, socket, head) {
      try { note('UPGRADE_IN ' + String(req.url || '/').slice(0, 60) + ' target=' + state.targetPort) } catch (e) {}
      const run = function () {
        try { rawUpgrade(req, socket, head) } catch (error) {
          try { note('WS_ERROR ' + String((error && error.message) || error).slice(0, 120)) } catch (e3) {}
          try { socket.destroy() } catch (e2) {}
        }
      }
      // 启动瞬间 targetPort 还没探到：等一次发现再升级，而不是直接把 socket 丢掉
      if (!state.targetPort) {
        refreshTarget().then(run).catch(function () { try { note('WS_NO_TARGET') } catch (e) {} ; try { socket.destroy() } catch (e2) {} })
        return
      }
      run()
    })
    server.keepAliveTimeout = 65000
    server.headersTimeout = 70000
    // 端口刚被上一个实例释放时，Windows 上会短暂 EACCES/EADDRINUSE；重试而不是让插件整个启动失败。
    await new Promise(function (resolve, reject) {
      let attempt = 0
      const maxAttempts = 12
      const tryListen = function () {
        attempt += 1
        server.once('error', function (error) {
          const code = error && error.code
          if ((code === 'EADDRINUSE' || code === 'EACCES') && attempt < maxAttempts) {
            setTimeout(tryListen, 1200)
            return
          }
          reject(error)
        })
        server.listen(port, host, function () { resolve() })
      }
      tryListen()
    })
    state.servers.push(server)
    refreshRootPick()
    const pickTimer = setInterval(function () { refreshRootPick() }, 15000)
    if (pickTimer.unref) pickTimer.unref()
    state.timers.push(pickTimer)
    const interval = setInterval(function () {
      refreshTarget().catch(function () {})
    }, Math.max(3000, Number(cfg.dsh.refreshMs) || 30000))
    if (interval.unref) interval.unref()
    state.timers.push(interval)
    const statsTimer = setInterval(function () {
      if (!stats.http && !stats.wsSessions) return
      note('STATS http=' + stats.http + ' out=' + stats.out + 'B cache-hit=' + stats.cacheHit + '/' + (stats.cacheHit + stats.cacheMiss) +
        ' poll-hit=' + stats.pollHit + '/' + stats.pollTotal +
        ' ws=' + stats.wsSessions + ' ws-up=' + stats.wsUp + 'B ws-down=' + stats.wsDown + 'B ws-raw=' + stats.wsRawDown + 'B')
    }, Math.max(10000, Number(cfg.stats.intervalMs) || 60000))
    if (statsTimer.unref) statsTimer.unref()
    state.timers.push(statsTimer)
    note('gateway listening on ' + host + ':' + port + ' -> ' + (state.authority || 'discovering') + ' gate=' + gateEnabled + ' key=' + keys.source)
    return { port: port, host: host, target: state.authority }
  }

  async function stop() {
    for (const timer of state.timers) { try { clearInterval(timer) } catch {} }
    state.timers.length = 0
    for (const [id, child] of Array.from(state.children.entries())) {
      try { child.stop() } catch {}
      state.children.delete(id)
    }
    await Promise.all(state.servers.map(function (server) {
      return new Promise(function (resolve) {
        try { server.close(function () { resolve() }) } catch { resolve() }
        try { server.closeAllConnections && server.closeAllConnections() } catch {}
      })
    }))
    state.servers.length = 0
    try { agent.destroy() } catch {}
  }

  return {
    host: host,
    port: port,
    state: state,
    stats: stats,
    start: start,
    stop: stop,
    refreshTarget: refreshTarget,
    routeList: routeList,
    handleAccess: function (req, res) {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      return accessApi(req, res, url)
    },
    snapshot: function () {
      return { target: { port: state.targetPort, authority: state.authority, error: state.lastDiscoverError || null }, stats: Object.assign({}, stats), routes: routeList(), key: { source: keys.source } }
    },
  }
}

