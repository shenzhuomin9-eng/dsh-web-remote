// dsh-web-remote / lib/cards.js
// 5 张连接方式卡片：每张只有一个动作按钮（未配置 → 配置/登录 → 启动 → 可用）。
// 第 3 张是「中转代理」：本机固定端口，供外部内网穿透客户端指向。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { readKvSync, readCfVerify, resolvePrimary } from './tunnel-sync.js'
import { stateDirOf } from './support.js'

export const CARD_ORDER = ['lan', 'tailscale', 'cf-fixed', 'relay']

export const RELAY_PORT = 41901

/**
 * 中转卡的说明文案（FR-1.5：≤60 字，含标点；t20/F1 实测原 70 字超限）。
 * 端口来自 routes.relay.port（t20/F2 单一来源），默认端口下：{ },
 * 「本机 127.0.0.1:{port} 监听，用下面任一穿透工具做端口映射即可外网访问。」
 */
export function relayDesc(relayPort) {
  const port = Number(relayPort) || RELAY_PORT
  return '本机 127.0.0.1:' + port + ' 监听，用下面任一穿透工具做端口映射即可外网访问。'
}

// t20/F2：穿透工具里的端口必须跟 routes.relay.port（这里是入参 relayPort）走，
// 以前四段 steps/prompt 把 41901 写死 —— 用户把中转端口改成 41819 时，卡片说明与提示词会自相矛盾。
// 同一个工厂函数是唯一的拼装处：TUNNEL_TOOLS 只作为「默认端口」的兼容导出。
export function tunnelTools(relayPort) {
  const port = Number(relayPort) || RELAY_PORT
  const local = '127.0.0.1:' + port
  return [
    {
      id: 'frpee', name: 'frpee', note: '你已安装的这个', docs: 'https://www.frpee.com/docs/',
      steps: ['frpee 客户端新建 TCP 隧道', '本地地址 127.0.0.1，本地端口填 ' + port, '远端端口留空自动分配或指定一个'],
      prompt: '帮我把本机 ' + local + '（DSH 的 web remote 中转端口）通过 frpee 做 TCP 端口映射：指导我填本地地址/端口与远端端口，映射成功后验证外网能否打开。',
    },
    {
      id: 'uu', name: 'UU 远程', note: '端口映射', docs: 'https://uuyc.163.com/',
      steps: ['UU 远程 → 工具箱 → 端口映射', '内网主机 127.0.0.1，内网端口填 ' + port, '保存后用给的外网地址访问'],
      prompt: '帮我把本机 ' + local + '（DSH web remote 中转端口）通过 UU 远程的端口映射暴露出去：指导我填内网主机/端口，并验证外网地址能打开。',
    },
    {
      id: 'cpolar', name: 'cpolar', note: '免费版可用', docs: 'https://www.cpolar.com/',
      steps: ['安装 cpolar 并注册（免费版够用）', '执行 cpolar http ' + port, '复制给出的公网地址'],
      prompt: '帮我在本机用 cpolar 把 ' + local + '（DSH web remote）映射到公网：给出命令与配置，并验证能打开。',
    },
    {
      id: 'ngrok', name: 'ngrok', note: '需 authtoken', docs: 'https://ngrok.com/download',
      steps: ['装 ngrok 后 ngrok config add-authtoken <token>', '执行 ngrok tcp ' + port, '用返回的 tcp 地址访问'],
      prompt: '帮我在本机用 ngrok 把 ' + local + '（DSH web remote）映射出去：给出安装、authtoken 配置、启动命令，并验证外网可访问。',
    },
  ]
}

const TUNNEL_TOOLS = tunnelTools(RELAY_PORT)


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
    // t20/F1：FR-1.5 要求问号说明 ≤60 字（含标点）。原 70 字被 e2e 实测判超；这段压到 ≤58 字，
    // 仍然说清「本机端口 + 用穿透工具做端口映射」两件事。
    // t20/F2：端口用 relayDesc(port) 现拼，不再把 41901 写死（默认端口下与旧文案等价）。
    desc: relayDesc(RELAY_PORT),
  },
  'cf-fixed': {
    title: 'Cloudflare 固定域名',
    desc: 'Worker 做固定域名，转发到当前隧道地址。域名永久不变，国内建议绑自定义域名。',
  },

}

// F1：默认状态目录同样只认 stateDirOf()（$DSH_HOME 优先），不再自己拼 homedir
function defaultStateDir() {
  return stateDirOf(null)
}

function readQuiet(file) {
  try { return String(fs.readFileSync(file, 'utf8')).trim() } catch (e) { return '' }
}

function tailscaleHost(stateDir) {
  return readQuiet(path.join(stateDir, 'ts-hostname.txt'))
}

// 隧道地址只认 resolvePrimary 这一个入口（与 /api/access/health 的 tunnel.value 同源）。
// 以前这里自己拼了 homedir / D:/dsh-home 两条兜底，导致 health 读 stateDir、卡片读别处，两边不一致。
function tunnelUrl(stateDir) {
  return resolvePrimary(stateDir)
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
  const tsInstalled = Boolean(d.tailscale && d.tailscale.installed)
  const tunnel = String(d.tunnel || '') || tunnelUrl(stateDir)
  const workerDomain = String((d.worker && d.worker.domain) || readQuiet(path.join(stateDir, 'worker-domain.txt')) || '')
  const hasCfToken = Boolean(readQuiet(path.join(stateDir, 'cf-token.txt')))
  // undefined = 调用方没传探测结果（老测试/局部渲染），不要凭空说「未安装」。
  const cfInstalled = d.cloudflare ? Boolean(d.cloudflare.installed) : null
  const cfRunning = Boolean(d.cloudflare && d.cloudflare.running === true)
  // 固定域名指向 quick tunnel，但 cloudflared 当前没在跑：Worker 必然 502。
  // 看门狗会在 5–60s 内自动拉起，但卡片不能在这段时间里仍写「可用」。
  const cfQuick = /^https:\/\/[a-z0-9-]+\.trycloudflare\.com\/?$/i.test(tunnel)
  const cfStale = Boolean(workerDomain && cfQuick && d.cloudflare && d.cloudflare.managed === true && d.cloudflare.running === false)
  // 本次安装的 cloudflared 安装命令；面板卡片只给提示，不代装、不提权。
  const cfInstallHint = process.platform === 'win32'
    ? 'winget install --id Cloudflare.cloudflared -e'
    : (process.platform === 'darwin' ? 'brew install cloudflared' : 'apt install cloudflared')
  const relayPort = Number((d.relay && d.relay.port) || RELAY_PORT)
  // t41：relayOn 必须来自真实探测结论（gateway 会传 probe: 'self'|'foreign'|'free'|'disabled'|'unknown'）。
  // 以前只看 startRelay 有没有被调用，端口被外部进程占着时按钮永远停在「启用端口」，
  // 而卡片底部又写着「已在监听」——自相矛盾。
  const relayProbe = String((d.relay && d.relay.probe) || '')
  const relayPid = Number((d.relay && d.relay.pid) || 0)
  const relayOn = Boolean(d.relay && d.relay.listening)
  const relayTakenNote = (!relayOn && relayProbe === 'foreign')
    ? '端口 ' + relayPort + ' 被其它程序占用' + (relayPid ? '（PID ' + relayPid + '）' : '') + '：点按钮会明确报占用并给出换端口指引'
    : ''
  // 隧道漂移自动同步的最近结果：写 KV 失败时这张卡必须说清楚「Worker 指向的隧道已失效」，
  // 否则用户只看到 Worker 502，不知道是地址漂移还是别的问题（FR-3.3）。
  const kvSync = readKvSync(stateDir)
  // 没有 cf-token 时 kv-sync 的旧结果没有意义（清理/换机后尤其容易误导）。
  const syncNote = hasCfToken && kvSync.ok === false && kvSync.error ? 'Worker 指向的隧道已失效，正在重试同步' : ''
  // F2：上次 Cloudflare 校验失败时也要在卡片上说清楚（尤其是「凭据已保留」这种可重试的情况，
  // 否则用户会以为 token 被清、跑去重新粘贴）。没有 token 就不显示「凭据已保留」。
  const cfVerify = readCfVerify(stateDir)
  const verifyNote = hasCfToken && cfVerify.ok === false
    ? '上次校验失败：' + (cfVerify.code || 'CF_UNREACHABLE') + '（凭据已保留，可重试）'
    : ''
  let cfTunnelError = null
  try { cfTunnelError = JSON.parse(readQuiet(path.join(stateDir, 'cf-tunnel-error.json')) || 'null') } catch (e) { cfTunnelError = null }
  const cfTunnelNote = (!tunnel && cfTunnelError && cfTunnelError.message)
    ? 'Cloudflare 隧道启动失败：' + String(cfTunnelError.message).slice(0, 120)
    : ''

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
    reason: !tsInstalled ? '还没安装 Tailscale' : (host ? '' : '还没拿到 Tailscale 主机名'),
    label: !tsInstalled ? '安装 Tailscale' : (!tsLoggedIn ? '登录 Tailscale' : (funnelOn ? '可用' : '开启 funnel')),
    op: 'tailscale', terminal: Boolean(tsInstalled && tsLoggedIn && funnelOn),
    note: !tsInstalled
      ? '先装官方客户端：winget install --id Tailscale.Tailscale -e；装完回来点「登录 Tailscale」；手机也装并登录同账号可走 P2P'
      : ((!tsLoggedIn || !funnelOn) ? '登录并开启 funnel 后这个地址就一定可达' : ''),
  }))

  cards.push(card({
    id: 'relay', order: 4, title: CARD_META.relay.title, desc: relayDesc(relayPort),
    link: 'http://127.0.0.1:' + relayPort + '/',
    label: relayOn ? '可用' : '启用端口',
    op: 'relay', terminal: relayOn,
    snippet: '',
    note: relayTakenNote,
    // t20/F2：steps/prompt 里的端口按实际 relayPort 拼（非默认端口下不再出现 41901）
    tools: tunnelTools(relayPort),
  }))

  cards.push(card({
    id: 'cf-fixed', order: 3, title: CARD_META['cf-fixed'].title, desc: CARD_META['cf-fixed'].desc,
    // 没有隧道时，第一步是「启动 Cloudflare 隧道」；有临时隧道后才是「配置 Worker」。
    link: workerDomain ? 'https://' + workerDomain + '/' : (tunnel || ''),
    reason: cfStale ? 'Cloudflare 隧道已断开，正在自动重连' : (workerDomain || tunnel ? '' : '还没启动 Cloudflare 隧道'),
    label: cfStale ? '重新启动隧道' : (workerDomain ? '可用' : (tunnel ? '配置 Worker' : '启动 Cloudflare 隧道')),
    badge: cfStale ? '重连中' : (!workerDomain && tunnel ? '临时可用' : ''),
    op: 'cf-fixed', terminal: Boolean(workerDomain && !cfStale),
    guide: tunnel
      ? ['跳过去直接点「创建令牌」，复制后粘回来，其余我来做']
      : ['点一次按钮启动临时隧道（需要 cloudflared）；成功后卡片会出现临时地址，再点「配置 Worker」'],
    loginUrl: 'https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=%5B%7B%22key%22%3A%22workers_scripts%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22workers_kv_storage%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22account_settings%22%2C%22type%22%3A%22read%22%7D%5D&accountId=*&zoneId=all&name=dsh-web-remote',
    fields: [
      { key: 'token', label: 'Cloudflare API Token', placeholder: '粘贴一次，仅存本地', secret: true },
      { key: 'accountId', label: 'Account ID', placeholder: '可选：Token 没有账号读取权限时填这里', secret: false },
    ],
    // 安装提示 + 隧道同步失败 + 上次校验失败（凭据已保留）不是同一件事，逐条说清
    note: [
      cfStale ? '隧道进程已退出：看门狗会自动重连（5–60s），也可点按钮立即重试；新地址会自动同步到 Worker' : '',
      (!tunnel && cfInstalled === false) ? '未安装 cloudflared：先执行 ' + cfInstallHint + '，或重新打开面板让它自动探测' : '',
      cfTunnelNote, syncNote, verifyNote,
    ].filter(Boolean).join('；'),
  }))

  return cards.sort((a, b) => a.order - b.order)
}

export function downloadPayload() {
  return { ok: false, code: 'NO_DOWNLOAD', message: '本版面板不再提供配置下载，按钮即动作' }
}
