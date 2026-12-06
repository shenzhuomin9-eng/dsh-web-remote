// dsh-web-remote / lib/tunnel-sync.js
// 隧道地址漂移自动同步（FR-3.2 / FR-3.3）：
// cloudflared 每次重启都会换一个 trycloudflare 地址，Worker 里 KV 的 primary 一旦落后，
// 固定域名就会 502。这里每 routes.worker.syncMs 读一次 primary.txt，
// 值变了（且形如 http(s)://）就把新地址 PUT 进 KV，并把结果记进 stateDir/kv-sync.json。
//
// 三条硬约束（都来自真实事故）：
// 1) 没配置 Cloudflare（缺 cf-token.txt / cf-account.txt / cf-kv.txt）时一次 fetch 都不许发；
// 2) 同一个地址不重复写，去重以 kv-sync.json 里的 value 为准（避免每 5s 打一次 Cloudflare）；
// 3) putKv 必须可注入 —— 测试用假实现统计调用次数，不碰网络。
import fs from 'node:fs'
import path from 'node:path'

import { putKv } from './worker-deploy.js'

export const KV_SYNC_FILE = 'kv-sync.json'
// F2：Cloudflare 凭据「上次校验」的结果。以前任何 verify 失败都会删 cf-token.txt，
// 连不上网（CF_TIMEOUT/CF_NETWORK）也删 —— 用户一断网就被当成"token 坏了"。
// 现在只有确认鉴权失败才删；其余情况把结果写在这里，面板据此显示「上次校验失败（凭据已保留）」。
export const CF_VERIFY_FILE = 'cf-verify.json'

export function readCfVerify(stateDir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(stateDir, CF_VERIFY_FILE), 'utf8'))
    if (parsed && typeof parsed === 'object') {
      return {
        ok: parsed.ok !== false,
        at: Number(parsed.at) || 0,
        code: String(parsed.code || ''),
        reason: String(parsed.reason || ''),
        status: parsed.status === undefined ? null : parsed.status,
      }
    }
  } catch (e) {}
  return { ok: true, at: 0, code: '', reason: '', status: null }
}

// 老布局的隧道目录：默认一个都不猜（见下方说明），需要时用环境变量显式加回来。
export const LEGACY_TUNNEL_DIRS_ENV = 'DSH_WEB_REMOTE_LEGACY_TUNNEL_DIRS'
// 硬编码盘符只在「用户显式给出」时出现：默认空数组意味着任何机器上都不会去读别人的目录。
// 本机老布局（如 D:/dsh-home/cf-relay）把目录写进上面那个环境变量即可，代码里不再有第二份猜测逻辑。
export const DEFAULT_LEGACY_TUNNEL_DIRS = []

export function legacyTunnelDirs() {
  const raw = process.env[LEGACY_TUNNEL_DIRS_ENV]
  if (raw === undefined) return DEFAULT_LEGACY_TUNNEL_DIRS.slice()
  return String(raw)
    .split(/[;,]/)
    .map(function (item) { return item.trim() })
    .filter(Boolean)
}

// D4：隧道地址的硬性形状。Worker 拿到带空白/换行的值会直接坏掉，
// 20KB 的「地址」也会把 KV 撑坏，所以只接受「单行、无空白、≤2048 字符的 http(s) 地址」。
export const TUNNEL_VALUE_MAX = 2048
export const TUNNEL_VALUE_PATTERN = /^https?:\/\/[^\s]+$/

export function isValidTunnelValue(value) {
  const text = String(value === undefined || value === null ? '' : value)
  if (!text || text.length > TUNNEL_VALUE_MAX) return false
  if (/\s/.test(text)) return false
  return TUNNEL_VALUE_PATTERN.test(text)
}

/**
 * 隧道地址的唯一解析入口（P2）。
 * 优先级：stateDir/primary.txt → 可选的 legacy 目录（env DSH_WEB_REMOTE_LEGACY_TUNNEL_DIRS）。
 * 面板卡片、/api/access/health 的 tunnel.value、隧道漂移同步、cf-fixed 卡片动作全部走这一份，
 * 禁止再出现「health 读 stateDir、卡片读 homedir」这种两套数据源（实测会导致部署后 tunnel.value 为空）。
 */
export function resolvePrimary(stateDir) {
  const dirs = [stateDir].concat(legacyTunnelDirs()).filter(Boolean)
  for (const dir of dirs) {
    try {
      const value = String(fs.readFileSync(path.join(dir, 'primary.txt'), 'utf8')).trim()
      // 与写 KV 用同一套形状校验：卡片/健康端点不该显示一个 Worker 也用不了的脏地址
      if (isValidTunnelValue(value)) return value
    } catch (e) {}
  }
  return ''
}

/** 隧道地址 + 它来自哪个目录（排障/健康端点用来解释"读的是哪一份"）。 */
export function resolvePrimaryDetail(stateDir) {
  const dirs = [stateDir].concat(legacyTunnelDirs()).filter(Boolean)
  for (const dir of dirs) {
    try {
      const value = String(fs.readFileSync(path.join(dir, 'primary.txt'), 'utf8')).trim()
      if (isValidTunnelValue(value)) return { value: value, dir: dir }
    } catch (e) {}
  }
  return { value: '', dir: '' }
}

/** 兼容旧调用名：读取「可用」的隧道地址（脏值一律视为没有地址）。 */
export function readTunnelValue(stateDir) {
  return resolvePrimary(stateDir)
}

/**
 * 原始读：不做形状校验，专门给隧道同步用 —— 它要能看见「有内容但形状不合法」的脏值，
 * 才能记 INVALID_TUNNEL_VALUE 并拒绝写 KV。展示路径（卡片/health）仍走 resolvePrimary。
 */
export function readPrimaryRaw(stateDir) {
  const dirs = [stateDir].concat(legacyTunnelDirs()).filter(Boolean)
  for (const dir of dirs) {
    try {
      const value = String(fs.readFileSync(path.join(dir, 'primary.txt'), 'utf8')).trim()
      if (value) return value
    } catch (e) {}
  }
  return ''
}

/** Cloudflare 侧配置：部署成功时由 cf-fixed 卡片动作写入，缺失任意一个都视为「未配置」。 */
export function readCfConfig(stateDir) {
  const read = function (name) {
    try { return String(fs.readFileSync(path.join(stateDir, name), 'utf8')).trim() } catch (e) { return '' }
  }
  const token = read('cf-token.txt')
  const accountId = read('cf-account.txt')
  const namespaceId = read('cf-kv.txt')
  return { token: token, accountId: accountId, namespaceId: namespaceId, configured: Boolean(token && accountId && namespaceId) }
}

/**
 * t42：CF 凭据「自愈发现」。
 * 老用户是用脚本部署的，状态目录里只有 cf-token.txt + worker-domain.txt，缺 cf-account.txt / cf-kv.txt
 * （这两个文件以前只有「面板点部署」才会写）→ readCfConfig().configured=false → 隧道同步每 5s 静默跳过，
 * 面板却照样显示「可用」，隧道漂移后 Worker 502 而面板没有任何提示（R3 形态）。
 * 这里用已有的 token 反查账号与 title=dsh-relay-upstream 的 KV 命名空间，成功就落盘，之后按文件存在性短路。
 */
export const CF_DISCOVER = {
  backoffMs: 60000,            // 失败后 60s 再试（绝不在每个 5s tick 上打 CF）
  timeoutMs: 8000,
  kvTitle: 'dsh-relay-upstream',
}

export async function discoverCfConfig(opts) {
  const o = opts || {}
  const token = String(o.token || '')
  if (!token) return { ok: false, code: 'CF_NO_TOKEN' }
  const base = String(o.base || process.env.CF_API_BASE || 'https://api.cloudflare.com/client/v4').replace(/\/+$/, '')
  const doFetch = typeof o.fetchImpl === 'function' ? o.fetchImpl : (typeof fetch === 'function' ? fetch : null)
  if (!doFetch) return { ok: false, code: 'CF_NO_FETCH' }
  const timeoutMs = Math.max(1000, Number(o.timeoutMs) || CF_DISCOVER.timeoutMs)
  const call = async function (pathname) {
    const init = { headers: { authorization: 'Bearer ' + token } }
    if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) init.signal = AbortSignal.timeout(timeoutMs)
    const res = await doFetch(base + pathname, init)
    const status = Number(res && res.status) || 0
    let json = null
    try { json = await res.json() } catch (e) {}
    if (status === 401 || status === 403) {
      const err = new Error('CF ' + status + '（token 无 Account Settings:Read 权限）')
      err.code = 'CF_NO_ACCOUNT_READ'
      throw err
    }
    if (status >= 400 || (json && json.success === false)) {
      const first = json && json.errors && json.errors[0]
      const err = new Error('CF ' + status + (first && first.message ? ': ' + String(first.message).slice(0, 120) : ''))
      err.code = 'CF_DISCOVER_FAILED'
      throw err
    }
    return json || {}
  }
  try {
    const accounts = (await call('/accounts')).result || []
    const accountId = String((accounts[0] && accounts[0].id) || '')
    if (!accountId) return { ok: false, code: 'CF_NO_ACCOUNT_READ' }
    const namespaces = (await call('/accounts/' + accountId + '/storage/kv/namespaces')).result || []
    const found = namespaces.filter(function (n) { return n && n.title === CF_DISCOVER.kvTitle })[0]
    if (!found || !found.id) return { ok: false, code: 'CF_NO_KV_NAMESPACE', accountId: accountId }
    return { ok: true, accountId: accountId, namespaceId: String(found.id) }
  } catch (error) {
    const code = String((error && error.code) || '')
    if (code === 'CF_NO_ACCOUNT_READ' || code === 'CF_NO_KV_NAMESPACE') return { ok: false, code: code }
    const message = String((error && error.message) || error)
    if (/timeout|aborted|abort/i.test(message)) return { ok: false, code: 'CF_DISCOVER_TIMEOUT' }
    return { ok: false, code: 'CF_DISCOVER_FAILED', error: message.slice(0, 160) }
  }
}

/** 有没有部署过 Worker（worker-domain.txt 在）：没部署过就别去问 CF，保持「未配置时零网络」。 */
export function hasWorkerDomain(stateDir) {
  try { return Boolean(String(fs.readFileSync(path.join(stateDir, 'worker-domain.txt'), 'utf8')).trim()) } catch (e) { return false }
}

/** 自愈发现的产物落盘（账号 + KV 命名空间）：写成功之后 readCfConfig().configured 就变 true。 */
export function writeCfFiles(stateDir, accountId, namespaceId) {
  try {
    fs.mkdirSync(stateDir, { recursive: true })
    fs.writeFileSync(path.join(stateDir, 'cf-account.txt'), String(accountId) + '\n')
    fs.writeFileSync(path.join(stateDir, 'cf-kv.txt'), String(namespaceId) + '\n')
    return { ok: true }
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) }
  }
}

/**
 * 读同步结果：/api/access/health、/api/access/cards 与 cf-fixed 卡片提示都读这一份。
 * 缺文件时返回「还没有同步过」而不是抛错 —— 面板不能因为一个可选文件缺失就整页失败。
 */
export function readKvSync(stateDir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(stateDir, KV_SYNC_FILE), 'utf8'))
    if (parsed && typeof parsed === 'object') {
      return {
        value: String(parsed.value || ''),
        at: Number(parsed.at) || 0,
        ok: parsed.ok !== false,
        error: parsed.error ? String(parsed.error) : '',
      }
    }
  } catch (e) {}
  return { value: '', at: 0, ok: true, error: '' }
}

function writeKvSync(stateDir, data) {
  try {
    fs.mkdirSync(stateDir, { recursive: true })
    fs.writeFileSync(path.join(stateDir, KV_SYNC_FILE), JSON.stringify(data, null, 2) + '\n')
  } catch (e) {}
}

/**
 * createTunnelSync({ stateDir, logger, intervalMs, readTunnel, putKvValue, readCf })
 * - readTunnel()  → 当前隧道地址（默认读 stateDir/primary.txt）
 * - readCf()      → { token, accountId, namespaceId, configured }
 * - putKvValue()  → 写 KV，默认走 worker-deploy.putKv（真网络）；测试注入假实现即可零网络
 * 返回 { start, stop, tick, snapshot }。
 */
export function createTunnelSync(options) {
  const opts = options || {}
  const stateDir = String(opts.stateDir || '')
  const log = opts.logger || null
  const intervalMs = Math.max(200, Number(opts.intervalMs) || 5000)
  const readTunnel = typeof opts.readTunnel === 'function' ? opts.readTunnel : function () { return readPrimaryRaw(stateDir) }
  const readCf = typeof opts.readCf === 'function' ? opts.readCf : function () { return readCfConfig(stateDir) }
  const putKvValue = typeof opts.putKvValue === 'function' ? opts.putKvValue : function (args) { return putKv(args) }
  // t42：凭据自愈发现（可注入，测试零网络）
  const discoverCf = typeof opts.discoverCf === 'function' ? opts.discoverCf : discoverCfConfig
  const discoverBackoffMs = Math.max(1000, Number(opts.discoverBackoffMs) || CF_DISCOVER.backoffMs)
  const discoverState = { lastAt: 0, code: '', attempts: 0, ok: 0 }
  const info = { running: false, ticks: 0, puts: 0, skips: 0, errors: 0, lastAt: 0, lastValue: '', lastSkipped: '' }

  // 只在「有 token + 部署过 Worker + 缺账号/KV 文件」时尝试，且失败后按 backoffMs 退避；
  // 成功后两个文件就位，readCfConfig().configured 变 true，这里再也不会被调用（文件存在性短路）。
  async function maybeDiscoverCf(cf) {
    if (!cf || !cf.token) return { ok: false, code: 'CF_NO_TOKEN' }
    if (!hasWorkerDomain(stateDir)) return { ok: false, code: 'CF_NOT_DEPLOYED' }
    if (discoverState.lastAt && Date.now() - discoverState.lastAt < discoverBackoffMs) {
      return { ok: false, code: discoverState.code || 'CF_DISCOVER_BACKOFF', backoff: true }
    }
    discoverState.lastAt = Date.now()
    discoverState.attempts += 1
    let result = null
    try {
      result = await discoverCf({ token: cf.token, base: opts.cfBase, fetchImpl: opts.fetchImpl, timeoutMs: opts.discoverTimeoutMs })
    } catch (error) {
      result = { ok: false, code: 'CF_DISCOVER_FAILED', error: String((error && error.message) || error).slice(0, 160) }
    }
    if (!result || result.ok !== true) {
      discoverState.code = String((result && result.code) || 'CF_DISCOVER_FAILED')
      if (log) log.warn('sync', 'CF 凭据自愈失败（' + discoverState.code + '），' + Math.round(discoverBackoffMs / 1000) + 's 后再试；token 保留')
      return { ok: false, code: discoverState.code }
    }
    const written = writeCfFiles(stateDir, result.accountId, result.namespaceId)
    if (!written.ok) {
      discoverState.code = 'CF_DISCOVER_WRITE_FAILED'
      return { ok: false, code: discoverState.code }
    }
    discoverState.code = ''
    discoverState.ok += 1
    if (log) log.info('sync', 'CF 凭据自愈成功：已补齐 cf-account.txt / cf-kv.txt，隧道同步可以工作了')
    return { ok: true, accountId: result.accountId, namespaceId: result.namespaceId }
  }
  let timer = null
  let busy = false

  function snapshot() {
    const saved = readKvSync(stateDir)
    return {
      running: info.running,
      intervalMs: intervalMs,
      ticks: info.ticks,
      puts: info.puts,
      skips: info.skips,
      errors: info.errors,
      lastAt: info.lastAt,
      lastValue: info.lastValue,
      value: saved.value,
      at: saved.at,
      ok: saved.ok,
      error: saved.error,
      discover: { at: discoverState.lastAt, code: discoverState.code, attempts: discoverState.attempts, ok: discoverState.ok },
    }
  }

  // 单个周期：读地址 → 去重 → 没配置就立刻返回（零网络）→ 写 KV → 落盘结果。
  async function tick() {
    if (busy) return { ok: true, skipped: 'busy' }
    busy = true
    info.ticks += 1
    try {
      const value = String(readTunnel() || '').trim()
      info.lastAt = Date.now()
      // 空 = 还没隧道（正常现象，不当错误）；有内容但形状不合法 = 脏数据，必须记失败且绝不写 KV
      if (!value) {
        info.skips += 1
        info.lastSkipped = 'no-tunnel'
        return { ok: true, skipped: 'no-tunnel' }
      }
      if (!isValidTunnelValue(value)) {
        info.skips += 1
        info.errors += 1
        info.lastSkipped = 'invalid-value'
        writeKvSync(stateDir, { value: '', at: Date.now(), ok: false, error: 'INVALID_TUNNEL_VALUE' })
        if (log) log.warn('sync', 'primary.txt 里的隧道地址不合法（长度=' + value.length + '，含空白=' + /\s/.test(value) + '），已跳过且不写 KV')
        return { ok: false, skipped: 'invalid-value', error: 'INVALID_TUNNEL_VALUE', length: value.length }
      }
      info.lastValue = value
      const previous = readKvSync(stateDir)
      // 去重：同一个地址且上次写成功 → 不重复写；上次失败则继续重试（卡片会说「正在重试同步」）
      if (previous.value === value && previous.ok !== false) {
        info.skips += 1
        info.lastSkipped = 'same-value'
        return { ok: true, skipped: 'same-value', value: value }
      }
      let cf = readCf() || {}
      if (cf.configured === false || !(cf.token && cf.accountId && cf.namespaceId)) {
        // 老用户迁移路径：有 token + 部署过 Worker，但缺 cf-account/cf-kv → 自愈发现一次并立即继续本 tick
        const healed = await maybeDiscoverCf(cf)
        if (healed.ok) {
          cf = readCf() || {}
        } else if (healed.code === 'CF_NOT_DEPLOYED' || healed.code === 'CF_NO_TOKEN') {
          // 连 token 都没有 / 没部署过 → 保持「未配置时零网络请求」的既有约束
          info.skips += 1
          info.lastSkipped = 'not-configured'
          return { ok: true, skipped: 'not-configured' }
        }
      }
      if (!(cf.token && cf.accountId && cf.namespaceId)) {
        info.skips += 1
        info.errors += 1
        info.lastSkipped = 'cf-config-missing'
        // 记一条健康可读的 error（/api/access/health 的 sync.error、cf-fixed 卡片 note 都读它），
        // 但绝不删 token —— 用户可能只是缺 Account ID，填上就能好。
        writeKvSync(stateDir, { value: value, at: Date.now(), ok: false, error: discoverState.code || 'CF_CONFIG_MISSING' })
        return { ok: false, skipped: 'cf-config-missing', error: discoverState.code || 'CF_CONFIG_MISSING', value: value }
      }
      const at = Date.now()
      try {
        await putKvValue({ key: 'primary', value: value, token: cf.token, accountId: cf.accountId, namespaceId: cf.namespaceId, cf: cf })
        writeKvSync(stateDir, { value: value, at: at, ok: true, error: '' })
        info.puts += 1
        if (log) log.info('sync', 'KV primary 已跟随隧道更新为 ' + value)
        return { ok: true, value: value, at: at }
      } catch (error) {
        const message = String((error && error.message) || error)
        writeKvSync(stateDir, { value: value, at: at, ok: false, error: message })
        info.errors += 1
        if (log) log.warn('sync', 'KV 同步失败（' + message.slice(0, 120) + '），下个周期继续重试')
        return { ok: false, error: message, value: value }
      }
    } finally {
      busy = false
    }
  }

  function start() {
    if (timer) return
    info.running = true
    // 启动就先同步一次：隧道刚换地址时不必等满一个周期
    tick().catch(function () {})
    timer = setInterval(function () { tick().catch(function () {}) }, intervalMs)
    if (timer.unref) timer.unref()
  }

  function stop() {
    info.running = false
    if (timer) { clearInterval(timer); timer = null }
  }

  return { start: start, stop: stop, tick: tick, snapshot: snapshot, intervalMs: intervalMs }
}
