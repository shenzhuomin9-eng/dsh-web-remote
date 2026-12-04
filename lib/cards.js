// dsh-web-remote / lib/cards.js
// 5 张连接方式卡片：每张只有一个动作按钮（未配置 → 配置/登录 → 启动 → 可用）。
// 第 3 张是「中转代理」：本机固定端口，供外部内网穿透客户端指向。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const CARD_ORDER = ['lan', 'tailscale', 'cf-fixed', 'relay']

export const RELAY_PORT = 41901

const TUNNEL_TOOLS = [
  {
    id: 'frpee', name: 'frpee', note: '你已安装的这个', docs: 'https://www.frpee.com/docs/',
    steps: ['frpee 客户端新建 TCP 隧道', '本地地址 127.0.0.1，本地端口填上面的端口', '远端端口留空自动分配或指定一个'],
    prompt: '帮我把本机 127.0.0.1:41901（DSH 的 web remote 中转端口）通过 frpee 做 TCP 端口映射：指导我填本地地址/端口与远端端口，映射成功后验证外网能否打开。',
  },
  {
    id: 'uu', name: 'UU 远程', note: '端口映射', docs: 'https://uuyc.163.com/',
    steps: ['UU 远程 → 工具箱 → 端口映射', '内网主机 127.0.0.1，内网端口填上面的端口', '保存后用给的外网地址访问'],
    prompt: '帮我把本机 127.0.0.1:41901（DSH web remote 中转端口）通过 UU 远程的端口映射暴露出去：指导我填内网主机/端口，并验证外网地址能打开。',
  },
  {
    id: 'cpolar', name: 'cpolar', note: '免费版可用', docs: 'https://www.cpolar.com/',
    steps: ['安装 cpolar 并注册（免费版够用）', '执行 cpolar http 41901', '复制给出的公网地址'],
    prompt: '帮我在本机用 cpolar 把 127.0.0.1:41901（DSH web remote）映射到公网：给出命令与配置，并验证能打开。',
  },
  {
    id: 'ngrok', name: 'ngrok', note: '需 authtoken', docs: 'https://ngrok.com/download',
    steps: ['装 ngrok 后 ngrok config add-authtoken <token>', '执行 ngrok tcp 41901', '用返回的 tcp 地址访问'],
    prompt: '帮我在本机用 ngrok 把 127.0.0.1:41901（DSH web remote）映射出去：给出安装、authtoken 配置、启动命令，并验证外网可访问。',
  },
]


export const CARD_META = {
  lan: {
    title: '局域网',
    desc: '同一 Wi-Fi 下最快，直连本机，不经中继。离开这个 Wi-Fi 就不可用。',
  },
  tailscale: {
    title: 'Tailscale',
    desc: '地址固定不变。手机也装 Tailscale 并登录同一账号 → P2P 直连最快；只有电脑装 → 走中继，能用但慢一些。',
  },
  relay: {
    title: '中转代理',
    desc: '本机的 DSH 在上面的地址（127.0.0.1:' + RELAY_PORT + '）监听。用下面任一穿透工具做一次端口映射即可外网访问，也可以自己拿这个端口去配。',
  },
  'cf-fixed': {
    title: 'Cloudflare 固定域名',
    desc: 'Worker 做固定域名，转发到当前隧道地址。域名永久不变，国内建议绑自定义域名。',
  },

}

function defaultStateDir() {
  return path.join(os.homedir(), '.dsh', 'dsh-web-remote')
}

function readQuiet(file) {
  try { return String(fs.readFileSync(file, 'utf8')).trim() } catch (e) { return '' }
}

function tailscaleHost(stateDir) {
  return readQuiet(path.join(stateDir, 'ts-hostname.txt'))
}

function tunnelUrl(stateDir) {
  const dirs = [stateDir, path.join(os.homedir(), '.dsh', 'dsh-web-remote'), 'D:/dsh-home/dsh-web-remote']
  for (const d of dirs) {
    const v = readQuiet(path.join(d, 'primary.txt'))
    if (/^https?:\/\//.test(v)) return v
  }
  return ''
}

function card(o) {
  return {
    id: o.id,
    order: o.order,
    title: o.title,
    desc: o.desc,
    link: o.link || '',
    reason: o.link ? null : (o.reason || ''),
    note: o.note || '',
    fields: o.fields || [],
    snippet: o.snippet || '',
    badge: o.badge || '',
    guide: o.guide || [],
    tools: o.tools || [],
    loginUrl: o.loginUrl || '',
    action: { label: o.label, op: o.op, terminal: Boolean(o.terminal) },
  }
}

export function buildCards(deps) {
  const d = deps || {}
  const stateDir = d.stateDir || defaultStateDir()
  const lanIp = (d.lanIp && d.lanIp()) || ''
  const lanPort = Number(d.lanPort) || 41794
  const key = String(d.key || '')
  const q = key ? '/?k=' + encodeURIComponent(key) : '/'
  const host = (d.tailscale && d.tailscale.hostname) || tailscaleHost(stateDir)
  const funnelOn = Boolean(d.tailscale && d.tailscale.funnelOn)
  const tsLoggedIn = Boolean(d.tailscale && d.tailscale.loggedIn)
  const tunnel = String(d.tunnel || '') || tunnelUrl(stateDir)
  const workerDomain = String((d.worker && d.worker.domain) || readQuiet(path.join(stateDir, 'worker-domain.txt')) || '')
  const relayPort = Number((d.relay && d.relay.port) || RELAY_PORT)
  const relayOn = Boolean(d.relay && d.relay.listening)

  const cards = []

  cards.push(card({
    id: 'lan', order: 1, title: CARD_META.lan.title, desc: CARD_META.lan.desc,
    link: lanIp ? 'http://' + lanIp + ':' + lanPort + q : '',
    reason: '没探测到局域网 IPv4',
    label: d.lanListening ? '可用' : '启用局域网',
    op: 'lan', terminal: Boolean(d.lanListening),
    note: d.lanListening ? '' : '启用后需要重启一次 DSH 才会绑定 ' + lanPort,
  }))

  // Tailscale 合并成一张：同一个地址，手机端装不装决定走 P2P 还是中继
  cards.push(card({
    id: 'tailscale', order: 2, title: CARD_META.tailscale.title, desc: CARD_META.tailscale.desc,
    badge: '推荐',
    link: host ? 'https://' + host + '/' : '',
    reason: host ? '' : '还没拿到 Tailscale 主机名',
    label: !tsLoggedIn ? '登录 Tailscale' : (funnelOn ? '可用' : '开启 funnel'),
    op: 'tailscale', terminal: Boolean(tsLoggedIn && funnelOn),
    note: (!tsLoggedIn || !funnelOn) ? '登录并开启 funnel 后这个地址就一定可达' : '',
  }))

  cards.push(card({
    id: 'relay', order: 4, title: CARD_META.relay.title, desc: CARD_META.relay.desc,
    link: 'http://127.0.0.1:' + relayPort + '/',
    label: relayOn ? '可用' : '启用端口',
    op: 'relay', terminal: relayOn,
    snippet: '',
    note: '',
    tools: TUNNEL_TOOLS,
  }))

  cards.push(card({
    id: 'cf-fixed', order: 3, title: CARD_META['cf-fixed'].title, desc: CARD_META['cf-fixed'].desc,
    // 未部署时直接给出临时隧道地址（可复制），右上角按钮变成「配置 Worker」
    link: workerDomain ? 'https://' + workerDomain + '/' : (tunnel || ''),
    reason: workerDomain || tunnel ? '' : '还没启动 Cloudflare 隧道',
    label: workerDomain ? '可用' : '配置 Worker',
    badge: !workerDomain && tunnel ? '临时可用' : '',
    op: 'cf-fixed', terminal: Boolean(workerDomain),
    guide: ['跳过去直接点「创建令牌」，复制后粘回来，其余我来做'],
    loginUrl: 'https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=%5B%7B%22key%22%3A%22workers_scripts%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22workers_kv_storage%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22account_settings%22%2C%22type%22%3A%22read%22%7D%5D&accountId=*&zoneId=all&name=dsh-web-remote',
    fields: [
      { key: 'token', label: 'Cloudflare API Token', placeholder: '粘贴一次，仅存本地', secret: true },
      { key: 'accountId', label: 'Account ID', placeholder: '可选：Token 没有账号读取权限时填这里', secret: false },
    ],
    note: '',
  }))

  return cards.sort((a, b) => a.order - b.order)
}

export function downloadPayload() {
  return { ok: false, code: 'NO_DOWNLOAD', message: '本版面板不再提供配置下载，按钮即动作' }
}
