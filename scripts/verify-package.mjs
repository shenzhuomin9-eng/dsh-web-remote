#!/usr/bin/env node
// dsh-web-remote / scripts/verify-package.mjs
// 打包自检（p4）：元数据齐全、入口文件存在、files[] 覆盖运行期文件、host/client 双挂载、开源文档齐备。
// 只读：不写盘、不 spawn、不监听端口（仅 import lib/index.js 读常量）。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const results = []
async function check(name, fn) {
  try {
    const detail = await fn()
    results.push({ name: name, ok: true, detail: detail == null ? '' : String(detail) })
  } catch (error) {
    results.push({ name: name, ok: false, detail: error && error.message ? error.message : String(error) })
  }
}
function assert(cond, message) { if (!cond) throw new Error(message) }
function exists(rel) { return fs.existsSync(path.join(root, rel)) }
function read(rel) { return fs.readFileSync(path.join(root, rel), 'utf8') }

const pkg = JSON.parse(read('package.json'))
const patchText = read('cordis.patch.yml')

await check('package.json 元数据齐全', function () {
  assert(/^dsh-[a-z0-9-]+$/.test(pkg.name), 'name 必须是 dsh-* 形式: ' + pkg.name)
  assert(/^\d+\.\d+\.\d+$/.test(pkg.version), 'version 必须是 x.y.z: ' + pkg.version)
  assert(typeof pkg.description === 'string' && pkg.description.length >= 20, 'description 太短')
  assert(pkg.license === 'MIT', 'license 必须是 MIT')
  assert(pkg.type === 'module', 'type 必须是 module')
  assert(pkg.main === 'lib/index.js', 'main 必须是 lib/index.js')
  assert(typeof pkg.author === 'string' && pkg.author.length > 0, 'author 缺失')
  assert(Array.isArray(pkg.keywords) && pkg.keywords.length >= 3, 'keywords 至少 3 个')
  assert(pkg.engines && pkg.engines.node === '>=20.0.0', 'engines.node 必须是 >=20.0.0')
  assert(pkg.scripts && pkg.scripts.verify && pkg.scripts.test && pkg.scripts.watchdog, 'scripts 缺 verify/test/watchdog')
  return pkg.name + '@' + pkg.version
})

await check('exports / files 一致且目标存在', function () {
  const exp = pkg.exports || {}
  for (const key of ['.', './client', './cordis.patch.yml', './package.json']) assert(exp[key], '缺 exports[' + key + ']')
  for (const key of Object.keys(exp)) assert(exists(exp[key]), 'exports 目标不存在: ' + key)
  const files = pkg.files || []
  for (const need of ['lib', 'client', 'cordis.patch.yml', 'README.md', 'LICENSE', 'CHANGELOG.md']) assert(files.indexOf(need) !== -1, 'files[] 缺 ' + need)
  return Object.keys(exp).length + ' exports / ' + files.length + ' files 项'
})

await check('零 npm 依赖', function () {
  assert(Object.keys(pkg.dependencies || {}).length === 0, 'dependencies 必须为空')
  assert(Object.keys(pkg.optionalDependencies || {}).length === 0, 'optionalDependencies 必须为空')
  return 'dependencies={}'
})

await check('dsh.bundle / dsh.client 挂载声明', function () {
  const dsh = pkg.dsh || {}
  assert(dsh.bundle && dsh.bundle.patch === './cordis.patch.yml', 'dsh.bundle.patch 必须是 ./cordis.patch.yml')
  assert(exists(dsh.bundle.patch), 'patch 文件不存在')
  assert(dsh.client && dsh.client.platform === 'web', 'dsh.client.platform 必须是 web')
  assert(Array.isArray(dsh.client.inject), 'dsh.client.inject 必须是宿主包名数组')
  for (const name of dsh.client.inject) assert(/^dsh-client-[a-z0-9-]+$/.test(name), 'inject 不是宿主包名: ' + name)
  return 'inject=' + dsh.client.inject.join(',')
})

await check('cordis.patch.yml 同时挂载 host 与 client', function () {
  // loader 要求顶层是 patch 操作数组；row 通过包名挂载，入口文件由 exports/main 指向。
  assert(/^- insert:/m.test(patchText), '顶层必须是 - insert: 数组')
  assert(/^\s{4}- id: '?dsh-web-remote'?/m.test(patchText), 'row id 必须是 dsh-web-remote')
  assert(/^\s{6}name: '?dsh-web-remote'?/m.test(patchText), 'row name 必须是 dsh-web-remote')
  assert(exists('lib/index.js'), 'host 入口不存在: lib/index.js')
  assert(exists('client/index.js'), 'client 入口不存在: client/index.js')
  return 'insert-row + host/client entries'
})

await check('PLUGIN_VERSION 与 package.json 同步', async function () {
  const mod = await import(pathToFileURL(path.join(root, 'lib/index.js')).href)
  assert(mod.PLUGIN_ID === pkg.name, 'PLUGIN_ID=' + mod.PLUGIN_ID + ' ≠ name=' + pkg.name)
  assert(mod.PLUGIN_VERSION === pkg.version, 'PLUGIN_VERSION=' + mod.PLUGIN_VERSION + ' ≠ package=' + pkg.version)
  return 'v' + mod.PLUGIN_VERSION + ' / ' + mod.PLUGIN_ID
})

// P1：Worker 源码必须在包里，且 workerSource() 不依赖任何外部目录
await check('包内自带 Cloudflare Worker 源码（workerSource 不依赖外部目录）', async function () {
  const rel = 'lib/cf-worker.js'
  assert(exists(rel), '缺 ' + rel + '：装到别人机器上点「配置 Worker」会 ENOENT，固定域名整条链路废掉')
  const bytes = fs.statSync(path.join(root, rel)).size
  assert(bytes >= 500, rel + ' 太小: ' + bytes + 'B')
  const files = pkg.files || []
  assert(files.indexOf('lib') !== -1 || files.some(function (f) { return String(f).indexOf('lib/cf-worker') === 0 }), 'files[] 没覆盖 lib/cf-worker.js')
  const mod = await import(pathToFileURL(path.join(root, 'lib/worker-deploy.js')).href)
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'wr-empty-worker-'))
  const prev = process.env.CF_WORKER_DIR
  process.env.CF_WORKER_DIR = empty
  try {
    const code = mod.workerSource()
    assert(code.length >= 500, 'workerSource() 内容过短: ' + code.length + 'B')
    assert(/export default/.test(code) && /async fetch|fetch\(/.test(code), 'workerSource() 不像 Cloudflare Worker 脚本（缺 export default / fetch）')
    const resolved = mod.workerSourcePath()
    assert(/cf-worker\.js$/.test(resolved), 'CF_WORKER_DIR 指向空目录时应回落到仓库自带源码，实际: ' + resolved)
    return bytes + 'B / resolved=' + path.basename(resolved)
  } finally {
    if (prev === undefined) delete process.env.CF_WORKER_DIR
    else process.env.CF_WORKER_DIR = prev
    try { fs.rmSync(empty, { recursive: true, force: true }) } catch (e) {}
  }
})

await check('三平台守护生成器存在且三平台都描述得出来', async function () {
  assert(exists('scripts/watchdog.mjs'), '缺 scripts/watchdog.mjs')
  const mod = await import(pathToFileURL(path.join(root, 'lib/index.js')).href)
  const kinds = ['win32', 'darwin', 'linux'].map(function (platform) {
    const plan = mod.describeWatchdog({}, { platform: platform, mode: 'serve' })
    assert(plan.kind === { win32: 'schtasks', darwin: 'launchd', linux: 'systemd' }[platform], platform + ' kind 错误: ' + plan.kind)
    assert(Array.isArray(plan.install) && plan.install.length > 0, platform + ' 缺 install')
    assert(typeof plan.commandLine === 'string' && plan.commandLine.indexOf('--serve') !== -1, platform + ' commandLine 缺 --serve')
    return plan.kind
  })
  return kinds.join('/')
})

const skips = []
await check('开源文档齐备', function () {
  // .gitignore 永远不进 npm tarball（npm 硬性排除），所以它在「非 git 检出」里缺席是预期行为，
  // 不是缺陷：只有 git 检出才校验内容，其它情况打 SKIP 行并在 detail 里注明 skipped。
  for (const rel of ['README.md', 'LICENSE', 'CHANGELOG.md', 'docs/provider-api.md', 'docs/config-schema.md']) assert(exists(rel), '缺 ' + rel)
  assert(/MIT License/.test(read('LICENSE')), 'LICENSE 不是 MIT 正文')
  const readme = read('README.md')
  for (const topic of ['安装', '权限', 'provider', '故障排查']) assert(readme.indexOf(topic) !== -1, 'README 缺章节: ' + topic)
  assert(/^# CHANGELOG/m.test(read('CHANGELOG.md')), 'CHANGELOG 缺标题')
  let ignoreState
  if (exists('.gitignore')) {
    const ignore = read('.gitignore')
    assert(/node_modules/.test(ignore), '.gitignore 缺 node_modules')
    assert(/secret\.json/.test(ignore), '.gitignore 缺 secret.json')
    ignoreState = '.gitignore 就位'
  } else {
    ignoreState = 'skipped(.gitignore 未随 tarball 打包)'
    skips.push("开源文档齐备/.gitignore :: skipped —— 当前不是 git 检出（npm 永远不打包 .gitignore），跳过内容校验")
  }
  return 'README/LICENSE/CHANGELOG 就位；' + ignoreState
})

const failed = results.filter(function (r) { return !r.ok })
for (const r of results) process.stdout.write((r.ok ? 'PASS ' : 'FAIL ') + r.name + (r.detail ? ' :: ' + r.detail : '') + '\n')
for (const s of skips) process.stdout.write('SKIP ' + s + '\n')
process.stdout.write('\nSUMMARY total=' + results.length + ' pass=' + (results.length - failed.length) + ' fail=' + failed.length + '\n')
process.exitCode = failed.length ? 1 : 0