// dsh-web-remote / lib/install.js
// 便携安装（REQUIREMENTS 12.1）：只有「单文件、可免安装」的依赖才自动下载，其余一律只做引导。
//
// 四条硬约束（写进 docs/deploy-flow.md 的白名单表）：
//   1. 只从官方域名 + 官方路径下载；每一跳重定向都要重新过白名单（GitHub 资产会 302 到 CDN）；
//   2. 不写系统目录、不提权：落到 $DSH_HOME/bin（可用 DSH_ACCESS_CONSOLE_BIN_DIR 覆盖）；
//   3. 下载前必须显式确认：plan() 先把 URL / 文件名 / 大小交给面板，confirm !== true 一律不下载；
//   4. 下完要能跑：先校验字节数（防代理错误页），再执行 --version 验证可执行性，失败就删掉。
//
// 零 npm 依赖：只用 node: 内置模块（http/https/zlib/fs/path）。

import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import path from 'node:path'
import zlib from 'node:zlib'
import { resolveHome } from './support.js'

export const INSTALL_DEFAULTS = {
  maxRedirects: 5,
  minBytes: 4 * 1024 * 1024,     // 小于 4MiB 的「二进制」几乎一定是错误页/代理页
  maxBytes: 200 * 1024 * 1024,
  headTimeoutMs: 20000,
  downloadTimeoutMs: 300000,
  versionTimeoutMs: 15000,
}

/** 官方域名白名单。cdn 两条只会在 GitHub 302 之后出现，不允许作为入口。 */
export const OFFICIAL_HOSTS = [
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'pkgs.tailscale.com',
  'tailscale.com',
]

/** 入口路径白名单：github.com 只允许 cloudflare/cloudflared 的 release 资产。 */
const GITHUB_PATH_PREFIX = '/cloudflare/cloudflared/releases/'

const ASSETS = {
  'win32-x64': { asset: 'cloudflared-windows-amd64.exe', binary: 'cloudflared.exe', archive: null },
  'win32-ia32': { asset: 'cloudflared-windows-386.exe', binary: 'cloudflared.exe', archive: null },
  'win32-arm64': { asset: 'cloudflared-windows-amd64.exe', binary: 'cloudflared.exe', archive: null },
  'linux-x64': { asset: 'cloudflared-linux-amd64', binary: 'cloudflared', archive: null },
  'linux-arm64': { asset: 'cloudflared-linux-arm64', binary: 'cloudflared', archive: null },
  'linux-arm': { asset: 'cloudflared-linux-arm', binary: 'cloudflared', archive: null },
  'linux-ia32': { asset: 'cloudflared-linux-386', binary: 'cloudflared', archive: null },
  'darwin-x64': { asset: 'cloudflared-darwin-amd64.tgz', binary: 'cloudflared', archive: 'tgz' },
  'darwin-arm64': { asset: 'cloudflared-darwin-arm64.tgz', binary: 'cloudflared', archive: 'tgz' },
}

/** 便携安装目录：$DSH_HOME/bin（任务口径），可用环境变量覆盖。 */
export function installDir() {
  const override = String(process.env.DSH_ACCESS_CONSOLE_BIN_DIR || '').trim()
  if (override) return override
  return path.join(resolveHome(), 'bin')
}

/** 兼容老位置（t6/t10 时期 auth 用的 $DSH_HOME/dsh-web-remote/bin）。 */
export function legacyDirs() {
  return [installDir(), path.join(resolveHome(), 'dsh-web-remote', 'bin')]
}

export function assetFor(platform, arch) {
  const key = String(platform || process.platform) + '-' + String(arch || process.arch)
  const hit = ASSETS[key] || null
  if (!hit) return null
  return Object.assign({ key: key, url: 'https://github.com/cloudflare/cloudflared/releases/latest/download/' + hit.asset }, hit)
}

function installError(code, message, extra) {
  const error = new Error(message)
  error.code = code
  if (extra) Object.assign(error, extra)
  return error
}

/**
 * 校验一个 URL 是否落在官方白名单内。返回规范化后的 URL 对象，越界直接抛 INSTALL_HOST_DENIED。
 * 测试可用 opts.hosts / opts.allowHttp 覆盖（生产路径永远不会传这两个参数）。
 */
export function assertOfficialUrl(target, options) {
  const opts = options || {}
  const hosts = Array.isArray(opts.hosts) && opts.hosts.length ? opts.hosts : OFFICIAL_HOSTS
  let url
  try {
    url = new URL(String(target))
  } catch {
    throw installError('INSTALL_BAD_URL', '下载地址不是合法 URL：' + String(target).slice(0, 120))
  }
  const allowedProtocol = url.protocol === 'https:' || (opts.allowHttp === true && url.protocol === 'http:')
  if (!allowedProtocol) throw installError('INSTALL_BAD_URL', '只允许 HTTPS 下载（收到 ' + url.protocol + '）')
  if (!hosts.includes(url.hostname)) {
    throw installError('INSTALL_HOST_DENIED', '下载域名不在官方白名单里：' + url.hostname + '（允许：' + hosts.join(', ') + '）')
  }
  const cdn = /\.githubusercontent\.com$/.test(url.hostname) || url.hostname === 'release-assets.githubusercontent.com'
  if (!cdn && url.hostname === 'github.com' && !url.pathname.startsWith(GITHUB_PATH_PREFIX)) {
    throw installError('INSTALL_PATH_DENIED', '只允许 ' + GITHUB_PATH_PREFIX + ' 下的资产（收到 ' + url.pathname.slice(0, 120) + '）')
  }
  return url
}

function openRequest(url, options) {
  const opts = options || {}
  const lib = url.protocol === 'https:' ? https : http
  return lib.request(url, {
    method: opts.method || 'GET',
    timeout: opts.timeoutMs || INSTALL_DEFAULTS.headTimeoutMs,
    headers: Object.assign({ 'user-agent': 'dsh-web-remote-install', accept: '*/*' }, opts.headers || {}),
  })
}
/**
 * 跟一遍重定向，返回 { url, status, headers }。每一跳都重新过白名单。
 */
function follow(url, options) {
  const opts = options || {}
  const maxRedirects = opts.maxRedirects === undefined ? INSTALL_DEFAULTS.maxRedirects : opts.maxRedirects
  return new Promise(function (resolve, reject) {
    let current = assertOfficialUrl(url, opts)
    let hops = 0
    const step = function () {
      const request = openRequest(current, opts)
      request.on('response', function (res) {
        const status = res.statusCode || 0
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume()
          hops += 1
          if (hops > maxRedirects) return reject(installError('INSTALL_TOO_MANY_REDIRECTS', '重定向超过 ' + maxRedirects + ' 次'))
          try {
            current = assertOfficialUrl(new URL(res.headers.location, current).toString(), opts)
          } catch (error) {
            return reject(error)
          }
          return step()
        }
        resolve({ url: current, status: status, headers: res.headers, response: res, hops: hops })
      })
      request.on('timeout', function () {
        request.destroy()
        reject(installError('INSTALL_TIMEOUT', '请求超时（' + (opts.timeoutMs || INSTALL_DEFAULTS.headTimeoutMs) + 'ms）：' + current.hostname))
      })
      request.on('error', function (error) {
        reject(installError('INSTALL_DOWNLOAD_FAILED', '连不上 ' + current.hostname + '：' + (error.code || error.message)))
      })
      request.end()
    }
    step()
  })
}

/** 先问大小：面板要把「目标 URL + 大小」展示给用户，确认后才下载（12.1）。 */
export async function headSize(url, options) {
  const opts = options || {}
  try {
    const result = await follow(url, Object.assign({}, opts, { method: 'HEAD' }))
    if (result.response) result.response.resume()
    const length = Number(result.headers && result.headers['content-length'])
    return { ok: result.status >= 200 && result.status < 400, status: result.status, bytes: Number.isFinite(length) && length > 0 ? length : null, finalUrl: result.url.toString() }
  } catch (error) {
    return { ok: false, status: 0, bytes: null, finalUrl: String(url), error: error.code || 'INSTALL_HEAD_FAILED', message: error.message }
  }
}

/** 收完一个响应体，按上限截断并校验长度。 */
function collect(response, maxBytes) {
  return new Promise(function (resolve, reject) {
    const chunks = []
    let total = 0
    response.on('data', function (chunk) {
      total += chunk.length
      if (total > maxBytes) {
        response.destroy()
        reject(installError('INSTALL_TOO_LARGE', '下载内容超过上限 ' + maxBytes + ' 字节，已中止'))
        return
      }
      chunks.push(chunk)
    })
    response.on('end', function () { resolve({ buffer: Buffer.concat(chunks), bytes: total, expected: Number(response.headers['content-length']) || null }) })
    response.on('error', function (error) { reject(installError('INSTALL_DOWNLOAD_FAILED', '下载中断：' + (error.code || error.message))) })
  })
}

/**
 * 下载到内存（二进制最大 200MiB，可接受）。opts.onProgress(received, expected) 用于把进度回给面板。
 */
export async function downloadBuffer(url, options) {
  const opts = options || {}
  const maxBytes = opts.maxBytes || INSTALL_DEFAULTS.maxBytes
  const result = await follow(url, opts)
  if (result.status < 200 || result.status >= 300) {
    if (result.response) result.response.resume()
    throw installError('INSTALL_DOWNLOAD_FAILED', '下载失败：HTTP ' + result.status)
  }
  const expected = Number(result.headers && result.headers['content-length']) || null
  if (expected && expected > maxBytes) throw installError('INSTALL_TOO_LARGE', '文件比上限还大（' + expected + ' > ' + maxBytes + '）')
  if (opts.onProgress && result.response) {
    result.response.on('data', function (chunk) {
      if (typeof opts.onProgress === 'function') {
        try { opts.onProgress(chunk.length, expected) } catch {}
      }
    })
  }
  const collected = await collect(result.response, maxBytes)
  return { buffer: collected.buffer, bytes: collected.bytes, expected: expected, finalUrl: result.url.toString(), hops: result.hops }
}

/** 最小 ustar 读取器：macOS 的 cloudflared-darwin-*.tgz 里只有一个可执行文件。 */
export function extractFromTarGz(buffer, wantedName) {
  let tar
  try { tar = zlib.gunzipSync(buffer) } catch (error) {
    throw installError('INSTALL_ARCHIVE_INVALID', 'tgz 解压失败：' + (error.code || error.message))
  }
  let offset = 0
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    let empty = true
    for (let i = 0; i < 512; i++) { if (header[i] !== 0) { empty = false; break } }
    if (empty) break
    const name = header.toString('utf8', 0, 100).replace(/\0.*$/, '')
    const sizeField = header.toString('utf8', 124, 136).replace(/\0.*$/, '').trim()
    const size = parseInt(sizeField || '0', 8) || 0
    const type = String.fromCharCode(header[156] || 48)
    const dataStart = offset + 512
    if ((type === '0' || type === '\0') && (!wantedName || name === wantedName || name.endsWith('/' + wantedName))) {
      return tar.subarray(dataStart, dataStart + size)
    }
    offset = dataStart + Math.ceil(size / 512) * 512
  }
  return null
}

/**
 * 生成安装计划：不下载、不落盘，纯粹给面板展示与用户确认。
 * 返回 { provider, supported, method, url, asset, binary, dir, target, sizeBytes, minBytes, maxBytes, note, guide }
 */
export async function planInstall(options) {
  const opts = options || {}
  const provider = String(opts.provider || 'cloudflare')
  const platform = opts.platform || process.platform
  const arch = opts.arch || process.arch
  const dir = opts.dir || installDir()
  if (provider !== 'cloudflare') {
    return {
      provider: provider,
      supported: false,
      method: 'guide',
      reasonCode: 'INSTALL_UNSUPPORTED',
      note: '只有 cloudflared 能免安装（单文件二进制）；其它依赖需要系统安装器，插件只给官方链接与命令。',
    }
  }
  const asset = assetFor(platform, arch)
  if (!asset) {
    return {
      provider: provider,
      supported: false,
      method: 'guide',
      platform: platform,
      arch: arch,
      reasonCode: 'INSTALL_UNSUPPORTED',
      note: '当前平台没有官方便携包：' + platform + '/' + arch + '。请按官方安装命令安装。',
    }
  }
  let size = { bytes: null, ok: false }
  try { size = opts.head === false ? { bytes: null, ok: true } : await headSize(asset.url, opts) } catch { size = { bytes: null, ok: false } }
  return {
    provider: provider,
    supported: true,
    method: 'portable',
    platform: platform,
    arch: arch,
    url: asset.url,
    asset: asset.asset,
    archive: asset.archive || null,
    binary: asset.binary,
    dir: dir,
    target: path.join(dir, asset.binary),
    sizeBytes: size.bytes,
    minBytes: INSTALL_DEFAULTS.minBytes,
    maxBytes: INSTALL_DEFAULTS.maxBytes,
    whitelist: OFFICIAL_HOSTS.slice(),
    note: '下载到 ' + dir + '，不写系统目录、不提权；可用 DSH_ACCESS_CONSOLE_BIN_DIR 换位置。',
  }
}

/**
 * 真正安装：必须 confirm === true。返回 { ok, path, version, bytes, from, archive, installedAt }。
 * opts.download / opts.verify 可注入（测试用），生产走默认实现。
 */
export async function installBinary(options) {
  const opts = options || {}
  const plan = opts.plan || await planInstall(opts)
  if (!plan.supported) throw installError(plan.reasonCode || 'INSTALL_UNSUPPORTED', plan.note || '当前平台不支持便携安装')
  if (opts.confirm !== true) {
    const error = installError('INSTALL_CONFIRM_REQUIRED', '下载前需要用户确认：' + plan.url + '（' + (plan.sizeBytes || '未知') + ' 字节）')
    error.plan = plan
    throw error
  }
  const dir = plan.dir
  try {
    fs.mkdirSync(dir, { recursive: true })
  } catch (error) {
    throw installError('INSTALL_PERMISSION_DENIED', '建不了目录 ' + dir + '：' + (error.code || error.message) + '。把 DSH_ACCESS_CONSOLE_BIN_DIR 指到可写目录（例如 ~/bin）即可，不需要管理员权限。')
  }
  const download = typeof opts.download === 'function' ? opts.download : downloadBuffer
  const fetched = await download(plan.url, {
    maxBytes: plan.maxBytes,
    onProgress: opts.onProgress,
    hosts: opts.hosts,
    allowHttp: opts.allowHttp,
  })
  let payload = fetched.buffer
  if (plan.archive === 'tgz') {
    const extracted = extractFromTarGz(payload, plan.binary)
    if (!extracted || !extracted.length) throw installError('INSTALL_ARCHIVE_INVALID', '压缩包里没找到 ' + plan.binary)
    payload = extracted
  }
  if (plan.sizeBytes && Math.abs(fetched.bytes - plan.sizeBytes) > 4096) {
    throw installError('INSTALL_SIZE_INVALID', '下载字节数与预期差太多（' + fetched.bytes + ' vs ' + plan.sizeBytes + '），多半是代理返回了错误页')
  }
  const minBytes = Number(plan.minBytes) > 0 ? Number(plan.minBytes) : INSTALL_DEFAULTS.minBytes
  if (payload.length < minBytes) {
    throw installError('INSTALL_SIZE_INVALID', '下载到的文件只有 ' + payload.length + ' 字节（< ' + minBytes + '），不是可用的二进制')
  }
  const target = plan.target
  const temp = target + '.part'
  try {
    fs.writeFileSync(temp, payload, { mode: 0o755 })
    try { fs.chmodSync(temp, 0o755) } catch {}
    fs.renameSync(temp, target)
  } catch (error) {
    try { fs.unlinkSync(temp) } catch {}
    throw installError('INSTALL_PERMISSION_DENIED', '写不进 ' + dir + '：' + (error.code || error.message) + '。换个可写目录（DSH_ACCESS_CONSOLE_BIN_DIR）即可。')
  }
  const verify = typeof opts.verify === 'function' ? opts.verify : null
  const version = verify
    ? await verify(target)
    : await verifyBinary(target)
  if (!version || version.ok !== true) {
    try { fs.unlinkSync(target) } catch {}
    const detail = version && version.detail ? version.detail : '执行 --version 失败'
    throw installError('INSTALL_NOT_EXECUTABLE', '下载到的文件跑不起来（' + detail + '）。可能是杀软/沙箱拦截，或平台不对；也可以手动安装。')
  }
  return {
    ok: true,
    provider: plan.provider,
    path: target,
    version: version.version || '',
    bytes: payload.length,
    from: fetched.finalUrl || plan.url,
    archive: plan.archive,
    installedAt: Date.now(),
  }
}

/** 默认校验：能跑起来、能报版本。走 support.js 的 execCommand 兼容 Windows .cmd。 */
async function verifyBinary(target) {
  const { execCommand } = await import('./support.js')
  const result = await execCommand(target, ['--version'], { timeoutMs: INSTALL_DEFAULTS.versionTimeoutMs })
  const text = String(result.stdout || result.stderr || '').trim().split(/\r?\n/)[0] || ''
  if (!result.ok && !/cloudflared|version/i.test(text)) return { ok: false, detail: text.slice(0, 120) || 'exit ' + result.code }
  return { ok: true, version: text.slice(0, 120) }
}

