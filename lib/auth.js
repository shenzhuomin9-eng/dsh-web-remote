// dsh-web-remote / lib/auth.js
// 一键授权编排（REQUIREMENTS 第 10 节）：Tailscale 与 Cloudflare 的安装探测、登录、轮询、取消。
//
// 三条硬约束：
//   1. 任何授权都只能由面板点击触发，本模块绝不自动弹浏览器，也不在启动时自动登录；
//   2. 不请求提权：所有命令以当前用户身份执行，绝不 sudo / 不写系统目录；
//   3. 命令输出先脱敏再进日志（授权 URL、token、cert 一律打码）。

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execCommand as runCommand, findBinary, spawnCommand } from './support.js'

export const AUTH_STATES = ['unknown', 'not-installed', 'needs-login', 'authorizing', 'ready', 'error']

/** 轮询节奏与超时（默认值即需求值；不进 config，避免动 t5 的配置契约）。 */
export const AUTH_DEFAULTS = {
  pollMs: 2000,
  tailscaleTimeoutMs: 300000,
  cloudflareTimeoutMs: 600000,
  killGraceMs: 3000,
  bodyLimitBytes: 65536,
}

export const INSTALL_HINTS = {
  tailscale: {
    url: 'https://tailscale.com/download',
    docs: 'https://tailscale.com/kb/1017/install',
    commands: {
      win32: 'winget install --id Tailscale.Tailscale -e',
      darwin: 'brew install --cask tailscale',
      linux: 'curl -fsSL https://tailscale.com/install.sh | sh',
    },
    note: 'Tailscale 需要系统服务与安装器，插件只做引导，绝不代装、不提权。',
  },
  cloudflare: {
    url: 'https://github.com/cloudflare/cloudflared/releases/latest',
    docs: 'https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/',
    commands: {
      win32: 'winget install --id Cloudflare.cloudflared -e',
      darwin: 'brew install cloudflared',
      linux: 'apt install cloudflared',
    },
    note: 'cloudflared 是单文件二进制，可放到 $DSH_HOME/bin 免安装使用。',
  },
}

const AUTH_URL_PATTERNS = [
  /https:\/\/login\.tailscale\.com\/[A-Za-z0-9/_-]+/,
  /https:\/\/dash\.cloudflare\.com\/argotunnel\?callback=[^\s"'<>]+/,
]

/** 输出脱敏：授权 URL / token / 长 base64 一律打码，最多留 400 字。 */
export function sanitize(text) {
  let out = String(text || '')
  for (const pattern of AUTH_URL_PATTERNS) out = out.replace(pattern, '[auth-url]')
  out = out.replace(/(token|secret|password|authkey|api_?key|callback)(\s*[":=]\s*)[^\s"',}]+/gi, '$1$2[redacted]')
  out = out.replace(/[A-Za-z0-9+/=_-]{40,}/g, '[redacted]')
  return out.replace(/\s+/g, ' ').trim().slice(0, 400)
}

function authError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

function newState() {
  return {
    state: 'unknown',
    detail: '尚未探测',
    binary: null,
    installUrl: null,
    installCommands: null,
    installNote: null,
    authUrl: null,
    deadline: null,
    startedAt: null,
    error: null,
    entryUrl: null,
    routes: null,
    updatedAt: Date.now(),
  }
}

function stamp(st, patch) {
  Object.assign(st, patch, { updatedAt: Date.now() })
  return st
}

/** 各平台常见安装路径；PATH 由 findBinary 负责，这里补「装了但不在 PATH」的情况。 */
export function binaryCandidates(name, platform) {
  const isWin = platform === 'win32'
  const list = []
  if (name === 'tailscale') {
    if (isWin) {
      list.push('C:\\Program Files\\Tailscale\\tailscale.exe', 'C:\\Program Files (x86)\\Tailscale\\tailscale.exe')
    }
    if (platform === 'darwin') {
      list.push('/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale')
    }
    list.push('/usr/bin/tailscale', '/usr/local/bin/tailscale', '/snap/bin/tailscale')
  } else if (name === 'cloudflared') {
    if (isWin) list.push('C:\\Program Files\\cloudflared\\cloudflared.exe', 'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe')
    if (platform === 'darwin') list.push('/opt/homebrew/bin/cloudflared', '/usr/local/bin/cloudflared')
    list.push('/usr/local/bin/cloudflared', '/usr/bin/cloudflared', '/opt/bin/cloudflared')
  }
  return list
}

/**
 * 探测二进制：环境变量覆盖 → $DSH_HOME/bin → PATH → 各平台常见路径。
 * 找不到不抛错，返回 { found:false, hint }，由调用方把安装链接交给面板（10.5 第 4 条）。
 */
export async function detectBinary(options) {
  const name = options.name
  const platform = options.platform || process.platform
  const exe = platform === 'win32' ? name + '.exe' : name
  const candidates = []
  const override = options.envVar ? process.env[options.envVar] : ''
  if (override) candidates.push({ path: override, origin: 'env:' + options.envVar })
  if (options.binDir) candidates.push({ path: path.join(options.binDir, exe), origin: 'state-dir' })
  const onPath = await findBinary(name)
  if (onPath) candidates.push({ path: onPath, origin: 'PATH' })
  for (const candidate of binaryCandidates(name, platform)) candidates.push({ path: candidate, origin: 'default-path' })

  const seen = new Set()
  for (const candidate of candidates) {
    if (!candidate.path || seen.has(candidate.path)) continue
    seen.add(candidate.path)
    try {
      fs.accessSync(candidate.path, fs.constants.X_OK)
    } catch {
      continue
    }
    const version = await runCommand(candidate.path, options.versionArgs || ['version'], { timeoutMs: 8000 })
    const text = (version.stdout || version.stderr || '').trim()
    if (version.ok || text) {
      return { found: true, path: candidate.path, origin: candidate.origin, version: sanitize(text.split(/\r?\n/)[0] || '') }
    }
  }
  return { found: false, path: null, origin: null, hint: INSTALL_HINTS[name] || null }
}

/** 追踪一个子进程：抓输出、抓授权 URL、必要时优雅杀掉。 */
function trackChild(state, options) {
  const entry = { child: null, tail: '', authUrl: null, ended: null }
  entry.start = function (bin, args, opts) {
    const child = spawnCommand(bin, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: Object.assign({}, process.env, (opts && opts.env) || {}),
    })
    entry.child = child
    entry.ended = new Promise(function (resolve) {
      let settled = false
      const done = function (value) {
        if (settled) return
        settled = true
        resolve(value)
      }
      child.on('error', function (error) {
        entry.tail = (entry.tail + ' spawn-error:' + (error.code || error.message)).slice(-4000)
        done({ code: null, signal: null, error: error.code || 'SPAWN' })
      })
      child.on('exit', function (code, signal) { done({ code: code, signal: signal }) })
    })
    const onChunk = function (chunk) {
      const text = chunk.toString('utf8')
      entry.tail = (entry.tail + text).slice(-4000)
      if (!entry.authUrl) {
        for (const pattern of AUTH_URL_PATTERNS) {
          const match = pattern.exec(text)
          if (match) { entry.authUrl = match[0]; break }
        }
      }
      if (state && entry.authUrl && state.state === 'authorizing' && !state.authUrl) state.authUrl = entry.authUrl
    }
    child.stdout.on('data', onChunk)
    child.stderr.on('data', onChunk)
    return entry
  }
  entry.stop = async function () {
    const child = entry.child
    if (!child || child.exitCode !== null) return
    const grace = (options && options.killGraceMs) || AUTH_DEFAULTS.killGraceMs
    // 等「子进程已退出」最多 ms。entry.ended 是 trackChild 在 start() 时挂好的；
    // 这里不用 child.once('exit')，因为 taskkill 可能先把事件发完，晚挂的监听永远等不到。
    const waitExit = function (ms) {
      return new Promise(function (resolve) {
        let settled = false
        const timer = setTimeout(function () { if (!settled) { settled = true; resolve(false) } }, ms)
        if (timer.unref) timer.unref()
        Promise.resolve(entry.ended).then(function () {
          if (!settled) { settled = true; clearTimeout(timer); resolve(true) }
        })
      })
    }
    // Windows：spawnCommand 会给 .cmd/.bat 包一层 `cmd.exe /c`（scoop/npm 的便携安装很常见），
    // 真正的进程是孙进程 —— 只 kill 直接子进程会留孤儿（实测 auth-selftest 的「退出后无残留」
    // 在串行总跑时偶发挂：shim 被 SIGKILL 了，它拉起的 ping/真正的 tailscale 还在）。
    // 必须 **await taskkill /T /F 执行完** 再返回：以前只 fire-and-forget，cancel 接口先回 200，
    // 调用方立刻查 pid 会看到 1~2 个进程还没被收掉（verify-connect-api 的偶发残留即此）。
    if (process.platform === 'win32' && child.pid) {
      try { await runCommand('taskkill', ['/PID', String(child.pid), '/T', '/F'], { timeoutMs: 5000 }) } catch {}
      if (await waitExit(grace)) return
    } else {
      try { child.kill('SIGTERM') } catch {}
      if (await waitExit(grace)) return
    }
    // 兜底：taskkill 失败/超时，或非 Windows 的 SIGTERM 没反应
    try { child.kill('SIGKILL') } catch {}
    await waitExit(1000)
  }
  return entry
}

function waitFor(check, pollMs, deadline, onTick) {
  return new Promise(function (resolve, reject) {
    let stopped = false
    const finish = function (error, value) {
      if (stopped) return
      stopped = true
      clearInterval(timer)
      if (error) reject(error)
      else resolve(value)
    }
    const timer = setInterval(function () {
      Promise.resolve()
        .then(function () { return check() })
        .then(function (value) {
          if (value) return finish(null, value)
          if (onTick) onTick()
          if (Date.now() > deadline) finish(authError('AUTH_TIMEOUT', '等待授权超时'))
        })
        .catch(function (error) { finish(error) })
    }, pollMs)
    if (timer.unref) timer.unref()
    timer.unrefable = true
    Promise.resolve().then(function () { return check() }).then(function (value) {
      if (value) finish(null, value)
    }).catch(function (error) { finish(error) })
  })
}

// ---- Tailscale ---------------------------------------------------------------
function createTailscaleAuth(ctx) {
  const st = newState()
  const cfg = ctx.config.routes['tailnet-direct'] || {}
  const funnelCfg = ctx.config.routes['tailnet-funnel'] || {}
  let login = null
  let pending = null
  let poll = null

  function binPath() {
    return st.binary && typeof st.binary === 'object' && st.binary.path ? st.binary.path : null
  }

  async function readStatus() {
    const bin = binPath()
    if (!bin) return null
    const result = await runCommand(bin, ['status', '--json'], { timeoutMs: 8000 })
    if (!result.ok) return null
    try { return JSON.parse(result.stdout) } catch { return null }
  }

  async function detect() {
    const binary = await detectBinary({ name: 'tailscale', envVar: 'DSH_ACCESS_CONSOLE_TAILSCALE_BIN', binDir: ctx.binDir, versionArgs: ['version'] })
    if (!binary.found) {
      const hint = INSTALL_HINTS.tailscale
      return stamp(st, {
        state: 'not-installed',
        detail: '未找到 tailscale 命令',
        binary: binary,
        installUrl: hint.url,
        installCommands: hint.commands,
        installNote: hint.note,
        authUrl: null,
        error: null,
      })
    }
    if (st.state === 'authorizing' && login && login.child) {
      // 授权进行中：refresh / 并发 login 都不能把状态打回 needs-login，也不能重置 URL 与 deadline
      return stamp(st, { binary: binary, detail: st.detail, installUrl: null, error: null })
    }
    const data = await readStatus()
    const backend = (data && data.BackendState) || 'unknown'
    if (backend === 'Running') {
      return stamp(st, { state: 'ready', detail: 'BackendState=Running', binary: binary, error: null, authUrl: null })
    }
    if (backend === 'NeedsLogin' || backend === 'Stopped' || backend === 'NoState') {
      const authUrl = (data && data.AuthURL) || null
      return stamp(st, {
        state: 'needs-login',
        detail: 'BackendState=' + backend + (backend === 'NeedsLogin' ? '，需要浏览器登录' : '，需要 tailscale up'),
        binary: binary,
        authUrl: authUrl,
        error: null,
      })
    }
    return stamp(st, { state: 'unknown', detail: 'BackendState=' + backend, binary: binary, error: null })
  }

  function stopPolling() {
    if (poll) { clearInterval(poll); poll = null }
  }

  async function enableRoutes() {
    const results = []
    if (cfg.enabled === true && cfg.servePort) {
      const serve = await runCommand(binPath(), ['serve', '--bg', '--https=' + cfg.servePort, 'http://' + ctx.gateway.host + ':' + ctx.gateway.port], { timeoutMs: 20000 })
      results.push({ id: 'tailnet-direct', ok: serve.ok, detail: sanitize(serve.stderr || serve.stdout || ('exit ' + serve.code)) })
    }
    if (funnelCfg.enabled === true && funnelCfg.funnelPort) {
      const funnel = await runCommand(binPath(), ['funnel', '--bg', '--https=' + funnelCfg.funnelPort, 'http://' + ctx.gateway.host + ':' + ctx.gateway.port], { timeoutMs: 20000 })
      results.push({ id: 'tailnet-funnel', ok: funnel.ok, detail: sanitize(funnel.stderr || funnel.stdout || ('exit ' + funnel.code)) })
    }
    st.routes = results
    return results
  }

  async function succeed() {
    stopPolling()
    if (login) { await login.stop() }
    ctx.log('info', 'auth:tailscale', '登录完成，开始托管 serve/funnel')
    // 先把 serve/funnel 跑完再置 ready：面板看到 ready 时线路一定已经托管过，
    // 否则「ready 但 8443 还没起」会持续几百毫秒，验收与用户都会被误导。
    try {
      await enableRoutes()
    } catch (error) {
      ctx.log('warn', 'auth:tailscale', '托管线路失败 ' + sanitize(error.message))
      st.routes = [{ id: 'tailnet-direct', ok: false, detail: sanitize(error.message) }]
    }
    stamp(st, { state: 'ready', detail: '登录完成（BackendState=Running）', authUrl: null, deadline: null, error: null })
    await ctx.notifyReady('tailscale')
  }

  function fail(code, message) {
    stopPolling()
    if (login) { login.stop() }
    stamp(st, { state: 'error', detail: message, error: { code: code, message: message }, deadline: null })
    ctx.log('warn', 'auth:tailscale', code + ' ' + message)
  }

  async function tick() {
    const data = await readStatus()
    if (!data) return
    if (!st.authUrl && data.AuthURL) st.authUrl = data.AuthURL
    const backend = data.BackendState || 'unknown'
    if (backend === 'Running') return succeed()
    st.detail = '等待浏览器完成登录（BackendState=' + backend + '）'
  }

  return {
    id: 'tailscale',
    title: 'Tailscale',
    state: st,
    detect: detect,
    async begin() {
      if (pending) return pending
      if (st.state === 'authorizing' && login && login.child) return ctx.snapshotOf(st)
      pending = (async function () {
        await detect()
        if (st.state === 'not-installed') return ctx.snapshotOf(st)
        if (st.state === 'ready') {
          await enableRoutes()
          await ctx.notifyReady('tailscale')
          return ctx.snapshotOf(st)
        }
        stamp(st, {
          state: 'authorizing',
          detail: '已执行 tailscale up，等待浏览器登录',
          startedAt: Date.now(),
          deadline: Date.now() + AUTH_DEFAULTS.tailscaleTimeoutMs,
          error: null,
        })
        login = trackChild(st)
        login.start(binPath(), ['up'], {})
        ctx.log('info', 'auth:tailscale', 'tailscale up 已启动，等待授权 URL')
        // 先给 URL 一点时间：命令输出或 status.AuthURL 谁先到都行
        for (let i = 0; i < 10 && !st.authUrl; i++) {
          await new Promise(function (resolve) { setTimeout(resolve, 300) })
          if (login.authUrl) { st.authUrl = login.authUrl; break }
          const data = await readStatus()
          if (data && data.AuthURL) { st.authUrl = data.AuthURL; break }
          if (data && data.BackendState === 'Running') break
        }
        stopPolling()
        poll = setInterval(function () {
          tick().catch(function (error) { fail('AUTH_POLL_FAILED', sanitize(error.message)) })
        }, AUTH_DEFAULTS.pollMs)
        if (poll.unref) poll.unref()
        tick().catch(function () {})
        if (Date.now() > st.deadline - AUTH_DEFAULTS.tailscaleTimeoutMs + AUTH_DEFAULTS.pollMs) {
          setTimeout(function () {
            if (st.state === 'authorizing' && st.deadline && Date.now() > st.deadline) fail('AUTH_TIMEOUT', '5 分钟内没有完成登录')
          }, AUTH_DEFAULTS.tailscaleTimeoutMs).unref()
        }
        return ctx.snapshotOf(st)
      })().finally(function () { pending = null })
      return pending
    },
    async cancel() {
      stopPolling()
      if (login) { await login.stop(); login = null }
      await detect()
      if (st.state !== 'not-installed') stamp(st, { detail: '已取消授权（' + st.detail + '）', authUrl: null, deadline: null })
      ctx.log('info', 'auth:tailscale', '已取消')
      return ctx.snapshotOf(st)
    },
    async logout() {
      if (!binPath()) await detect()
      if (!binPath()) return ctx.snapshotOf(st)
      const result = await runCommand(binPath(), ['logout'], { timeoutMs: 15000 })
      ctx.log('info', 'auth:tailscale', 'logout ' + (result.ok ? 'ok' : sanitize(result.stderr)))
      await detect()
      return ctx.snapshotOf(st)
    },
    /** 子进程 stdout/stderr 的尾巴（/api/access/logs 用；只留最近 4000 字，不读文件）。 */
    tailText: function () { return login ? String(login.tail || '') : '' },
    async dispose() {
      stopPolling()
      if (login) await login.stop()
      login = null
    },
  }
}

// ---- Cloudflare --------------------------------------------------------------
function createCloudflareAuth(ctx) {
  const st = newState()
  const cfg = ctx.config.routes.cloudflare || {}
  let login = null
  let tunnel = null
  let pending = null
  let poll = null

  function certPath() {
    return path.join(ctx.cloudflaredHome, 'cert.pem')
  }

  function certPresent() {
    try { return fs.statSync(certPath()).size > 0 } catch { return false }
  }

  async function detect() {
    const binary = await detectBinary({ name: 'cloudflared', envVar: 'DSH_ACCESS_CONSOLE_CLOUDFLARED_BIN', binDir: ctx.binDir, versionArgs: ['--version'] })
    if (!binary.found) {
      const hint = INSTALL_HINTS.cloudflare
      return stamp(st, {
        state: 'not-installed',
        detail: '未找到 cloudflared 命令',
        binary: binary,
        installUrl: hint.url,
        installCommands: hint.commands,
        installNote: hint.note,
        error: null,
      })
    }
    if (st.state === 'authorizing' && login && login.child) {
      return stamp(st, { binary: binary, detail: st.detail, installUrl: null, error: null })
    }
    if (certPresent()) return stamp(st, { state: 'ready', detail: 'cert.pem 已存在（' + certPath() + '）', binary: binary, error: null, authUrl: null })
    return stamp(st, {
      state: 'needs-login',
      detail: '缺少 ' + certPath() + '，需要 cloudflared tunnel login',
      binary: binary,
      authUrl: null,
      error: null,
    })
  }

  function stopPolling() {
    if (poll) { clearInterval(poll); poll = null }
  }

  async function deploy(opts) {
    const options = opts || {}
    const hostname = String(options.hostname || '').trim()
    const route = ctx.routes.get ? ctx.routes.get('cloudflare') : null
    if (hostname) {
      const name = String(options.tunnelName || 'dsh-web-remote').trim()
      st.detail = '已授权，正在部署 named tunnel（' + name + ' → ' + hostname + '）'
      const bin = st.binary && st.binary.path ? st.binary.path : null
      const created = await runCommand(bin, ['tunnel', 'create', name], { timeoutMs: 30000 })
      const routed = await runCommand(bin, ['tunnel', 'route', 'dns', name, hostname], { timeoutMs: 30000 })
      ctx.log('info', 'auth:cloudflare', 'named tunnel create=' + created.ok + ' route=' + routed.ok)
      tunnel = trackChild(st)
      tunnel.start(st.binary && st.binary.path ? st.binary.path : null, ['tunnel', '--no-autoupdate', 'run', name], {})
      st.entryUrl = 'https://' + hostname + '/'
      st.routes = [{ id: 'cloudflare', mode: 'named', ok: created.ok && routed.ok, detail: sanitize(routed.stderr || routed.stdout) }]
      return st.entryUrl
    }
    if (route) {
      try {
        await route.start()
        const status = route.status()
        st.routes = [{ id: 'cloudflare', mode: 'quick', ok: status.up === true, detail: sanitize(status.detail) }]
        st.entryUrl = route.entryUrl ? route.entryUrl() : null
        ctx.log('info', 'auth:cloudflare', 'quick tunnel 已拉起：' + (st.entryUrl || '地址待回填'))
      } catch (error) {
        st.routes = [{ id: 'cloudflare', mode: 'quick', ok: false, detail: sanitize(error.message) }]
        ctx.log('warn', 'auth:cloudflare', 'quick tunnel 拉起失败 ' + sanitize(error.message))
      }
      return st.entryUrl
    }
    return null
  }

  async function succeed(opts) {
    stopPolling()
    if (login) { await login.stop(); login = null }
    try {
      await deploy(opts)
    } catch (error) {
      ctx.log('warn', 'auth:cloudflare', '起线路失败 ' + sanitize(error.message))
      st.routes = [{ id: 'cloudflare', ok: false, detail: sanitize(error.message) }]
    }
    stamp(st, { state: 'ready', detail: 'cert.pem 已就绪，准备起线路', authUrl: null, deadline: null, error: null })
    await ctx.notifyReady('cloudflare')
  }

  function fail(code, message) {
    stopPolling()
    if (login) { login.stop(); login = null }
    stamp(st, { state: 'error', detail: message, error: { code: code, message: message }, deadline: null })
    ctx.log('warn', 'auth:cloudflare', code + ' ' + message)
  }

  return {
    id: 'cloudflare',
    title: 'Cloudflare Tunnel',
    state: st,
    detect: detect,
    async begin(opts) {
      if (pending) return pending
      if (st.state === 'authorizing' && login && login.child) return ctx.snapshotOf(st)
      pending = (async function () {
        await detect()
        if (st.state === 'not-installed') return ctx.snapshotOf(st)
        if (st.state === 'ready') {
          await deploy(opts)
          await ctx.notifyReady('cloudflare')
          return ctx.snapshotOf(st)
        }
        stamp(st, {
          state: 'authorizing',
          detail: '已执行 cloudflared tunnel login，等待浏览器授权',
          startedAt: Date.now(),
          deadline: Date.now() + AUTH_DEFAULTS.cloudflareTimeoutMs,
          error: null,
        })
        login = trackChild(st)
        login.start(st.binary && st.binary.path ? st.binary.path : null, ['tunnel', 'login'], {})
        ctx.log('info', 'auth:cloudflare', 'cloudflared tunnel login 已启动，等待授权 URL')
        for (let i = 0; i < 10 && !st.authUrl; i++) {
          await new Promise(function (resolve) { setTimeout(resolve, 300) })
          if (login.authUrl) { st.authUrl = login.authUrl; break }
        }
        stopPolling()
        poll = setInterval(function () {
          if (certPresent()) {
            succeed(opts).catch(function (error) { fail('AUTH_DEPLOY_FAILED', sanitize(error.message)) })
            return
          }
          if (st.deadline && Date.now() > st.deadline) fail('AUTH_TIMEOUT', '10 分钟内没有完成授权（cert.pem 未出现）')
        }, AUTH_DEFAULTS.pollMs)
        if (poll.unref) poll.unref()
        return ctx.snapshotOf(st)
      })().finally(function () { pending = null })
      return pending
    },
    async cancel() {
      stopPolling()
      if (login) { await login.stop(); login = null }
      if (tunnel) { await tunnel.stop(); tunnel = null }
      const route = ctx.routes.get ? ctx.routes.get('cloudflare') : null
      if (route && typeof route.stop === 'function') { try { await route.stop() } catch {} }
      await detect()
      if (st.state !== 'not-installed') stamp(st, { detail: '已取消授权（' + st.detail + '）', authUrl: null, deadline: null, entryUrl: null })
      ctx.log('info', 'auth:cloudflare', '已取消，无残留进程')
      return ctx.snapshotOf(st)
    },
    async logout(opts) {
      const options = opts || {}
      if (options.confirm !== true) throw authError('AUTH_CONFIRM_REQUIRED', '注销会删除 cert.pem，必须带 confirm=true 二次确认')
      stopPolling()
      if (login) { await login.stop(); login = null }
      if (tunnel) { await tunnel.stop(); tunnel = null }
      const route = ctx.routes.get ? ctx.routes.get('cloudflare') : null
      if (route && typeof route.stop === 'function') { try { await route.stop() } catch {} }
      try { fs.unlinkSync(certPath()) } catch {}
      ctx.log('info', 'auth:cloudflare', '已删除 cert.pem 并停止线路')
      await detect()
      return ctx.snapshotOf(st)
    },
    tailText: function () {
      const parts = []
      if (login && login.tail) parts.push(login.tail)
      if (tunnel && tunnel.tail) parts.push(tunnel.tail)
      return parts.join('\n')
    },
    async dispose() {
      stopPolling()
      if (login) await login.stop()
      if (tunnel) await tunnel.stop()
      login = null
      tunnel = null
    },
  }
}

/**
 * 授权编排管理器。面板只跟它打交道：
 *   GET  /api/access/auth-state           → snapshot()
 *   POST /api/access/auth/start           → begin(provider, { hostname })

 *   POST /api/access/auth/cancel          → cancel(provider)
 *   POST /api/access/auth/logout          → logout(provider, { confirm: true })
 *   POST /api/access/auth/refresh         → refresh()
 */
export function createAuthManager(options) {
  const opts = options || {}
  const config = opts.config
  const logger = opts.logger
  const ctx = {
    config: config,
    logger: logger,
    routes: opts.routes || { get: function () { return null }, list: function () { return [] } },
    gateway: opts.gateway || { host: '127.0.0.1', port: 0 },
    binDir: opts.binDir || path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'dsh-web-remote', 'bin'),
    cloudflaredHome: process.env.DSH_ACCESS_CONSOLE_CLOUDFLARED_HOME || path.join(os.homedir(), '.cloudflared'),
    onReady: opts.onReady || null,
    log: function (level, scope, message) {
      if (!logger) return
      const fn = logger[level] || logger.info
      if (typeof fn === 'function') fn.call(logger, scope, message)
    },
    snapshotOf: function (st) {
      return {
        providers: {
          tailscale: providers.tailscale ? snapshotProvider(providers.tailscale) : null,
          cloudflare: providers.cloudflare ? snapshotProvider(providers.cloudflare) : null,
        },
      }
    },
    notifyReady: async function (providerId) {
      if (typeof ctx.onReady !== 'function') return null
      try {
        const result = await ctx.onReady(providerId)
        ctx.lastSelection = result || null
        return result
      } catch (error) {
        ctx.log('warn', 'auth', providerId + ' 授权后探测失败：' + sanitize(error.message))
        return null
      }
    },
    lastSelection: null,
  }

  const providers = {
    tailscale: createTailscaleAuth(ctx),
    cloudflare: createCloudflareAuth(ctx),
  }

  function snapshotProvider(provider) {
    const st = provider.state
    return {
      id: provider.id,
      title: provider.title,
      state: st.state,
      detail: st.detail,
      binary: st.binary ? { found: st.binary.found === true, path: st.binary.path, origin: st.binary.origin, version: st.binary.version } : null,
      installUrl: st.installUrl,
      installCommands: st.installCommands,
      installNote: st.installNote,
      authUrl: st.authUrl,
      startedAt: st.startedAt,
      deadline: st.deadline,
      error: st.error,
      entryUrl: st.entryUrl,
      routes: st.routes,
      updatedAt: st.updatedAt,
    }
  }

  function pick(id) {
    const provider = providers[id]
    if (!provider) throw authError('AUTH_UNKNOWN_PROVIDER', '未知的授权目标：' + String(id) + '（可用：tailscale / cloudflare）')
    return provider
  }

  return {
    states: AUTH_STATES,
    providers: providers,
    snapshot: function () {
      return {
        generatedAt: Date.now(),
        pollMs: AUTH_DEFAULTS.pollMs,
        states: AUTH_STATES,
        selection: ctx.lastSelection,
        providers: {
          tailscale: snapshotProvider(providers.tailscale),
          cloudflare: snapshotProvider(providers.cloudflare),
        },
      }
    },
    providerSnapshot: function (id) { return snapshotProvider(pick(id)) },
    refresh: async function () {
      await Promise.all([providers.tailscale.detect(), providers.cloudflare.detect()])
      ctx.lastRefreshAt = Date.now()
      return this.snapshot()
    },
    lastRefreshAt: function () { return ctx.lastRefreshAt || 0 },
    childTails: function () {
      const out = {}
      for (const id of Object.keys(providers)) {
        const provider = providers[id]
        out[id] = typeof provider.tailText === 'function' ? String(provider.tailText() || '') : ''
      }
      return out
    },
    begin: async function (id, init) {
      const provider = pick(id)
      await provider.begin(init || {})
      return this.snapshot()
    },
    cancel: async function (id) {
      const provider = pick(id)
      await provider.cancel()
      return this.snapshot()
    },
    logout: async function (id, init) {
      const provider = pick(id)
      await provider.logout(init || {})
      return this.snapshot()
    },
    notifyReady: function (id) { return ctx.notifyReady(id) },
    dispose: async function () {
      await Promise.all([providers.tailscale.dispose(), providers.cloudflare.dispose()])
    },
  }
}

