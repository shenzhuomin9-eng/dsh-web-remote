// dsh-web-remote / lib/lan-ip.js
// 局域网入口地址选择（F4）。
//
// 为什么单独一个模块：真机验收时 entries/pair 选到了 Tailscale 的 100.70.141.25，
// 手机连内网 192.168.76.x 扫那个二维码必然打不开。选地址的规则必须只有一份、且可单测：
//   1) 只接受 RFC1918 私网（10/8、172.16/12、192.168/16），**显式排除 100.64/10（Tailscale CGNAT）**；
//   2) 排除虚拟网卡（Tailscale / WireGuard / utun / tun / tap / VMware / Hyper-V / VirtualBox / WSL / Loopback）；
//   3) 多候选时：有默认路由的接口优先 → Ethernet 优先于 Wi-Fi → 名称字典序（稳定）；
//   4) 覆盖手段：DSH_ACCESS_CONSOLE_LAN_IP=<ip> 优先级最高（用户说了算）；
//   5) 只有 100.64/10 时**不假装可用**：ip=null + onlyCgnat=true + 人话 hint。

import net from 'node:net'
import os from 'node:os'
import { runCommand } from './support.js'

export const LAN_ENV = 'DSH_ACCESS_CONSOLE_LAN_IP'

/** 虚拟 / 隧道网卡：这些接口上的地址手机扫不到，一律不进候选。 */
export const VIRTUAL_PATTERNS = [
  /tailscale/i,
  /wireguard/i,
  /^utun\d*/i,
  /(^|[^a-z])tun\d*([^a-z]|$)/i,
  /(^|[^a-z])tap\d*([^a-z]|$)/i,
  /vmware/i,
  /hyper-v/i,
  /vethernet/i,
  /virtualbox/i,
  /vbox/i,
  /(^|[^a-z])wsl([^a-z]|$)/i,
  /loopback/i,
  /docker/i,
  /br-/,
]

export const WIFI_PATTERNS = [/wi-?fi/i, /wlan/i, /wireless/i, /\bwlp\d/i, /无线/i, /airport/i]
export const ETHERNET_PATTERNS = [/ethernet/i, /以太网/i, /\beth\d/i, /\ben[op]\d/i, /^en\d/i]

export function isIpv4(value) {
  return net.isIPv4(String(value || ''))
}

function octets(ip) {
  return String(ip).split('.').map(function (part) { return Number(part) })
}

export function isRfc1918(ip) {
  if (!isIpv4(ip)) return false
  const [a, b] = octets(ip)
  if (a === 10) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  return false
}

/** 100.64.0.0/10 —— Tailscale / 运营商级 NAT 段，手机连不到。 */
export function isCgnat(ip) {
  if (!isIpv4(ip)) return false
  const [a, b] = octets(ip)
  return a === 100 && b >= 64 && b <= 127
}

export function isApipa(ip) {
  if (!isIpv4(ip)) return false
  return octets(ip)[0] === 169 && octets(ip)[1] === 254
}

export function isVirtualIface(name) {
  const text = String(name || '')
  if (!text) return true
  return VIRTUAL_PATTERNS.some(function (pattern) { return pattern.test(text) })
}

export function ifaceKind(name) {
  const text = String(name || '')
  if (WIFI_PATTERNS.some(function (pattern) { return pattern.test(text) })) return 'wifi'
  if (ETHERNET_PATTERNS.some(function (pattern) { return pattern.test(text) })) return 'ethernet'
  return 'other'
}

const KIND_RANK = { ethernet: 0, wifi: 1, other: 2 }

/** 解析默认路由落在哪个接口（各平台命令不同；解析不出来就空集，排序退化为按类型）。 */
export function parseDefaultRoute(text, platform, interfaces) {
  const out = new Set()
  const source = String(text || '')
  const lookup = function (addressOrName) {
    const key = String(addressOrName || '').trim()
    if (!key) return null
    const names = Object.keys(interfaces || {})
    for (const name of names) {
      if (name === key) return name
      for (const info of interfaces[name] || []) {
        if (info && info.address === key) return name
      }
    }
    return null
  }
  if (platform === 'win32') {
    // route print -4 的数据行：Destination Netmask Gateway Interface Metric
    for (const line of source.split(/\r?\n/)) {
      const parts = line.trim().split(/\s+/)
      if (parts.length < 4) continue
      if (parts[0] !== '0.0.0.0' || parts[1] !== '0.0.0.0') continue
      const name = lookup(parts[3]) || lookup(parts[2])
      if (name) out.add(name)
    }
    return out
  }
  if (platform === 'darwin') {
    const match = /interface:\s*(\S+)/.exec(source)
    if (match) {
      const name = lookup(match[1])
      if (name) out.add(name)
    }
    return out
  }
  // linux: default via 192.168.1.1 dev eth0 ...
  for (const line of source.split(/\r?\n/)) {
    if (!/^default\b/.test(line.trim())) continue
    const match = /\bdev\s+(\S+)/.exec(line)
    if (match) {
      const name = lookup(match[1])
      if (name) out.add(name)
    }
  }
  return out
}

const cache = { ifaces: new Set(), at: 0, text: '', error: '' }
const CACHE_MS = 30000

/** 刷新默认路由缓存（同步选择函数用缓存，这里异步拉一次）。 */
export async function refreshDefaultRoutes(options) {
  const opts = options || {}
  const platform = opts.platform || process.platform
  const interfaces = opts.interfaces || os.networkInterfaces()
  if (Date.now() - cache.at < CACHE_MS && cache.at > 0) return cache.ifaces
  const command = platform === 'win32'
    ? ['route', ['print', '-4']]
    : platform === 'darwin'
      ? ['route', ['-n', 'get', 'default']]
      : ['ip', ['route', 'show', 'default']]
  const result = await runCommand(command[0], command[1], { timeoutMs: 6000 })
  cache.at = Date.now()
  cache.text = result.stdout || ''
  cache.error = result.ok ? '' : (result.stderr || '').slice(0, 120)
  cache.ifaces = parseDefaultRoute(cache.text, platform, interfaces)
  return cache.ifaces
}

export function defaultRouteCache() {
  return { ifaces: Array.from(cache.ifaces), at: cache.at, error: cache.error }
}

export function resetLanCache() {
  cache.ifaces = new Set()
  cache.at = 0
  cache.text = ''
  cache.error = ''
}

/**
 * 从 os.networkInterfaces() 的结果里挑候选。
 * 返回 { accepted:[{ip,iface,kind,isDefault}], rejected:[{ip,iface,reason}], onlyCgnat }
 */
export function collectCandidates(interfaces, defaultIfaces) {
  const accepted = []
  const rejected = []
  let sawCgnat = false
  const defaultSet = defaultIfaces instanceof Set ? defaultIfaces : new Set(Array.isArray(defaultIfaces) ? defaultIfaces : [])
  const names = Object.keys(interfaces || {})
  for (const name of names) {
    const list = interfaces[name] || []
    for (const info of list) {
      if (!info || info.family !== 'IPv4') continue
      const ip = String(info.address || '')
      if (info.internal) { rejected.push({ ip: ip, iface: name, reason: 'internal' }); continue }
      if (/^127\./.test(ip)) { rejected.push({ ip: ip, iface: name, reason: 'loopback' }); continue }
      if (isCgnat(ip)) { sawCgnat = true; rejected.push({ ip: ip, iface: name, reason: 'cgnat' }); continue }
      if (isApipa(ip)) { rejected.push({ ip: ip, iface: name, reason: 'apipa' }); continue }
      if (isVirtualIface(name)) { rejected.push({ ip: ip, iface: name, reason: 'virtual' }); continue }
      if (!isRfc1918(ip)) { rejected.push({ ip: ip, iface: name, reason: 'non-rfc1918' }); continue }
      accepted.push({ ip: ip, iface: name, kind: ifaceKind(name), isDefault: defaultSet.has(name) })
    }
  }
  accepted.sort(function (a, b) {
    const da = a.isDefault ? 0 : 1
    const db = b.isDefault ? 0 : 1
    if (da !== db) return da - db
    const ka = KIND_RANK[a.kind] === undefined ? 9 : KIND_RANK[a.kind]
    const kb = KIND_RANK[b.kind] === undefined ? 9 : KIND_RANK[b.kind]
    if (ka !== kb) return ka - kb
    return a.iface < b.iface ? -1 : a.iface > b.iface ? 1 : 0
  })
  return { accepted: accepted, rejected: rejected, onlyCgnat: sawCgnat && accepted.length === 0 }
}

export function hintFor(info) {
  if (info.ip) return ''
  if (info.envError) return info.envError
  if (info.onlyCgnat) {
    return '只找到 Tailscale 地址（100.64/10 CGNAI 段），手机在内网扫不到它：先连到内网（Wi-Fi/网线），或用 DSH_ACCESS_CONSOLE_LAN_IP=<你的内网 IP> 指定。'
  }
  return '没有可用的内网 IPv4 地址（只接受 10/8、172.16/12、192.168/16；已排除虚拟网卡）。连上内网或用 DSH_ACCESS_CONSOLE_LAN_IP 指定。'
}

/**
 * 同步选地址：env 覆盖 → 否则按 collectCandidates 的排序取第一个。
 * options: { interfaces?, defaultIfaces?, env? }
 */
export function selectLanAddress(options) {
  const opts = options || {}
  const interfaces = opts.interfaces || os.networkInterfaces()
  const defaultIfaces = opts.defaultIfaces === undefined ? cache.ifaces : opts.defaultIfaces
  const env = opts.env || process.env
  const collected = collectCandidates(interfaces, defaultIfaces)
  const override = String((env && env[LAN_ENV]) || '').trim()

  if (override) {
    if (!isIpv4(override)) {
      return Object.assign({
        ip: null, iface: null, kind: null, source: 'env',
        envError: LAN_ENV + ' 不是合法 IPv4：' + override,
      }, collected, { hint: LAN_ENV + ' 不是合法 IPv4：' + override })
    }
    let iface = null
    for (const name of Object.keys(interfaces)) {
      for (const info of interfaces[name] || []) {
        if (info && info.address === override) iface = name
      }
    }
    return Object.assign({
      ip: override, iface: iface || 'env', kind: iface ? ifaceKind(iface) : 'other', source: 'env', envError: '',
    }, collected, { hint: '' })
  }

  const winner = collected.accepted[0] || null
  const base = { source: 'auto', accepted: collected.accepted, rejected: collected.rejected, onlyCgnat: collected.onlyCgnat }
  if (!winner) {
    const info = Object.assign({ ip: null, iface: null, kind: null }, base)
    info.hint = hintFor(info)
    return info
  }
  return Object.assign({
    ip: winner.ip, iface: winner.iface, kind: winner.kind, envError: '', hint: '',
  }, base)
}

/** 异步版本：先刷默认路由缓存再选（给启动时的日志/诊断用）。 */
export async function selectLanAddressLive(options) {
  const opts = options || {}
  await refreshDefaultRoutes({ interfaces: opts.interfaces, platform: opts.platform }).catch(function () {})
  return selectLanAddress(opts)
}

/** 兼容旧调用点：只要 IP 字符串（没有就 null）。 */
export function firstLanIPv4(options) {
  return selectLanAddress(options).ip
}
