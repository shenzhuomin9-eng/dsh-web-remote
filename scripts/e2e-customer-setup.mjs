#!/usr/bin/env node
// dsh-web-remote / scripts/e2e-customer-setup.mjs
// 客户级 E2E 的隔离环境：备份真实状态 → 起假 CF → 起独立网关 → 准备临时工作区与素材。
//
//   node scripts/e2e-customer-setup.mjs           启动隔离环境（默认 41820 / 41819）
//   node scripts/e2e-customer-setup.mjs --status  只看当前环境与进程
//   node scripts/e2e-customer-setup.mjs --cleanup 停掉本脚本起的进程（保留证据目录）
//   node scripts/e2e-customer-setup.mjs --purge   停进程并删掉 C:/tmp/wr-customer-e2e
//
// 安全边界：
//   * 只写 C:/tmp/wr-customer-e2e（可用 --base 覆盖，但必须位于临时目录）；
//   * 绝不碰真实的 41790 / 41794 / 41901 与 ~/.dsh/dsh-web-remote（启动前先备份，收尾可 --verify）；
//   * 只杀 manifest.json 里记录的 pid，不做广域 taskkill。
import { execFile, spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..')
const argv = process.argv.slice(2)
const has = (name) => argv.includes(name)
const argOf = (name, fallback) => {
  const i = argv.indexOf(name)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback
}

const BASE = path.resolve(argOf('--base', process.env.WR_CUSTOMER_BASE || path.join('C:', 'tmp', 'wr-customer-e2e')))
const MANIFEST = path.join(BASE, 'manifest.json')
const GATEWAY_PORT = Number(argOf('--port', process.env.WR_CUSTOMER_PORT || 41820))
const RELAY_PORT = Number(argOf('--relay', process.env.WR_CUSTOMER_RELAY || 41819))
const DSH_PORT = Number(argOf('--dsh-port', process.env.WR_CUSTOMER_DSH_PORT || 48896))
const FIXTURES = path.join(REPO, 'test', 'fixtures', 'customer')

function fail(message, code) {
  process.stderr.write('CUSTOMER_SETUP_FAIL ' + message + '\n')
  process.exit(code || 1)
}
function readManifest() {
  try { return JSON.parse(fs.readFileSync(MANIFEST, 'utf8')) } catch { return null }
}
function writeManifest(value) {
  fs.writeFileSync(MANIFEST, JSON.stringify(value, null, 2))
}
function alive(pid) {
  if (!pid) return false
  try { process.kill(pid, 0); return true } catch { return false }
}
function killTree(pid) {
  return new Promise(function (resolve) {
    if (!pid) return resolve()
    if (process.platform === 'win32') {
      execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, function () { resolve() })
      return
    }
    try { process.kill(pid, 'SIGTERM') } catch {}
    setTimeout(resolve, 500)
  })
}
function sleep(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms) }) }
// 子进程的 stdout/stderr 落文件，不用 pipe：pipe 会拖住父进程的事件循环，
// 让 setup 脚本永远不退出；而且父进程一退，pipe 断开还会给子进程 EPIPE。
// 就绪信号改成轮询日志文件，子进程用 detached 起，setup 可以干净退出。
async function waitForFileLine(file, prefix, timeoutMs, child) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    let text = ''
    try { text = fs.readFileSync(file, 'utf8') } catch {}
    const lines = text.split(/\r?\n/)
    for (const line of lines) {
      if (line.indexOf(prefix) === 0) return line
    }
    if (child && child.exitCode !== null) throw new Error(prefix + ' 之前进程退出：code=' + child.exitCode)
    await sleep(100)
  }
  throw new Error('等待 ' + prefix + ' 超时（日志：' + file + '）')
}
function safeBase() {
  const resolved = path.resolve(BASE)
  const tmpRoots = [path.resolve('C:/tmp'), path.resolve(os.tmpdir())]
  const underTmp = tmpRoots.some(function (root) { return resolved === root || resolved.startsWith(root + path.sep) })
  if (!underTmp || !/^wr-customer-e2e/.test(path.basename(resolved))) {
    fail('拒绝操作：--base 必须在临时目录下且目录名以 wr-customer-e2e 开头（' + resolved + '）', 64)
  }
}
function isInsideRepo(target) {
  const rel = path.relative(path.resolve(REPO), path.resolve(target))
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

async function cleanup(options) {
  safeBase()
  const manifest = readManifest()
  if (!manifest) {
    process.stdout.write('CUSTOMER_SETUP_CLEANUP no manifest at ' + MANIFEST + '\n')
    return
  }
  const pids = Object.assign({}, manifest.pids || {})
  for (const name of Object.keys(pids)) await killTree(pids[name])
  await sleep(800)
  const remaining = {}
  for (const name of Object.keys(pids)) if (alive(pids[name])) remaining[name] = pids[name]
  manifest.cleanedAt = new Date().toISOString()
  manifest.remaining = remaining
  writeManifest(manifest)
  process.stdout.write('CUSTOMER_SETUP_CLEANUP ' + JSON.stringify({ base: BASE, stopped: pids, remaining: remaining }) + '\n')
  if (options && options.purge) {
    safeBase()
    fs.rmSync(BASE, { recursive: true, force: true })
    process.stdout.write('CUSTOMER_SETUP_PURGED ' + BASE + '\n')
  }
}

function status() {
  const manifest = readManifest()
  if (!manifest) {
    process.stdout.write('CUSTOMER_SETUP_STATUS no manifest at ' + MANIFEST + '\n')
    return
  }
  const pids = {}
  for (const name of Object.keys(manifest.pids || {})) pids[name] = { pid: manifest.pids[name], alive: alive(manifest.pids[name]) }
  process.stdout.write('CUSTOMER_SETUP_STATUS ' + JSON.stringify({ base: BASE, pids: pids, ports: manifest.ports, workspace: manifest.dirs && manifest.dirs.workspace }, null, 2) + '\n')
}

async function setup() {
  safeBase()
  if (isInsideRepo(BASE)) fail('拒绝把测试目录放进仓库：' + BASE, 64)
  const existing = readManifest()
  if (existing && Object.values(existing.pids || {}).some(alive) && !has('--force')) {
    fail('已有隔离环境在跑（' + MANIFEST + '）；先 --cleanup，或加 --force 覆盖记录', 65)
  }
  if (existing) await cleanup({ purge: false })

  const dirs = {
    home: path.join(BASE, 'home'),
    state: path.join(BASE, 'state'),
    workspace: path.join(BASE, 'workspace'),
    evidence: path.join(BASE, 'evidence'),
    fixtures: path.join(BASE, 'fixtures'),
  }
  for (const dir of Object.values(dirs)) fs.mkdirSync(dir, { recursive: true })
  if (!fs.existsSync(path.join(dirs.home, '.credentials.yaml'))) {
    fs.writeFileSync(path.join(dirs.home, '.credentials.yaml'),
      'client-connection/browser-session:\n  secret: "' + crypto.randomBytes(48).toString('base64url') + '"\n')
  }
  fs.cpSync(FIXTURES, dirs.fixtures, { recursive: true })
  fs.cpSync(FIXTURES, dirs.workspace, { recursive: true })
  // 客户级测试的“产物”目录；agent 写出的文件落在这里，收尾可整体删除
  for (const name of ['answer.txt', 'ticket-001.md']) {
    try { fs.rmSync(path.join(dirs.workspace, name), { force: true }) } catch {}
  }

  // 1) 备份真实状态（只读复制，不删不改）
  const cleanEnv = Object.assign({}, process.env)
  delete cleanEnv.DSH_WEB_REMOTE_STATE
  const backup = spawnSync(process.execPath, [path.join(HERE, 'e2e-cleanroom.mjs'), '--backup'], {
    cwd: REPO, env: cleanEnv, encoding: 'utf8', timeout: 30000,
  })
  if (backup.status !== 0) fail('真实状态备份失败：' + String(backup.stderr || backup.stdout).slice(0, 500), 2)
  const backupMatch = /backup dir:\s*(.+)/.exec(String(backup.stdout || ''))
  const backupDir = backupMatch ? backupMatch[1].trim() : ''

  // 2) 假 Cloudflare API（系统分配端口，避免撞车）
  const mockLog = path.join(BASE, 'mock-cf.log')
  const mockFd = fs.openSync(mockLog, 'a')
  const mock = spawn(process.execPath, [path.join(HERE, 'mock-cf.mjs')], {
    cwd: REPO, windowsHide: true, detached: true,
    stdio: ['ignore', mockFd, mockFd],
    env: Object.assign({}, process.env, { MOCK_CF_PORT: '0' }),
  })
  let mockPort = 0
  try {
    const line = await waitForFileLine(mockLog, 'MOCK_READY ', 15000, mock)
    mockPort = Number(line.split(' ')[1]) || 0
  } catch (error) {
    try { mock.kill() } catch {}
    fail(String(error.message), 3)
  }
  if (!mockPort) fail('假 CF 没有给出端口', 3)

  // 3) 独立网关：lan 关闭、relay 开、cloudflare/worker 关闭；CF_API_BASE 指向假 CF
  const gatewayLog = path.join(BASE, 'gateway.log')
  const gatewayFd = fs.openSync(gatewayLog, 'a')
  const gateway = spawn(process.execPath, [path.join(HERE, 'e2e-gw.mjs')], {
    cwd: REPO, windowsHide: true, detached: true,
    stdio: ['ignore', gatewayFd, gatewayFd],
    env: Object.assign({}, process.env, {
      E2E_PORT: String(GATEWAY_PORT),
      E2E_RELAY_PORT: String(RELAY_PORT),
      E2E_DSH_PORT: String(DSH_PORT),
      E2E_LOG_LEVEL: 'info',
      DSH_WEB_REMOTE_STATE: dirs.state,
      DSH_HOME: dirs.home,
      CF_API_BASE: 'http://127.0.0.1:' + mockPort,
    }),
  })
  let ready = null
  try {
    const line = await waitForFileLine(gatewayLog, 'GW_READY ', 30000, gateway)
    ready = JSON.parse(line.slice('GW_READY '.length))
  } catch (error) {
    try { gateway.kill() } catch {}
    try { mock.kill() } catch {}
    fail(String(error.message), 4)
  }

  const manifest = {
    ok: true,
    base: BASE,
    startedAt: new Date().toISOString(),
    dshPort: DSH_PORT,
    ports: { gateway: GATEWAY_PORT, relay: RELAY_PORT, mockCf: mockPort },
    urls: {
      gateway: 'http://127.0.0.1:' + GATEWAY_PORT + '/',
      relay: 'http://127.0.0.1:' + RELAY_PORT + '/',
      mockCf: 'http://127.0.0.1:' + mockPort + '/',
    },
    dirs: dirs,
    pids: { gateway: gateway.pid, mockCf: mock.pid },
    backupDir: backupDir,
    fixtures: fs.readdirSync(FIXTURES).sort(),
    gateway: ready,
  }
  writeManifest(manifest)
  gateway.unref(); mock.unref()
  process.stdout.write('CUSTOMER_SETUP_READY ' + JSON.stringify(manifest) + '\n', function () {
    // 子进程已 detached 且只写文件；父进程可以退出，把环境留给后续 GUI 测试。
    setTimeout(function () { process.exit(0) }, 50)
  })
}

if (has('--status')) status()
else if (has('--cleanup')) await cleanup({ purge: false })
else if (has('--purge')) { safeBase(); await cleanup({ purge: true }) }
else await setup()
