#!/usr/bin/env node
// dsh-web-remote / scripts/watchdog.mjs
// 三平台守护脚本生成器：只生成描述与命令，不安装、不 spawn、不写用户主目录（除非显式 --write）。
// 用法：
//   node scripts/watchdog.mjs                 # 生成当前平台
//   node scripts/watchdog.mjs all             # 三平台都生成
//   node scripts/watchdog.mjs win32 darwin    # 指定平台
//   node scripts/watchdog.mjs all --json      # 机器可读
//   node scripts/watchdog.mjs darwin --write  # 把 plist/unit 写盘（不加载）
// 选项：--mode=serve|supervise  --task-name=NAME  --node=/path/to/node  --entry=/path/to/lib/index.js
import fs from 'node:fs'
import path from 'node:path'
import { describeWatchdog } from '../lib/index.js'

const KNOWN = { win32: 'Windows / schtasks', darwin: 'macOS / launchd', linux: 'Linux / systemd --user' }
const USAGE = [
  '用法: node scripts/watchdog.mjs [platform...] [选项]',
  '',
  '  platform      win32 | darwin | linux | all            (缺省: 当前平台)',
  '  --mode=       serve | supervise                       (缺省: serve)',
  '  --task-name=  计划任务名 / 服务名                      (缺省: DSH-AccessConsole)',
  '  --node=       node 可执行文件绝对路径                   (缺省: 当前 node)',
  '  --entry=      插件入口绝对路径                         (缺省: lib/index.js)',
  '  --json        输出 JSON',
  '  --write       写入 plist / systemd unit 文件（不执行安装）',
  '  --help        显示本帮助',
].join('\n')

function parseArgs(argv) {
  const out = { platforms: [], json: false, write: false, help: false, mode: 'serve', taskName: 'DSH-AccessConsole', node: null, entry: null }
  for (const raw of argv) {
    if (raw === '--help' || raw === '-h') { out.help = true; continue }
    if (raw === '--json') { out.json = true; continue }
    if (raw === '--write') { out.write = true; continue }
    const m = /^--([a-z-]+)=(.*)$/.exec(raw)
    if (m) {
      const key = m[1]
      if (key === 'mode') out.mode = m[2]
      else if (key === 'task-name') out.taskName = m[2]
      else if (key === 'node') out.node = m[2]
      else if (key === 'entry') out.entry = m[2]
      else throw new Error('未知选项 --' + key)
      continue
    }
    if (raw === 'all') { out.platforms = ['win32', 'darwin', 'linux']; continue }
    if (KNOWN[raw]) { out.platforms.push(raw); continue }
    throw new Error('未知平台或参数: ' + raw)
  }
  if (!out.platforms.length) out.platforms = [process.platform]
  if (out.mode !== 'serve' && out.mode !== 'supervise') throw new Error('--mode 只能是 serve 或 supervise')
  return out
}

function shellJoin(argv) {
  return argv.map(function (part) { return /[\s"']/.test(part) ? JSON.stringify(part) : part }).join(' ')
}

function describe(opts, platform) {
  const plan = describeWatchdog({}, {
    platform: platform,
    mode: opts.mode,
    taskName: opts.taskName,
    nodePath: opts.node || process.execPath,
    entry: opts.entry || undefined,
  })
  return {
    platform: platform,
    label: KNOWN[platform] || platform,
    kind: plan.kind,
    description: plan.description,
    commandLine: plan.commandLine,
    install: plan.install,
    installLine: shellJoin([plan.bin].concat(plan.install)),
    uninstall: plan.uninstall,
    uninstallLine: shellJoin([plan.bin].concat(plan.uninstall)),
    status: plan.status,
    statusLine: shellJoin([plan.bin].concat(plan.status)),
    file: plan.file || null,
    bin: plan.bin,
  }
}

function renderText(item) {
  const lines = [
    '== ' + item.label + ' ==',
    '说明: ' + item.description,
    '启动命令行: ' + item.commandLine,
    '安装: ' + item.installLine,
    '查询: ' + item.statusLine,
    '卸载: ' + item.uninstallLine,
  ]
  if (item.file) {
    lines.push('文件: ' + item.file.path)
    lines.push('---8<---')
    lines.push(item.file.content.replace(/\n$/, ''))
    lines.push('---8<---')
  } else {
    lines.push('文件: 无（schtasks 只登记命令行）')
  }
  return lines.join('\n')
}

function writeFile(item) {
  if (!item.file) return { path: null, written: false, reason: '该平台无文件' }
  fs.mkdirSync(path.dirname(item.file.path), { recursive: true })
  fs.writeFileSync(item.file.path, item.file.content, { mode: 0o644 })
  return { path: item.file.path, written: true }
}

function main() {
  let opts
  try { opts = parseArgs(process.argv.slice(2)) } catch (error) {
    process.stderr.write(String(error.message) + '\n\n' + USAGE + '\n')
    process.exit(2)
  }
  if (opts.help) { process.stdout.write(USAGE + '\n'); return 0 }
  const items = opts.platforms.map(function (p) { return describe(opts, p) })
  const writes = opts.write ? items.map(function (it) { return Object.assign({ platform: it.platform }, writeFile(it)) }) : null
  if (opts.json) {
    process.stdout.write(JSON.stringify({ mode: opts.mode, platforms: items, writes: writes }, null, 2) + '\n')
    return 0
  }
  process.stdout.write('# dsh-web-remote 守护脚本（mode=' + opts.mode + '）\n')
  process.stdout.write('# 只生成命令；安装/卸载请自行复制执行。--mode=supervise 时由进程内退避重启负责拉起。\n\n')
  const cross = items.filter(function (it) { return it.platform !== process.platform })
  if (cross.length) {
    process.stdout.write('# 注意: 正在 ' + process.platform + ' 上为 ' + cross.map(function (it) { return it.platform }).join('/') + ' 生成，' +
      'node/entry 路径取自本机；请在目标机重新生成，或显式 --node=/usr/bin/node --entry=/path/to/lib/index.js。\n\n')
  }
  process.stdout.write(items.map(renderText).join('\n\n') + '\n')
  if (writes) for (const w of writes) process.stdout.write('[write] ' + (w.path || ('-' + w.reason)) + '\n')
  return 0
}

process.exitCode = main()