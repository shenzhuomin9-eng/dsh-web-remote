// scripts/verify-json-gzip.mjs — 验收：插件自生成的大 JSON 有 gzip，小响应不加壳
import http from 'node:http'
import { createAccessConsole } from '../lib/index.js'

const inst = createAccessConsole({
  plugin: { logLevel: 'error', singleInstance: false },
  gateway: { host: '127.0.0.1', port: 41857 },
  access: { key: 'auto' },
})
await inst.start()
await inst.ready
const base = 'http://127.0.0.1:41857'
try {
  const big = await fetch(base + '/api/access/entries?qr=1', { headers: { 'accept-encoding': 'gzip' } })
  const bigBody = await big.arrayBuffer()
  const plan = await fetch(base + '/api/access/deploy/plan?route=cloudflare', { headers: { 'accept-encoding': 'gzip' } })
  const plain = await new Promise(function (resolve, reject) {
    http.get(base + '/api/access/entries?qr=1', { headers: { 'accept-encoding': 'identity' } }, function (res) {
      res.resume(); res.on('end', function () { resolve({ headers: res.headers, statusCode: res.statusCode }) })
    }).on('error', reject)
  })
  console.log(JSON.stringify({
    big: { status: big.status, encoding: big.headers.get('content-encoding'), bytes: bigBody.byteLength, vary: big.headers.get('vary') },
    plan: { status: plan.status, encoding: plan.headers.get('content-encoding') },
    identity: { status: plain.statusCode, encoding: plain.headers['content-encoding'] || null },
  }))
} catch (error) {
  console.error('GZIP_VERIFY_FAIL', error.message)
  process.exitCode = 1
} finally {
  await inst.stop()
}
