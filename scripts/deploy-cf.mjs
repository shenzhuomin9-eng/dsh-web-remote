// 一次性部署脚本：验证 token → 账号 → KV → 上传 Worker（源码取仓库自带）→ 子域 → 写 KV
// 用法：CF_TOKEN=xxx node scripts/deploy-cf.mjs
// 注意：worker 源码默认来自 lib/cf-worker.js（仓库自带），不再依赖任何本机绝对路径。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { verifyToken, listAccounts, ensureKv, deployWorker, enableSubdomain, putKv, workerSource, workerSourcePath } from '../lib/worker-deploy.js'
import { resolvePrimary } from '../lib/tunnel-sync.js'

const STATE = process.env.DSH_WEB_REMOTE_STATE || path.join(os.homedir(), '.dsh', 'dsh-web-remote')

function readQuiet(dir, name) {
  try { return String(fs.readFileSync(path.join(dir, name), 'utf8')).trim() } catch (e) { return '' }
}

const token = process.env.CF_TOKEN || readQuiet(STATE, 'cf-token.txt')
const out = { state: STATE, workerSourcePath: workerSourcePath() }
try {
  out.verify = await verifyToken(token)
  const accounts = await listAccounts(token)
  out.accounts = accounts.map((a) => a.id + ' / ' + a.name)
  const accountId = process.env.CF_ACCOUNT || (accounts[0] && accounts[0].id) || ''
  if (!accountId) throw new Error('读不到账号，请设置 CF_ACCOUNT')
  const kv = await ensureKv(token, accountId, 'dsh-relay-upstream')
  out.kv = kv.id + (kv.reused ? ' (复用)' : ' (新建)')
  await deployWorker({ token, accountId, scriptName: 'dsh-relay', workerSource: workerSource(), kvNamespaceId: kv.id })
  out.deployed = true
  const sub = await enableSubdomain({ token, accountId, scriptName: 'dsh-relay' })
  out.domain = sub.domain
  // 隧道地址与面板/健康端点同源（resolvePrimary），不再自己拼路径
  const tunnel = resolvePrimary(STATE)
  out.tunnel = tunnel
  if (tunnel) await putKv({ token, accountId, namespaceId: kv.id, key: 'primary', value: tunnel })
  const tsHost = readQuiet(STATE, 'ts-hostname.txt')
  if (tsHost) await putKv({ token, accountId, namespaceId: kv.id, key: 'fallback', value: 'https://' + tsHost + '/' })
  out.kvWritten = { primary: tunnel || null, fallback: tsHost ? 'https://' + tsHost + '/' : null }
} catch (e) {
  out.error = String((e && e.message) || e)
}
console.log(JSON.stringify(out, null, 1))
