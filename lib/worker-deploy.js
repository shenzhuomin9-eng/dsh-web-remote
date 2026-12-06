// dsh-web-remote / lib/worker-deploy.js
// Cloudflare API（不需要 wrangler）：验证 token → 取 account → 建/复用 KV → 上传 Worker（带 KV 绑定）
// → 开 workers.dev 子域 → 写当前隧道地址。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const DEFAULT_BASE = 'https://api.cloudflare.com/client/v4'

function base() {
  return String(process.env.CF_API_BASE || DEFAULT_BASE).replace(/\/$/, '')
}

// D2：Cloudflare 一次调用最多等 8s。上游挂住不回包时必须有明确失败，否则卡片动作会永久挂着。
export const CF_TIMEOUT_MS = 8000
export const CF_TIMEOUT_MESSAGE = 'Cloudflare 8 秒无响应，检查网络或稍后重试'
// D3：上游错误体一律截到这个长度再进 message（曾把 20KB 的 errors[0].message 原样回显给面板）。
export const CF_ERROR_TEXT_MAX = 300

function clip(text, max) {
  const value = String(text === undefined || text === null ? '' : text)
  const limit = Number(max) || CF_ERROR_TEXT_MAX
  if (value.length <= limit) return value
  // 省略号也算长度：最终长度严格 ≤ limit
  return value.slice(0, limit - 1) + '…'
}

async function cf(pathname, init) {
  const request = Object.assign({}, init || {})
  // 调用方自带 signal 时保留（网关的卡片动作有更短的整段截止时间），否则用 8s 超时。
  if (!request.signal) request.signal = AbortSignal.timeout(CF_TIMEOUT_MS)
  let res
  try {
    res = await fetch(base() + pathname, request)
  } catch (error) {
    const aborted = error && (error.name === 'TimeoutError' || error.name === 'AbortError' || error.code === 'ABORT_ERR')
    // AbortSignal 超时时 Node 会销毁 socket；这里再兜一层，保证「超时」与「网络错」能区分开。
    if (aborted) {
      const err = new Error(CF_TIMEOUT_MESSAGE)
      err.code = 'CF_TIMEOUT'
      err.timeout = true
      throw err
    }
    const err = new Error('CF 网络错误: ' + clip((error && error.message) || error))
    err.code = 'CF_NETWORK'
    throw err
  }
  let text = ''
  try {
    text = await res.text()
  } catch (error) {
    const err = new Error('CF 响应读取失败: ' + clip((error && error.message) || error))
    err.code = 'CF_NETWORK'
    throw err
  }
  let json = null
  try { json = JSON.parse(text) } catch (e) {}
  if (!res.ok) {
    const e = (json && json.errors && json.errors[0]) || {}
    // 两条分支统一截断（含 text 分支），末尾加「…」表示被截
    // 前缀也算进长度：整条 message 不超过 CF_ERROR_TEXT_MAX
    const raw = e.message || text
    const err = new Error(clip('CF ' + res.status + (raw ? ': ' + raw : ''), CF_ERROR_TEXT_MAX))
    err.status = res.status
    err.cfCode = e.code
    throw err
  }
  return json
}

function auth(token) {
  // 粘贴板经常带换行/空格；HTTP header 里出现换行会被 CF 直接回 400 Invalid request headers。
  return { authorization: 'Bearer ' + String(token || '').trim() }
}

export async function verifyToken(token) {
  const j = await cf('/user/tokens/verify', { headers: auth(token) })
  return { ok: true, status: (j.result && j.result.status) || 'unknown' }
}

export async function listAccounts(token) {
  const j = await cf('/accounts', { headers: auth(token) })
  return (j.result || []).map((a) => ({ id: a.id, name: a.name }))
}

export async function ensureKv(token, accountId, title) {
  const j = await cf('/accounts/' + accountId + '/storage/kv/namespaces', { headers: auth(token) })
  const found = (j.result || []).find((n) => n.title === title)
  if (found) return { ok: true, id: found.id, reused: true }
  const made = await cf('/accounts/' + accountId + '/storage/kv/namespaces', {
    method: 'POST',
    headers: Object.assign({ 'content-type': 'application/json' }, auth(token)),
    body: JSON.stringify({ title: title }),
  })
  return { ok: true, id: made.result && made.result.id, reused: false }
}

export async function deployWorker(opts) {
  const { token, accountId, scriptName, workerSource, kvNamespaceId } = opts
  if (!token) return { ok: false, code: 'NEED_TOKEN' }
  if (!accountId) return { ok: false, code: 'NEED_ACCOUNT' }
  const metadata = { main_module: 'worker.js', compatibility_date: '2025-01-01', compatibility_flags: ['nodejs_compat'] }
  if (kvNamespaceId) metadata.bindings = [{ type: 'kv_namespace', name: 'UPSTREAM', namespace_id: kvNamespaceId }]
  const form = new FormData()
  form.append('metadata', JSON.stringify(metadata))
  form.append('worker.js', new File([workerSource], 'worker.js', { type: 'application/javascript+module' }))
  await cf('/accounts/' + accountId + '/workers/scripts/' + scriptName, {
    method: 'PUT', headers: auth(token), body: form,
  })
  return { ok: true }
}

export async function enableSubdomain(opts) {
  const { token, accountId, scriptName } = opts
  // 栈里是 POST（PUT 会 405 Method not allowed for this authentication scheme）
  await cf('/accounts/' + accountId + '/workers/scripts/' + scriptName + '/subdomain', {
    method: 'POST',
    headers: Object.assign({ 'content-type': 'application/json' }, auth(token)),
    body: JSON.stringify({ enabled: true, previews_enabled: false }),
  })
  const acc = await cf('/accounts/' + accountId + '/workers/subdomain', { headers: auth(token) })
  const zone = acc && acc.result && acc.result.subdomain
  return { ok: true, domain: zone ? scriptName + '.' + zone + '.workers.dev' : '' }
}

export async function putKv(opts) {
  const { token, accountId, namespaceId, key, value } = opts
  await cf('/accounts/' + accountId + '/storage/kv/namespaces/' + namespaceId + '/values/' + encodeURIComponent(key), {
    method: 'PUT',
    headers: Object.assign({ 'content-type': 'text/plain' }, auth(token)),
    body: String(value),
  })
  return { ok: true }
}

// 仓库自带的 Worker 源码位置：npm 包 / 别人 clone 下来都在 lib/cf-worker.js，
// 所以部署链路不再依赖任何本机绝对路径（P1：以前默认读 D:/dsh-home/cf-relay/worker.js，换台机器必 ENOENT）。
const BUNDLED_WORKER = fileURLToPath(new URL('./cf-worker.js', import.meta.url))

/**
 * 取 Worker 源码。优先级（每一项失败就往下走，绝不因为某台机器没有某个目录就整体失败）：
 *   1) 显式传入的 dir
 *   2) 环境变量 CF_WORKER_DIR（兼容老部署把 worker.js 放在自选目录）
 *   3) 仓库自带的 lib/cf-worker.js（默认，任何人 clone/npm 装都有）
 *   4) D:/dsh-home/cf-relay —— 只作本机老布局的最后兜底
 */
export function workerSource(dir) {
  const candidates = []
  if (dir) candidates.push(path.join(String(dir), 'worker.js'))
  if (process.env.CF_WORKER_DIR) candidates.push(path.join(String(process.env.CF_WORKER_DIR), 'worker.js'))
  candidates.push(BUNDLED_WORKER)
  candidates.push(path.join('D:/dsh-home/cf-relay', 'worker.js'))
  for (const candidate of candidates) {
    try {
      const text = fs.readFileSync(candidate, 'utf8')
      if (text && text.trim()) return text
    } catch (e) {}
  }
  const error = new Error('找不到 Cloudflare Worker 源码：仓库内 lib/cf-worker.js 缺失或为空，可用 CF_WORKER_DIR 指向含 worker.js 的目录')
  error.code = 'WORKER_SOURCE_MISSING'
  throw error
}

/** 当前实际会被部署的 Worker 源码路径（面板/自检用来解释"用的是哪一份"）。 */
export function workerSourcePath(dir) {
  const candidates = []
  if (dir) candidates.push(path.join(String(dir), 'worker.js'))
  if (process.env.CF_WORKER_DIR) candidates.push(path.join(String(process.env.CF_WORKER_DIR), 'worker.js'))
  candidates.push(BUNDLED_WORKER)
  candidates.push(path.join('D:/dsh-home/cf-relay', 'worker.js'))
  for (const candidate of candidates) {
    try {
      if (fs.readFileSync(candidate, 'utf8').trim()) return String(candidate)
    } catch (e) {}
  }
  return ''
}
