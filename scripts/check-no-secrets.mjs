// dsh-web-remote / scripts/check-no-secrets.mjs
// 机器闸：扫「将来会进 npm 包的文件」，确认里面没有真实凭据 / 真实环境地址。
//
// 为什么要有它：曾经真实 access key 被写进 preview.html（根因是生成器直接读真实状态目录），
// preview.html 那时只是「恰好」被 .gitignore 挡在包外。同类错误（读真实状态 → 写进会进包的文件）
// 没有任何机制能拦，所以补这一道闸。
//
// 扫什么：`npm pack --dry-run --json` 的真实清单（拿不到时退回按 package.json files 白名单展开）
// 判什么（四类 + 一类状态文件比对）：
//   1) KEY    `k=<20+ 位 [A-Za-z0-9_-]>` —— 真实访问钥匙；`k=<key>` / `k=replace-with-your-key` 这类占位放行
//   2) HEX40  40 位以上十六进制 —— 疑似 token；但如果同一行标了 sha1/sha256/sha512/shasum/integrity/校验 就是校验和，放行
//   3) WORKER `<名>.<账号>.workers.dev` 且账号段是真实名字 —— 真实 Worker 子域；`<account>` / example / demo 放行
//   4) TSNET  ts.net 主机名里带 6 位以上十六进制随机段 —— 真实 tailnet 节点名；占位主机名放行
//   5) LAN    `192.168.` 后跟真实设备地址 —— 本机真实网段；192.168.0.x 网段与下方 ALLOW_LAN 里的
//             文档/夹具示例放行
//   6) STATEFILE 状态目录里 cf-token.txt / access-key.txt / worker-domain.txt / primary.txt 的**实际内容**
//             若以子串形式出现在包里就是泄漏（这些文件通常不在本机 CI 上，缺失则如实 SKIP）
//
// 输出与其它套件一致：逐条 ok/FAIL + `SUMMARY total=N pass=N fail=N`；命中即 exit 1。
// **只打印命中类型与「前 4 位 + 长度」，永不打印真实值**。
//
// 两种模式（都必须绿，CI 两步都跑）：
//   默认        = 扫 `npm pack --dry-run --json` 的进包清单（发 npm 时泄露的那一类）
//   --tracked   = 扫 `git ls-files` 的全部被跟踪文件（发布 **GitHub 仓库** 时泄露的那一类）
// 为什么要两个：**「排除出包」不等于「安全」** —— 真事故就是 scripts/gw-standalone.mjs 被 files 白名单
// 排除出包、于是默认模式扫不到它，而它里面写死着真钥匙；GitHub 公开的可是整个仓库。
//
// 零 npm 依赖，只用 Node 内置模块；不联网、不写盘、不起进程（npm pack --dry-run 除外，它只出清单）。
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const IS_WIN = process.platform === 'win32'
const ARGV = process.argv.slice(2)
const MODE_TRACKED = ARGV.includes('--tracked') || ARGV.includes('--all')

// ---- 占位白名单（都有出处，别随手加）----
// 文档与夹具里长期使用的示例地址：192.168.1.10 是 README/设备矩阵的固定示例（队长钦定白名单），
// 其余是 scripts/verify-lan-ip.mjs 与 docs/entries.md 里的测试夹具值（网关 / 选错网卡 / WSL 网卡）。
// 放行两个教科书示例网段（192.168.0.0/24、192.168.1.0/24）与明确标注的夹具地址。
// 真实环境的私有网段（作者家里的那一段就是）仍会被抓到 —— 那才是这条规则要防的东西。
const ALLOW_LAN_PREFIX = ['192.168.0.', '192.168.1.']
const ALLOW_LAN = new Set([
  '192.168.99.99', // verify-lan-ip 的 env 覆盖夹具
  '192.168.220.1', // verify-lan-ip 的 WSL/虚拟网卡夹具
])
const PLACEHOLDER_KEY = /^(replace|your|example|placeholder|dummy|fixture|demo|test|sample|xxx)/i
const SYNTHETIC_HOST = /(example|demo|test|fixture|placeholder|your|localhost)/i
const CHECKSUM_LABEL = /(sha1|sha256|sha512|shasum|checksum|digest|integrity|sha256sum|校验|指纹|hash)/i

const results = []
function ok(name, detail) { results.push({ ok: true, name, detail: detail || '' }) }
function bad(name, detail) { results.push({ ok: false, name, detail: detail || '' }) }

// 只暴露「前 4 位 + 长度」，避免把真实值打到 CI 日志里
function mask(value) {
  const v = String(value)
  return v.slice(0, 4) + '…len=' + v.length
}

// ---- 1. 拿「将来会进包」的文件清单 ----
function fromNpmPack() {
  // 用 execSync(字符串) 而不是 execFile('npm.cmd', args)：Windows 上直接 spawn npm.cmd 会 EINVAL，
  // 而 execFile + shell:true 又会触发 DEP0190（args 不转义）。命令是静态的，走 shell 最省事也最稳。
  const out = execSync('npm pack --dry-run --json', {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 120000,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const parsed = JSON.parse(out)
  const list = (parsed && parsed[0] && parsed[0].files) || []
  return list
    .map((f) => (typeof f === 'string' ? f : f && f.path))
    .filter(Boolean)
    .map((p) => p.replace(/\\/g, '/'))
}

// npm 不可用时的兜底：按 package.json files 白名单自己展开（只支持 `dir/*.ext`、`dir/*`、裸路径）
function fromFilesField() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  const out = new Set()
  const walk = (abs, rel) => {
    let st
    try { st = fs.statSync(abs) } catch (e) { return }
    if (st.isFile()) { out.add(rel); return }
    for (const name of fs.readdirSync(abs)) walk(path.join(abs, name), rel + '/' + name)
  }
  for (const entry of pkg.files || []) {
    const star = entry.indexOf('*')
    if (star < 0) {
      walk(path.join(ROOT, entry), entry)
      continue
    }
    // 把 `dir/前缀*.后缀` 精确翻译成正则：不能只按后缀匹配，否则 scripts/verify-*.mjs
    // 会把 scripts/ 下所有 .mjs 都收进来（那就扫了根本不进包的文件）
    const dir = entry.slice(0, entry.lastIndexOf('/', star))
    const prefix = entry.slice(entry.lastIndexOf('/', star) + 1, star)
    const suffix = entry.slice(star + 1)
    const re = new RegExp('^' + prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[^/]*' + suffix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$')
    let names = []
    try { names = fs.readdirSync(path.join(ROOT, dir)) } catch (e) { continue }
    for (const name of names) {
      if (!re.test(name)) continue
      const abs = path.join(ROOT, dir, name)
      let st
      try { st = fs.statSync(abs) } catch (e) { continue }
      if (st.isFile()) out.add(dir + '/' + name)
    }
  }
  out.add('package.json') // npm 无论如何都会打包 package.json，白名单里不列也要算进来
  return Array.from(out).sort()
}

// --tracked：git 跟踪的全量文件（GitHub 发布面）。不排除 test/legacy —— 退役文件也可能带真值。
function fromGitLsFiles() {
  const run = (args) => execSync(args, { cwd: ROOT, encoding: 'utf8', timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'] })
  const tracked = run('git ls-files -z').split('\0')
  // 还要算上「未跟踪但没被 ignore」的新文件 —— 它们会在 `git add -A` 时一起进首个提交，
  // 曾在 test/legacy/ 的 4 个退役脚本上踩过：闸绿了，但一提交就把真值带上去了。
  const untracked = run('git ls-files -z --others --exclude-standard').split('\0')
  return Array.from(new Set(tracked.concat(untracked)))
    .map((p) => p.replace(/\\/g, '/'))
    .filter(Boolean)
    .sort()
}

let files = []
let source = ''
try {
  if (MODE_TRACKED) {
    files = fromGitLsFiles()
    source = 'git ls-files + 未跟踪未忽略文件（= git add -A 的发布面）'
  } else {
    files = fromNpmPack()
    source = 'npm pack --dry-run --json'
  }
} catch (error) {
  if (MODE_TRACKED) {
    files = []
    source = 'git ls-files 不可用（' + (error && error.message ? error.message.slice(0, 80) : 'unknown') + '）'
  } else {
    files = fromFilesField()
    source = 'package.json files 白名单（npm pack 不可用：' + (error && error.message ? error.message.slice(0, 80) : 'unknown') + '）'
  }
}

const MODE_LABEL = MODE_TRACKED ? '--tracked（github 发布面）' : '默认（npm 进包面）'
if (files.length > 0) ok('文件清单非空', MODE_LABEL + '：' + files.length + ' 个文件，来源：' + source)
else bad('文件清单非空', '拿不到任何待打包文件（来源：' + source + '）')

// ---- 2. 状态目录里的实际凭据（存在才比，缺失如实标注）----
function stateDirCandidates() {
  const list = []
  if (process.env.DSH_WEB_REMOTE_STATE) list.push(process.env.DSH_WEB_REMOTE_STATE)
  try { list.push(path.join(os.homedir(), '.dsh', 'dsh-web-remote')) } catch (e) {}
  return Array.from(new Set(list))
}
const SECRET_FILES = ['cf-token.txt', 'access-key.txt', 'worker-domain.txt', 'primary.txt']
const secretValues = []
for (const file of SECRET_FILES) {
  let found = null
  for (const dir of stateDirCandidates()) {
    const abs = path.join(dir, file)
    try {
      const text = fs.readFileSync(abs, 'utf8').trim()
      if (text) { found = { file, abs, text }; break }
    } catch (e) { /* 不存在就继续找下一处 */ }
  }
  if (found) secretValues.push(found)
}
if (secretValues.length === 0) {
  ok('状态目录凭据比对', 'SKIP 本机没有 ' + SECRET_FILES.join('/') + '（CI 上常态），改用静态规则把关')
} else {
  ok('状态目录凭据比对', '读入 ' + secretValues.map((s) => s.file).join('/') + '（值只在内存里比，不打印）')
}

// ---- 3. 逐文件扫 ----
const RULES = [
  {
    type: 'KEY',
    find(text) {
      const out = []
      const re = /k=([A-Za-z0-9_-]{20,})/g
      let m
      while ((m = re.exec(text))) {
        if (PLACEHOLDER_KEY.test(m[1])) continue
        out.push({ value: m[1], index: m.index })
      }
      return out
    },
  },
  {
    type: 'HEX40',
    find(text, lineOf, contextOf) {
      const out = []
      const re = /(?<![A-Za-z0-9])[A-Fa-f0-9]{40,}(?![A-Za-z0-9])/g
      let m
      while ((m = re.exec(text))) {
        // 校验和不是 token：本行有标签就算，markdown 表格里还要看上方 6 行（表头带「备份 sha256」）
        if (CHECKSUM_LABEL.test(lineOf(m.index))) continue
        if (CHECKSUM_LABEL.test(contextOf(m.index))) continue
        out.push({ value: m[0], index: m.index })
      }
      return out
    },
  },
  {
    type: 'WORKER',
    find(text) {
      const out = []
      const re = /([A-Za-z0-9][A-Za-z0-9.-]*\.workers\.dev)/g
      let m
      while ((m = re.exec(text))) {
        const host = m[1]
        const labels = host.split('.')
        // 真实 Worker 子域是 <name>.<account>.workers.dev（4 段）；dsh.workers.dev 这种 3 段的是夹具
        if (labels.length < 4) continue
        if (host.indexOf('<') >= 0 || host.indexOf('>') >= 0) continue
        if (SYNTHETIC_HOST.test(host)) continue
        out.push({ value: host, index: m.index })
      }
      return out
    },
  },
  {
    type: 'TSNET',
    find(text) {
      const out = []
      const re = /([A-Za-z0-9][A-Za-z0-9.-]*\.ts\.net)/g
      let m
      while ((m = re.exec(text))) {
        const host = m[1]
        if (host.indexOf('<') >= 0 || SYNTHETIC_HOST.test(host)) continue
        // 真实 tailnet 节点名带随机段（形如 tailnet-xxxxxx / 机器名-xxxxxxx）：≥6 位十六进制且含数字才判
        const run = /[0-9a-f]{6,}/.exec(host)
        if (!run || !/[0-9]/.test(run[0])) continue
        out.push({ value: host, index: m.index })
      }
      return out
    },
  },
  {
    // 截断形式的机器名：文档里出现过 `node=<机器名>-<随机串>…`（被省略号截掉，凑不成 *.ts.net），
    // 只靠 TSNET 规则会漏。Windows 机器名就是 `desktop-` + 随机串，这里按这个形状单独判。
    type: 'TAILHOST',
    find(text) {
      const out = []
      const re = /desktop-[0-9a-z]{6,}/g
      let m
      while ((m = re.exec(text))) out.push({ value: m[0], index: m.index })
      return out
    },
  },
  {
    type: 'LAN',
    find(text) {
      const out = []
      const re = /192\.168\.(\d{1,3})\.(\d{1,3})/g
      let m
      while ((m = re.exec(text))) {
        const ip = m[0]
        if (ALLOW_LAN_PREFIX.some((p) => ip.startsWith(p))) continue // 教科书示例网段
        if (ALLOW_LAN.has(ip)) continue
        out.push({ value: ip, index: m.index })
      }
      return out
    },
  },
]

for (const rel of files) {
  const abs = path.join(ROOT, rel)
  let buf
  try {
    buf = fs.readFileSync(abs)
  } catch (error) {
    bad(rel, '读不到：' + (error && error.message ? error.message.slice(0, 80) : 'unknown'))
    continue
  }
  const hits = []

  // 二进制（png 等）只做状态凭据的字节级比对，不做文本规则
  const isBinary = /\.(png|jpg|jpeg|gif|ico|zip|tgz|woff2?)$/i.test(rel)
  const text = buf.toString('utf8')

  for (const secret of secretValues) {
    if (buf.indexOf(Buffer.from(secret.text, 'utf8')) >= 0) {
      hits.push({ type: 'STATEFILE', value: secret.text, line: 0, note: secret.file })
    }
  }

  if (!isBinary) {
    const lineStarts = [0]
    for (let i = 0; i < text.length; i += 1) if (text[i] === '\n') lineStarts.push(i + 1)
    const lineIndexOf = (index) => {
      let lo = 0
      let hi = lineStarts.length - 1
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1
        if (lineStarts[mid] <= index) lo = mid
        else hi = mid - 1
      }
      return lo
    }
    const lineOf = (index) => {
      const li = lineIndexOf(index)
      return text.slice(lineStarts[li], lineStarts[li] + 400)
    }
    const contextOf = (index) => {
      const li = lineIndexOf(index)
      const from = Math.max(0, li - 10)
      return text.slice(lineStarts[from], lineStarts[li])
    }
    for (const rule of RULES) {
      for (const hit of rule.find(text, lineOf, contextOf)) {
        const line = lineOf(hit.index).trim()
        const head = text.slice(0, hit.index)
        hits.push({ type: rule.type, value: hit.value, line: head.split('\n').length, note: line.slice(0, 60) })
      }
    }
  }

  if (hits.length === 0) {
    ok(rel, buf.length + 'B' + (isBinary ? '（二进制，仅比状态凭据）' : ''))
    continue
  }
  for (const hit of hits) {
    const where = hit.type === 'STATEFILE'
      ? rel + ':' + hit.type + '（等于状态目录里 ' + hit.note + ' 的内容）'
      : rel + ':' + hit.line + ':' + hit.type
    bad(where, '值 ' + mask(hit.value))
  }
}

// ---- 4. 汇总（与其它套件同格式）----
const failed = results.filter((r) => !r.ok)
process.stdout.write('-- 模式：' + MODE_LABEL + '，扫了 ' + files.length + ' 个文件\n')
for (const r of results) {
  if (r.ok) process.stdout.write('ok   ' + r.name + (r.detail ? '  [' + r.detail + ']' : '') + '\n')
  else process.stdout.write('FAIL ' + r.name + (r.detail ? '  [' + r.detail + ']' : '') + '\n')
}
process.stdout.write('\nSUMMARY total=' + results.length + ' pass=' + (results.length - failed.length) + ' fail=' + failed.length + '\n')
if (failed.length) {
  process.stdout.write('命中 ' + failed.length + ' 处：先删真实值 / 换成 <占位>，再重跑本脚本。\n')
}
process.exitCode = failed.length ? 1 : 0
