// dsh-web-remote / lib/support.js
// 宿主公用件：日志、钥匙、凭证解析、v1 cookie 签名、交接令牌、单实例锁、看门狗描述、HTTP 探测。
// 零 npm 依赖：只用 node: 内置模块。本文件不监听对外端口。

import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { execFile, spawn } from 'node:child_process'

export const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 }

export function resolveHome() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
}

/**
 * 状态目录的唯一解析入口：env DSH_WEB_REMOTE_STATE → 配置里的 __stateDir → $DSH_HOME/dsh-web-remote。
 * 网关、隧道同步、cf 子进程登记都走这一份，避免出现第二套目录推导（测试靠 DSH_WEB_REMOTE_STATE 隔离）。
 */
export function stateDirOf(config) {
  const override = String(process.env.DSH_WEB_REMOTE_STATE || '').trim()
  if (override) return override
  if (config && typeof config.__stateDir === 'string' && config.__stateDir) return config.__stateDir
  return path.join(resolveHome(), 'dsh-web-remote')
}

export function ensureDir(dir) {
  try { fs.mkdirSync(dir, { recursive: true }) } catch {}
  return dir
}

export function safeEqual(a, b) {
  const x = Buffer.from(String(a))
  const y = Buffer.from(String(b))
  return x.length === y.length && crypto.timingSafeEqual(x, y)
}

export function cookieOf(header, name) {
  for (const seg of String(header || '').split(';')) {
    const at = seg.indexOf('=')
    if (at !== -1 && seg.slice(0, at).trim() === name) return seg.slice(at + 1).trim()
  }
  return undefined
}

export function htmlEscape(text) {
  return String(text).replace(/[&<>"']/g, function (ch) {
    return ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch === '"' ? '&quot;' : '&#39;'
  })
}

// ---- 日志：入队 + 定时落盘，绝不在请求路径上做同步文件 IO -------------------------
export function createLogger(options) {
  const cfg = options || {}
  const limit = LEVELS[cfg.level] === undefined ? LEVELS.info : LEVELS[cfg.level]
  const file = cfg.file || null
  // ring 是 /api/access/logs 的数据源（只留内存里的尾巴，绝不读日志文件）
  const ringSize = Math.max(50, Number(cfg.ringSize) || 400)
  const queue = []
  const ring = []
  let timer = null
  let dropped = 0

  function rotate() {
    try {
      if (fs.statSync(file).size > 5 * 1024 * 1024) fs.renameSync(file, file + '.1')
    } catch {}
  }

  function flush() {
    if (!file || !queue.length) return
    const chunk = queue.splice(0, queue.length).join('')
    try { fs.appendFile(file, chunk, function () {}) } catch {}
  }

  function write(level, scope, message) {
    const rank = LEVELS[level] === undefined ? LEVELS.info : LEVELS[level]
    if (rank > limit) return
    const line = new Date().toISOString() + ' ' + level + ' ' + scope + ' ' + message
    ring.push(line)
    if (ring.length > ringSize) ring.shift()
    queue.push(line + '\n')
    if (queue.length > 4000) { dropped += queue.length; queue.length = 0 }
    if (queue.length > 400) flush()
  }

  timer = setInterval(function () { rotate(); flush() }, 2000)
  if (timer.unref) timer.unref()

  return {
    file: file,
    error: function (scope, message) { write('error', scope, message) },
    warn: function (scope, message) { write('warn', scope, message) },
    info: function (scope, message) { write('info', scope, message) },
    debug: function (scope, message) { write('debug', scope, message) },
    recent: function (count) { return ring.slice(-(count || 200)) },
    ringSize: ringSize,
    ringCount: function () { return ring.length },
    flush: flush,
    stop: function () { if (timer) clearInterval(timer); timer = null; rotate(); flush() },
    dropped: function () { return dropped },
  }
}

// ---- 访问钥匙 -------------------------------------------------------------------
export function loadAccessKey(access, stateDir, log) {
  const wanted = access && typeof access.key === 'string' ? access.key.trim() : ''
  if (wanted && wanted !== 'auto') return { value: wanted, source: 'config' }
  const file = path.join(stateDir, 'access-key.txt')
  try {
    const raw = fs.readFileSync(file, 'utf8').trim()
    if (raw.length >= 24) return { value: raw, source: 'file', file: file }
  } catch {}
  const generated = crypto.randomBytes(24).toString('base64url')
  ensureDir(stateDir)
  try { fs.writeFileSync(file, generated + '\n', { mode: 0o600 }) } catch (error) {
    if (log) log.warn('keys', 'access-key.txt 写入失败：' + error.message)
  }
  return { value: generated, source: 'generated', file: file }
}

// ---- 本地状态（交接密钥与钥匙分开存放） -----------------------------------------
export function loadState(stateDir, log) {
  const file = path.join(stateDir, 'secret.json')
  let state = null
  try { state = JSON.parse(fs.readFileSync(file, 'utf8')) } catch {}
  if (!state || typeof state !== 'object') state = {}
  let dirty = false
  if (typeof state.handoffSecret !== 'string' || state.handoffSecret.length < 32) {
    state.handoffSecret = crypto.randomBytes(32).toString('base64url')
    dirty = true
  }
  if (!state.createdAt) { state.createdAt = new Date().toISOString(); dirty = true }
  if (dirty) {
    ensureDir(stateDir)
    try { fs.writeFileSync(file, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 }) } catch (error) {
      if (log) log.warn('state', 'secret.json 写入失败：' + error.message)
    }
  }
  return { file: file, data: state }
}

// ---- $DSH_HOME/.credentials.yaml 里的 browser-session secret ---------------------
// 该文件是「键: 值」的浅层 YAML，browser-session 是一个扁平键名（含斜杠，不是嵌套路径），
// 其下缩进块里有 secret。为兼容后续格式变化，先按缩进块找，再退回全文正则。
export const BROWSER_SESSION_KEY = 'client-connection/browser-session'

// t20/F3：陌生用户首跑（全新 DSH_HOME，还没有 .credentials.yaml）以前会在这里抛 ENOENT，
// 而 index.js 是同步调用 ⇒ 插件启动即崩。现在「读不到 / 没有该键 / 解析失败」一律返回空串，
// 并只打一行 warn（不带堆栈）；createCookieSigner('') 仍可用 —— 没有 browser-session 时
// 注入的 cookie 签不出来，DSH 会回登录页，但插件本身不会死。
let browserSessionWarned = false
export function readBrowserSessionSecret(file) {
  const warnOnce = function (reason) {
    if (browserSessionWarned) return ''
    browserSessionWarned = true
    try {
      // 一行就够：不带堆栈、不带盘符细节以外的敏感信息
      process.stderr.write('[dsh-web-remote] credentials: ' + reason + '；按「无 browser-session」继续启动（注入的 cookie 可能不被 DSH 接受）\n')
    } catch (e) {}
    return ''
  }
  let raw = ''
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch (error) {
    const code = (error && error.code) || 'READ_FAILED'
    return warnOnce('读不到 ' + BROWSER_SESSION_KEY + '（' + code + '）')
  }
  const at = raw.indexOf(BROWSER_SESSION_KEY)
  if (at === -1) return warnOnce('文件里没有 ' + BROWSER_SESSION_KEY)
  const lines = raw.slice(at).split(/\r?\n/)
  const headIndent = (/^\s*/.exec(lines[0]) || [''])[0].length
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]
    if (!line.trim()) continue
    const indent = (/^\s*/.exec(line) || [''])[0].length
    if (indent <= headIndent) break
    const match = /secret\s*:\s*"?([A-Za-z0-9_\-+/=]{16,})"?/.exec(line)
    if (match) return match[1]
  }
  const flat = /secret\s*:\s*"?([A-Za-z0-9_\-+/=]{16,})"?/.exec(raw.slice(at))
  if (flat) return flat[1]
  return warnOnce(BROWSER_SESSION_KEY + ' 段里没有可用 secret')
}

/**
 * v1 格式的 DSH browser-session cookie：
 *   dsh-auth-<sha256(authority)> = v1.<base64url({version,authority,issuedAt,expiresAt})>.<hmac>
 * 每请求现签，按 authority 缓存 5 秒（同一毫秒窗口内重复请求不重复算 HMAC）。
 */
export function createCookieSigner(secret, ttlMs) {
  const cache = new Map()
  const ttl = Number(ttlMs) > 0 ? Number(ttlMs) : 29 * 86400000
  // 关键：v1 cookie 的 HMAC 钥匙是 secret 的 base64url 解码字节，不是字符串本身。
  // 用字符串签出来的是另一套签名，DSH 只会回 401「dsh web authentication required」（实测）。
  const text = String(secret)
  const key = Buffer.isBuffer(secret)
    ? secret
    : (/^[A-Za-z0-9_-]{16,}$/.test(text) ? Buffer.from(text, 'base64url') : Buffer.from(text, 'utf8'))
  return function dshCookie(authority) {
    const now = Date.now()
    const hit = cache.get(authority)
    if (hit && now - hit.at < 5000) return hit.value
    const body = Buffer.from(
      JSON.stringify({ version: 1, authority: authority, issuedAt: now, expiresAt: now + ttl }),
      'utf8',
    ).toString('base64url')
    const sig = crypto.createHmac('sha256', key).update(body).digest('base64url')
    const name = 'dsh-auth-' + crypto.createHash('sha256').update(authority).digest('base64url')
    const value = name + '=v1.' + body + '.' + sig
    cache.set(authority, { at: now, value: value })
    return value
  }
}

// ---- 跨 origin 交接令牌：一次性、绑线路、90 秒过期 ------------------------------
export function createHandoff(options) {
  const secret = options.secret
  const ttlMs = options.ttlMs
  const used = new Map()

  function sign(routeId) {
    const exp = Date.now() + ttlMs
    const nonce = crypto.randomBytes(9).toString('base64url')
    const payload = [String(routeId || 'any'), 'handoff', String(exp), nonce].join('|')
    const mac = crypto.createHmac('sha256', secret).update(payload).digest('base64url')
    return Buffer.from(payload, 'utf8').toString('base64url') + '.' + mac
  }

  function verify(token, routeId) {
    const parts = String(token || '').split('.')
    if (parts.length !== 2) return false
    let payload
    try { payload = Buffer.from(parts[0], 'base64url').toString('utf8') } catch { return false }
    const fields = payload.split('|')
    if (fields.length !== 4) return false
    const id = fields[0]
    const purpose = fields[1]
    const exp = Number(fields[2])
    const nonce = fields[3]
    if (purpose !== 'handoff') return false
    if (routeId && id !== String(routeId)) return false
    if (!Number.isFinite(exp) || exp <= Date.now()) return false
    const mac = crypto.createHmac('sha256', secret).update(payload).digest('base64url')
    if (!safeEqual(mac, parts[1])) return false
    if (used.has(nonce)) return false
    used.set(nonce, exp)
    const now = Date.now()
    for (const entry of used) if (entry[1] <= now) used.delete(entry[0])
    return true
  }

  return { sign: sign, verify: verify }
}

// ---- 单实例守卫：用「命名管道 / unix socket」占位，抢到者独行 --------------------
export function lockAddress(name, stateDir) {
  if (process.platform === 'win32') return '\\\\.\\pipe\\' + name
  return path.join(stateDir, name + '.sock')
}

function canConnect(address, timeoutMs) {
  return new Promise(function (resolve) {
    let settled = false
    const socket = net.connect(address)
    const done = function (value) {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(value)
    }
    socket.once('connect', function () { done(true) })
    socket.once('error', function () { done(false) })
    setTimeout(function () { done(false) }, timeoutMs || 400).unref()
  })
}

export async function acquireInstanceLock(name, stateDir, log) {
  const address = lockAddress(name, stateDir)
  if (await canConnect(address, 400)) return { ok: false, reason: 'another instance holds ' + address, address: address }
  if (process.platform !== 'win32') { try { fs.unlinkSync(address) } catch {} }
  // 握手 socket 必须自带 error handler：抢锁方连上就 destroy 会触发 EPIPE，
  // 没有 handler 时它是未捕获异常，会直接崩掉占着锁的那个进程。
  const server = net.createServer(function (socket) {
    socket.on('error', function () {})
    try { socket.end('locked\n') } catch {}
  })
  const started = await new Promise(function (resolve) {
    server.once('error', function (error) { resolve(error.code === 'EADDRINUSE' ? 'busy' : 'error:' + error.code) })
    server.listen(address, function () { resolve(true) })
  })
  if (started !== true) {
    if (log) log.error('lock', '单实例守卫失败：' + String(started) + ' @ ' + address)
    return { ok: false, reason: String(started), address: address }
  }
  return {
    ok: true,
    address: address,
    release: function () { try { server.close() } catch {} },
  }
}

// ---- 命令 helper -----------------------------------------------------------------
export function runCommand(bin, args, options) {
  const opts = options || {}
  return new Promise(function (resolve) {
    execFile(bin, args, {
      windowsHide: true,
      timeout: opts.timeoutMs || 8000,
      maxBuffer: opts.maxBuffer || 8 * 1024 * 1024,
      env: opts.env || process.env,
    }, function (error, stdout, stderr) {
      resolve({ ok: !error, code: error && error.code ? error.code : 0, stdout: String(stdout || ''), stderr: String(stderr || '') })
    })
  })
}

// Windows 上 .cmd/.bat 不是可执行映像，直接 spawn/execFile 会 EINVAL；
// 便携安装（scoop 的 shim、npm 的 .cmd、测试桩）都会是这种形态，统一走 cmd.exe /c。
const WIN_SHIM = /\.(cmd|bat)$/i

export function commandSpec(bin, args) {
  if (process.platform === 'win32' && WIN_SHIM.test(String(bin))) {
    return { command: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', bin].concat(args) }
  }
  return { command: bin, args: args }
}

export function spawnCommand(bin, args, options) {
  const spec = commandSpec(bin, args)
  return spawn(spec.command, spec.args, Object.assign({ windowsHide: true }, options || {}))
}

export function execCommand(bin, args, options) {
  const spec = commandSpec(bin, args)
  return runCommand(spec.command, spec.args, options)
}

export function findBinary(bin) {
  return runCommand(process.platform === 'win32' ? 'where' : 'which', [bin], { timeoutMs: 4000 })
    .then(function (result) { return result.ok ? result.stdout.split(/\r?\n/)[0].trim() : null })
}

// ---- 本插件自己 spawn 的子进程登记（P3） -----------------------------------------
// 只在 stateDir 里记「我起过的 pid」，cf-stop 之后只按这个名单停进程。
// 绝不再用 `Get-Process cloudflared | Stop-Process -Force` 这种广域 kill ——
// 那会把用户自己起的 cloudflared（别的项目、别的隧道）一起杀掉，属于真实事故级误伤。
export const OWNED_CHILD_FILE = 'cf-child.json'
export const OWNED_CHILD_MAX_AGE_MS = 24 * 3600 * 1000

function ownedChildPath(stateDir) {
  return path.join(String(stateDir || ''), OWNED_CHILD_FILE)
}

function readOwnedChildRecords(stateDir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(ownedChildPath(stateDir), 'utf8'))
    if (Array.isArray(parsed)) return parsed.filter(function (item) { return item && Number(item.pid) > 0 })
  } catch (e) {}
  return []
}

function writeOwnedChildRecords(stateDir, records) {
  try {
    ensureDir(stateDir)
    fs.writeFileSync(ownedChildPath(stateDir), JSON.stringify(records.slice(-32), null, 2) + '\n')
  } catch (e) {}
}

/** 记一条「这个 pid 是我起的」；同名同 pid 覆盖，避免文件无限长。 */
export function recordOwnedChild(stateDir, name, pid) {
  const value = Number(pid)
  if (!stateDir || !Number.isFinite(value) || value <= 0) return false
  const records = readOwnedChildRecords(stateDir).filter(function (item) {
    return !(item.pid === value && item.name === name)
  })
  records.push({ name: String(name || ''), pid: value, at: Date.now() })
  writeOwnedChildRecords(stateDir, records)
  return true
}

/** 读某类子进程的登记（默认剔掉 24h 前的旧记录：pid 早已被系统复用）。 */
export function readOwnedChildren(stateDir, name) {
  const now = Date.now()
  return readOwnedChildRecords(stateDir)
    .filter(function (item) { return !name || item.name === name })
    .filter(function (item) { return !item.at || now - Number(item.at) <= OWNED_CHILD_MAX_AGE_MS })
}

export function forgetOwnedChild(stateDir, pid) {
  const value = Number(pid)
  if (!stateDir || !Number.isFinite(value)) return false
  const records = readOwnedChildRecords(stateDir).filter(function (item) { return item.pid !== value })
  writeOwnedChildRecords(stateDir, records)
  return true
}

/** pid 现在是什么进程（用来防 pid 复用误杀）；拿不到返回空串。 */
export async function processImageName(pid) {
  const value = Number(pid)
  if (!Number.isFinite(value) || value <= 0) return ''
  if (process.platform === 'win32') {
    const out = await runCommand('tasklist', ['/FI', 'PID eq ' + value, '/FO', 'CSV', '/NH'], { timeoutMs: 6000 })
    const match = /^"([^"]+)","(\d+)"/.exec(String(out.stdout || '').trim())
    if (match && Number(match[2]) === value) return match[1].toLowerCase()
    return ''
  }
  const out = await runCommand('ps', ['-p', String(value), '-o', 'comm='], { timeoutMs: 6000 })
  return out.ok ? String(out.stdout || '').trim().split(/[\\/]/).pop().toLowerCase() : ''
}

/**
 * 只停本插件登记过、且进程映像名仍然匹配的子进程。
 * 返回 { ok, stopped:[pid], skipped:[{pid,reason}] }；pid 未知时调用方据此给结构化提示。
 */
export async function stopOwnedChildren(stateDir, name, imageHint) {
  const owned = readOwnedChildren(stateDir, name)
  const stopped = []
  const skipped = []
  for (const record of owned) {
    const image = await processImageName(record.pid)
    if (!image) {
      // 进程已经不在了：清掉登记，不算失败
      forgetOwnedChild(stateDir, record.pid)
      skipped.push({ pid: record.pid, reason: 'not-running' })
      continue
    }
    if (imageHint && image.indexOf(String(imageHint).toLowerCase()) === -1) {
      // pid 已被系统复用给别的进程：绝不误杀，只清登记
      forgetOwnedChild(stateDir, record.pid)
      skipped.push({ pid: record.pid, reason: 'image-mismatch:' + image })
      continue
    }
    const result = process.platform === 'win32'
      ? await runCommand('taskkill', ['/PID', String(record.pid), '/T', '/F'], { timeoutMs: 8000 })
      : await runCommand('kill', ['-TERM', String(record.pid)], { timeoutMs: 8000 })
    if (result.ok) {
      stopped.push(record.pid)
      forgetOwnedChild(stateDir, record.pid)
    } else {
      skipped.push({ pid: record.pid, reason: String(result.stderr || result.stdout || 'kill-failed').trim().slice(0, 160) })
    }
  }
  return { ok: stopped.length > 0, stopped: stopped, skipped: skipped, owned: owned.length }
}


// ---- HTTP 探测：读一点就断，返回毫秒；失败带 code --------------------------------
/** 配置里的 bin 既可以是命令名（走 PATH），也可以是绝对/相对路径（便携安装）。 */
export async function resolveBinary(bin) {
  const text = String(bin || '').trim()
  if (!text) return null
  if (/[\\/]/.test(text)) {
    try {
      fs.accessSync(text, fs.constants.X_OK)
      return text
    } catch {
      return null
    }
  }
  return findBinary(text)
}

export function probeHttp(url, timeoutMs) {
  return new Promise(function (resolve, reject) {
    const started = Date.now()
    let settled = false
    const lib = /^https:/i.test(url) ? https : http
    let request
    const fail = function (code, message) {
      if (settled) return
      settled = true
      const error = new Error(message || code)
      error.code = code
      try { if (request) request.destroy() } catch {}
      reject(error)
    }
    try {
      request = lib.request(url, {
        method: 'GET',
        timeout: timeoutMs,
        // tailnet serve / funnel 用自签链，探测必须放行；这里只探测，不转发任何流量。
        rejectUnauthorized: false,
        headers: { 'user-agent': 'dsh-web-remote-probe', accept: '*/*', 'cache-control': 'no-store' },
      }, function (res) {
        const ok = res.statusCode >= 200 && res.statusCode < 400
        res.on('data', function () { res.destroy() })
        res.on('end', function () { res.destroy() })
        if (!ok) return fail('PROBE_STATUS', 'HTTP ' + res.statusCode)
        if (settled) return
        settled = true
        resolve(Date.now() - started)
      })
      request.on('timeout', function () { fail('PROBE_TIMEOUT', 'timeout after ' + timeoutMs + 'ms') })
      request.on('error', function (error) { fail(error.code || 'PROBE_FAIL', error.message) })
      request.end()
    } catch (error) {
      fail(error.code || 'PROBE_FAIL', error.message)
    }
  })
}

// ---- 平台守护抽象：只生成描述与文件，安装动作必须显式调用 ------------------------
export function watchdogDescriptor(options) {
  const opts = options || {}
  const platform = opts.platform || process.platform
  const nodePath = opts.nodePath || process.execPath
  const entry = opts.entry
  const taskName = opts.taskName || 'DSH-AccessConsole'
  const mode = opts.mode === 'supervise' ? '--supervise' : '--serve'
  const args = [nodePath, entry, mode]
  const commandLine = args.map(function (part) { return /[\s"]/.test(part) ? '"' + part + '"' : part }).join(' ')
  const home = opts.home || os.homedir()

  if (platform === 'win32') {
    return {
      kind: 'schtasks',
      description: 'Windows 计划任务：登录时拉起；进程内 --supervise 负责崩溃重启',
      bin: 'schtasks',
      install: ['/Create', '/TN', taskName, '/SC', 'ONLOGON', '/RL', 'LIMITED', '/F', '/TR', commandLine],
      uninstall: ['/Delete', '/TN', taskName, '/F'],
      status: ['/Query', '/TN', taskName, '/FO', 'LIST'],
      commandLine: commandLine,
    }
  }

  if (platform === 'darwin') {
    const plistPath = path.join(home, 'Library', 'LaunchAgents', 'com.dsh.access-console.plist')
    const plist = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0"><dict>',
      '  <key>Label</key><string>com.dsh.access-console</string>',
      '  <key>ProgramArguments</key><array>',
      '    <string>' + nodePath + '</string>',
      '    <string>' + entry + '</string>',
      '    <string>' + mode + '</string>',
      '  </array>',
      '  <key>RunAtLoad</key><true/>',
      '  <key>KeepAlive</key><true/>',
      '  <key>ProcessType</key><string>Background</string>',
      '  <key>StandardOutPath</key><string>' + path.join(home, 'Library', 'Logs', 'dsh-web-remote.log') + '</string>',
      '  <key>StandardErrorPath</key><string>' + path.join(home, 'Library', 'Logs', 'dsh-web-remote.err.log') + '</string>',
      '</dict></plist>',
      '',
    ].join('\n')
    return {
      kind: 'launchd',
      description: 'launchd LaunchAgent：RunAtLoad + KeepAlive',
      bin: 'launchctl',
      plistPath: plistPath,
      file: { path: plistPath, content: plist },
      install: ['load', '-w', plistPath],
      uninstall: ['unload', '-w', plistPath],
      status: ['list', 'com.dsh.access-console'],
      commandLine: commandLine,
    }
  }

  const unitPath = path.join(home, '.config', 'systemd', 'user', 'dsh-web-remote.service')
  const unit = [
    '[Unit]',
    'Description=DSH access console gateway',
    'After=network-online.target',
    '',
    '[Service]',
    'Type=simple',
    'ExecStart=' + commandLine,
    'Restart=always',
    'RestartSec=5',
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n')
  return {
    kind: 'systemd',
    description: 'systemd --user unit：Restart=always',
    bin: 'systemctl',
    unitPath: unitPath,
    file: { path: unitPath, content: unit },
    install: ['--user', 'enable', '--now', 'dsh-web-remote.service'],
    uninstall: ['--user', 'disable', '--now', 'dsh-web-remote.service'],
    status: ['--user', 'is-active', 'dsh-web-remote.service'],
    commandLine: commandLine,
  }
}

export function writeWatchdogFile(descriptor) {
  if (!descriptor || !descriptor.file) return null
  ensureDir(path.dirname(descriptor.file.path))
  fs.writeFileSync(descriptor.file.path, descriptor.file.content, 'utf8')
  return descriptor.file.path
}

