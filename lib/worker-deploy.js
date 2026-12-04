// dsh-web-remote / lib/worker-deploy.js
// Cloudflare API（不需要 wrangler）：验证 token → 取 account → 建/复用 KV → 上传 Worker（带 KV 绑定）
// → 开 workers.dev 子域 → 写当前隧道地址。
import fs from 'node:fs'
import path from 'node:path'

const DEFAULT_BASE = 'https://api.cloudflare.com/client/v4'

function base() {
  return String(process.env.CF_API_BASE || DEFAULT_BASE).replace(/\/$/, '')
}

async function cf(pathname, init) {
  const res = await fetch(base() + pathname, init)
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch (e) {}
  if (!res.ok) {
    const e = (json && json.errors && json.errors[0]) || {}
    const err = new Error('CF ' + res.status + ': ' + (e.message || text.slice(0, 160)))
    err.status = res.status
    err.cfCode = e.code
    throw err
  }
  return json
}

function auth(token) {
  return { authorization: 'Bearer ' + token }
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

export function workerSource(dir) {
  return fs.readFileSync(path.join(dir || 'D:/dsh-home/cf-relay', 'worker.js'), 'utf8')
}
