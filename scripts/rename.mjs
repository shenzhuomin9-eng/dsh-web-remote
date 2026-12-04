#!/usr/bin/env node
// dsh-web-remote / scripts/rename.mjs
// 一次性改名工具：dsh-access-console → dsh-web-remote（t20 / p16）。
//
// 性质：
//   - 零依赖（只用 node 内置模块）；
//   - **默认 dry-run**：只打印逐行 diff 与汇总，不写任何文件；
//   - 幂等：替换完成后再跑，变更数为 0；
//   - --apply 必须同时给 --window-ok（防止被顺手执行），且写前自动备份到 .rename-backup/<ts>/；
//   - 目录 mv 不在本脚本默认行为里：--plan-dir 只打印计划，--move-dir 需配合 --apply --window-ok。
//
// 用法：
//   node scripts/rename.mjs                  # dry-run
//   node scripts/rename.mjs --check          # 清零断言（有残留 → exit 1）
//   node scripts/rename.mjs --json           # 机器可读
//   node scripts/rename.mjs --plan-dir       # 目录移动计划
//   node scripts/rename.mjs --apply --window-ok
import { readdirSync, readFileSync, writeFileSync, statSync, mkdirSync, renameSync, existsSync } from 'node:fs'
import { join, relative, dirname, basename, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const OLD = 'dsh-access-console'
const NEW = 'dsh-web-remote'
const HERE = dirname(fileURLToPath(import.meta.url))
const DEFAULT_ROOT = dirname(HERE)
const TEXT_EXT = new Set(['.js', '.mjs', '.cjs', '.json', '.yml', '.yaml', '.md', '.txt', '.html', '.css', '.cmd', '.ps1', '.sh'])
const SKIP_DIRS = new Set(['node_modules', '.git', '.rename-backup', '.archive'])
// 例外文件：本工具自身的 OLD 常量、以及记录这次改名历史的文档，都必须保留旧字面量，否则做不到幂等 / 会篡改历史。
const SKIP_FILES = new Set(['scripts/rename.mjs', 'docs/rename.md'])

// 例外：单行无法整体替换的，先做定向改写（保持历史事实，又不留旧字面量）。
const LINE_REWRITES = [
  {
    file: 'docs/host-notes.md',
    match: /校验脚本断言 `name === 'dsh-access-console'`/,
    replace: (line) => line.split(`name === 'dsh-access-console'`).join(`name === '<旧包名>'`)
      .replace(/\| t5\/t8：/, '| t5/t8/t20：'),
    note: 't18 的历史失败记录：把字面量换成 <旧包名>，并标注该断言已废弃',
  },
]

function parseArgs(argv) {
  const flags = { apply: false, windowOk: false, check: false, json: false, planDir: false, moveDir: false, root: DEFAULT_ROOT }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--apply') flags.apply = true
    else if (a === '--window-ok') flags.windowOk = true
    else if (a === '--check') flags.check = true
    else if (a === '--json') flags.json = true
    else if (a === '--plan-dir') flags.planDir = true
    else if (a === '--move-dir') flags.moveDir = true
    else if (a === '--root') { flags.root = argv[++i] }
    else if (a === '--help' || a === '-h') { flags.help = true }
    else if (a.startsWith('-')) throw new Error('未知参数: ' + a)
    else throw new Error('多余的位置参数: ' + a)
  }
  return flags
}

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue
      walk(join(dir, entry.name), out)
    } else if (entry.isFile()) {
      out.push(join(dir, entry.name))
    }
  }
  return out
}

function rewriteLine(rel, line) {
  for (const rule of LINE_REWRITES) {
    if (rel === rule.file && rule.match.test(line)) return { line: rule.replace(line), rule: rule.note }
  }
  return { line: line.includes(OLD) ? line.split(OLD).join(NEW) : line, rule: null }
}

function planFile(abs, root) {
  const rel = relative(root, abs).split(sep).join('/')
  if (SKIP_FILES.has(rel)) return null
  if (!TEXT_EXT.has(rel.slice(rel.lastIndexOf('.')).toLowerCase())) return null
  const original = readFileSync(abs, 'utf8')
  if (!original.includes(OLD)) return null
  const before = original.split(/\r?\n/)
  const eol = original.includes('\r\n') ? '\r\n' : '\n'
  const changed = []
  const notes = []
  const after = before.map((line, i) => {
    const result = rewriteLine(rel, line)
    if (result.rule) notes.push({ line: i + 1, note: result.rule })
    if (result.line !== line) changed.push({ line: i + 1, from: line, to: result.line })
    return result.line
  })
  if (changed.length === 0) return null
  const count = changed.reduce((n, c) => n + (c.to.split(NEW).length - c.from.split(NEW).length), 0)
  return { abs, rel, original, next: after.join(eol) + (original.endsWith(eol) ? eol : ''), changed, notes, occurrences: count }
}

function printPlan(plans, flags) {
  if (flags.json) return
  console.log('rename plan: ' + OLD + ' -> ' + NEW)
  console.log('root: ' + flags.root)
  console.log('')
  for (const plan of plans) {
    console.log('--- ' + plan.rel + '  (' + plan.occurrences + ' 处 / ' + plan.changed.length + ' 行)')
    for (const c of plan.changed) {
      console.log('  @@ line ' + c.line)
      console.log('  - ' + c.from)
      console.log('  + ' + c.to)
    }
    for (const n of plan.notes) console.log('  ! line ' + n.line + ': ' + n.note)
    console.log('')
  }
  const files = plans.length
  const lines = plans.reduce((n, p) => n + p.changed.length, 0)
  const occurrences = plans.reduce((n, p) => n + p.occurrences, 0)
  console.log('SUMMARY files=' + files + ' lines=' + lines + ' occurrences=' + occurrences)
}

function residualScan(flags) {
  // 清零口径：root 下除 SKIP_DIRS 外，任何文本文件里仍出现 OLD 即残留。
  const left = []
  for (const abs of walk(flags.root)) {
    const rel = relative(flags.root, abs).split(sep).join('/')
    if (SKIP_FILES.has(rel)) continue
    if (!TEXT_EXT.has(rel.slice(rel.lastIndexOf('.')).toLowerCase())) continue
    const text = readFileSync(abs, 'utf8')
    if (!text.includes(OLD)) continue
    const lines = text.split(/\r?\n/)
    let hits = 0
    lines.forEach((line) => { if (line.includes(OLD)) hits += 1 })
    left.push({ rel, lines: hits })
  }
  return left
}

function dirPlan(flags) {
  const root = flags.root
  const parent = dirname(root)
  const target = join(parent, NEW)
  const sameVolume = dirname(root) === dirname(target)
  return {
    from: root,
    to: target,
    exists: existsSync(target),
    sameVolume,
    note: '同一父目录下 rename(2)，同卷 → 原子；目标已存在则先人工确认',
    referenceSafety: [
      '脚本内引用均为相对自身（new URL(\'../lib/index.js\', import.meta.url) / import \'../lib/index.js\'）',
      'npm scripts 使用相对路径（node --check lib/index.js），随目录移动',
      '文档里写死的 default-workspace/dsh-access-console/ 由文本替换一并处理',
      '移动后必须重跑 node --check 与 npm run verify 复验',
    ],
    steps: [
      '1) node scripts/rename.mjs --apply --window-ok   # 文本替换 + 自动备份',
      '2) node scripts/rename.mjs --check               # exit 0 才继续',
      '3) mv ' + root + ' ' + target,
      '4) cd ../' + NEW + ' && node --check lib/index.js && npm run verify',
    ],
  }
}

function backupDir(root) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const dir = join(root, '.rename-backup', stamp)
  mkdirSync(dir, { recursive: true })
  return dir
}

function applyPlans(plans, root) {
  const dir = backupDir(root)
  for (const plan of plans) {
    const dest = join(dir, plan.rel.split('/').join(sep))
    mkdirSync(dirname(dest), { recursive: true })
    writeFileSync(dest, plan.original, 'utf8')
    const tmp = plan.abs + '.rename-tmp'
    writeFileSync(tmp, plan.next, 'utf8')
    renameSync(tmp, plan.abs)
  }
  return dir
}

function main() {
  const flags = parseArgs(process.argv.slice(2))
  if (flags.help) {
    console.log('node scripts/rename.mjs [--check] [--json] [--plan-dir] [--apply --window-ok] [--root DIR]')
    return 0
  }
  if (flags.planDir) {
    const plan = dirPlan(flags)
    if (flags.json) { console.log(JSON.stringify(plan, null, 2)); return 0 }
    console.log('directory plan')
    console.log('  from: ' + plan.from)
    console.log('  to:   ' + plan.to)
    console.log('  target exists: ' + plan.exists + ' / same volume: ' + plan.sameVolume)
    console.log('  ' + plan.note)
    console.log('  移动安全性：')
    for (const line of plan.referenceSafety) console.log('    - ' + line)
    console.log('  步骤：')
    for (const line of plan.steps) console.log('    ' + line)
    if (plan.exists) console.log('  ! 目标目录已存在，先确认是不是上一次半途而废的副本')
    return 0
  }

  const files = walk(flags.root)
  const plans = files.map((abs) => planFile(abs, flags.root)).filter(Boolean)

  if (flags.check) {
    const left = residualScan(flags)
    const totalLines = left.reduce((n, r) => n + r.lines, 0)
    if (flags.json) { console.log(JSON.stringify({ residual: left, totalLines }, null, 2)); return totalLines === 0 ? 0 : 1 }
    console.log('residual scan (root: ' + flags.root + ')')
    for (const r of left) console.log('  ' + r.rel + ': ' + r.lines + ' 行')
    console.log('SUMMARY residualFiles=' + left.length + ' residualLines=' + totalLines)
    if (totalLines === 0) { console.log('CHECK_OK: 已无 ' + OLD + ' 残留'); return 0 }
    console.log('CHECK_FAIL: 窗口前预期非 0；执行 --apply 后再跑应得 0')
    return 1
  }

  if (!plans.length) {
    if (flags.json) { console.log(JSON.stringify({ files: 0, lines: 0, occurrences: 0, applied: false }, null, 2)); return 0 }
    console.log('no changes: 已无 ' + OLD + '（幂等）')
    const left = residualScan(flags)
    if (left.length) console.log('注意：仍有 ' + left.length + ' 个文件命中（自查备份目录是否被排除）')
    return 0
  }

  if (flags.apply && !flags.windowOk) {
    console.error('refuse: --apply 需要同时给 --window-ok（captain 确认独占窗口后才允许落地）')
    return 2
  }

  if (flags.json) {
    console.log(JSON.stringify({
      files: plans.length,
      lines: plans.reduce((n, p) => n + p.changed.length, 0),
      occurrences: plans.reduce((n, p) => n + p.occurrences, 0),
      applied: Boolean(flags.apply && flags.windowOk),
      detail: plans.map((p) => ({ file: p.rel, occurrences: p.occurrences, lines: p.changed.map((c) => c.line), notes: p.notes })),
    }, null, 2))
  } else {
    printPlan(plans, flags)
    if (!(flags.apply && flags.windowOk)) {
      console.log('DRY-RUN：未写入任何文件。落地请等 window ok，再跑 --apply --window-ok')
    }
  }

  if (flags.apply && flags.windowOk) {
    const dir = applyPlans(plans, flags.root)
    const left = residualScan(flags)
    if (!flags.json) {
      console.log('APPLIED files=' + plans.length + ' 备份=' + dir)
      console.log('residual=' + left.length + ' 个文件；接着跑 node scripts/rename.mjs --check')
      console.log('NEXT: node --check lib/index.js && node --check client/index.js && npm run verify')
    }
    return left.length === 0 ? 0 : 1
  }
  return 0
}

process.exit(main())
