#!/usr/bin/env node
// dsh-web-remote / scripts/e2e-cleanroom.mjs
// 真机 E2E 的清场工具：备份 / 复原 / 校验 / 现状四件事，只用 Node 内置模块（零 npm 依赖）。
//
//   node scripts/e2e-cleanroom.mjs --backup            备份真实状态目录 → C:/tmp/wr-e2e-backup-<ts>/
//   node scripts/e2e-cleanroom.mjs --restore           从最新备份复原（内容覆盖，不删除任何文件）
//   node scripts/e2e-cleanroom.mjs --restore --from X  从指定备份目录复原
//   node scripts/e2e-cleanroom.mjs --verify            逐文件 sha256 与备份对照（不一致 → 退出码 1）
//   node scripts/e2e-cleanroom.mjs --status            只打印真实状态目录现状
//   node scripts/e2e-cleanroom.mjs --list              列出所有备份目录
//
// 安全边界：
//   * 只做 copyFile（内容覆盖），永不删除、永不重命名真实文件；
//   * 备份后立刻回读并重算 sha256，确认备份可读才继续（备份不可读直接退出码 2）；
//   * --verify / --restore 都不写任何新文件到真实状态目录以外的地方。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'

// 必须在运行期被保住的 6 个文件：cf-token / worker-domain / primary 三者是 HANDOFF 里真实事故的主角
const FILES = ['cf-token.txt', 'worker-domain.txt', 'primary.txt', 'access-key.txt', 'ts-hostname.txt', 'state.json']
const BACKUP_ROOT = process.env.WR_E2E_BACKUP_ROOT || path.join('C:', 'tmp')

function stateDir() {
  const override = String(process.env.DSH_WEB_REMOTE_STATE || '').trim()
  if (override) return override
  return path.join(os.homedir(), '.dsh', 'dsh-web-remote')
}

function sha256(file) {
  const buf = fs.readFileSync(file)
  return crypto.createHash('sha256').update(buf).digest('hex')
}

function stamp(date) {
  const d = date || new Date()
  const p = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds())
}

function readable(file) {
  try {
    fs.accessSync(file, fs.constants.R_OK)
    return fs.readFileSync(file).length >= 0
  } catch (e) {
    return false
  }
}

function snapshot(dir) {
  const out = []
  for (const name of FILES) {
    const file = path.join(dir, name)
    let st = null
    try { st = fs.statSync(file) } catch (e) { st = null }
    if (!st || !st.isFile()) {
      out.push({ name: name, present: false, sha256: null, size: 0, mtimeMs: null, mtime: null })
      continue
    }
    out.push({
      name: name,
      present: true,
      sha256: sha256(file),
      size: st.size,
      mtimeMs: st.mtimeMs,
      mtime: new Date(st.mtimeMs).toISOString(),
      readable: readable(file),
    })
  }
  return out
}

function latestBackup() {
  let entries = []
  try { entries = fs.readdirSync(BACKUP_ROOT) } catch (e) { entries = [] }
  const dirs = entries
    .filter((n) => /^wr-e2e-backup-/.test(n))
    .map((n) => path.join(BACKUP_ROOT, n))
    .filter((p) => { try { return fs.statSync(p).isDirectory() && fs.existsSync(path.join(p, 'manifest.json')) } catch (e) { return false } })
    .sort()
  return dirs.length ? dirs[dirs.length - 1] : ''
}

function fmtRow(r) {
  return [r.name.padEnd(18), r.present ? r.sha256.slice(0, 16) + '…' : '(missing)', String(r.size).padStart(7), r.mtime || '-'].join('  ')
}

function table(rows, title) {
  const lines = ['', '== ' + title + ' ==', 'file                sha256(16)         size     mtime']
  for (const r of rows) lines.push(fmtRow(r))
  return lines.join('\n')
}

function doBackup() {
  const src = stateDir()
  if (!fs.existsSync(src)) {
    console.log(JSON.stringify({ ok: false, code: 'NO_STATE_DIR', stateDir: src }, null, 2))
    process.exit(2)
  }
  fs.mkdirSync(BACKUP_ROOT, { recursive: true })
  const dest = path.join(BACKUP_ROOT, 'wr-e2e-backup-' + stamp())
  fs.mkdirSync(dest, { recursive: true })

  const before = snapshot(src)
  const copied = []
  for (const r of before) {
    if (!r.present) { copied.push(Object.assign({}, r, { copied: false })); continue }
    fs.copyFileSync(path.join(src, r.name), path.join(dest, r.name))
    // 回读校验：备份文件必须可读，且 sha256 与源一致，否则这次备份不算数
    const copyHash = sha256(path.join(dest, r.name))
    copied.push(Object.assign({}, r, { copied: true, copySha256: copyHash, copyReadable: readable(path.join(dest, r.name)), match: copyHash === r.sha256 }))
  }
  const manifest = { createdAt: new Date().toISOString(), stateDir: src, backupDir: dest, files: copied }
  fs.writeFileSync(path.join(dest, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8')

  const bad = copied.filter((c) => c.present && (!c.copied || !c.copyReadable || !c.match))
  console.log(table(copied, 'backup source: ' + src))
  console.log('\nbackup dir: ' + dest)
  console.log('manifest  : ' + path.join(dest, 'manifest.json'))
  console.log(JSON.stringify({ ok: bad.length === 0, backupDir: dest, stateDir: src, files: copied.length, present: copied.filter((c) => c.present).length, mismatched: bad.map((b) => b.name) }, null, 2))
  if (bad.length) process.exit(2)
}

function doRestore(fromArg) {
  const dir = fromArg || latestBackup()
  if (!dir || !fs.existsSync(path.join(dir, 'manifest.json'))) {
    console.log(JSON.stringify({ ok: false, code: 'NO_BACKUP', backupRoot: BACKUP_ROOT }, null, 2))
    process.exit(2)
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
  const dest = stateDir()
  fs.mkdirSync(dest, { recursive: true })
  const actions = []
  for (const f of manifest.files) {
    if (!f.present) { actions.push({ name: f.name, action: 'skip-absent-at-backup' }); continue }
    const src = path.join(dir, f.name)
    if (!fs.existsSync(src)) { actions.push({ name: f.name, action: 'missing-in-backup' }); continue }
    const target = path.join(dest, f.name)
    const existed = fs.existsSync(target)
    fs.copyFileSync(src, target) // 只覆盖内容，不删除、不改名
    const hash = sha256(target)
    actions.push({ name: f.name, action: existed ? 'overwritten' : 'created', sha256: hash, match: hash === f.sha256 })
  }
  const after = snapshot(dest)
  console.log(JSON.stringify({ ok: actions.every((a) => a.action.indexOf('missing') === -1 && a.match !== false), from: dir, stateDir: dest, actions: actions }, null, 2))
  console.log(table(after, 'after restore'))
}

function doVerify(fromArg) {
  const dir = fromArg || latestBackup()
  if (!dir) {
    console.log(JSON.stringify({ ok: false, code: 'NO_BACKUP' }, null, 2))
    process.exit(2)
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
  const now = snapshot(stateDir())
  const rows = []
  let bad = 0
  for (const f of manifest.files) {
    const cur = now.find((n) => n.name === f.name) || { present: false, sha256: null, size: 0, mtime: null }
    const contentOk = f.present === cur.present && (!f.present || f.sha256 === cur.sha256)
    if (!contentOk) bad++
    rows.push({
      name: f.name,
      backupSha: f.present ? f.sha256.slice(0, 16) + '…' : '(missing)',
      currentSha: cur.present ? cur.sha256.slice(0, 16) + '…' : '(missing)',
      contentOk: contentOk,
      mtimeChanged: Boolean(f.present && cur.present && f.mtimeMs !== cur.mtimeMs),
      mtime: cur.mtime,
    })
  }
  const lines = ['', '== verify against ' + dir + ' ==', 'file                backup            current           content  mtime']
  for (const r of rows) {
    lines.push([r.name.padEnd(18), r.backupSha.padEnd(17), r.currentSha.padEnd(17), (r.contentOk ? 'OK' : 'DIFF').padEnd(7), r.mtimeChanged ? 'changed' : 'same'].join('  '))
  }
  console.log(lines.join('\n'))
  console.log(JSON.stringify({ ok: bad === 0, from: dir, stateDir: stateDir(), mismatched: rows.filter((r) => !r.contentOk).map((r) => r.name), rows: rows }, null, 2))
  if (bad) process.exit(1)
}

function doStatus() {
  const rows = snapshot(stateDir())
  console.log(table(rows, 'current state: ' + stateDir()))
  console.log(JSON.stringify({ ok: true, stateDir: stateDir(), files: rows }, null, 2))
}

function doList() {
  let entries = []
  try { entries = fs.readdirSync(BACKUP_ROOT) } catch (e) { entries = [] }
  const dirs = entries.filter((n) => /^wr-e2e-backup-/.test(n)).sort()
  console.log(JSON.stringify({ ok: true, backupRoot: BACKUP_ROOT, backups: dirs.map((n) => path.join(BACKUP_ROOT, n)) }, null, 2))
}

const argv = process.argv.slice(2)
const has = (f) => argv.indexOf(f) !== -1
const valueOf = (f) => {
  const i = argv.indexOf(f)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : ''
}

if (has('--backup')) doBackup()
else if (has('--restore')) doRestore(valueOf('--from'))
else if (has('--verify')) doVerify(valueOf('--from'))
else if (has('--status')) doStatus()
else if (has('--list')) doList()
else {
  console.log('usage: node scripts/e2e-cleanroom.mjs [--backup | --restore [--from DIR] | --verify [--from DIR] | --status | --list]')
  process.exit(64)
}
