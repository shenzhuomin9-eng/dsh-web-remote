// 一键同步 Cloudflare Worker 固定域名：验证 token → 账号 → KV → 部署(带绑定) → 子域 → 写 KV
// 用法：CF_TOKEN=xxx node scripts/cf-sync.mjs
// worker 源码默认取自仓库自带的 lib/cf-worker.js；隧道地址与面板/健康端点同源（resolvePrimary）。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { verifyToken, listAccounts, ensureKv, deployWorker, enableSubdomain, putKv, workerSource, workerSourcePath } from '../lib/worker-deploy.js'
import { resolvePrimary } from '../lib/tunnel-sync.js'

const STATE = process.env.DSH_WEB_REMOTE_STATE || path.join(os.homedir(), '.dsh', 'dsh-web-remote')
const SCRIPT = process.env.CF_SCRIPT || 'dsh-relay'

function readQuiet(dir, name) {
  try { return String(fs.readFileSync(path.join(dir, name), 'utf8')).trim() } catch (e) { return '' }
}

const token = process.env.CF_TOKEN || readQuiet(STATE, 'cf-token.txt')
const tunnel = resolvePrimary(STATE)
const fallback = process.env.CF_FALLBACK || (readQuiet(STATE, 'ts-hostname.txt') ? 'https://' + readQuiet(STATE, 'ts-hostname.txt') + '/' : '')

const out = { state: STATE, tunnel: tunnel, workerSourcePath: workerSourcePath() }
try {
  if (!token) throw new Error('没有 token：先设置 CF_TOKEN 或在面板里粘贴一次')
  out.verify = (await verifyToken(token)).status
  const accounts = await listAccounts(token)
  const accountId = process.env.CF_ACCOUNT || (accounts[0] && accounts[0].id) || ''
  if (!accountId) throw new Error('读不到账号，请设置 CF_ACCOUNT')
  out.account = accountId
  const kv = await ensureKv(token, accountId, 'dsh-relay-upstream')
  out.kv = kv.id
  await deployWorker({ token, accountId, scriptName: SCRIPT, workerSource: workerSource(), kvNamespaceId: kv.id })
  const sub = await enableSubdomain({ token, accountId, scriptName: SCRIPT })
  out.domain = sub.domain
  if (tunnel) await putKv({ token, accountId, namespaceId: kv.id, key: 'primary', value: tunnel })
  if (fallback) await putKv({ token, accountId, namespaceId: kv.id, key: 'fallback', value: fallback })
  fs.mkdirSync(STATE, { recursive: true })
  fs.writeFileSync(path.join(STATE, 'cf-token.txt'), token)
  fs.writeFileSync(path.join(STATE, 'cf-account.txt'), accountId)
  fs.writeFileSync(path.join(STATE, 'cf-kv.txt'), String(kv.id || ''))
  if (sub.domain) fs.writeFileSync(path.join(STATE, 'worker-domain.txt'), sub.domain)
  out.saved = ['cf-token.txt', 'cf-account.txt', 'cf-kv.txt', sub.domain ? 'worker-domain.txt' : null].filter(Boolean)
  out.ok = true
} catch (e) {
  out.ok = false
  out.error = String((e && e.message) || e)
}
console.log(JSON.stringify(out, null, 1))
process.exit(out.ok ? 0 : 1)
