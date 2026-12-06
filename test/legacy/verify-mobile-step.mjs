// [已退役 2026-12-04] 本脚本验证的功能已下线，不再参与 CI，也不要直接运行
// （下面的相对 import 是旧路径，搬进 test/legacy/ 后已失效）。退役原因见 test/legacy/README.md。
// scripts/verify-mobile-step.mjs — p31 验收：bootstrap.mobile 步骤 / mobile-install 幂等 / 大 JSON gzip
import http from 'node:http'
import { createAccessConsole } from '../lib/index.js'

const PORT = 41858
const KEY = 'k-1234567890abcdef1234567890abcdef'
const inst = createAccessConsole({
  plugin: { logLevel: 'error', singleInstance: false },
  gateway: { host: '127.0.0.1', port: PORT },
  access: { key: KEY },
})
await inst.start()
await inst.ready
const base = 'http://127.0.0.1:' + PORT
const out = {}
try {
  const boot = await (await fetch(base + '/api/access/bootstrap')).json()
  const step = (boot.steps || []).find((s) => s.id === 'mobile') || null
  out.bootstrap = {
    ready: boot.ready,
    mobile: boot.mobile,
    step: step && { id: step.id, title: step.title, installed: step.installed, ready: step.ready, detail: step.detail, label: step.label, muted: step.muted, action: step.action, hint: step.hint },
  }
  const install = await (await fetch(base + '/api/access/bootstrap/mobile-install', { method: 'POST' })).json()
  out.mobileInstall = install

  // 先换钥匙 cookie（门禁开着时所有面板接口都需要它）
  const grant = await fetch(base + '/?k=' + KEY, { redirect: 'manual' })
  const cookie = String(grant.headers.get('set-cookie') || '').split(';')[0]
  out.grant = { status: grant.status, cookie: cookie ? 'ok' : 'missing' }

  // gzip：大 JSON 压，identity 不压
  const gz = await fetch(base + '/api/access/entries?qr=1', { headers: { 'accept-encoding': 'gzip', cookie } })
  out.gzip = { status: gz.status, encoding: gz.headers.get('content-encoding'), bytes: (await gz.arrayBuffer()).byteLength }
  out.identity = await new Promise((resolve, reject) => {
    http.get(base + '/api/access/entries?qr=1', { headers: { 'accept-encoding': 'identity', cookie } }, (res) => {
      res.resume()
      res.on('end', () => resolve({ status: res.statusCode, encoding: res.headers['content-encoding'] || null }))
    }).on('error', reject)
  })
  console.log(JSON.stringify(out, null, 1))
} catch (error) {
  console.error('MOBILE_VERIFY_FAIL', error && error.message)
  process.exitCode = 1
} finally {
  await inst.stop()
}
