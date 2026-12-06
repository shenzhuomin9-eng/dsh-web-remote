#!/usr/bin/env node
// dsh-web-remote / scripts/e2e-gw.mjs
// 真机 E2E 用的独立网关启动器：进程内 createAccessConsole，端口/状态目录全部可覆盖，
// 绝不碰真实的 41790 / 41794 / 41901 与真实的 ~/.dsh/dsh-web-remote。
//
// 环境变量：
//   E2E_PORT        主网关端口（默认 41796）
//   E2E_RELAY_PORT  中转端口（默认 41792，避开真实的 41901）
//   E2E_DSH_PORT    转发目标 DSH 端口（默认 5188）
//   E2E_HEALTH_MS   健康自检间隔（默认 15000）
//   E2E_LOG_LEVEL   info / debug
//   DSH_WEB_REMOTE_STATE  状态目录（必须给，否则会落到真实目录）
//   CF_API_BASE     假 Cloudflare API（指向 scripts/mock-cf.mjs 的 41903）
//
// 启动成功后往 stdout 打一行 `GW_READY {json}`，json 就是 gateway.snapshot()。
import { createAccessConsole } from '../lib/index.js'

const port = Number(process.env.E2E_PORT || 41796)
const relayPort = Number(process.env.E2E_RELAY_PORT || 41792)
const dshPort = Number(process.env.E2E_DSH_PORT || 5188)
const healthMs = Number(process.env.E2E_HEALTH_MS || 15000)

if (!String(process.env.DSH_WEB_REMOTE_STATE || '').trim()) {
  process.stderr.write('E2E_STATE_MISSING：必须显式给 DSH_WEB_REMOTE_STATE，拒绝落到真实状态目录\n')
  process.exit(64)
}

const instance = createAccessConsole({
  plugin: { logLevel: process.env.E2E_LOG_LEVEL || 'info', singleInstance: false },
  gateway: { host: '127.0.0.1', port: port, healthMs: healthMs },
  dsh: { host: '127.0.0.1', port: dshPort },
  routes: {
    lan: { enabled: false, port: 41793 },
    relay: { enabled: true, host: '127.0.0.1', port: relayPort },
    cloudflare: { enabled: false },
    worker: { enabled: false },
  },
})

const shutdown = function () {
  Promise.resolve(instance.stop()).then(function () { process.exit(0) }, function () { process.exit(0) })
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

instance.start().then(function () {
  const snap = instance.gateway.snapshot()
  process.stdout.write('GW_READY ' + JSON.stringify({
    port: port,
    relayPort: relayPort,
    dshPort: dshPort,
    stateDir: instance.gateway.stateDir,
    gateway: snap.gateway,
    health: snap.health,
    target: snap.target,
    instance: snap.instance,
  }) + '\n')
  // 端口被占时会一直退避重试：把每次状态变化打出来，便于脚本/截图取证
  let last = ''
  setInterval(function () {
    const g = instance.gateway.snapshot().gateway
    const now = g.policy.state + '/' + g.policy.attempts + '/' + g.listening
    if (now !== last) { last = now; process.stdout.write('GW_POLICY ' + JSON.stringify(g) + '\n') }
  }, 500).unref()
}).catch(function (error) {
  process.stderr.write('GW_FAIL ' + String((error && error.message) || error) + '\n')
  process.exit(1)
})
