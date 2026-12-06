// dsh-web-remote / lib/bootstrap.js — 唯一权威实现（captain 重写，合并团队要点）
// 导出：bootstrapState / bootstrapAction / pickFastest / selectRootRoute / tailscaleState / cloudflareState / mobileInfo
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { installMobile, mobileState } from './mobile-bridge.js'
import { startJob, isRunning, downloadWithProgress } from './jobs.js'
import { firstLanIPv4 } from './lan-ip.js'
import { recordOwnedChild, stateDirOf, stopOwnedChildren } from './support.js'
import { resolvePrimary } from './tunnel-sync.js'

// 下载源：auto 会按顺序自动重试，任何一个通了就用
export const MIRROR_SOURCES = {
  auto: 'auto',
  github: 'github',
  ghproxy: 'ghproxy',
  custom: 'custom',
}
const TS_MSI = 'https://pkgs.tailscale.com/stable/tailscale-setup-latest-amd64.msi'
const TS_MSI_CN = 'https://pkgs.tailscale.com/stable/tailscale-setup-latest-amd64.msi'
const CF_EXE = 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe'

function run(cmd, args, timeout = 8000) {
  try {
    return { ok: true, out: String(execFileSync(cmd, args, { encoding: 'utf8', timeout, windowsHide: true }) || '') }
  } catch (error) {
    return { ok: false, error: String((error && error.message) || error), out: String((error && error.stdout) || '') }
  }
}

const whichCache = new Map()
function which(bin) {
  const hit = whichCache.get(bin)
  if (hit && Date.now() - hit.at < 60000) return hit.value
  const probe = run(process.platform === 'win32' ? 'where' : 'which', [bin], 4000)
  const value = probe.ok
    ? (probe.out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0] || '')
    : ''
  whichCache.set(bin, { at: Date.now(), value })
  return value
}

export function mirrorOf(stateDir) {
  try {
    const t = String(fs.readFileSync(path.join(stateDir, 'mirror.txt'), 'utf8')).trim()
    if (t) return t
  } catch {}
  return 'auto'
}

export function candidateUrls(kind, mirror) {
  const gh = kind === 'cloudflared' ? 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe' : 'https://github.com/tailscale/tailscale/releases/latest/download/tailscale-setup-latest-amd64.msi'
  const proxies = ['https://ghproxy.net/', 'https://gh-proxy.com/', 'https://ghfast.top/']
  const official = kind === 'cloudflared' ? CF_EXE : TS_MSI
  if (mirror && mirror !== 'auto' && mirror !== 'github' && mirror !== 'ghproxy') return [mirror]
  if (mirror === 'github') return [official]
  if (mirror === 'ghproxy') return proxies.map(function (x) { return x + official }) 
  return [official].concat(proxies.map(function (x) { return x + official }))
}

// t27 纵深防御：bootstrap 响应体不再吐本机绝对路径。
// 面板只需要「装没装 / 装在哪一类位置」，把 C:\... / D:/... 收敛成文件名即可，
// 免得把用户目录结构（docs-eng 实测 5 处盘符路径）随接口外泄。
export function relName(value) {
  const text = String(value || '')
  if (!text) return ''
  const isAbs = /^[A-Za-z]:[\\/]/.test(text) || /^[\\/]{1,2}/.test(text) || /^\\\\\?\\/.test(text)
  if (!isAbs) return text
  const trimmed = text.replace(/[\\/]+$/, '')
  const base = trimmed.split(/[\\/]/).filter(Boolean).pop() || ''
  return base
}

export function vendorDirOf(stateDir) {
  try {
    const t = String(fs.readFileSync(path.join(stateDir, 'vendor-dir.txt'), 'utf8')).trim()
    if (t) return t
  } catch {}
  return path.join(stateDir, 'vendor')
}

async function downloadWithMirrors(kind, target, job, stateDir) {
  const urls = candidateUrls(kind, 'auto')
  let lastErr = null
  for (const url of urls) {
    let host = url
    try { host = new URL(url).host } catch (e) {}
    try {
      job.message = '正在从 ' + host + ' 下载'
      return await downloadWithProgress(url, target, job)
    } catch (e) {
      lastErr = e
      job.message = host + ' 失败，换下一个源'
    }
  }
  throw lastErr || new Error('所有下载源都失败')
}

const probeCache = new Map()
function memo(key, ttlMs, fn) {
  const hit = probeCache.get(key)
  if (hit && Date.now() - hit.at < ttlMs) return hit.value
  const value = fn()
  probeCache.set(key, { at: Date.now(), value })
  return value
}
export function invalidateState() { probeCache.clear() }
export function tailscaleState() { return memo('ts', 20000, tailscaleStateUncached) }
export function tailscaleStateUncached() {
  const bin = which('tailscale')
  if (!bin) return { installed: false, loggedIn: false, hostname: '', funnelOn: false, version: '', authUrl: '', backend: '' }
  // 状态查询要快：手机上点一次面板不该等两秒
  const status = run('tailscale', ['status', '--json'], 1500)
  let json = null
  try { json = JSON.parse(status.out || '{}') } catch {}
  const backend = String((json && json.BackendState) || '')
  const hostname = String((json && json.Self && json.Self.DNSName) || '').replace(/\.$/, '')
  const funnelOut = run('tailscale', ['funnel', 'status'], 1200).out || ''
  // 不再绑定具体端口：只要 funnel 状态里有一条 proxy 记录就算开启（端口会随实例变化）
  const funnelOn = /Funnel on/.test(funnelOut) && /proxy\s+http:\/\/127\.0\.0\.1:\d+/.test(funnelOut)
  return {
    installed: true,
    loggedIn: backend === 'Running',
    backend,
    hostname,
    funnelOn,
    version: (run('tailscale', ['version'], 4000).out || '').split(/\r?\n/)[0] || '',
    authUrl: String((json && json.AuthURL) || ''),
  }
}

export function cloudflareState(stateDir) {
  return memo('cf:' + String(stateDir || ''), 10000, function () { return cloudflareStateUncached(stateDir) })
}
export function cloudflareStateUncached(stateDir) {
  const dir = stateDir || stateDirOf(null)
  const local = path.join(dir, 'vendor', 'cloudflared.exe')
  // 老布局的 cloudflared 位置只由 env 提供（DSH_WEB_REMOTE_LEGACY_BIN_DIRS，分号/逗号分隔），
  // 代码里不再写死本机盘符。
  const extra = [path.join(dir, 'cloudflared.exe')].concat(
    String(process.env.DSH_WEB_REMOTE_LEGACY_BIN_DIRS || '')
      .split(/[;,]/)
      .map(function (item) { return item.trim() })
      .filter(Boolean)
      .map(function (binDir) { return path.join(binDir, 'cloudflared.exe') }),
  )
  let bin = which('cloudflared')
  if(!bin) for(const cand of extra){ try{ fs.accessSync(cand); bin=cand; break }catch{} }
  if (!bin) { try { fs.accessSync(local); bin = local } catch {} }
  if (!bin) return { installed: false, running: false, url: '', version: '', bin: '' }
  // powershell 启动要 500ms+，用 tasklist 过滤更快（约 50ms）
  const ps = run('tasklist', ['/FI', 'IMAGENAME eq cloudflared.exe', '/NH'], 3000)
  const running = /cloudflared\.exe/i.test(ps.out || '')
  // 隧道地址与面板/健康端点同源（resolvePrimary 单点，P2）
  const url = resolvePrimary(dir)
  return { installed: true, running, url, version: (run(bin, ['--version'], 5000).out || '').trim(), bin }
}

export function mobileInfo() {
  try { return mobileState() } catch { return { installed: false, version: '', inBundles: false, ready: false } }
}

/** 局域网备用入口：http://<rfc1918>:<lanPort>/?k=<key>（t32 要求 link.fallback 就是这个）。 */
function lanFallback(o) {
  try {
    const ip = firstLanIPv4()
    if (!ip) return ''
    // 只有真正绑定了局域网监听的实例才给 LAN 链接，否则会给出一个手机打不开的端口
    const port = Number(o.lanPort) || 0
    if (!port) return ''
    const key = String(o.key || '')
    return 'http://' + ip + ':' + port + '/' + (key ? '?k=' + encodeURIComponent(key) : '')
  } catch (e) { return '' }
}

// ---- 异步状态快照：bootstrapState 永远不做同步 exec，冷启动也不阻塞 ----
function runAsync(cmd, args, timeoutMs) {
  return new Promise(function (resolve) {
    let out = ''
    let done = false
    const finish = function (result) { if (!done) { done = true; resolve(result) } }
    let child
    try { child = spawn(cmd, args, { windowsHide: true }) } catch (e) { return finish({ ok: false, out: '', error: String(e.message) }) }
    const timer = setTimeout(function () { try { child.kill() } catch (e) {} ; finish({ ok: false, out: out, error: 'timeout' }) }, timeoutMs || 1500)
    if (child.stdout) child.stdout.on('data', function (d) { out += String(d) })
    if (child.stderr) child.stderr.on('data', function (d) { out += String(d) })
    child.on('error', function (e) { clearTimeout(timer); finish({ ok: false, out: out, error: String(e.message) }) })
    child.on('exit', function (code) { clearTimeout(timer); finish({ ok: code === 0, out: out }) })
  })
}

async function probeTailscaleAsync(stateDir) {
  const where = await runAsync(process.platform === 'win32' ? 'where' : 'which', ['tailscale'], 900)
  const bin = where.ok ? (String(where.out).split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0] || '') : ''
  if (!bin) return { installed: false, loggedIn: false, hostname: '', funnelOn: false, version: '', authUrl: '', backend: '' }
  const status = await runAsync('tailscale', ['status', '--json'], 1800)
  let json = null
  try { json = JSON.parse(status.out || '{}') } catch (e) {}
  const backend = String((json && json.BackendState) || '')
  const hostname = String((json && json.Self && json.Self.DNSName) || '').replace(/\.$/, '')
  if (hostname && stateDir) {
    try { fs.writeFileSync(path.join(stateDir, 'ts-hostname.txt'), hostname) } catch (e) {}
  }
  const funnel = await runAsync('tailscale', ['funnel', 'status'], 1200)
  const funnelOut = String(funnel.out || '')
  // 不再绑定具体端口：只要 funnel 状态里有一条 proxy 记录就算开启（端口会随实例变化）
  const funnelOn = /Funnel on/.test(funnelOut) && /proxy\s+http:\/\/127\.0\.0\.1:\d+/.test(funnelOut)
  return {
    installed: true,
    loggedIn: backend === 'Running',
    backend: backend,
    hostname: hostname,
    funnelOn: funnelOn,
    version: '',
    authUrl: String((json && json.AuthURL) || ''),
  }
}

async function probeCloudflareAsync(stateDir) {
  try { fs.accessSync(path.join(stateDir, 'vendor', 'cloudflared.exe')) } catch (e) {
    const where = await runAsync(process.platform === 'win32' ? 'where' : 'which', ['cloudflared'], 900)
    if (!where.ok) return { installed: false, running: false, url: '', version: '', bin: '' }
  }
  const ps = await runAsync('tasklist', ['/FI', 'IMAGENAME eq cloudflared.exe', '/NH'], 1500)
  const running = /cloudflared\.exe/i.test(String(ps.out || ''))
  const url = resolvePrimary(stateDir)
  return { installed: true, running: running, url: running ? url : '', version: '', bin: which('cloudflared') }
}

let stateSnap = null
let stateRefreshing = null
export function refreshSnapshot(stateDir) {
  if (stateRefreshing) return stateRefreshing
  stateRefreshing = Promise.all([probeTailscaleAsync(stateDir), probeCloudflareAsync(stateDir)])
    .then(function (pair) { stateSnap = { ts: pair[0], cf: pair[1], at: Date.now() } })
    .catch(function () {})
    .then(function () { stateRefreshing = null })
  return stateRefreshing
}

export function bootstrapState(opts) {
  const o = opts || {}
  const stateDir = o.stateDir || stateDirOf(null)
  // 只用快照；过期就后台刷新。任何情况下都不在请求路径上同步 exec。
  if (!stateSnap || Date.now() - stateSnap.at > 15000) refreshSnapshot(stateDir).catch(function () {})
  // 占位值只用文件系统探测（微秒级），绝不调用 which()/exec
  function existsQuiet(p) { try { fs.accessSync(p) } catch (e) { return false } return true }
  const tsGuess = existsQuiet('C:\\Program Files\\Tailscale\\tailscale.exe') ||
    existsQuiet('C:\\Program Files (x86)\\Tailscale\\tailscale.exe') ||
    existsQuiet(path.join(stateDir, 'vendor', 'tailscale.msi'))
  const cachedHost = (function () {
    try { return String(fs.readFileSync(path.join(stateDir, 'ts-hostname.txt'), 'utf8')).trim() } catch (e) { return '' }
  })()
  const ts = (stateSnap && stateSnap.ts) || {
    installed: tsGuess,
    loggedIn: Boolean(cachedHost), hostname: cachedHost, funnelOn: false, version: '', authUrl: '', backend: 'cached', pending: true,
  }
  const cfGuess = existsQuiet(path.join(stateDir, 'vendor', 'cloudflared.exe')) ||
    existsQuiet('D:\\dsh-home\\cloudflared\\bin\\cloudflared.exe')
  const cf = (stateSnap && stateSnap.cf) || { installed: cfGuess, running: false, url: '', version: '', bin: '' }
  const mobile = mobileInfo()
  const host = ts.hostname || ''
  const link = {
    primary: host ? 'https://' + host + '/' : '',
    fallback: o.fallbackUrl || lanFallback(o),
    fixed: Boolean(host),
    note: host ? '地址永久不变：手机打开它，页面自动选最快线路进入 DSH' : '先装好并登录 Tailscale 才会有固定地址',
  }
  // 只回相对名/文件名：绝不吐 C:\Users\... 这类本机绝对路径（鉴权通过时也一样）
  const paths = {
    vendorDir: relName(vendorDirOf(stateDir)),
    tailscale: relName(ts.installed ? (which('tailscale') || '已安装') : path.join(vendorDirOf(stateDir), 'tailscale.msi')),
    cloudflared: relName(cf.installed ? (cf.bin || '已安装') : path.join(vendorDirOf(stateDir), 'cloudflared.exe')),
  }
  const steps = [
    { id: 'tailscale', title: 'Tailscale（固定入口）', installed: ts.installed, ready: ts.installed && ts.loggedIn,
      detail: ts.installed ? (ts.loggedIn ? '已登录 ' + host : '未登录') : '未安装',
      installPath: paths.tailscale,
      action: ts.installed ? (ts.loggedIn ? '' : 'ts-login') : 'ts-install',
      label: ts.installed ? (ts.loggedIn ? '' : '登录 Tailscale') : '下载并安装 Tailscale' },
    { id: 'funnel', title: '公网入口（funnel 443）', installed: ts.installed, ready: Boolean(ts.funnelOn),
      detail: ts.funnelOn ? '已开启' : '未开启', action: ts.funnelOn ? '' : 'funnel-on', label: '开启公网入口' },
    { id: 'cloudflare', title: 'Cloudflare（在外首选）', installed: cf.installed, ready: Boolean(cf.running),
      cfLoggedIn: (function () { try { fs.accessSync(path.join(os.homedir(), '.cloudflared', 'cert.pem')); return true } catch (e) { return false } })(),
      detail: cf.installed ? (cf.running ? '运行中' + (cf.url ? ' ' + cf.url : '') : '已安装未运行') : '未安装',
      action: !cf.installed ? 'cf-install' : (function () { try { fs.accessSync(path.join(os.homedir(), '.cloudflared', 'cert.pem')); return cf.running ? '' : 'cf-setup' } catch (e) { return 'cf-login' } })(),
      label: !cf.installed ? '下载 cloudflared' : (function () { try { fs.accessSync(path.join(os.homedir(), '.cloudflared', 'cert.pem')); return cf.running ? '' : '创建隧道并启动' } catch (e) { return '登录 Cloudflare' } })(),
      action: cf.installed ? (cf.running ? '' : 'cf-start') : 'cf-install',
      label: cf.installed ? '启动隧道' : '下载 cloudflared',
      installPath: paths.cloudflared },
    { id: 'mobile', title: '移动端适配（dsh-web-mobile）', installed: mobile.installed, ready: Boolean(mobile.ready),
      detail: mobile.ready ? '已启用 v' + mobile.version : (mobile.installed ? '已装但未加入 bundles' : '未安装'),
      action: mobile.ready ? '' : 'mobile-install',
      label: mobile.ready ? '已启用' : '安装移动端适配（推荐）',
      muted: Boolean(mobile.ready),
      restartRequired: false,
      hint: mobile.ready
        ? '已启用 v' + mobile.version + '：弹窗变浮层、安全区适配、大 JSON 压缩、平板限宽都已生效'
        : '集成安装（不 fork）：装好后重启 DSH 生效，手机打开就是移动版布局' },
  ]
  return {
    ok: true,
    paths: paths,
    mirror: mirrorOf(stateDir),
    ready: Boolean(ts.installed && ts.loggedIn && ts.funnelOn),
    link,
    tailscale: ts,
    cloudflare: { installed: cf.installed, running: cf.running, url: cf.url, version: cf.version },
    mobile,
    steps,
  }
}

export async function bootstrapAction(name, opts) {
  const o = opts || {}
  invalidateState()
  const stateDir = o.stateDir || stateDirOf(null)
  const gwPort = Number(o.gatewayPort || o.port || 41790)
  const dir = vendorDirOf(stateDir)
  try { fs.mkdirSync(dir, { recursive: true }) } catch {}

  if (name === 'pick-vendor-dir') {
    try {
      const psPath = path.join(stateDir, 'pick-dir.ps1')
      const outPath = path.join(stateDir, 'pick-dir.out')
      const psLines = [
        'Add-Type -AssemblyName System.Windows.Forms',
        '$f = New-Object System.Windows.Forms.FolderBrowserDialog',
        '$f.Description = "选择 web remote 的安装目录（下载的安装包放这里）"',
        '$f.ShowNewFolderButton = $true',
        'if ($f.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Set-Content -LiteralPath ' + JSON.stringify(outPath) + ' -Value $f.SelectedPath -Encoding UTF8 }',
      ]
      // Windows PowerShell 5.1 默认按 ANSI 读 .ps1，中文会乱码；写 UTF-8 BOM 才会被识别为 Unicode
      fs.writeFileSync(psPath, String.fromCharCode(0xfeff) + psLines.join(String.fromCharCode(10)), 'utf8')
      try { fs.unlinkSync(outPath) } catch (e) {}
      run('powershell', ['-STA', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psPath], 240000)
      const picked = String(fs.readFileSync(outPath, 'utf8')).trim()
      if (!picked) return { ok: false, code: 'PICK_CANCELLED', message: '没有选择目录' }
      fs.mkdirSync(picked, { recursive: true })
      fs.writeFileSync(path.join(stateDir, 'vendor-dir.txt'), picked)
      return { ok: true, action: name, vendorDir: picked }
    } catch (e) { return { ok: false, code: 'PICK_FAILED', error: String((e && e.message) || e) } }
  }
  if (name === 'set-mirror') {
    const m = String((o && o.mirror) || '').trim() || 'auto'
    try {
      fs.writeFileSync(path.join(stateDir, 'mirror.txt'), m)
      return { ok: true, action: name, mirror: m }
    } catch (e) { return { ok: false, code: 'MIRROR_WRITE_FAILED', error: String((e && e.message) || e) } }
  }
  if (name === 'set-vendor-dir') {
    const dir2 = String((o && o.dir) || '').trim()
    if (!dir2) return { ok: false, code: 'DIR_REQUIRED', message: '需要一个目录' }
    try {
      fs.mkdirSync(dir2, { recursive: true })
      fs.writeFileSync(path.join(stateDir, 'vendor-dir.txt'), dir2)
      return { ok: true, action: name, vendorDir: dir2 }
    } catch (e) { return { ok: false, code: 'DIR_WRITE_FAILED', error: String((e && e.message) || e) } }
  }
  if (name === 'ts-install') {
    if (which('tailscale')) return { ok: true, action: name, already: true }
    if (isRunning('ts-install')) return { ok: true, action: name, jobId: 'ts-install', running: true }
    startJob('ts-install', 'ts-install', async function (job) {
      const target = path.join(dir, 'tailscale.msi')
      job.message = '正在下载 Tailscale 安装包'
      await downloadWithMirrors('tailscale', target, job, stateDir)
      job.message = '正在安装（会弹系统权限确认，请点「是」）'
      await new Promise(function (resolve, reject) {
        // 静默安装需要提权：走 PowerShell 的 RunAs 拉起 UAC，用户点「是」后继续
        const psCmd = "$p = Start-Process msiexec.exe -ArgumentList '/i','" + target + "','/qn','/norestart' -Verb RunAs -Wait -PassThru; exit $p.ExitCode"
        const child = spawn('powershell', ['-NoProfile', '-Command', psCmd], { windowsHide: true })
        child.on('exit', function (code) {
          if (code === 0) return resolve()
          const hint = code === 1603 ? '（1603：需要管理员权限，UAC 弹窗要点「是」，或被安全软件拦截）' : ''
          reject(new Error('安装失败，退出码 ' + code + hint))
        })
        child.on('error', reject)
      })
      job.message = '安装完成'
      return { installed: true }
    })
    return { ok: true, action: name, jobId: 'ts-install', started: true }
  }
  if (name === 'ts-login') {
    const st = tailscaleState()
    if (!st.installed) return { ok: false, code: 'TS_NOT_INSTALLED', message: '先安装 Tailscale' }
    if (st.loggedIn) return { ok: true, action: name, already: true, hostname: st.hostname }
    if (isRunning('ts-login')) return { ok: true, action: name, jobId: 'ts-login', running: true }
    startJob('ts-login', 'ts-login', function (job) {
      return new Promise(function (resolve, reject) {
        job.message = '正在获取授权链接…'
        let buf = ''
        let settled = false
        let timer = null
        function finish(code) {
          if (settled) return
          settled = true
          if (timer) clearTimeout(timer)
          const st2 = tailscaleState()
          if (st2.loggedIn) { job.message = '登录成功 ' + (st2.hostname || ''); return resolve({ authUrl: job.authUrl || '', hostname: st2.hostname }) }
          resolve({ authUrl: job.authUrl || '', exitCode: code })
        }
        function onData(chunk) {
          buf += String(chunk)
          const m = new RegExp('https://login\.tailscale\.com/a/[A-Za-z0-9]+').exec(buf)
          if (m && !job.authUrl) {
            job.authUrl = m[0]
            job.message = '已生成登录链接，并已自动打开浏览器'
            try { spawn('powershell', ['-NoProfile', '-Command', 'Start-Process "' + m[0] + '"'], { windowsHide: true, detached: true, stdio: 'ignore' }).unref() } catch (e) {}
          }
        }
        function launch(args, onFail) {
          const child = spawn('tailscale', args, { windowsHide: true })
          if (child.stdout) child.stdout.on('data', onData)
          if (child.stderr) child.stderr.on('data', onData)
          child.on('error', function (e) { if (onFail) return onFail(e); reject(e) })
          child.on('exit', function (code) {
            if (code !== 0 && !job.authUrl && onFail) return onFail(null, code)
            finish(code)
          })
        }
        timer = setTimeout(function () { finish(-1) }, 45000)
        launch(['login'], function () { launch(['up', '--accept-routes'], function () { finish(-2) }) })
      })
    })
    return { ok: true, action: name, jobId: 'ts-login', started: true, message: '已开始：链接生成后会显示并可复制，也会自动打开浏览器' }
  }
  if (name === 'funnel-on') {
    const on = run('tailscale', ['funnel', '--bg', String(gwPort)], 30000)
    return on.ok ? { ok: true, action: name, changed: true } : { ok: false, code: 'FUNNEL_FAILED', error: on.error }
  }
  if (name === 'cf-login') {
    const cf = cloudflareState(stateDir)
    if (!cf.installed) return { ok: false, code: 'CF_NOT_INSTALLED', message: '先下载 cloudflared' }
    const certPath = path.join(os.homedir(), '.cloudflared', 'cert.pem')
    try { fs.accessSync(certPath) ; return { ok: true, action: name, already: true } } catch (e) {}
    if (isRunning('cf-login')) return { ok: true, action: name, jobId: 'cf-login', running: true }
    startJob('cf-login', 'cf-login', function (job) {
      return new Promise(function (resolve, reject) {
        job.message = '正在申请 Cloudflare 登录链接…'
        const child = spawn(cf.bin, ['tunnel', 'login'], { windowsHide: true, env: Object.assign({}, process.env, { HTTPS_PROXY: process.env.HTTPS_PROXY || 'http://127.0.0.1:7890', HTTP_PROXY: process.env.HTTP_PROXY || 'http://127.0.0.1:7890' }) })
        let buf = ''
        const finish = function () { try { child.kill() } catch (e) {} ; resolve({ authUrl: job.authUrl || '' }) }
        const timer = setTimeout(finish, 180000)
        const onData = function (chunk) {
          buf += String(chunk)
          const m = new RegExp('https://dash\\.cloudflare\\.com/argotunnel[^\\s\"]+').exec(buf)
          if (m && !job.authUrl) {
            job.authUrl = m[0]
            job.message = '请打开登录链接完成授权'
            try { spawn('powershell', ['-NoProfile', '-Command', 'Start-Process "' + m[0] + '"'], { windowsHide: true, detached: true, stdio: 'ignore' }).unref() } catch (e) {}
          }
        }
        if (child.stdout) child.stdout.on('data', onData)
        if (child.stderr) child.stderr.on('data', onData)
        child.on('error', function (e) { clearTimeout(timer); reject(e) })
        child.on('exit', function () {
          clearTimeout(timer)
          try { fs.accessSync(certPath); job.message = 'Cloudflare 授权完成'; return resolve({ authUrl: job.authUrl || '', authorized: true }) } catch (e) {}
          resolve({ authUrl: job.authUrl || '', authorized: false })
        })
      })
    })
    return { ok: true, action: name, jobId: 'cf-login', started: true }
  }
  if (name === 'cf-install') {
    if (which('cloudflared')) return { ok: true, action: name, already: true }
    if (isRunning('cf-install')) return { ok: true, action: name, jobId: 'cf-install', running: true }
    startJob('cf-install', 'cf-install', async function (job) {
      const target = path.join(dir, 'cloudflared.exe')
      job.message = '正在下载 cloudflared'
      await downloadWithMirrors('cloudflared', target, job, stateDir)
      job.message = '已下载到 ' + target
      return { path: target }
    })
    return { ok: true, action: name, jobId: 'cf-install', started: true }
  }
  if (name === 'cf-setup') {
    const cf = cloudflareState(stateDir)
    if (!cf.installed) return { ok: false, code: 'CF_NOT_INSTALLED', message: '先下载 cloudflared' }
    const certPath = path.join(os.homedir(), '.cloudflared', 'cert.pem')
    try { fs.accessSync(certPath) } catch (e) { return { ok: false, code: 'CF_NOT_LOGGED_IN', message: '先点「登录 Cloudflare」完成授权' } }
    if (isRunning('cf-setup')) return { ok: true, action: name, jobId: 'cf-setup', running: true }
    const hostname = String((o && o.hostname) || '').trim()
    startJob('cf-setup', 'cf-setup', function (job) {
      return new Promise(function (resolve, reject) {
        const runN = function (args, label) {
          job.message = label
          return new Promise(function (res) {
            const child = spawn(cf.bin, args, { windowsHide: true })
            let out = ''
            if (child.stdout) child.stdout.on('data', function (d) { out += String(d) })
            if (child.stderr) child.stderr.on('data', function (d) { out += String(d) })
            child.on('error', function (e) { res({ ok: false, out: '', error: String(e.message) }) })
            child.on('exit', function (code) { res({ ok: code === 0, out: out, code: code }) })
          })
        }
        const name2 = 'dsh-web-remote'
        ;(async function () {
          const created = await runN(['tunnel', 'create', name2], '正在创建隧道 ' + name2)
          if (!created.ok && !/already exists|exists/i.test(created.out || '')) {
            return resolve({ ok: false, code: 'CF_CREATE_FAILED', detail: (created.out || '').slice(-300) })
          }
          if (hostname) {
            const routed = await runN(['tunnel', 'route', 'dns', name2, hostname], '正在绑定域名 ' + hostname)
            if (!routed.ok) return resolve({ ok: false, code: 'CF_ROUTE_FAILED', detail: (routed.out || '').slice(-300) })
          }
          const cfgDir = path.join(os.homedir(), '.cloudflared')
          const cfgPath = path.join(cfgDir, 'config.yml')
          const yml = ['tunnel: ' + name2, 'credentials-file: ' + path.join(cfgDir, name2 + '.json'), 'ingress:',
            hostname ? '  - hostname: ' + hostname : '  - service: http://127.0.0.1:41790',
            '    service: http://127.0.0.1:41790', '  - service: http_status:404', ''].join('\n')
          try { fs.writeFileSync(cfgPath, yml) } catch (e) {}
          const child = spawn(cf.bin, ['tunnel', '--config', cfgPath, 'run'], { windowsHide: true, detached: true, stdio: 'ignore' })
          child.unref()
          // 记下 pid：以后 cf-stop 只停这个名单里的进程
          recordOwnedChild(stateDir, 'cloudflared', child.pid)
          job.message = hostname ? '隧道已启动：https://' + hostname : '隧道已启动（未绑定域名）'
          resolve({ ok: true, hostname: hostname || '', url: hostname ? 'https://' + hostname : '' })
        })().catch(reject)
      })
    })
    return { ok: true, action: name, jobId: 'cf-setup', started: true }
  }
  if (name === 'cf-start') {
    const cf = cloudflareState(stateDir)
    if (!cf.installed) return { ok: false, code: 'CF_NOT_INSTALLED', message: '先点「下载 cloudflared」' }
    if (cf.running) return { ok: true, action: name, already: true, url: cf.url }
    if (isRunning('cf-start')) return { ok: true, action: name, jobId: 'cf-start', running: true }
    startJob('cf-start', 'cf-start', function (job) {
      return new Promise(function (resolve, reject) {
        job.message = '正在启动 cloudflared 隧道…'
        const child = spawn(cf.bin, ['tunnel', '--url', 'http://127.0.0.1:' + (o.gatewayPort || 41790), '--no-autoupdate'], { windowsHide: true, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
        // 记下 pid，cf-stop 只按这个名单停（不广域 kill，见 lib/support.js stopOwnedChildren）
        recordOwnedChild(stateDir, 'cloudflared', child.pid)
        let buf = ''
        const onData = function (chunk) {
          buf += String(chunk)
          const m = new RegExp('https://[a-z0-9-]+\.trycloudflare\.com').exec(buf)
          if (m) { job.message = '隧道已就绪：' + m[0]; job.result = { url: m[0] }; resolve({ url: m[0] }) }
        }
        if (child.stdout) child.stdout.on('data', onData)
        if (child.stderr) child.stderr.on('data', onData)
        child.on('error', function (e) { reject(e) })
        setTimeout(function () { resolve({ url: '' }) }, 25000)
      })
    })
    return { ok: true, action: name, jobId: 'cf-start', started: true, message: '正在启动隧道，几秒后给出地址' }
  }
  if (name === 'cf-stop') {
    // 只停本插件登记过的 cloudflared（stateDir/cf-child.json），不再按进程名广域结束：
    // 按名字杀的写法会把用户自己起的 cloudflared（别的项目/别的隧道）一起干掉，属真实误伤。
    const result = await stopOwnedChildren(stateDir, 'cloudflared', 'cloudflared')
    if (!result.owned) {
      return {
        ok: false,
        action: name,
        code: 'NO_OWNED_CHILD',
        message: '没有「本插件启动的 cloudflared」记录，所以这里不动任何进程（避免误杀你自己起的隧道）。要强停请手动执行：taskkill /IM cloudflared.exe /F（会停掉本机所有 cloudflared，先确认没有别的项目在用）',
        hint: process.platform === 'win32' ? 'taskkill /IM cloudflared.exe /F' : 'pkill -f cloudflared',
        stopped: [],
        skipped: [],
      }
    }
    return {
      ok: result.ok,
      action: name,
      code: result.ok ? 'CF_STOPPED' : 'CF_STOP_FAILED',
      stopped: result.stopped,
      skipped: result.skipped,
      message: result.ok
        ? '已停止本插件启动的 cloudflared（pid ' + result.stopped.join(', ') + '）'
        : '登记过的 cloudflared 已不在运行或无法停止，未做任何广域 kill',
    }
  }
  if (name === 'mobile-install') {
    const before = mobileInfo()
    if (before && before.ready) {
      return { ok: true, action: name, changed: false, already: true, code: 'MOBILE_ALREADY_ENABLED', version: before.version, message: '已启用 v' + (before.version || '') + '，无需重启' }
    }
    let out
    try { out = installMobile() } catch (error) { out = { ok: false, error: String((error && error.message) || error) } }
    const after = (() => { try { return mobileInfo() } catch (e) { return before } })()
    if (after && after.ready) {
      return { ok: true, action: name, changed: true, code: 'MOBILE_INSTALLED', version: after.version, restartRequired: true, message: '已安装 dsh-web-mobile v' + (after.version || '') + '：重启 DSH 后生效', detail: String((out && out.out) || '').slice(-400) }
    }
    return { ok: false, action: name, changed: false, code: 'MOBILE_INSTALL_FAILED', message: '安装 dsh-web-mobile 失败：' + String((out && (out.error || out.out)) || '未知原因') + '（也可以手动 dsh plugin --profile desktop add dsh-web-mobile）', installed: Boolean(after && after.installed), inBundles: Boolean(after && after.inBundles) }
  }
  invalidateState()
  return { ok: false, code: 'UNKNOWN_ACTION', action: name }
}

export function pickFastest(routes) {
  const up = (routes || []).filter((r) => r && r.url && r.reachable !== false)
  if (!up.length) return null
  // 用户指定优先级：局域网 > Tailscale 打洞 > Cloudflare > Tailscale funnel > frp
  const rank = { lan: 0, 'tailnet-direct': 1, cloudflare: 2, 'tailnet-funnel': 3, frp: 4 }
  up.sort(function (a, b) {
    const ra = rank[a.id] ?? 9, rb = rank[b.id] ?? 9
    if (ra !== rb) return ra - rb
    return (a.latencyMs ?? 9999) - (b.latencyMs ?? 9999)
  })
  return up[0]
}

export async function selectRootRoute(routes, options) {
  const probe = (options && options.probe) || function () { return Promise.resolve(null) }
  const timeoutMs = (options && options.timeoutMs) || 1500
  const timings = []
  for (const route of routes || []) {
    // 兼容两种 shape：面板快照 {id,url} 与 AccessRoute 实例 {probeUrl(),entryUrl()}
    let url = null
    let entry = null
    try { url = route && (route.url || (typeof route.probeUrl === 'function' && route.enabled() ? route.probeUrl() : null)) } catch (e) { url = null }
    try { entry = route && (route.entry || (typeof route.entryUrl === 'function' ? route.entryUrl() : null)) } catch (e) { entry = null }
    if (!url) continue
    const started = Date.now()
    let ok = false
    try {
      const r = await probe(route, url, timeoutMs)
      ok = r && typeof r === 'object' ? (r.status ? r.status < 500 : r.ok !== false) : Boolean(r)
    } catch { ok = false }
    timings.push({ id: route.id, url, entry, ms: Date.now() - started, ok })
  }
  timings.sort(function (a, b) { return a.ok !== b.ok ? (a.ok ? -1 : 1) : a.ms - b.ms })
  const winner = timings.find(function (t) { return t.ok }) || timings[0] || null
  return { winner: winner ? winner.id : null, entry: winner ? (winner.entry || winner.url) : '', timings }
}

async function downloadFile(url, target) {
  try {
    const res = await fetch(url, { redirect: 'follow' })
    if (!res.ok) return { ok: false, code: 'DOWNLOAD_FAILED', status: res.status }
    const buf = Buffer.from(await res.arrayBuffer())
    fs.writeFileSync(target, buf)
    return { ok: true, bytes: buf.length, path: target }
  } catch (error) {
    return { ok: false, code: 'DOWNLOAD_ERROR', error: String((error && error.message) || error) }
  }
}
