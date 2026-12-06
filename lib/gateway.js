import { listJobs } from './jobs.js'
import { bootstrapAction, bootstrapState, cloudflareState, selectRootRoute, tailscaleState, vendorDirOf } from './bootstrap.js'
import fs from 'node:fs'

// /assets 静态资源内存缓存（进程内，键为路径）
import { injectHtml, lanBase } from './inject.js'
import { buildCards, downloadPayload } from './cards.js'
import { createTunnelSync, legacyTunnelDirs, readKvSync, readTunnelValue, resolvePrimary, resolvePrimaryDetail } from './tunnel-sync.js'
import { deployWorker, enableSubdomain, putKv, workerSource, workerSourcePath, listAccounts, verifyToken, ensureKv } from './worker-deploy.js'
import { writeQuickMarker } from './routes/cloudflare.js'
import { execFileSync } from 'node:child_process'

// D2 的兜底闸：cf() 自己带 8s AbortSignal，但整段部署（verify → 账号 → KV → 上传 → 子域）
// 可能串好几次调用；这里给 cf-fixed 卡一个总截止时间，保证面板一定在 8s 内拿到可读失败，
// 而不是让浏览器/验收脚本先超时。超时后原链继续跑完会被 .catch 吃掉（不会 unhandled rejection）。
const CF_ACTION_DEADLINE_MS = (function () {
  const raw = Number(process.env.DSH_WEB_REMOTE_CF_ACTION_DEADLINE_MS)
  return Number.isFinite(raw) && raw >= 500 ? raw : 7000
})()

function withDeadline(promise, ms, fallback) {
  let timer = null
  const guard = new Promise(function (resolve) {
    timer = setTimeout(function () { resolve(fallback) }, ms)
    if (timer.unref) timer.unref()
  })
  promise.catch(function () {})
  return Promise.race([promise, guard]).then(function (value) {
    if (timer) { clearTimeout(timer); timer = null }
    return value
  })
}

// F2：Cloudflare 调用失败的分类。只有「确定凭据无效」才允许删本地 token；
// 断网 / 超时 / 5xx / 响应解析失败一律保留凭据，让用户能直接重试。
// CF 鉴权类错误码（官方文档 + 实测常见）：10000 认证失败、10001 令牌无效、9106/9109 令牌无效/过期、10014 权限不足。
const CF_AUTH_CODES = [10000, 10001, 9106, 9109, 10014, 1000]

function isCfAuthFailure(error) {
  if (!error) return false
  if (error.status === 401 || error.status === 403) return true
  if (CF_AUTH_CODES.indexOf(Number(error.cfCode)) >= 0) return true
  const message = String(error.message || '')
  if (/timeout|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|network|socket hang up/i.test(message)) return false
  return /invalid.*token|unauthori[sz]ed|forbidden|authentication error|权限不足|令牌无效|Token 无效/i.test(message)
}

function cfRetryableCode(error) {
  const code = String((error && error.code) || '')
  if (code === 'CF_TIMEOUT') return 'CF_TIMEOUT'
  if (code === 'CF_NETWORK') return 'CF_NETWORK'
  const message = String((error && error.message) || '')
  if (/timeout|aborted/i.test(message)) return 'CF_TIMEOUT'
  if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|network|socket hang up/i.test(message)) return 'CF_NETWORK'
  if (Number(error && error.status) >= 500) return 'CF_UPSTREAM'
  return 'CF_UNREACHABLE'
}

// t42：CF 凭据自愈失败时，cf-fixed 卡片要给出「下一步做什么」，而不是笼统一句「隧道失效」。
// 老的 note 模板在 cards.js 里，这里在响应前按 sync.error 覆写 —— 不把错误码直接丢给用户看。
const CF_SYNC_HINTS = {
  CF_NO_ACCOUNT_READ: '需要 Account ID，可在面板填（token 已保留；同步按 60s 重试）',
  CF_NO_KV_NAMESPACE: '没找到 dsh-relay-upstream 这个 KV 命名空间：可在面板点一次「配置 Worker」重建',
  CF_DISCOVER_TIMEOUT: 'Cloudflare 暂时不可达，正在按 60s 重试（凭据已保留）',
  CF_DISCOVER_FAILED: 'Cloudflare 凭据自愈失败，正在按 60s 重试（凭据已保留）',
  CF_DISCOVER_WRITE_FAILED: '状态目录写不进去，凭据无法落盘：检查目录权限',
  CF_CONFIG_MISSING: '缺少 Account ID / KV 命名空间：可在面板填 Account ID 后重试',
}

function applyCfSyncHint(cards, stateDir) {
  try {
    const sync = readKvSync(stateDir)
    if (!sync || sync.ok !== false) return cards
    const hint = CF_SYNC_HINTS[String(sync.error || '')]
    if (!hint) return cards
    const target = (cards || []).filter(function (c) { return c && c.id === 'cf-fixed' })[0]
    if (target) target.note = hint
    return cards
  } catch (e) { return cards }
}

function runCardOp(id, fields, ctx) {
  const stateDir = ctx.stateDir
  const cfg = ctx.cfg || {}
  const gwPort = Number(ctx.gatewayPort) || 41790
  // D5：写盘失败必须能被上层看见。以前这里 catch 完就丢，状态目录只读时照样回 ok=true「已部署」，
  // 但凭据没落盘，重启后又退回「配置 Worker」（真实误导）。现在返回 {ok,error} 并记录最后一次失败原因。
  const writeFailures = []
  const write = function (name, text) {
    try {
      fs.mkdirSync(stateDir, { recursive: true })
      fs.writeFileSync(path.join(stateDir, name), text)
      return { ok: true, file: name }
    } catch (e) {
      const reason = String((e && (e.code || e.message)) || e)
      writeFailures.push({ file: name, error: reason })
      return { ok: false, file: name, error: reason }
    }
  }
  const writeSummary = function () {
    if (!writeFailures.length) return null
    return { failed: writeFailures.slice(), message: writeFailures.map(function (item) { return item.file + ': ' + item.error }).join('; ') }
  }
  const read = function (name) {
    try { return String(fs.readFileSync(path.join(stateDir, name), 'utf8')).trim() } catch (e) { return '' }
  }
  const read2 = function (dir, name) {
    try { return String(fs.readFileSync(path.join(dir, name), 'utf8')).trim() } catch (e) { return '' }
  }
  const tail = function (args) {
    const ts = tailscaleState()
    const bin = (ts && ts.binary) || 'tailscale'
    try {
      return String(execFileSync(bin, args, { timeout: 20000, encoding: 'utf8' })).trim()
    } catch (e) {
      // tailscale up 在等待登录时会把 auth URL 写到 stderr 并以非零退出；
      // 只 catch 成空字符串会丢掉真正的登录链接，退化成 login.tailscale.com/start。
      return String((e && (e.stdout || e.stderr)) || '').trim()
    }
  }

  if (id === 'lan') {
    if (!(cfg.routes && cfg.routes.lan && cfg.routes.lan.enabled)) {
      return { ok: false, code: 'NEED_RESTART', message: '局域网路由已在配置里开启，但需要重启一次 DSH 才会绑定 ' + ((cfg.routes && cfg.routes.lan && cfg.routes.lan.port) || 41794) }
    }
    return { ok: true, message: '局域网已在监听' }
  }

  if (id === 'tailscale') {
    const st = tailscaleState()
    if (!st.installed) {
      return {
        ok: false, code: 'NEED_CONFIG',
        message: '未安装 Tailscale：先安装官方客户端（winget install --id Tailscale.Tailscale -e），装完回来点「登录 Tailscale」',
        installUrl: 'https://tailscale.com/download',
        installCommands: { win32: 'winget install --id Tailscale.Tailscale -e', darwin: 'brew install --cask tailscale', linux: 'curl -fsSL https://tailscale.com/install.sh | sh' },
      }
    }
    if (!st.loggedIn) {
      const up = tail(['up', '--timeout=5s'])
      const m = /(https:\/\/login\.tailscale\.com\/[^\s]+)/.exec(up || '') || /(https:\/\/login\.tailscale\.com\/[^\s]+)/.exec(String(st.authUrl || ''))
      return { ok: false, code: 'NEED_LOGIN', message: '需要登录 Tailscale', loginUrl: m ? m[1] : 'https://login.tailscale.com/start' }
    }
    tail(['funnel', '--bg', String(gwPort)])
    return { ok: true, message: 'Tailscale 已就绪：https://' + st.hostname + '/（手机也装 Tailscale 走 P2P 最快）' }
  }

  if (id === 'tailnet-direct') {
    const st = tailscaleState()
    if (!st.installed) {
      return { ok: false, code: 'NEED_CONFIG', message: '未安装 Tailscale：先安装官方客户端（winget install --id Tailscale.Tailscale -e）', installUrl: 'https://tailscale.com/download' }
    }
    if (!st.loggedIn) {
      const url = tail(['status', '--json']) ? '' : ''
      const up = tail(['up', '--timeout=5s'])
      const m = /(https:\/\/login\.tailscale\.com\/[^\s]+)/.exec(up || '')
      return { ok: false, code: 'NEED_LOGIN', message: '需要登录 Tailscale', loginUrl: m ? m[1] : 'https://login.tailscale.com/start' }
    }
    // 只做连通性检查：tailscaled 的 tailnet 直连走 443，8443 是否监听取决于版本，不再强依赖
    const host = String((st && st.hostname) || '')
    if (!host) return { ok: false, code: 'NO_HOST', message: '还没拿到 Tailscale 主机名' }
    return { ok: true, message: 'tailnet 直连地址：https://' + host + '/（手机开着 Tailscale 时会走 P2P，不走中继）' }
  }

  if (id === 'tailnet-funnel') {
    tail(['funnel', '--bg', String(gwPort)])
    return { ok: true, message: '已开启 funnel 443' }
  }

  if (id === 'relay') {
    const rc = (cfg.routes && cfg.routes.relay) || {}
    const port = Number(rc.port) || 41901
    const host = String(rc.host || '127.0.0.1')
    if (cfg.routes && cfg.routes.relay && cfg.routes.relay.enabled === false) {
      return { ok: false, code: 'RELAY_DISABLED', message: '配置里 routes.relay.enabled=false：先把它改成 true 再点这个按钮' }
    }
    // t41：以前只要 ctx.startRelay 存在就回「已在监听」，完全没验证绑定（D5 谎报成功在 relay 上复现）。
    // 现在先探测再动作，四种结局都说实话：self / foreign / free→自己绑 / 绑完仍不通。
    return (async function () {
      const probe = typeof ctx.probeRelay === 'function' ? ctx.probeRelay : null
      const findPid = typeof ctx.findRelayPid === 'function' ? ctx.findRelayPid : null
      const before = probe ? await probe(port, host, 600) : { state: 'unknown' }
      if (before.state === 'self') {
        return { ok: true, listening: true, state: 'self', message: '中转端口 127.0.0.1:' + port + ' 已由本插件实例监听（无需重复启动）', note: '已由本插件实例监听' }
      }
      if (before.state === 'foreign') {
        const pid = before.pid || (findPid ? await findPid(port) : 0)
        return {
          ok: false, code: 'RELAY_PORT_TAKEN', pid: pid || 0, state: 'foreign',
          message: '端口 ' + port + ' 被其它程序占用' + (pid ? '（PID ' + pid + '）' : '') +
            '：这不是本插件的中转端口。请结束该进程，或把 routes.relay.port 换成别的端口后重启 DSH。',
          // 注意：这里只给「结束哪个进程」的文字指引，绝不代用户杀进程 ——
          // verify-port-conflict 有一条静态断言：gateway.js 里不许出现杀进程代码/命令。
          hint: pid ? '结束占用端口 ' + port + ' 的进程（PID ' + pid + '）后重试，或换一个 routes.relay.port' : '换一个 routes.relay.port',
        }
      }
      try { if (typeof ctx.startRelay === 'function') ctx.startRelay() } catch (e) {
        return { ok: false, code: 'RELAY_FAILED', message: '端口 ' + port + ' 启动失败：' + String((e && e.message) || e) }
      }
      // 绑完必须复核：listen 是异步的，不能"调了就算成功"
      const after = typeof ctx.waitRelay === 'function' ? await ctx.waitRelay(port, host, 1500) : { state: 'unknown' }
      if (after.state === 'self') return { ok: true, listening: true, state: 'self', message: '已开始监听 127.0.0.1:' + port, note: '' }
      if (after.state === 'foreign') {
        const pid = after.pid || (findPid ? await findPid(port) : 0)
        return {
          ok: false, code: 'RELAY_PORT_TAKEN', pid: pid || 0, state: 'foreign',
          message: '端口 ' + port + ' 被其它程序占用' + (pid ? '（PID ' + pid + '）' : '') + '，无法作为中转端口',
          // 注意：这里只给「结束哪个进程」的文字指引，绝不代用户杀进程 ——
          // verify-port-conflict 有一条静态断言：gateway.js 里不许出现杀进程代码/命令。
          hint: pid ? '结束占用端口 ' + port + ' 的进程（PID ' + pid + '）后重试，或换一个 routes.relay.port' : '换一个 routes.relay.port',
        }
      }
      return {
        ok: false, code: 'RELAY_BIND_FAILED',
        message: '端口 ' + port + ' 启动后仍无法确认在监听（' + String(after.error || after.state || '未知') + '）',
      }
    })()
  }

  if (id === 'frp') {
    const cur = {}
    try { Object.assign(cur, JSON.parse(read('frp.json') || '{}')) } catch (e) {}
    const next = {
      server: String(fields.server || cur.server || ''),
      remotePort: Number(fields.remotePort || cur.remotePort || 0),
      token: String(fields.token || cur.token || ''),
      localPort: Number(fields.localPort || cur.localPort || gwPort),
    }
    if (!next.server || !next.remotePort) return { ok: false, code: 'NEED_CONFIG', message: '先填 server 和远端端口' }
    write('frp.json', JSON.stringify(next, null, 2))
    return { ok: true, message: '配置已保存，点「下载 frpc.toml」拿到文件', field: next }
  }

  if (id === 'cf-fixed') {
    // 固定域名必须先有一个隧道可写进 KV；没有隧道就部署 Worker 只会得到一个永远 502 的域名。
    // 所以第一步只负责启动 Cloudflare 临时隧道，第二步（卡片出现临时地址后）才是配置 Worker。
    const initialTunnel = resolvePrimary(stateDir)
    // 固定域名指向 quick tunnel，但进程已经退出（DSH 重启/崩溃）：primary.txt 还在，
    // 直接走部署分支会拿旧地址重新写 KV，Worker 继续 502。先让路由重新拉起隧道。
    const quickTunnel = /^https:\/\/[a-z0-9-]+\.trycloudflare\.com\/?$/i.test(initialTunnel)
    if (initialTunnel && quickTunnel && ctx.cloudflareRunning === false && ctx.cloudflareManaged === true && typeof ctx.startCloudflareTunnel === 'function') {
      Promise.resolve().then(function () { return ctx.startCloudflareTunnel() }).catch(function () {})
      return {
        ok: true,
        code: 'TUNNEL_STARTING',
        message: 'Cloudflare 隧道已断开，正在重新启动（约 5–30 秒）；新地址会自动同步到 Worker，稍后刷新卡片即可',
      }
    }
    if (!initialTunnel) {
      if (ctx.cloudflareInstalled === false) {
        return {
          ok: false, code: 'NEED_CONFIG',
          message: '未安装 cloudflared：先安装官方客户端（winget install --id Cloudflare.cloudflared -e），再点「启动 Cloudflare 隧道」',
          installUrl: 'https://github.com/cloudflare/cloudflared/releases/latest',
          installCommands: { win32: 'winget install --id Cloudflare.cloudflared -e', darwin: 'brew install cloudflared', linux: 'apt install cloudflared' },
        }
      }
      if (typeof ctx.startCloudflareTunnel === 'function') {
        // 启动 quick tunnel 需要 5–30s，远超面板单次请求 1.2s 的预算：
        // 后台启动，立刻回 TUNNEL_STARTING；客户端 5s 后重新取 cards。
        Promise.resolve().then(function () { return ctx.startCloudflareTunnel() }).catch(function () {})
        return {
          ok: true,
          code: 'TUNNEL_STARTING',
          message: '正在启动 Cloudflare 临时隧道（约 5–30 秒）；成功后卡片会出现临时地址，再点一次「配置 Worker」',
        }
      }
      return {
        ok: false, code: 'NEED_CONFIG',
        message: '还没启动 Cloudflare 隧道：先启动官方 cloudflared 隧道，或把已有隧道地址写到状态目录的 primary.txt',
      }
    }
    // 凭据来源优先级：卡片里粘贴 > 本地已保存 > 环境变量 > wrangler login 留下的 OAuth 令牌
    const wranglerToken = (function () {
      const bases = [
        process.env.APPDATA && path.join(process.env.APPDATA, '.wrangler', 'config', 'default.toml'),
        path.join(os.homedir(), '.wrangler', 'config', 'default.toml'),
      ].filter(Boolean)
      for (const f of bases) {
        const raw = read2(path.dirname(f), path.basename(f))
        const m = /oauth_token\s*=\s*"([^"]+)"/.exec(raw || '')
        if (m) return m[1]
      }
      return ''
    })()
    const token = String(fields.token || read('cf-token.txt') || process.env.CLOUDFLARE_API_TOKEN || wranglerToken || '')
    if (!token) {
      return {
        ok: false, code: 'NEED_LOGIN',
        message: '需要 Cloudflare 凭据：① 已经 wrangler login 过的机器会直接复用；② 否则点下面链接创建 Token（权限已预选：Workers Scripts:Edit、Workers KV Storage:Edit、Account Settings:Read）→ 创建 → 复制粘贴回来',
        loginUrl: 'https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=%5B%7B%22key%22%3A%22workers_scripts%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22workers_kv_storage%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22account_settings%22%2C%22type%22%3A%22read%22%7D%5D&accountId=*&zoneId=all&name=dsh-web-remote',
      }
    }
    const typedAccount = String(fields.accountId || '')
    // 隧道地址与面板卡片、/api/access/health 同源（resolvePrimary 单点，见 lib/tunnel-sync.js）
    const tunnel = initialTunnel
    const chain = verifyToken(token)
      .then(function (res) {
        // 校验通过：把「上次校验成功」也落盘，面板上的「上次校验失败」提示随之消失
        write('cf-verify.json', JSON.stringify({ ok: true, at: Date.now(), status: (res && res.status) || 'active' }) + '\n')
        return res
      })
      .catch(function (error) {
        const authFailure = isCfAuthFailure(error)
        const code = authFailure ? 'CF_AUTH' : cfRetryableCode(error)
        const reason = String((error && error.message) || error).slice(0, 300)
        // 先把结果落盘（无论哪种失败），cards 的 cf-fixed.note 会读它
        write('cf-verify.json', JSON.stringify({ ok: false, at: Date.now(), code: code, reason: reason }) + '\n')
        if (authFailure) {
          // 只有确认凭据无效/过期才删本地缓存，避免下次继续拿坏 token 撞 403（安全意图保留）
          try { fs.rmSync(path.join(stateDir, 'cf-token.txt'), { force: true }) } catch (e) {}
          const err = new Error('Token 无效或权限不足（需要 Workers Scripts:Edit 与 Workers KV Storage:Edit）')
          err.code = 'NEED_LOGIN'
          throw err
        }
        // 网络/超时/5xx：凭据保留，回可重试 code，message 里明确说清楚
        const err = new Error('Cloudflare 暂时不可达（' + (code === 'CF_TIMEOUT' ? '8 秒无响应' : reason.slice(0, 80)) + '），凭据已保留，可稍后重试')
        err.code = code
        err.kept = true
        throw err
      })
      .then(function () { write('cf-token.txt', token); return listAccounts(token).catch(function () { return [] }) })
      .then(function (accounts) {
        const accountId = typedAccount || (cfg.routes && cfg.routes.worker && cfg.routes.worker.accountId) || (accounts[0] && accounts[0].id) || ''
        if (!accountId) {
          return { ok: false, code: 'NEED_ACCOUNT', message: 'Token 有效，但读不到账号列表：请在卡片的 Account ID 里填 Dashboard 首页右侧那串 32 位 ID' }
        }
        const scriptName = (cfg.routes && cfg.routes.worker && cfg.routes.worker.scriptName) || 'dsh-relay'
        return ensureKv(token, accountId, 'dsh-relay-upstream').then(function (kv) {
          return deployWorker({ token: token, accountId: accountId, scriptName: scriptName, workerSource: workerSource(), kvNamespaceId: kv.id })
            .then(function () { return enableSubdomain({ token: token, accountId: accountId, scriptName: scriptName }) })
            .then(function (r) {
              const host = String((tailscaleState() || {}).hostname || '')
              const jobs = []
              if (tunnel) jobs.push(putKv({ token: token, accountId: accountId, namespaceId: kv.id, key: 'primary', value: tunnel }))
              if (host) jobs.push(putKv({ token: token, accountId: accountId, namespaceId: kv.id, key: 'fallback', value: 'https://' + host + '/' }))
              return Promise.all(jobs).then(function () {
                const domain = r.domain || (scriptName + '.workers.dev')
                write('worker-domain.txt', domain)
                // 部署结果落盘：隧道漂移自动同步（lib/tunnel-sync.js）只认这三个文件，
                // 缺任意一个就当「未配置 Cloudflare」处理，一个 fetch 都不发。
                write('cf-account.txt', accountId)
                write('cf-kv.txt', String(kv.id || ''))
                // D5：只要有关键文件没落盘，就不能回一句纯「已部署」——告诉用户 partial + 原因 + 后果
                const failure = writeSummary()
                if (failure) {
                  return {
                    ok: true,
                    partial: true,
                    code: 'STATE_WRITE_FAILED',
                    message: '已部署，但配置未落盘：' + failure.message + '，重启后会退回未配置',
                    detail: failure.failed,
                    domain: domain,
                  }
                }
                return { ok: true, message: '已部署：https://' + domain + '（KV 已写入当前隧道' + (tunnel ? ' ' + tunnel : '') + '）', domain: domain }
              })
            })
        })
      })
      .catch(function (e) {
        const msg = String((e && e.message) || e)
        // CF_TIMEOUT / CF_NETWORK 这些自带 code 的错误原样透出；401/403 归到 CF_AUTH，其余 CF_FAILED
        const code = (e && e.code && e.code !== 'CF_FAILED') ? e.code : (/401|403/.test(msg) ? 'CF_AUTH' : 'CF_FAILED')
        return { ok: false, code: code, message: msg }
      })
    // 整段最多 7s：CF 挂住时面板必须拿到可读失败（CF_TIMEOUT），不能无限挂着
    return withDeadline(chain, CF_ACTION_DEADLINE_MS, {
      ok: false,
      code: 'CF_TIMEOUT',
      message: 'Cloudflare 8 秒无响应，检查网络或稍后重试（本次部署已放弃，可直接重试）',
    })
  }

  return { ok: false, code: 'UNKNOWN_CARD' }
}

const ASSET_CACHE = new Map()

import os from 'node:os'
import path from 'node:path'
const CONSOLE_HTML = `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>远程访问</title>
<style>body{margin:0;padding:16px;background:#151517;color:#e6e6e6;font:14px/1.6 system-ui,-apple-system}h3{margin:0 0 4px;font-size:15px}.sub{opacity:.6;font-size:12px;margin:0 0 14px}.card{background:#1c1c20;border:1px solid #2a2a30;border-radius:10px;padding:12px 14px;margin:0 0 10px}.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.badge{font-size:11px;padding:1px 7px;border-radius:99px;border:1px solid #3a3a42;opacity:.85}.ok{color:#4ade80;border-color:#26603a}.bad{color:#f87171;border-color:#6b2626}.url{font-family:ui-monospace,Consolas,monospace;font-size:12px;word-break:break-all;background:#101013;border:1px solid #2a2a30;border-radius:8px;padding:7px 9px;margin-top:8px}button{background:#3b82f6;color:#fff;border:0;border-radius:8px;padding:6px 11px;font:inherit;cursor:pointer}</style>
<h3>远程访问</h3><p class=sub>复制地址到手机浏览器打开即可，不需要二维码。</p><div id=app>加载中…</div>
<script>
function refresh(){fetch('/api/access/routes').then(function(r){return r.json()}).then(function(j){var rows=j.routes||[];var out=[];for(var i=0;i<rows.length;i++){var r=rows[i];out.push('<div class=card><div class=row><b>'+r.id+'</b><span class="badge '+(r.reachable?'ok':'bad')+'">'+(r.reachable?'可用':'不可用')+'</span></div>');if(r.url){out.push('<div class=url id="u'+i+'">'+r.url+'</div><div class=row style="margin-top:6px"><button onclick="navigator.clipboard.writeText(document.getElementById(\'u'+i+'\').textContent);this.textContent=\'已复制\';var b=this;setTimeout(function(){b.textContent=\'复制地址\'},900)">复制地址</button></div>')}else{out.push('<div class=sub>'+(r.statusDetail||r.reasonText||'未就绪')+'</div>')}out.push('</div>')}document.getElementById('app').innerHTML=out.join('')}).catch(function(e){document.getElementById('app').textContent='读取失败：'+e.message})}
refresh();setInterval(refresh,8000)
</script>`;
// dsh-web-remote / lib/gateway.js
// 网关本体：端口发现 + 凭证注入 + HTTP 分级缓存 + WebSocket 透传 + 钥匙门禁 + /go 选路页 + 面板 API。
// 只监听 gateway.host:gateway.port（默认 127.0.0.1），外部流量一律由 lib/routes/* 导进来。

import crypto from 'node:crypto'
import http from 'node:http'
import net from 'node:net'
import zlib from 'node:zlib'
import { selectLanAddress } from './lan-ip.js'
import { cookieOf, execCommand as runCommand, htmlEscape, probeHttp, safeEqual, stateDirOf } from './support.js'

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const PUBLIC_PREFIXES = ['/assets/', '/plugins/', '/favicon', '/apple-touch-icon', '/manifest.webmanifest', '/ping', '/go']
// 面板管理面（t18）：这些端点会吐线路地址/部署状态/日志尾巴，公网隧道反代进来时 peer 也是 127.0.0.1，
// 所以必须和 cards/health 一样过 panelDenial。self 不在此列 —— 端口占用判定需要跨实例无头探测。
const PANEL_GUARDED_PATH = /^\/api\/access\/(routes|entries|connect|logs|deploy|bootstrap)(\/|$)/

// 只读 RPC：切会话时客户端会重复打这些接口，几秒复用能省掉大多数往返。
const READ_ONLY_RPC = /^\/api\/(session\/list|session\/modelCatalog|agentPresets\/list|commands\/list|web\/listProviders|messageFeedback\/list|account\/getProfile|account\/getBalance|credentials\/describe|schedule\/catalog|cotTranslation\/limits|dshMnemon\/read)$/
// 后台轮询：实测客户端约 1.1 s 一轮，3 s 窗口能吞掉一半。
const POLL_RPC = /^\/(dsh-purge\/rewind|dsh-market\/update-notifications|plugins\/(dsh-agent-teams\/state|agy-link\/status|agy-link\/orchestration|dsh-connect-workbuddy\/cli-live|dsh-connect-workbuddy\/state))/
const WRITE_INVALIDATES = [
  [/^\/api\/settings\/(?!describe$)/, 'settings'],
  [/^\/plugins\/dsh-agent-teams\/(?!state$)/, 'teams'],
]
const VOLATILE_QUERY = /^(_|_t|t|ts|now|rnd|cb|cache)$/i

function countDown(res) {
  const state = { out: 0 }
  const write = res.write
  const end = res.end
  const add = function (chunk, enc) {
    if (!chunk) return
    if (typeof chunk === 'string') state.out += Buffer.byteLength(chunk, typeof enc === 'string' ? enc : 'utf8')
    else if (typeof chunk.length === 'number') state.out += chunk.length
  }
  res.write = function (chunk, enc, cb) { add(chunk, enc); return write.call(this, chunk, enc, cb) }
  res.end = function (chunk, enc, cb) {
    if (typeof chunk !== 'function') add(chunk, enc)
    return end.call(this, chunk, enc, cb)
  }
  return state
}

function normalizeUrl(raw) {
  try {
    const url = new URL(String(raw), 'http://gw.invalid')
    const kept = []
    for (const pair of url.searchParams) if (!VOLATILE_QUERY.test(pair[0])) kept.push(pair)
    kept.sort(function (a, b) { return a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : (a[0] < b[0] ? -1 : 1) })
    const query = kept.map(function (p) { return encodeURIComponent(p[0]) + '=' + encodeURIComponent(p[1]) }).join('&')
    return url.pathname + (query ? '?' + query : '')
  } catch { return String(raw) }
}

export function createGateway(options) {
  const cfg = options.config
  const log = options.logger
  const registry = options.routes
  const keys = options.keys
  const handoff = options.handoff
  const dshCookie = options.dshCookie
  const selectFastest = options.selectFastest
  // ---- 根路径选路（p29）：定时探测各线路，访问 / 时 302 到最快那条 -----------------
  const rootPick = {
    at: 0, winner: null, entry: '', timings: [], running: null,
    gwPort: cfg.gateway.port,
    funnelPort: Number(cfg.routes && cfg.routes['tailnet-funnel'] && cfg.routes['tailnet-funnel'].funnelPort) || 10000,
    lanPort: Number(cfg.routes && cfg.routes.lan && cfg.routes.lan.port) || 41791,
    // 自动切线路已移除，只有显式 ?pick=1 才出现选路页；这个对象只服务那个页面。
    // （原先这里还有一个从未被读取的 stateDir 字段，顺手删掉。）
  }
  function refreshRootPick() {
    if (rootPick.running) return rootPick.running
    rootPick.running = selectRootRoute(registry.list(), {
      probe: function (route, url, timeoutMs) { return probeHttp(url, timeoutMs) },
      timeoutMs: 1500,
    }).then(function (pick) {
      rootPick.at = Date.now()
      rootPick.winner = pick.winner
      rootPick.entry = pick.entry || ''
      rootPick.timings = pick.timings
      return pick
    }).catch(function () { return null }).then(function (value) { rootPick.running = null; return value })
    return rootPick.running
  }
  // 授权编排在 index.js 里晚于网关创建，用 ref 占位，避免循环依赖。
  const authRef = options.auth && typeof options.auth === 'object' && 'current' in options.auth
    ? options.auth
    : { current: options.auth || null }
  const entriesRef = options.entries && typeof options.entries === 'object' && 'current' in options.entries
    ? options.entries
    : { current: options.entries || null }
  const logsRef = options.logs && typeof options.logs === 'object' && 'current' in options.logs
    ? options.logs
    : { current: options.logs || null }
  // 部署服务同样晚于网关创建（它要拿 routes/auth/entries），继续用 ref 占位。
  const deployRef = options.deploy && typeof options.deploy === 'object' && 'current' in options.deploy
    ? options.deploy
    : { current: options.deploy || null }

  const host = cfg.gateway.host || '127.0.0.1'
  const port = cfg.gateway.port
  // 用户要求：只要有链接就能打开——默认不设钥匙门禁。
  // 想重新加钥匙：配置 access.key 且 access.public=false。
  const publicMode = cfg.access.public !== false
  const gateEnabled = !publicMode && String(cfg.access.key || '') !== ''
  const selfPorts = new Set([port])
  for (const route of registry.list()) {
    const routeCfg = (cfg.routes || {})[route.id]
    if (routeCfg && Number.isFinite(routeCfg.port)) selfPorts.add(routeCfg.port)
  }
  // 排除名单：同机还跑着别的代理（例如旧的 mobile-web-gateway）时，它也会对 / 返回 200，
  // 会被误判成 DSH；用 DSH_ACCESS_CONSOLE_EXCLUDE_PORTS=40790,40791 直接拉黑。
  for (const item of String(process.env.DSH_ACCESS_CONSOLE_EXCLUDE_PORTS || '').split(',')) {
    const value = Number(item.trim())
    if (Number.isFinite(value) && value > 0) selfPorts.add(value)
  }

  const state = {
    targetPort: 0,
    authority: '',
    discovery: null,
    lastDiscoverAt: 0,
    lastDiscoverError: '',
    servers: [],
    timers: [],
    children: new Map(),
    startedAt: Date.now(),
  }
  const stats = {
    http: 0, out: 0, cacheHit: 0, cacheMiss: 0, pollHit: 0, pollTotal: 0,
    wsSessions: 0, wsUp: 0, wsDown: 0, wsRawDown: 0, compressBreaks: 0,
  }
  const cache = new Map()
  const failures = new Map()
  const inflight = new Map()
  const agent = new http.Agent({ keepAlive: true, maxSockets: 64, maxFreeSockets: 24, keepAliveMsecs: 20000 })
  let compressFails = 0
  let compressDisabledUntil = 0

  // ---- M1 健壮性：实例标识 / 端口策略 / 健康自检 / 隧道同步 ---------------------
  // 状态目录全项目只有这一个来源（面板卡片、cf-fixed 卡片动作、隧道同步都走它）；
  // 测试用 DSH_WEB_REMOTE_STATE 指到临时目录，永远不碰真实状态目录。
  function stateDirNow() {
    return stateDirOf(cfg)
  }
  function readQuiet(dir, name) {
    try { return String(fs.readFileSync(path.join(dir, name), 'utf8')).trim() } catch (e) { return '' }
  }
  function readPluginVersion() {
    try { return String(JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version || '') } catch (e) { return '' }
  }

  // 实例 id 落在 stateDir/state.json：重启后仍是同一个值。
  // 判「端口占用者是不是自己的旧实例」只能靠它 —— pid 重启就变，进程映像名又区分不出新旧。
  function loadInstanceId(dir) {
    const file = path.join(dir, 'state.json')
    let data = {}
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (parsed && typeof parsed === 'object') data = parsed
    } catch (e) {}
    if (typeof data.instanceId === 'string' && data.instanceId) return data.instanceId
    data.instanceId = 'i-' + crypto.randomBytes(8).toString('hex')
    data.instanceIdAt = new Date().toISOString()
    try {
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n')
    } catch (e) {}
    return data.instanceId
  }
  const m1StateDir = stateDirNow()
  const instanceId = loadInstanceId(m1StateDir)
  const pluginVersion = readPluginVersion() || '0.0.0'

  // 配置里没写（老配置 / 测试用的裸配置）也要能跑，所以默认值在这里再兜一层；
  // 环境变量覆盖是为了让验收脚本把 15 s / 1.2 s 缩到毫秒级，逻辑本身不分支。
  function envNum(name, fallback) {
    const raw = Number(process.env[name])
    return Number.isFinite(raw) && raw >= 0 ? raw : fallback
  }
  const portPolicyCfg = (cfg.gateway && cfg.gateway.portPolicy) || {}
  const selfProbeTimeoutMs = envNum('DSH_WEB_REMOTE_SELF_PROBE_MS', Number(portPolicyCfg.selfProbeTimeoutMs) || 600)
  const portRetryBaseMs = envNum('DSH_WEB_REMOTE_PORT_RETRY_BASE_MS', Number(portPolicyCfg.retryBaseMs) || 1200)
  const portRetryWindowMs = envNum('DSH_WEB_REMOTE_PORT_RETRY_WINDOW_MS', Number(portPolicyCfg.retryWindowMs) || 120000)
  const healthMs = Math.max(50, envNum('DSH_WEB_REMOTE_HEALTH_MS', Number(cfg.gateway && cfg.gateway.healthMs) || 15000))
  const syncMs = Math.max(200, envNum('DSH_WEB_REMOTE_SYNC_MS', Number(cfg.routes && cfg.routes.worker && cfg.routes.worker.syncMs) || 5000))

  // state: ok | occupied-by-self | occupied-foreign；occupant: self | foreign | null
  const portPolicy = { state: 'ok', attempts: 0, firstAt: 0, nextRetryAt: 0, lastError: '', occupant: null }
  // state: ok | rebinding | blocked
  const health = { state: 'ok', lastCheckAt: 0, lastRebindAt: 0, rebinds: 0, listening: false, relayListening: false, failStreak: 0 }
  let gatewayServer = null
  let relayServer = null
  let relayListening = false
  // t27/F3：relay 只有「配置里启用 + 曾经成功监听」才算必选项。
  // 未启用（enabled:false）时它根本不该参与健康判定，否则 health.state 会在 rebinding/ok 之间来回、
  // failStreak 一路涨（实测 healthMs=100 时 700ms 后 =9），排障文档「看 health.state」就失效了。
  let relayEverListening = false
  const relayConfigured = !(cfg.routes && cfg.routes.relay && cfg.routes.relay.enabled === false)
  // t41：中转端口探测 + 缓存。卡片上的「可用/启用端口」必须来自真实探测
  // （能连上且应答是本插件 relay），不能只看 startRelay 有没有被调用过。
  const relayProbeCache = { at: 0, state: 'unknown', pid: 0, port: 0 }

  function probeRelayPort(port, host, timeoutMs) {
    return new Promise(function (resolve) {
      const targetHost = (!host || host === '0.0.0.0' || host === '::') ? '127.0.0.1' : String(host)
      const budget = Math.max(80, Number(timeoutMs) || 600)
      let settled = false
      let timer = null
      const finish = function (value) {
        if (settled) return
        settled = true
        if (timer) { try { clearTimeout(timer) } catch (e) {} }
        resolve(value)
      }
      let req = null
      try {
        req = http.request({ host: targetHost, port: Number(port), path: '/__relay_probe', method: 'GET', timeout: budget }, function (res) {
          let body = ''
          res.setEncoding('utf8')
          res.on('data', function (c) { if (body.length < 4096) body += c })
          res.on('end', function () {
            let data = null
            try { data = JSON.parse(body) } catch (e) {}
            if (data && data.plugin === 'dsh-web-remote' && data.role === 'relay') finish({ state: 'self', pid: Number(data.pid) || 0 })
            else finish({ state: 'foreign', pid: 0 })
          })
        })
      } catch (e) { return finish({ state: 'unknown', error: (e && e.code) || 'EPROBE' }) }
      timer = setTimeout(function () { try { req.destroy() } catch (e) {} ; finish({ state: 'unknown', error: 'ETIMEDOUT' }) }, budget)
      if (timer.unref) timer.unref()
      req.on('error', function (error) {
        const code = (error && error.code) || ''
        if (code === 'ECONNREFUSED') finish({ state: 'free' })
        else finish({ state: 'unknown', error: code || 'EPROBE' })
      })
      req.end()
    })
  }

  // listen 是异步的：绑完要等它真的开始应答，不能「调了就算成功」
  async function waitRelaySelf(port, host, timeoutMs) {
    const deadline = Date.now() + (Number(timeoutMs) || 1500)
    let last = { state: 'free' }
    while (Date.now() < deadline) {
      last = await probeRelayPort(port, host, 300)
      if (last.state === 'self' || last.state === 'foreign') return last
      await new Promise(function (r) { const t = setTimeout(r, 60); if (t.unref) t.unref() })
    }
    return last
  }

  // 占用者 PID：只在「点了按钮」这条路径上查（netstat 约 50-100ms），不进首屏
  async function findListeningPid(port) {
    try {
      const args = process.platform === 'win32' ? ['-ano'] : ['-nP', '-iTCP:' + port, '-sTCP:LISTEN', '-t']
      const bin = process.platform === 'win32' ? 'netstat' : 'lsof'
      const out = await runCommand(bin, args, { timeoutMs: 2000 })
      const text = String((out && out.stdout) || '')
      for (const line of text.split(/\r?\n/)) {
        if (!line || line.indexOf(':' + port) < 0) continue
        if (process.platform === 'win32' && !/LISTENING/i.test(line)) continue
        const cols = line.trim().split(/\s+/)
        const pid = Number(cols[cols.length - 1])
        if (Number.isFinite(pid) && pid > 0) return pid
      }
    } catch (e) {}
    return 0
  }

  async function refreshRelayProbe(force) {
    const rc = (cfg.routes && cfg.routes.relay) || {}
    const port = Number(rc.port) || 41901
    if (rc.enabled === false) {
      relayProbeCache.at = Date.now(); relayProbeCache.port = port; relayProbeCache.state = 'disabled'; relayProbeCache.pid = 0
      return relayProbeCache
    }
    if (!force && relayProbeCache.port === port && Date.now() - relayProbeCache.at < 1500) return relayProbeCache
    const result = await probeRelayPort(port, String(rc.host || '127.0.0.1'), 600)
    relayProbeCache.at = Date.now()
    relayProbeCache.port = port
    relayProbeCache.state = result.state
    relayProbeCache.pid = result.pid || 0
    if (result.state === 'self') { relayListening = true; relayEverListening = true; health.relayListening = true }
    return relayProbeCache
  }

  // 卡片/健康读的「中转端口现在到底通不通」：探测说 self 就算可用（可能是本插件另一个实例）
  function relayIsUp() {
    const rc = (cfg.routes && cfg.routes.relay) || {}
    const port = Number(rc.port) || 41901
    if (relayProbeCache.port === port && relayProbeCache.state === 'self') return true
    return Boolean(relayServer && relayServer.listening)
  }
  let portRetryTimer = null
  let healthTimer = null
  let bindInFlight = null
  let rebindInFlight = null
  let tunnelSync = null

  // 退避序列：1.2s → 2s → 3s → 5s → 8s → 13s → 20s（**第 5 次之后封顶 20s**，不再出现 30/45/60s）。
  // 为什么封顶：文档承诺「占用者释放后 ≤30s 自动接管」。旧序列（…20→30→45→60）一旦走到后段，
  // 释放后最坏要等 60s 才重试，承诺就不成立（e2e 实测「+1s 接管」只是恰好临近下一档）。
  // 封顶 20s 后：释放后最坏 20s + 一次重试开销 ≤ ~21s，稳稳落在 30s 内。
  // 累计窗口：前 6 次 32.2s，之后每 20s 一次 → 第 11 次累计 132.2s ≥ 120s（满足 NFR-1），且永不放弃。
  const PORT_RETRY_SEQ_MS = [1200, 2000, 3000, 5000, 8000, 13000, 20000]

  function policySnapshot() {
    return {
      state: portPolicy.state,
      attempts: portPolicy.attempts,
      firstAt: portPolicy.firstAt,
      nextRetryAt: portPolicy.nextRetryAt,
      lastError: portPolicy.lastError,
      occupant: portPolicy.occupant,
      // 累计重试窗口（默认 120s）+ 已经重试了多久：面板与验收脚本据此判断 NFR-1 的"≥120s"
      windowMs: portRetryWindowMs,
      elapsedMs: portPolicy.firstAt ? Date.now() - portPolicy.firstAt : 0,
    }
  }

  function healthSnapshot() {
    return {
      state: health.state,
      lastCheckAt: health.lastCheckAt,
      lastRebindAt: health.lastRebindAt,
      rebinds: health.rebinds,
      listening: Boolean(gatewayServer && gatewayServer.listening),
      // 未启用 → null（"不适用"），而不是 false（"坏了"）
      relayListening: relayConfigured ? Boolean(relayServer && relayServer.listening) : null,
      failStreak: health.failStreak,
    }
  }

  // 状态目录可写探针：真写一个临时文件再删（Windows 的 access(W_OK) 不看 ACL，靠不住）。
  // 结果缓存 5s，避免健康端点被轮询时每次都落盘。
  const writableCache = { at: 0, path: '', value: true }
  function stateDirWritable(dir) {
    const now = Date.now()
    if (writableCache.path === dir && now - writableCache.at < 5000) return writableCache.value
    let value = false
    const probe = path.join(dir, '.writable-probe')
    try {
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(probe, String(now))
      fs.rmSync(probe, { force: true })
      value = true
    } catch (e) {
      value = false
    }
    writableCache.at = now
    writableCache.path = dir
    writableCache.value = value
    return value
  }

  // 探「谁在占端口」：只打自己的 /api/access/self（无需 x-dsh-panel），600ms 上限。
  // 端口空着时是 ECONNREFUSED，几乎立刻返回，所以"先探再绑"不会拖慢冷启动。
  function probeSelfEndpoint(timeoutMs) {
    return new Promise(function (resolve) {
      let settled = false
      const finish = function (value) { if (settled) return; settled = true; resolve(value) }
      const targetHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host
      let request
      try {
        request = http.request({ host: targetHost, port: port, path: '/api/access/self', method: 'GET', headers: { 'x-dsh-panel': '1' } }, function (res) {
          let body = ''
          res.setEncoding('utf8')
          res.on('data', function (chunk) { body += chunk })
          res.on('end', function () {
            let data = null
            try { data = JSON.parse(body) } catch (e) {}
            finish({ reached: true, data: data })
          })
        })
      } catch (error) {
        return finish({ reached: false, code: (error && error.code) || 'EPROBE' })
      }
      const timer = setTimeout(function () {
        try { request.destroy() } catch (e) {}
        finish({ reached: false, code: 'ETIMEDOUT' })
      }, Math.max(50, timeoutMs))
      if (timer.unref) timer.unref()
      request.on('error', function (error) {
        clearTimeout(timer)
        finish({ reached: false, code: (error && error.code) || 'ECONNREFUSED' })
      })
      request.on('close', function () { clearTimeout(timer) })
      request.end()
    })
  }

  function listenOnce() {
    return new Promise(function (resolve) {
      const cleanup = function () {
        gatewayServer.removeListener('error', onError)
        gatewayServer.removeListener('listening', onListening)
      }
      const onError = function (error) { cleanup(); resolve({ ok: false, error: error }) }
      const onListening = function () { cleanup(); resolve({ ok: true }) }
      gatewayServer.once('error', onError)
      gatewayServer.once('listening', onListening)
      try { gatewayServer.listen(port, host) } catch (error) { cleanup(); resolve({ ok: false, error: error }) }
    })
  }

  function clearPortRetry() {
    if (portRetryTimer) { clearTimeout(portRetryTimer); portRetryTimer = null }
  }

  // 排下一次重试：维护 attempts / firstAt / nextRetryAt，供面板与健康端点如实展示。
  function planPortRetry() {
    if (portRetryTimer) return
    const now = Date.now()
    if (!portPolicy.firstAt) portPolicy.firstAt = now
    portPolicy.attempts += 1
    const index = Math.min(portPolicy.attempts - 1, PORT_RETRY_SEQ_MS.length - 1)
    // 基数缩放：默认基数是 1.2s，测试把它缩到 10ms 时整条序列等比缩小，≥8 次尝试一秒内就能观察完。
    const scale = portRetryBaseMs > 0 ? portRetryBaseMs / PORT_RETRY_SEQ_MS[0] : 1
    const delay = Math.max(20, Math.round(PORT_RETRY_SEQ_MS[index] * scale))
    portPolicy.nextRetryAt = now + delay
    portRetryTimer = setTimeout(function () {
      portRetryTimer = null
      attemptBind().then(function (ok) {
        // 重试不设上限（maxAttempts=0 语义：永远不放弃），只有成功才收摊。
        if (ok) note('GW port ' + port + ' 已接管，退避重试结束（累计 ' + portPolicy.attempts + ' 次，窗口 ' + portRetryWindowMs + 'ms）')
      }).catch(function () {})
    }, delay)
    if (portRetryTimer.unref) portRetryTimer.unref()
  }

  // 绑端口：先判占用者是谁，再决定「让位 + 退避」还是「正常绑定」。
  // 两种占用都不抛异常、不让插件退出 —— 插件死了面板就只能显示 Failed to fetch（真实事故 R2）。
  async function attemptBind() {
    if (!gatewayServer) return false
    if (gatewayServer.listening) return true
    if (bindInFlight) return bindInFlight
    bindInFlight = (async function () {
      const probe = await probeSelfEndpoint(selfProbeTimeoutMs)
      const claimed = probe.reached && probe.data && probe.data.plugin === 'dsh-web-remote' ? probe.data : null
      if (claimed && String(claimed.instanceId || '') !== instanceId) {
        // 自己的旧实例还在：不强杀、不强占，等它自己退出（面板提示重试中）
        portPolicy.state = 'occupied-by-self'
        portPolicy.occupant = 'self'
        portPolicy.lastError = '端口 ' + port + ' 被自身旧实例占用（instanceId=' + String(claimed.instanceId || '?') + '，pid=' + String(claimed.pid || '?') + '）'
        planPortRetry()
        return false
      }
      const result = await listenOnce()
      if (result.ok) {
        portPolicy.state = 'ok'
        portPolicy.attempts = 0
        portPolicy.firstAt = 0
        portPolicy.nextRetryAt = 0
        portPolicy.lastError = ''
        portPolicy.occupant = null
        health.listening = true
        health.relayListening = Boolean(relayServer && relayServer.listening)
        health.state = 'ok'
        health.failStreak = 0
        clearPortRetry()
        note('GW listening ' + host + ':' + port + '（instanceId=' + instanceId + '）')
        return true
      }
      const code = (result.error && result.error.code) || 'ELISTEN'
      portPolicy.state = 'occupied-foreign'
      portPolicy.occupant = 'foreign'
      portPolicy.lastError = code + (result.error && result.error.message ? ' ' + result.error.message : '')
      note('GW port ' + port + ' 不可用（' + code + '），退避重试第 ' + (portPolicy.attempts + 1) + ' 次')
      planPortRetry()
      return false
    })().then(function (value) { bindInFlight = null; return value }, function (error) {
      bindInFlight = null
      portPolicy.state = 'occupied-foreign'
      portPolicy.occupant = 'foreign'
      portPolicy.lastError = String((error && error.message) || error)
      planPortRetry()
      return false
    })
    return bindInFlight
  }

  // 面板「启动 Cloudflare 隧道」：手动启动 quick tunnel，成功后把裸地址写进 primary.txt。
  // quick tunnel 要 5–30s，所以卡片动作只负责 kick，不等待；失败落 cf-tunnel-error.json 供卡片提示。
  function startCloudflareTunnel() {
    const route = registry.list().filter(function (r) { return r && r.id === 'cloudflare' })[0]
      || (registry.get && registry.get('cloudflare'))
    if (!route || typeof route.start !== 'function') return Promise.reject(new Error('cloudflare route missing'))
    return Promise.resolve()
      .then(function () { return route.start() })
      .then(function () {
        const url = typeof route.url === 'function' ? String(route.url() || '') : ''
        if (!url) throw new Error('cloudflared 没有给出隧道地址')
        const dir = stateDirNow()
        try { fs.mkdirSync(dir, { recursive: true }) } catch (e) {}
        fs.writeFileSync(path.join(dir, 'primary.txt'), url + '\n')
        writeQuickMarker(dir, url)
        try { fs.rmSync(path.join(dir, 'cf-tunnel-error.json'), { force: true }) } catch (e) {}
        note('CF tunnel started ' + url)
        return url
      })
      .catch(function (error) {
        try {
          const dir = stateDirNow()
          fs.mkdirSync(dir, { recursive: true })
          fs.writeFileSync(path.join(dir, 'cf-tunnel-error.json'), JSON.stringify({ at: Date.now(), code: (error && error.code) || '', message: String((error && error.message) || error).slice(0, 300) }) + '\n')
        } catch (e) {}
        throw error
      })
  }

  // 面板/卡片读的「隧道是否真的在跑」：route.status().up 同时校验子进程与地址。
  function cloudflareRouteRunning() {
    const route = registry.list().filter(function (r) { return r && r.id === 'cloudflare' })[0]
      || (registry.get && registry.get('cloudflare'))
    try { return Boolean(route && typeof route.status === 'function' && route.status().up) } catch (e) { return false }
  }

  // 「本插件托管过这条 quick tunnel」：决定掉线时是否自动/手动重启。
  function cloudflareRouteWanted() {
    const route = registry.list().filter(function (r) { return r && r.id === 'cloudflare' })[0]
      || (registry.get && registry.get('cloudflare'))
    try { return Boolean(route && typeof route.wanted === 'function' && route.wanted()) } catch (e) { return false }
  }

  // 健康自检：每 healthMs 看一眼主网关与中转端口的真实 listening 状态。
  // 判据一律用 server.listening，不看缓存变量 —— 优雅 close() 不会触发 error 事件，只看标志位会漏。
  async function healthCheck() {
    health.lastCheckAt = Date.now()
    const gatewayUp = Boolean(gatewayServer && gatewayServer.listening)
    const relayUp = Boolean(relayServer && relayServer.listening)
    relayListening = relayUp
    // relay 只在「启用 + 曾经起来过」时才算必选：未启用/从未起来不该把 health 判成 rebinding
    const relayRequired = relayConfigured && relayEverListening
    health.listening = gatewayUp
    // 顺带刷新一次中转端口探测：端口被外部进程占走/被自己救回来时，卡片下一次读就是新结论
    try { refreshRelayProbe().catch(function () {}) } catch (e) {}
    health.relayListening = relayConfigured ? relayUp : null
    if (gatewayUp && (!relayRequired || relayUp)) {
      health.state = 'ok'
      health.failStreak = 0
      return { ok: true }
    }
    health.failStreak += 1
    health.state = 'rebinding'
    return rebind(gatewayUp ? 'relay' : 'gateway')
  }

  // 单飞重绑：15 s 一次的自检可能和退避重试撞上，用 in-flight 守住，避免重复 listen 打结。
  function rebind(reason) {
    if (rebindInFlight) return rebindInFlight
    rebindInFlight = (async function () {
      let changed = false
      try {
        if (!gatewayServer || !gatewayServer.listening) {
          const ok = await attemptBind()
          if (ok) { changed = true; health.listening = true }
        }
        if (!relayServer || !relayServer.listening) {
          const started = startRelayOnce ? startRelayOnce() : null
          if (started) changed = true
          health.relayListening = Boolean(relayServer && relayServer.listening)
        }
      } finally {
        rebindInFlight = null
      }
      if (changed) {
        health.rebinds += 1
        health.lastRebindAt = Date.now()
        note('HEALTH 重绑完成（' + reason + '，累计 ' + health.rebinds + ' 次）')
      }
      health.state = (gatewayServer && gatewayServer.listening) ? 'ok' : (portPolicy.state === 'ok' ? 'rebinding' : 'blocked')
      return { ok: changed, reason: reason }
    })()
    return rebindInFlight
  }

  function startHealthLoop() {
    if (healthTimer) return
    healthTimer = setInterval(function () { healthCheck().catch(function () {}) }, healthMs)
    if (healthTimer.unref) healthTimer.unref()
  }

  // 隧道漂移同步：与网关同生共死，stop() 里一起清掉（否则进程退出前还会多打一次 KV）。
  function startTunnelSyncIfNeeded() {
    if (tunnelSync) return tunnelSync
    tunnelSync = createTunnelSync({ stateDir: m1StateDir, logger: log, intervalMs: syncMs })
    tunnelSync.start()
    return tunnelSync
  }

  // ---- 访问日志 ---------------------------------------------------------------
  function note(message) { log.info('gw', message) }
  function access(req, res, started, outBytes, mark) {
    stats.http += 1
    stats.out += outBytes || 0
    log.info('access', (req.socket && req.socket.remoteAddress || '?') + ' ' + req.method + ' ' +
      String(req.url).slice(0, 160) + ' ' + res.statusCode + ' ' + (Date.now() - started) + 'ms out=' + (outBytes || 0) +
      ' cache=' + (mark || '-'))
  }

  // ---- 端口发现 ---------------------------------------------------------------
  async function candidatePorts() {
    const found = new Set()
    if (process.platform === 'win32') {
      const { runCommand } = await import('./support.js')
      const results = await Promise.all([
        runCommand('tasklist', ['/FO', 'CSV', '/NH']),
        runCommand('netstat', ['-ano']),
      ])
      // 进程镜像名分组：Electron 宿主（DeepSeek Harness.exe）优先，node.exe 兜底。
      // 只看 node.exe 会把同机的其他 node 代理一起算进来，所以按 rank 排序后逐个探活。
      const pids = new Map()
      for (const line of results[0].stdout.split(/\r?\n/)) {
        const match = /^"([^"]+)","(\d+)"/.exec(line)
        if (!match) continue
        const image = match[1]
        let rank = null
        if (/deepseek harness|dsh-desktop|dsh\.exe/i.test(image)) rank = 0
        else if (/^node(\.exe)?$/i.test(image)) rank = 2
        if (rank !== null) pids.set(Number(match[2]), rank)
      }
      const scored = new Map()
      for (const line of results[1].stdout.split(/\r?\n/)) {
        const match = /^\s*TCP\s+(?:127\.0\.0\.1|0\.0\.0\.0|\[::1\]|\[::\]):(\d+)\s+\S+\s+LISTENING\s+(\d+)/.exec(line)
        if (!match) continue
        const p = Number(match[1])
        if (p < 1024 || selfPorts.has(p)) continue
        const rank = pids.get(Number(match[2]))
        if (rank === undefined) continue
        const previous = scored.get(p)
        if (previous === undefined || rank < previous) scored.set(p, rank)
      }
      for (const port of Array.from(scored.entries()).sort(function (a, b) { return a[1] - b[1] }).map(function (entry) { return entry[0] })) found.add(port)
    } else {
      const { runCommand } = await import('./support.js')
      const lsof = await runCommand('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpn'], { timeoutMs: 6000 })
      let pid = 0
      for (const line of lsof.stdout.split(/\r?\n/)) {
        if (line[0] === 'p') pid = Number(line.slice(1))
        else if (line[0] === 'n' && pid) {
          const p = Number(line.slice(line.lastIndexOf(':') + 1))
          if (Number.isFinite(p) && p > 1024 && !selfPorts.has(p)) found.add(p)
        }
      }
      if (!found.size) {
        const ss = await runCommand('ss', ['-ltn'], { timeoutMs: 6000 })
        for (const line of ss.stdout.split(/\r?\n/)) {
          const match = /\s(\S+):(\d+)\s/.exec(line)
          if (!match) continue
          const p = Number(match[2])
          if (Number.isFinite(p) && p > 1024 && !selfPorts.has(p)) found.add(p)
        }
      }
    }
    return Array.from(found)
  }

  function probeTarget(p) {
    return new Promise(function (resolve) {
      const authority = cfg.dsh.host + ':' + p
      let settled = false
      const done = function (value) {
        if (settled) return
        settled = true
        resolve(value)
      }
      let request
      try {
        request = http.request({
          host: cfg.dsh.host,
          port: p,
          path: cfg.dsh.probePath || '/',
          method: 'GET',
          timeout: cfg.dsh.probeTimeoutMs || 800,
          headers: { cookie: dshCookie(authority), 'user-agent': 'dsh-web-remote-probe' },
        }, function (res) {
          res.resume()
          // DSH 开了鉴权时根路径会回 401/403；那也说明端口上确实是 DSH
          done(res.statusCode && res.statusCode < 500 ? p : null)
        })
      } catch { return done(null) }
      request.on('timeout', function () { request.destroy(); done(null) })
      request.on('error', function () { done(null) })
      request.end()
    })
  }

  async function refreshTarget() {
    if (state.discovery) return state.discovery
    state.discovery = (async function () {
      const fixed = Number(cfg.dsh.port)
      if (Number.isFinite(fixed) && fixed > 0) {
        if (await probeTarget(fixed)) {
          if (state.targetPort !== fixed) note('TARGET fixed ' + fixed)
          state.targetPort = fixed
          state.authority = cfg.dsh.host + ':' + fixed
          return fixed
        }
        state.lastDiscoverError = 'configured dsh.port ' + fixed + ' 未通过探测'
      }
      if (state.targetPort && await probeTarget(state.targetPort)) return state.targetPort
      let candidates = []
      try { candidates = await candidatePorts() } catch (error) {
        state.lastDiscoverError = error.message
        note('DISCOVER_ERROR ' + error.message)
      }
      state.lastDiscoverAt = Date.now()
      for (const candidate of candidates) {
        if (await probeTarget(candidate)) {
          if (state.targetPort !== candidate) note('TARGET discovered ' + candidate)
          state.targetPort = candidate
          state.authority = cfg.dsh.host + ':' + candidate
          state.lastDiscoverError = ''
          return candidate
        }
      }
      return state.targetPort
    })()
    try { return await state.discovery } finally { state.discovery = null }
  }

  // ---- 凭证注入 ---------------------------------------------------------------
  const STRIP = ['host', 'cookie', 'origin', 'referer', 'forwarded', 'sec-fetch-site', 'sec-fetch-mode',
    'sec-fetch-dest', 'sec-fetch-user', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip',
    'tailscale-user-login', 'tailscale-user-name', 'tailscale-user-profile-pic']

  function forwardHeaders(req) {
    const headers = Object.assign({}, req.headers)
    for (const key of STRIP) delete headers[key]
    headers.host = state.authority || cfg.dsh.host + ':0'
    const kept = String(req.headers.cookie || '').split(';').map(function (s) { return s.trim() })
      .filter(function (s) { return s && !s.startsWith('dsh-auth-') && !s.startsWith(cfg.access.cookieName + '=') })
    headers.cookie = [dshCookie(state.authority || headers.host)].concat(kept).join('; ')
    return headers
  }

  // ---- 门禁 -------------------------------------------------------------------
  function cookieFlags(req) {
    const proto = String(req.headers['x-forwarded-proto'] || '').toLowerCase()
    const secure = cfg.access.secureCookie === 'auto'
      ? (req.socket && req.socket.encrypted) || proto === 'https'
      : cfg.access.secureCookie === true
    return '; Path=/; HttpOnly; SameSite=Lax' + (secure ? '; Secure' : '')
  }

  function throttled(ip) {
    const rec = failures.get(ip)
    if (!rec) return false
    if (Date.now() - rec.at > cfg.access.failWindowMs) { failures.delete(ip); return false }
    return rec.count >= cfg.access.failLimit
  }

  function recordFailure(ip) {
    const rec = failures.get(ip)
    if (!rec || Date.now() - rec.at > cfg.access.failWindowMs) failures.set(ip, { at: Date.now(), count: 1 })
    else rec.count += 1
  }

  function authorized(req) {
    const value = cookieOf(req.headers.cookie, cfg.access.cookieName)
    return value !== undefined && safeEqual(value, keys.value)
  }

  // 本机面板（设置页）直连网关时免钥匙：同机回环 + 回环 Origin + 面板自定义头。
  // 公网入口（cloudflared/funnel 反代）的请求 Origin 是外部域名，不满足条件，仍要钥匙。
  function panelTrusted(req) {
    const peer = String((req.socket && req.socket.remoteAddress) || '')
    const isLoop = peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1'
    if (!isLoop) return false
    if (String(req.headers['x-dsh-panel'] || '') !== '1') return false
    const origin = String(req.headers.origin || '')
    if (!origin) return true
    try {
      const u = new URL(origin)
      return u.hostname === '127.0.0.1' || u.hostname === 'localhost'
    } catch { return false }
  }
  // D1：面板 API 的准入闸。以前 cards / 卡片动作根本没校验 x-dsh-panel，
  // 而公网隧道反代进来时 peer 恒为 127.0.0.1 —— 等于任何人拿到隧道地址就能读卡片（含钥匙）并重部署 Worker。
  // 规则与 panelTrusted 完全一致：本机回环 + x-dsh-panel: 1 + Origin 必须是回环；
  // 不通过时一律 401 结构化体（{error,reason}），把「为什么」写清楚便于排障。
  // DSH 桌面应用的自定义 scheme（Electron: dsh-app:// / 旧版 dsh-web:// / file://）。
  // 这些源只可能来自本机 Electron 窗口，不是公网页面；面板 API 需要把它们当「本地面板源」。
  function isLocalAppOrigin(origin) {
    return /^(dsh-app|dsh-web|file):/i.test(String(origin || ''))
  }

  function panelDenial(req) {
    const peer = String((req.socket && req.socket.remoteAddress) || '')
    const isLoop = peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1'
    if (!isLoop) return { error: 'PANEL_FORBIDDEN', reason: '面板接口只接受本机回环请求（peer=' + (peer || '?') + '）' }
    if (String(req.headers['x-dsh-panel'] || '') !== '1') {
      return { error: 'PANEL_HEADER_REQUIRED', reason: '缺少 x-dsh-panel: 1 —— 面板接口只给设置页用，公开链接不能读' }
    }
    // 关键边界：隧道/反代进来时 peer 恒为 127.0.0.1，只靠 peer 判断不了「是不是本机面板」。
    // Cloudflare（Worker / cloudflared quick tunnel / named tunnel）一定会在请求上带 cf-connecting-ip / cf-ray；
    // Tailscale funnel、frp、ngrok 等通常会带 x-forwarded-for / x-real-ip / forwarded。
    // 只要出现这些「代理头」，就说明请求不是从本机浏览器直连 41790 来的，面板接口一律拒绝。
    // 这挡住的是：拿到公网链接的人用 curl 带 x-dsh-panel: 1 直接读 cards（含完整钥匙）/ 重部署 Worker。
    const proxyHeaders = ['cf-connecting-ip', 'cf-ray', 'x-forwarded-for', 'x-forwarded-host', 'x-real-ip', 'forwarded', 'tailscale-user-login', 'tailscale-user-name']
    for (const name of proxyHeaders) {
      if (req.headers[name]) {
        return { error: 'PANEL_PROXIED', reason: '面板接口只接受本机直连（检测到代理头 ' + name + '）' }
      }
    }
    // 第二道：Host 必须是回环名。Tailscale / frp / 自建反代即使不带 x-forwarded-for，
    // Host 也会是 ts.net 或自定义域名；这一条把它们挡在面板 API 外面。
    // 本机三种正常形态都通过：127.0.0.1:41790、localhost:41790、[::1]（Electron 里 dsh-web://
    // 页面 fetch 回环时 Host 仍是 127.0.0.1）。
    const hostHeader = String(req.headers.host || '').toLowerCase()
    const hostName = hostHeader.replace(/:\d+$/, '')
    const hostLoop = hostName === '127.0.0.1' || hostName === 'localhost' || hostName === '[::1]' || hostName === '::1'
    if (!hostLoop) {
      return { error: 'PANEL_HOST_FORBIDDEN', reason: '面板接口只接受本机回环 Host（Host=' + (hostHeader || '?') + '）' }
    }
    const origin = String(req.headers.origin || '')
    // t48：DSH 新版 Electron 窗口的页面源是 `dsh-app://…`（旧版是 `dsh-web://…`），
    // 不是 `null`；它跨源 fetch 到 127.0.0.1 时，Origin 是新 scheme、Sec-Fetch-Site 是 cross-site。
    // 如果按「真跨站」拒绝，自家面板会被自己挡在门外 → 一直「网关未就绪」。
    // 这里把 dsh-app/dsh-web/file 视为本地面板源；真正的公网边界仍由上面的代理头 + 回环 Host 守住。
    if (isLocalAppOrigin(origin)) return null
    // t44 回归修复：DSH 应用窗口里的面板以非 http 源（dsh-web://… / file://…）加载，
    // 跨源 fetch 时浏览器一律发 `Origin: null`。t12 的 D1 鉴权要求 Origin 必须是回环 http 源，
    // 于是自家 Electron 面板被挡在门外 → 401 且不带 CORS 头 → 客户端判该基址失败 → 显示「网关未就绪」。
    // 现在：peer 回环 + 面板头之后，Origin 缺失或为 null 都放行，但用 Sec-Fetch-Site 兜住真跨站。
    const site = String(req.headers['sec-fetch-site'] || '').toLowerCase()
    if (site === 'cross-site') {
      return { error: 'PANEL_ORIGIN_FORBIDDEN', reason: '面板接口不接受跨站请求（Sec-Fetch-Site: cross-site）' }
    }
    if (!origin || origin === 'null') return null
    try {
      const u = new URL(origin)
      if (u.hostname === '127.0.0.1' || u.hostname === 'localhost') return null
      return { error: 'PANEL_ORIGIN_FORBIDDEN', reason: '面板接口不接受跨站 Origin（' + u.hostname + '）' }
    } catch (e) {
      return { error: 'PANEL_ORIGIN_FORBIDDEN', reason: 'Origin 不合法' }
    }
  }
  // 返回 true 表示已经回了 401，调用方直接 return。
  function rejectPanel(req, res) {
    const denial = panelDenial(req)
    if (!denial) return false
    denyJson(res, 401, { ok: false, code: 'PANEL_UNAUTHORIZED', error: denial.error, reason: denial.reason })
    return true
  }
  // 钥匙打码：私密模式下响应体里只出现「前 4 + … + 后 2（长度 N）」。
  function maskKey(value) {
    const text = String(value || '')
    if (!text) return ''
    if (text.length <= 8) return '…（长度 ' + text.length + '）'
    return text.slice(0, 4) + '…' + text.slice(-2) + '（长度 ' + text.length + '）'
  }

  function applyCors(req, res) {
    const origin = String(req.headers.origin || '')
    if (!origin) return
    // t44：非 http 源（Electron 应用窗口 / file 页面）发的是 `Origin: null`。
    // 不回 `access-control-allow-origin: null` 的话，浏览器连 200 的响应体都读不到 ——
    // 表现就是面板「网关未就绪」。只对 null 与回环源回显，外部源一律不给 CORS 头。
    if (origin === 'null') {
      res.setHeader('access-control-allow-origin', 'null')
      res.setHeader('access-control-allow-credentials', 'true')
      res.setHeader('access-control-allow-headers', 'content-type, x-dsh-panel')
      res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS')
      res.setHeader('access-control-allow-private-network', 'true')
      res.setHeader('vary', 'Origin')
      return
    }
    // t48：Electron 新 scheme（dsh-app:// / dsh-web:// / file://）也是本地面板源。
    // 不回显 CORS 的话，预检 OPTIONS 204 但没有 allow-origin，浏览器直接拦掉 GET，
    // 面板就永远显示「网关未就绪」。回显原 origin（不是 *），并允许面板头。
    if (isLocalAppOrigin(origin)) {
      res.setHeader('access-control-allow-origin', origin)
      res.setHeader('access-control-allow-credentials', 'true')
      res.setHeader('access-control-allow-headers', 'content-type, x-dsh-panel')
      res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS')
      res.setHeader('access-control-allow-private-network', 'true')
      res.setHeader('vary', 'Origin')
      return
    }
    // 只对本机回环 Origin 回显 CORS（面板 = DSH 页面 5188 → 网关 41790，属于跨源但同机）。
    // 外部 Origin 一律不回 CORS 头：即使它侥幸带上了 x-dsh-panel，浏览器也读不到响应（配合 panelDenial 的 401 双保险）。
    let loopback = false
    try {
      const parsed = new URL(origin)
      loopback = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]'
    } catch (e) { loopback = false }
    if (!loopback) return
    res.setHeader('access-control-allow-origin', origin)
    res.setHeader('access-control-allow-credentials', 'true')
    res.setHeader('access-control-allow-headers', 'content-type, x-dsh-panel')
    res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS')
    res.setHeader('access-control-allow-private-network', 'true')
    res.setHeader('vary', 'Origin')
  }
  function deny(res, status, body) {
    res.writeHead(status, { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8', 'x-robots-tag': 'noindex' })
    res.end(body + '\n')
  }

  function denyJson(res, status, body) {
    if (res.headersSent) return
    res.writeHead(status, { 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8', 'x-robots-tag': 'noindex' })
    res.end(JSON.stringify(body) + '\n')
  }

  function keyPage(res) {
    res.writeHead(401, { 'cache-control': 'no-store', 'content-type': 'text/html; charset=utf-8', 'x-robots-tag': 'noindex' })
    res.end('<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">' +
      '<title>DSH</title><body style="font:16px/1.6 system-ui,-apple-system;margin:0;padding:2rem;background:#151517;color:#e6e6e6">' +
      '<h3 style="margin:0 0 .6rem">输入访问钥匙</h3>' +
      '<p style="opacity:.75;margin:0 0 1.2rem">粘贴一次，之后长期免密。</p>' +
      '<form method=get action="/" style="display:flex;gap:.6rem;flex-wrap:wrap">' +
      '<input name=k autofocus autocomplete=off spellcheck=false placeholder="access key" ' +
      'style="flex:1 1 16rem;min-height:44px;padding:0 .8rem;border-radius:10px;border:1px solid #3a3a3f;background:#1e1e21;color:inherit;font:inherit">' +
      '<button style="min-height:44px;padding:0 1.2rem;border-radius:10px;border:0;background:#3b82f6;color:#fff;font:inherit">进入</button></form></body>')
  }

  function grantCookie(req, res, extraQuery) {
    const url = new URL(req.url || '/', 'http://gw.invalid')
    if (extraQuery) url.searchParams.delete(extraQuery)
    const location = (url.pathname + (url.search || '')) || '/'
    res.writeHead(302, {
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      location: location,
      'set-cookie': cfg.access.cookieName + '=' + keys.value + '; Max-Age=' + Math.floor(cfg.access.cookieMaxAgeMs / 1000) + cookieFlags(req),
    })
    res.end()
  }

  function gate(req, res) {
    const url = new URL(req.url || '/', 'http://gw.invalid')
    if (PUBLIC_PREFIXES.some(function (p) { return url.pathname.startsWith(p) })) return false
    const ip = (req.socket && req.socket.remoteAddress) || '?'

    if (cfg.access.handoff.enabled) {
      const token = url.searchParams.get('t')
      if (token && handoff.verify(token, null)) { grantCookie(req, res, 't'); return true }
    }

    if (url.searchParams.has('k')) {
      const given = url.searchParams.get('k') || ''
      if (safeEqual(given, keys.value)) { grantCookie(req, res, 'k'); return true }
      if (throttled(ip)) { deny(res, 429, 'too many failed attempts, wait ' + Math.round(cfg.access.lockoutMs / 60000) + ' min'); return true }
      recordFailure(ip)
      if (cfg.access.keyPage) { keyPage(res) } else { deny(res, 401, 'invalid access key') }
      return true
    }

    if (!authorized(req) && !panelTrusted(req)) {
      if (cfg.access.keyPage) { keyPage(res) } else { deny(res, 401, 'access key required') }
      return true
    }
    return false
  }

  // ---- 缓存 -------------------------------------------------------------------
  function ruleFor(method, pathname) {
    const rules = cfg.cache.rules || []
    for (const rule of rules) {
      const samePath = pathname === rule.path || pathname === rule.path + '/'
      if (rule.method === method && samePath) {
        return { id: rule.id, kind: 'heavy', freshMs: rule.freshMs, staleMs: rule.staleMs, maxAge: rule.maxAge || 15, normalizeQuery: rule.id === 'teams', maxBody: cfg.cache.maxEntryBytes }
      }
    }
    if (method === 'GET' && POLL_RPC.test(pathname)) {
      return { id: 'poll', kind: 'poll', freshMs: cfg.cache.pollTtlMs, staleMs: cfg.cache.pollTtlMs, maxBody: cfg.cache.skipBodyOver, normalizeQuery: false }
    }
    if (method === 'POST' && READ_ONLY_RPC.test(pathname)) {
      return { id: 'read', kind: 'read', freshMs: 6000, staleMs: 6000, maxBody: cfg.cache.skipBodyOver, normalizeQuery: false }
    }
    return null
  }

  function cacheKeyOf(rule, req, body) {
    const target = rule.normalizeQuery ? normalizeUrl(req.url) : String(req.url)
    const bodyHash = body ? crypto.createHash('sha1').update(body).digest('base64url') : '-'
    return rule.id + '|' + target + '|' + bodyHash + '|' + String(req.headers['accept-encoding'] || '')
  }

  function storeEntry(key, rule, status, headers, body) {
    cache.set(key, { at: Date.now(), rule: rule.id, status: status, headers: headers, body: body, etag: headers && headers.etag })
    if (cache.size > cfg.cache.maxEntries) cache.delete(cache.keys().next().value)
  }

  function serveEntry(res, entry, mark, maxAge) {
    res.__gwMark = mark
    const headers = Object.assign({}, entry.headers, { 'x-gw-cache': mark })
    setKnownLength(headers, entry.body.length)
    if (maxAge) headers['cache-control'] = 'private, max-age=' + maxAge
    res.writeHead(entry.status, headers)
    res.end(entry.body)
  }

  function invalidateFor(method, pathname) {
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return
    for (const pair of WRITE_INVALIDATES) {
      if (!pair[0].test(pathname)) continue
      for (const entry of Array.from(cache.entries())) if (entry[1].rule === pair[1]) cache.delete(entry[0])
    }
  }

  // ---- 响应框架头（RFC 7230 §3.3.2）---------------------------------------------
  // 一个响应里 transfer-encoding 与 content-length 只能出现一个。我们常把上游头整个复制过来
  // 再改写 body（HTML 注入 / JSON 缓存 / gzip 转码），上游是 chunked 时就会同时带上两个头，
  // 严格客户端（Node 的 http 客户端、fetch、curl -v）直接报
  // "Parse Error: Content-Length can't be present with Transfer-Encoding"，整个面板白屏。
  // 以后凡是要改 body 的地方，必须用下面三个之一，禁止手写 delete/赋值：
  //   setKnownLength(headers, n) —— 已知长度：只发 content-length
  //   keepChunked(headers)       —— 流式/长度未知：只留 transfer-encoding（让 Node 自己 chunked）
  // 头名大小写不敏感（上游可能给 Transfer-Encoding / Content-Length），一律按小写比较。
  function dropHeader(headers, name) {
    if (!headers) return headers
    const target = String(name).toLowerCase()
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === target) delete headers[key]
    }
    return headers
  }

  function setKnownLength(headers, length) {
    dropHeader(headers, 'transfer-encoding')
    headers['content-length'] = String(length)
    return headers
  }

  function keepChunked(headers) {
    dropHeader(headers, 'content-length')
    return headers
  }

  // ---- 代理 -------------------------------------------------------------------
  function shapeResponseHeaders(req, headers, pathname) {
    const out = Object.assign({}, headers)
    delete out['content-security-policy-report-only']
    const immutable = cfg.cache.immutableMaxAgeMs > 0 && (pathname.startsWith('/assets/') || pathname.startsWith('/plugins/'))
    if (immutable) out['cache-control'] = 'public, max-age=' + Math.floor(cfg.cache.immutableMaxAgeMs / 1000) + ', immutable'
    if (out['set-cookie']) {
      const list = Array.isArray(out['set-cookie']) ? out['set-cookie'] : [out['set-cookie']]
      const kept = list.filter(function (cookie) { return !String(cookie).startsWith('dsh-auth-') })
      if (kept.length) out['set-cookie'] = kept
      else delete out['set-cookie']
    }
    return out
  }

  function proxy(req, res, pathname, opts) {
    const body = opts && opts.body
    const store = opts && opts.store
    const label = (opts && opts.label) || 'proxy'
    const headers = forwardHeaders(req)
    if (body) headers['content-length'] = String(body.length)
    log.debug('proxy', req.method + ' ' + String(req.url).slice(0, 80) + ' body=' + (body ? body.length : 0) + ' target=' + state.targetPort)
    const up = http.request({
      host: cfg.dsh.host, port: state.targetPort, method: req.method, path: req.url, headers: headers, agent: agent,
    }, function (upRes) {
      const out = shapeResponseHeaders(req, upRes.headers, pathname)
      const assetPath = String(req.url || '').split('?')[0]
      if (req.method === 'GET' && upRes.statusCode === 200 && assetPath.indexOf('/assets/') === 0) {
        const abufs = []
        let asize = 0
        upRes.on('data', function (chunk) {
          asize += chunk.length
          if (asize <= 2097152) abufs.push(chunk)
        })
        upRes.on('end', function () {
          if (asize > 2097152) return
          if (ASSET_CACHE.size >= 60) ASSET_CACHE.clear()
          const merged = Buffer.concat(abufs)
          ASSET_CACHE.set(assetPath, {
            buf: merged,
            type: String(upRes.headers['content-type'] || 'application/octet-stream'),
            etag: String(upRes.headers['etag'] || ('"wr-' + merged.length + '"')),
          })
        })
      }
      if (store && upRes.statusCode === 200) {
        const parts = []
        let total = 0
        let tooBig = false
        upRes.on('data', function (chunk) {
          total += chunk.length
          if (total <= cfg.cache.maxEntryBytes) parts.push(chunk)
          else tooBig = true
        })
        upRes.on('end', function () {
          if (tooBig) return
          const buffer = Buffer.concat(parts)
          // 已经拿到完整 body：改为已知长度，顺手清掉上游的 transfer-encoding（否则双框架头）
          setKnownLength(out, buffer.length)
          store(upRes.statusCode, out, buffer)
        })
      }
      // HTML 注入：主屏幕提示（一次）+ 后台选路脚本
      if (/text\/html/i.test(String(upRes.headers['content-type'] || '')) && req.method === 'GET' && upRes.statusCode === 200) {
        const bufs = []
        upRes.on('data', function (c) { bufs.push(c) })
        upRes.on('end', function () {
          try {
            let raw = Buffer.concat(bufs)
            // 上游可能已经 gzip 过，先解开再注入，否则会往压缩流里拼文本
            if (/gzip/i.test(String(upRes.headers['content-encoding'] || ''))) {
              try { raw = zlib.gunzipSync(raw) } catch (e4) {}
            }
            let doc = raw.toString('utf8')
            doc = injectHtml(doc, req)
            let buf = Buffer.from(doc, 'utf8')
            const h2 = Object.assign({}, out)
            delete h2['content-encoding']
            h2['content-type'] = 'text/html; charset=utf-8'
            if (res.__acceptGzip) { buf = zlib.gzipSync(buf, { level: 6 }); h2['content-encoding'] = 'gzip'; h2['vary'] = 'accept-encoding' }
            // DSH 默认给 HTML 发 no-store，Service Worker 就存不下页面 → 每次冷启动都要重拉。
            // 改成可被 SW 缓存但不长期驻留的策略。
            h2['cache-control'] = 'max-age=0, must-revalidate'
            // 注入后 body 长度已知且和上游不同：必须只发 content-length（t17 的双头 bug 就在这）
            setKnownLength(h2, buf.length)
            res.writeHead(upRes.statusCode, h2)
            res.end(buf)
          } catch (e2) { try { res.end() } catch (e3) {} }
        })
        upRes.on('error', function () { try { res.end() } catch (e2) {} })
        return
      }
      // 走公网（funnel/隧道）时链路很慢，JS/CSS/HTML 不压缩会拖到几秒一个文件。
      const ctype = String(upRes.headers['content-type'] || '')
      const compressible = /text\/|javascript|json|css|svg|wasm/i.test(ctype)
      const alreadyEncoded = Boolean(upRes.headers['content-encoding'])
      if (res.__acceptGzip && compressible && !alreadyEncoded && req.method === 'GET') {
        // 流式 re-compress：长度未知，只能 chunked，绝不能留上游的 content-length
        keepChunked(out)
        out['content-encoding'] = 'gzip'
        out['vary'] = 'accept-encoding'
        res.writeHead(upRes.statusCode || 502, out)
        const gz = zlib.createGzip({ level: 6 })
        upRes.pipe(gz).pipe(res)
        upRes.on('error', function () { try { gz.end() } catch (e) {} })
        gz.on('error', function () { try { res.end() } catch (e) {} })
        return
      }
      res.writeHead(upRes.statusCode || 502, out)
      upRes.pipe(res)
    })
    up.on('error', function (error) {
      note('UPSTREAM_ERROR ' + label + ' ' + (error.code || error.message) + ' target=' + state.targetPort)
      refreshTarget().catch(function () {})
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
      res.end('dsh-web-remote: DSH 上游不可用（' + (error.code || 'error') + '），正在重新发现端口\n')
    })
    // 客户端提前断开（刷新/关标签/切网）时，必须销毁上游请求：
    // 否则 SSE / 长连接会在 upstream 侧留下 64 个以上的僵尸 socket，agent.maxSockets 被占满后
    // 所有新的代理请求（包括根 HTML）都会排队等死。2026-12-06 客户级 E2E 实测到 412 条
    // ESTABLISHED 连接、根页面 30s 不返回，就是这条路径漏的。
    res.on('close', function () {
      if (!res.writableEnded) {
        try { up.destroy() } catch (e) {}
      }
    })
    req.on('aborted', function () {
      if (!res.writableEnded) {
        try { up.destroy() } catch (e) {}
      }
    })
    if (body) up.end(body)
    else req.pipe(up)
  }

  function revalidate(key, rule, req, body) {
    if (inflight.has(key)) return
    inflight.set(key, true)
    const headers = forwardHeaders(req)
    if (body) headers['content-length'] = String(body.length)
    const up = http.request({
      host: cfg.dsh.host, port: state.targetPort, method: req.method, path: req.url, headers: headers, agent: agent,
    }, function (upRes) {
      const parts = []
      let total = 0
      upRes.on('data', function (chunk) { total += chunk.length; if (total <= cfg.cache.maxEntryBytes) parts.push(chunk) })
      upRes.on('end', function () {
        inflight.delete(key)
        if (total > cfg.cache.maxEntryBytes || upRes.statusCode !== 200) return
        storeEntry(key, rule, upRes.statusCode, shapeResponseHeaders(req, upRes.headers, new URL(req.url || '/', 'http://x').pathname), Buffer.concat(parts))
      })
    })
    up.on('error', function () { inflight.delete(key) })
    up.setTimeout(20000, function () { inflight.delete(key); up.destroy() })
    if (body) up.end(body)
    else up.end()
  }

  function dispatch(req, res, pathname) {
    invalidateFor(req.method, pathname)
    const rule = ruleFor(req.method, pathname)
    if (!rule) return proxy(req, res, pathname, { label: 'direct' })

    const execute = function (body) {
      const key = cacheKeyOf(rule, req, body)
      log.debug('execute', rule.id + ' body=' + (body ? body.length : 0) + ' key=' + key.slice(0, 60))
      const entry = cache.get(key)
      const now = Date.now()
      if (entry) {
        const inm = String(req.headers['if-none-match'] || '')
        if (entry.etag && inm && inm.split(',').map(function (s) { return s.trim() }).includes(entry.etag)) {
          stats.cacheHit += 1
          res.__gwMark = '304'
          res.writeHead(304, { etag: entry.etag, 'cache-control': 'private, max-age=' + (rule.maxAge || 5), 'x-gw-cache': '304' })
          res.end()
          return
        }
        const age = now - entry.at
        if (age < rule.freshMs) {
          stats.cacheHit += 1
          if (rule.kind === 'poll') stats.pollHit += 1
          serveEntry(res, entry, rule.kind === 'poll' ? 'poll' : 'fresh', rule.maxAge)
          return
        }
        if (age < rule.staleMs) {
          stats.cacheHit += 1
          serveEntry(res, entry, 'swr', rule.maxAge)
          revalidate(key, rule, req, body)
          return
        }
        cache.delete(key)
      }
      if (rule.kind === 'poll') stats.pollTotal += 1
      stats.cacheMiss += 1
      const store = function (status, headers, buffer) { storeEntry(key, rule, status, headers, buffer) }
      // body 必须带下去：请求体已经在上面被读空，再走 req.pipe(up) 上游会永远等不到 end。
      proxy(req, res, pathname, { label: rule.id, store: store, body: body })
    }

    if (req.method === 'POST') {
      const declared = Number(req.headers['content-length'] || 0)
      log.debug('dispatch', 'POST ' + pathname + ' declared=' + declared + ' rule=' + rule.id)
      if (declared > cfg.cache.skipBodyOver) return proxy(req, res, pathname, { label: rule.id + ':large' })
      const parts = []
      let total = 0
      req.on('data', function (chunk) { total += chunk.length; parts.push(chunk) })
      req.on('error', function () { proxy(req, res, pathname, { label: rule.id + ':abort' }) })
      req.on('end', function () { execute(Buffer.concat(parts, total)) })
      return
    }
    execute(null)
  }

  // ---- /go 选路页 ---------------------------------------------------------------
  function routeList() {
    return registry.list().map(function (route) {
      const enabled = (function () { try { return route.enabled() === true } catch { return false } })()
      const status = (function () { try { return route.status() } catch { return { up: false, detail: 'status 调用失败' } } })()
      let probe = null
      let entry = null
      try { probe = enabled ? route.probeUrl() : null } catch {}
      try { entry = enabled ? route.entryUrl() : null } catch {}
      return { id: route.id, title: route.title, enabled: enabled, probe: probe, entry: entry, status: status }
    })
  }

  // 「这条线路为什么没出现在候选里」——/go 页面上要写出来，别让用户以为线路凭空消失。
  function skipReasonFor(item) {
    const detail = String((item.status && item.status.detail) || '')
    if (item.enabled !== true) {
      if (/未安装|not installed|ENOENT|missing|不在 PATH/i.test(detail)) return '未安装'
      if (/未启用|disabled|未就绪/i.test(detail)) return '未启用'
      return detail ? '未就绪：' + detail : '未启用'
    }
    if (!item.probe) return '缺少探测地址'
    if (!item.entry) return '缺少入口地址'
    return '未就绪'
  }

  function goPage(req, res) {
    const all = routeList()
    const candidates = all.filter(function (item) { return item.enabled && item.probe && item.entry })
    const skipped = all
      .filter(function (item) { return candidates.indexOf(item) < 0 })
      .map(function (item) { return { id: item.id, title: item.title, reason: skipReasonFor(item) } })
      // 配置里就没开的线路（reason=未启用）不算「被跳过」——那是用户主动关掉的，列出来只会淹没有用信息。
      .filter(function (item) { return item.reason !== '未启用' })
    const skippedLine = skipped.length === 0 ? '' :
      '<p id=skip data-skipped="' + htmlEscape(skipped.map(function (s) { return s.id + ':' + s.reason }).join(',')) +
      '" style="margin:.35rem 0 0;font-size:.85em;opacity:.55">已跳过：' +
      skipped.map(function (s) {
        return '<span title="' + htmlEscape(s.title) + '">' + htmlEscape(s.id) + '（' + htmlEscape(s.reason) + '）</span>'
      }).join('、') +
      '</p>'
    const payload = JSON.stringify(candidates.map(function (item) {
      return { id: item.id, title: item.title, probe: item.probe, entry: item.entry }
    }))
    const manual = candidates.map(function (item) {
      return '<a style="color:#7aa7ff" href="' + htmlEscape(item.entry) + '">' + htmlEscape(item.title) + '</a>'
    }).join(' · ')
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    res.end('<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">' +
      '<title>DSH</title><body style="font:16px/1.6 system-ui,-apple-system;margin:0;padding:2rem;background:#151517;color:#e6e6e6">' +
      '<h3 style="margin:0 0 .6rem">正在选择最快线路…</h3>' +
      '<p id=s style="opacity:.7">并行探测 ' + candidates.length + ' 条线路</p>' +
      skippedLine +
      '<p style="margin-top:1.6rem;font-size:.9em;opacity:.6">手动：' + (manual || '当前没有可用线路，请先在控制台启用一条') + '</p>' +
      '<script>(function(){var C=' + payload + ';var S=document.getElementById("s");' +
      'function P(c){return new Promise(function(r){var t0=performance.now(),a=new AbortController(),' +
      'id=setTimeout(function(){a.abort();r(null)},2500);' +
      'fetch(c.probe,{mode:"no-cors",cache:"no-store",signal:a.signal}).then(function(){clearTimeout(id);r({c:c,ms:performance.now()-t0})})' +
      '.catch(function(){clearTimeout(id);r(null)})})}' +
      'Promise.all(C.map(P)).then(function(rs){rs=rs.filter(Boolean);' +
      'if(!rs.length){S.textContent="没有线路响应，检查网络后再刷新";return}' +
      'rs.sort(function(a,b){return a.ms-b.ms});var b=rs[0];' +
      'try{var cur=location.origin;var tgt=new URL(b.c.entry);' +
      'if(cur===tgt.origin){S.textContent="已在最快线路："+b.c.title+"（"+Math.round(b.ms)+"ms）";return}' +
      '}catch(e){}' +
      'S.textContent="切换到 "+b.c.title+"（"+Math.round(b.ms)+"ms）";location.replace(b.c.entry)})})();</script></body>')
  }

  // ---- 授权编排 API（REQUIREMENTS 第 10 节）------------------------------------
  // 插件自己生成的 JSON（entries?qr=1、deploy 交付页等）可能几十 KB，这里补 gzip；
  // 上游 DSH 的响应本来就按客户端的 accept-encoding 压过，不要二次压缩。
  const JSON_GZIP_MIN = 1024
  function sendJson(res, status, payload) {
    let body = Buffer.from(JSON.stringify(payload), 'utf8')
    const headers = {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    }
    if (res.__acceptGzip === true && body.length >= JSON_GZIP_MIN) {
      try {
        body = zlib.gzipSync(body, { level: 6 })
        headers['content-encoding'] = 'gzip'
        headers['vary'] = 'accept-encoding'
      } catch (error) { /* 压不了就发原文 */ }
    }
    headers['content-length'] = String(body.length)
    res.writeHead(status, headers)
    res.end(body)
  }

  function readJsonBody(req) {
    return new Promise(function (resolve, reject) {
      const limit = 65536
      const parts = []
      let total = 0
      req.on('data', function (chunk) {
        total += chunk.length
        if (total > limit) { req.destroy(); reject(new Error('请求体超过 64KiB')); return }
        parts.push(chunk)
      })
      req.on('error', reject)
      req.on('end', function () {
        const raw = Buffer.concat(parts).toString('utf8').trim()
        if (!raw) return resolve({})
        try { resolve(JSON.parse(raw)) } catch { reject(new Error('请求体不是合法 JSON')) }
      })
    })
  }

  function authApi(req, res, url) {
    const auth = authRef.current
    if (!auth) return sendJson(res, 503, { error: 'AUTH_UNAVAILABLE', detail: '授权编排未装配' })
    const isState = url.pathname === '/api/access/auth-state' || url.pathname === '/api/access/auth/state'
    if (req.method === 'GET' && isState) {
      return sendJson(res, 200, { auth: auth.snapshot(), routes: routeList() })
    }
    const tail = url.pathname.replace('/api/access/auth/', '').replace('/api/access/auth-state', 'state')
    if (req.method !== 'POST') {
      return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED', detail: '只支持 GET /api/access/auth-state 与 POST /api/access/auth/{start,cancel,logout,refresh}' })
    }
    readJsonBody(req).then(async function (body) {
      const provider = String(body.provider || '')
      try {
        if (tail === 'start') return sendJson(res, 200, { auth: await auth.begin(provider, body) })
        if (tail === 'cancel') return sendJson(res, 200, { auth: await auth.cancel(provider) })
        if (tail === 'logout') return sendJson(res, 200, { auth: await auth.logout(provider, body) })
        if (tail === 'refresh') return sendJson(res, 200, { auth: await auth.refresh() })
        return sendJson(res, 404, { error: 'UNKNOWN_ACTION', action: tail })
      } catch (error) {
        sendJson(res, 400, { error: error.code || 'AUTH_ERROR', detail: String(error.message || '').slice(0, 300), auth: auth.snapshot() })
      }
    }).catch(function (error) {
      sendJson(res, 400, { error: 'BAD_REQUEST', detail: String(error.message || '').slice(0, 200) })
    })
  }

  // ---- 一键连接状态机 API（p17：GET/POST /api/access/connect）------------------
  // 契约见 docs/panel.md §9 / docs/connect-api.md：State = { state, detail, authUrl, authExpiresAt, installUrl, version }。
  // 状态机本体在 lib/auth.js（t10 那份），这里只做形状适配与按 kind 串行化，绝不复刻第二套。
  const connectChains = new Map()

  function connectState() {
    const manager = authRef.current
    if (!manager) return { providers: { tailscale: null, cloudflare: null } }
    const snap = manager.snapshot()
    const shape = function (provider) {
      if (!provider) return null
      const detail = provider.error && provider.error.message ? provider.error.message : provider.detail
      return {
        state: provider.state,
        detail: String(detail || ''),
        authUrl: provider.authUrl || null,
        // 只有 authorizing 期间倒计时才有意义；其余状态给 null，面板按 TTL 兜底
        authExpiresAt: provider.state === 'authorizing' ? (provider.deadline || null) : null,
        installUrl: provider.installUrl || null,
        version: provider.binary && provider.binary.version ? String(provider.binary.version) : null,
      }
    }
    return { providers: { tailscale: shape(snap.providers.tailscale), cloudflare: shape(snap.providers.cloudflare) } }
  }

  function humanConnectError(error, kind, action) {
    const code = String((error && error.code) || '')
    const message = String((error && error.message) || '').slice(0, 240)
    if (code === 'AUTH_DEP_MISSING' || /not-installed/.test(code)) {
      return '这台机器还没装 ' + kind + '：先点安装链接去下载（要装在这台跑 DSH 的机器上，不是手机）。'
    }
    if (code === 'AUTH_TIMEOUT') return '等了太久还没完成登录：点重试，或确认浏览器没有被拦、登录页已经走完。'
    if (code === 'AUTH_LOGIN_FAILED' || code === 'AUTH_CHILD_EXIT') return '登录进程提前退出了：看详情（常见是没选 zone，或浏览器回调没回到本机）。'
    if (code === 'AUTH_CONFIRM_REQUIRED') return '退出登录需要先确认：面板上再点一次「确认退出」。'
    if (action === 'cancel') return '取消授权时出了点问题：' + message
    return '这次没成功：' + message
  }

  function enqueueConnect(kind, task) {
    const previous = connectChains.get(kind) || Promise.resolve()
    const promise = previous.catch(function () {}).then(task)
    const tail = promise.catch(function () {})
    connectChains.set(kind, tail)
    tail.then(function () {
      if (connectChains.get(kind) === tail) connectChains.delete(kind)
    })
    return promise
  }

  function connectApi(req, res) {
    const manager = authRef.current
    if (!manager) {
      return sendJson(res, 503, { error: 'CONNECT_UNAVAILABLE', detail: '宿主还没装配授权编排，面板请保持只读' })
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      // 惰性刷新：进程刚起来或状态陈旧（>5s）时先探一次再回，GET 永远给「当前真相」而不是 unknown
      const last = typeof manager.lastRefreshAt === 'function' ? manager.lastRefreshAt() : 0
      const stale = Date.now() - last > 5000
      const ready = stale ? manager.refresh().catch(function () { return null }) : Promise.resolve(null)
      return ready.then(function () { sendJson(res, 200, connectState()) })
    }
    if (req.method !== 'POST') {
      res.setHeader('allow', 'GET, HEAD, POST')
      return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED', detail: '只有 GET（读状态）和 POST（login/cancel/logout/refresh）' })
    }
    readJsonBody(req).then(function (body) {
      const kind = String(body.kind === undefined ? '' : body.kind).trim()
      const action = String(body.action === undefined ? '' : body.action).trim()
      if (kind !== 'tailscale' && kind !== 'cloudflare') {
        return sendJson(res, 400, { error: 'UNKNOWN_KIND', detail: 'kind 只支持 tailscale / cloudflare（收到 ' + JSON.stringify(body.kind) + '）' })
      }
      if (['login', 'cancel', 'logout', 'refresh'].indexOf(action) === -1) {
        return sendJson(res, 400, { error: 'UNKNOWN_ACTION', detail: 'action 只支持 login / cancel / logout / refresh（收到 ' + JSON.stringify(body.action) + '）' })
      }
      enqueueConnect(kind, function () {
        if (action === 'login') return manager.begin(kind, {})
        if (action === 'cancel') return manager.cancel(kind)
        // 二次确认在客户端（docs/panel.md §9.5），接口本身拿到请求就执行
        if (action === 'logout') return manager.logout(kind, { confirm: true })
        return manager.refresh()
      }).then(function () {
        note('CONNECT ' + kind + ' ' + action)
        sendJson(res, 200, connectState())
      }).catch(function (error) {
        note('CONNECT_FAIL ' + kind + ' ' + action + ' ' + String((error && error.code) || (error && error.message)))
        sendJson(res, 400, {
          error: String((error && error.code) || 'CONNECT_FAILED'),
          detail: humanConnectError(error, kind, action),
          providers: connectState().providers,
        })
      })
    }).catch(function (error) {
      sendJson(res, 400, { error: 'BAD_REQUEST', detail: '请求体不是合法 JSON：' + String(error.message || '').slice(0, 120) })
    })
  }

  // ---- 入口卡片 / 配对 API（REQUIREMENTS 第 11 节）------------------------------
  function entriesApi(req, res, url) {
    const service = entriesRef.current
    if (!service) return sendJson(res, 503, { error: 'ENTRIES_UNAVAILABLE', detail: '入口服务未装配' })
    if (url.pathname === '/api/access/pair') {
      return sendJson(res, 200, {
        pairing: service.pairing(),
        localhost: service.snapshot().localhost,
        cacheMs: service.reachabilityMs,
      })
    }
    const format = String(url.searchParams.get('format') || 'json')
    const force = url.searchParams.get('probe') === '1' || url.searchParams.get('refresh') === '1'
    const withQr = url.searchParams.get('qr') === '1'
    service.ensure(force).then(function (snap) {
      if (format === 'json' || format === '') {
        const cards = withQr ? service.cards(true) : (snap.entries || [])
        return sendJson(res, 200, Object.assign({}, snap, { entries: annotate(cards) }))
      }
      const id = String(url.searchParams.get('id') || '')
      const target = service.cards(true).find(function (item) { return item.id === id }) || null
      if (!target || !target.qr) return sendJson(res, 404, { error: 'ENTRY_QR_UNAVAILABLE', id: id })
      if (format === 'svg') {
        const body = Buffer.from(target.qr.svg, 'utf8')
        res.writeHead(200, { 'content-type': 'image/svg+xml; charset=utf-8', 'cache-control': 'no-store', 'content-length': String(body.length) })
        return res.end(body)
      }
      if (format === 'png') {
        const png = Buffer.from(String(target.qr.pngDataUrl).split(',')[1] || '', 'base64')
        res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store', 'content-length': String(png.length) })
        return res.end(png)
      }
      return sendJson(res, 400, { error: 'UNKNOWN_FORMAT', format: format })
    }).catch(function (error) {
      sendJson(res, 500, { error: 'ENTRIES_FAILED', detail: String(error.message || '').slice(0, 200) })
    })
  }

  // ---- 一键部署 → 交付网址（REQUIREMENTS 12.2，p11）--------------------------
  // 客户端契约（client.cards.js）：GET 回 { jobs: { [routeId]: { stage, detail, cancelable, startedAt } } }，
  // POST { route, action } 回同样的 jobs；线路 payload 里带 deploy / failureCode 就能直接渲染进度。
  function annotate(items) {
    const service = deployRef.current
    if (!service || !Array.isArray(items)) return items
    return items.map(function (item) {
      const job = service.jobFor(item.id)
      const code = service.failureFor(item.id)
      const patch = { failureCode: code || '' }
      if (job) patch.deploy = job
      return Object.assign({}, item, patch)
    })
  }

  // p20：同一 route 的 start 幂等（重复点击不产生第二个进程）——按 route 记 in-flight Promise。
  const deployStarts = new Map()

  function deployStatusOf(service, routeId) {
    const status = service.status(routeId)
    return Object.assign({}, status, { jobs: service.jobs(), last: service.last() })
  }

  function knownDeployRoute(service, routeId) {
    if (!routeId) return false
    if (Array.isArray(service.deployable) && service.deployable.indexOf(routeId) !== -1) return true
    return Boolean(registry.get(routeId))
  }

  function deployApi(req, res, url) {
    const service = deployRef.current
    if (!service) return sendJson(res, 503, { error: 'DEPLOY_UNSUPPORTED', reason: '宿主还没有装配部署服务', jobs: {} })
    const tail = url.pathname.replace('/api/access/deploy', '').replace(/^\//, '')
    if (req.method === 'GET' || req.method === 'HEAD') {
      const wanted = String(url.searchParams.get('route') || url.searchParams.get('routeId') || '').trim()
      // 只有基路径 /api/access/deploy 与 /state 才走「单线路状态」；/plan 仍走预检分支
      if (wanted && (tail === '' || tail === 'state')) {
        // p20 契约：GET ?route=<id> 直接回单条线路的 { stage, detail, failureCode, url, qr, dependency, stable, nextStep }
        if (!knownDeployRoute(service, wanted)) {
          return sendJson(res, 404, {
            error: 'UNKNOWN_ROUTE',
            route: wanted,
            stage: 'failed',
            failureCode: 'UNKNOWN',
            detail: '没有这条线路：' + wanted,
            deployable: service.deployable,
            jobs: service.jobs(),
          })
        }
        return sendJson(res, 200, deployStatusOf(service, wanted))
      }
      if (tail === '' || tail === 'state') {
        return sendJson(res, 200, Object.assign({}, service.snapshot(), { jobs: service.jobs(), last: service.last() }))
      }
      if (tail === 'plan') {
        const id = String(url.searchParams.get('route') || url.searchParams.get('routeId') || '')
        return service.plan(id).then(function (plan) {
          sendJson(res, 200, { plan: plan, jobs: service.jobs() })
        }).catch(function (error) {
          sendJson(res, 400, { error: error.code || 'DEPLOY_PLAN_FAILED', reason: String(error.message || '').slice(0, 240) })
        })
      }
      return sendJson(res, 404, { error: 'UNKNOWN_ACTION', reason: '只支持 GET /api/access/deploy、/api/access/deploy/state、/api/access/deploy/plan?route=<id>', jobs: service.jobs() })
    }
    if (req.method !== 'POST') {
      res.setHeader('allow', 'GET, HEAD, POST')
      return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED', reason: '只有 GET（读部署状态）和 POST（部署/取消/预检）' })
    }
    readJsonBody(req).then(async function (body) {
      const routeId = String(body.route || body.routeId || body.id || '').trim()
      const action = String(body.action || 'deploy')
      try {
        if (action === 'cancel') {
          if (!routeId) return sendJson(res, 400, { error: 'BAD_REQUEST', detail: 'cancel 需要 route' })
          await service.cancel(routeId)
          // 契约：cancel 之后状态回 idle，不留在 failed
          return sendJson(res, 200, deployStatusOf(service, routeId))
        }
        if (action === 'plan' || body.dryRun === true) {
          return sendJson(res, 200, { plan: await service.plan(routeId), jobs: service.jobs() })
        }
        if (!routeId) {
          return sendJson(res, 400, {
            error: 'BAD_REQUEST',
            reason: '请求体缺少 route（或 routeId）。可一键部署的线路：' + service.deployable.join(' / '),
            deployable: service.deployable,
            jobs: service.jobs(),
          })
        }
        // 幂等：同一 route 已有在飞的 start，直接回当前状态，不产生第二个进程/第二份下载
        const inflight = deployStarts.get(routeId)
        if (action === 'start' || action === 'deploy') {
          if (inflight) {
            return sendJson(res, 200, Object.assign(deployStatusOf(service, routeId), { alreadyRunning: true }))
          }
          if (service.jobFor(routeId)) {
            return sendJson(res, 200, Object.assign(deployStatusOf(service, routeId), { alreadyRunning: true }))
          }
        }
        // 下载确认只认显式 true；下载地址永远由宿主按平台算，请求体不能改（防 SSRF）。
        const task = service.deploy(routeId, {
          confirmDownload: body.confirmDownload === true || body.confirm === true,
          hostname: body.hostname ? String(body.hostname) : '',
          tunnelName: body.tunnelName ? String(body.tunnelName) : '',
        })
        deployStarts.set(routeId, task)
        const result = await task.finally(function () {
          if (deployStarts.get(routeId) === task) deployStarts.delete(routeId)
        })
        const status = result.code === 'UNKNOWN_ROUTE' ? 404 : 200
        note('DEPLOY ' + routeId + ' ok=' + (result.ok === true) + ' code=' + (result.code || '-') +
          ' url=' + (result.url ? String(result.url).replace(/\?t=.*$/, '?t=[redacted]') : '-'))
        // 契约形状优先（stage/failureCode/...），原始 result 的字段一并带上，老面板不会丢信息
        return sendJson(res, status, Object.assign({}, deployStatusOf(service, routeId), result, { jobs: service.jobs(), last: service.last() }))
      } catch (error) {
        note('DEPLOY_FAIL ' + routeId + ' ' + String(error.code || error.message))
        return sendJson(res, 400, {
          error: error.code || 'DEPLOY_FAILED',
          reason: String(error.message || '').slice(0, 240),
          jobs: service.jobs(),
        })
      }
    }).catch(function (error) {
      sendJson(res, 400, { error: 'BAD_REQUEST', reason: '请求体不是合法 JSON：' + String(error.message || '').slice(0, 120) })
    })
  }

  // ---- 线路开关（POST /api/access/routes，p13）--------------------------------
  // 写操作按 id 串行化：同一 id 的并发请求要么合并（目标一致），要么排队（目标相反），
  // 不会出现 start()/stop() 交叉执行把监听打结。
  const toggles = new Map()

  function cardFor(id) {
    const service = entriesRef.current
    if (service) {
      const card = service.cards(false).find(function (item) { return item.id === id })
      if (card) return card
    }
    const route = registry.get(id)
    if (!route) return null
    const enabled = (function () { try { return route.enabled() === true } catch { return false } })()
    const status = (function () { try { return route.status() } catch (error) { return { up: false, detail: error.message } } })()
    let url = null
    try { url = enabled && route.entryUrl ? route.entryUrl() : null } catch {}
    return {
      id: route.id,
      title: route.title,
      enabled: enabled,
      url: url,
      reachable: status.up === true,
      latencyMs: null,
      reasonCode: enabled ? (status.up ? 'ok' : 'unknown') : 'not-installed',
      reasonText: String(status.detail || ''),
      depends: [],
      addressDynamic: route.addressDynamic === true,
      public: route.public === true,
      statusDetail: String(status.detail || ''),
    }
  }

  function entriesSummary() {
    const service = entriesRef.current
    if (!service) return null
    const snap = service.snapshot()
    return { counts: snap.counts, allDown: snap.allDown, cacheMs: snap.cacheMs, localhost: snap.localhost.url }
  }

  function humanToggleError(error) {
    const code = String((error && error.code) || 'ROUTE_ERROR')
    const detail = String((error && error.message) || '').slice(0, 240)
    if (code === 'ROUTE_DEP_MISSING') return { status: 409, reason: '这条线路的依赖还没装：' + detail + '。面板「一键连接」里有官方安装链接，装完再开。' }
    if (code === 'ROUTE_PORT_BUSY') return { status: 409, reason: '端口被别的程序占着：' + detail + '。先关掉占用者，或到配置里换端口。' }
    if (code === 'ROUTE_TIMEOUT') return { status: 409, reason: '启动超时：' + detail + '。等几秒重试，或看线路日志。' }
    if (code === 'ROUTE_CHILD_EXIT') return { status: 409, reason: '线路进程启动后又退出了：' + detail + '。看门狗会重试；也可以点「重新部署」。' }
    if (code === 'ROUTE_UNSUPPORTED') return { status: 409, reason: '当前平台/配置还不支持这条线路：' + detail }
    if (code === 'ROUTE_NOT_TOGGLEABLE') return { status: 409, reason: '这条线路的开关不由配置控制（第三方线路），请改它自己的配置后再试。' }
    return { status: 409, reason: '开关失败（' + code + '）：' + detail }
  }

  async function applyToggle(id, enabled) {
    const route = registry.get(id)
    const routeCfg = cfg.routes && cfg.routes[id]
    let configToggled = false
    if (routeCfg && typeof routeCfg === 'object' && 'enabled' in routeCfg) {
      // 线路的 enabled() 读的就是这份归一化配置，写回即刻生效
      routeCfg.enabled = enabled
      configToggled = true
    }
    if (enabled) {
      // 刻意不先问 enabled()：cloudflare 这类线路在 start() 之前解析不到二进制，enabled() 必然 false，
      // 先问就会把「依赖缺失」误报成「不可开关」。start() 按契约幂等，直接调。
      await route.start()
    } else {
      await route.stop()
    }
    const after = (function () { try { return route.enabled() === true } catch { return false } })()
    return { after: after, configToggled: configToggled }
  }

  async function runToggle(id, enabled) {
    const started = Date.now()
    const result = await applyToggle(id, enabled)
    if (result.after !== enabled) {
      const error = new Error('enabled() 仍然是 ' + result.after + '，配置写回没生效')
      error.code = 'ROUTE_NOT_TOGGLEABLE'
      throw error
    }
    // 第 4 条：开关成功后立刻重探一次，面板拿到的卡片就是新的
    try {
      if (entriesRef.current) await entriesRef.current.ensure(true)
    } catch (error) {
      note('ROUTE_TOGGLE refresh failed ' + error.message)
    }
    note('ROUTE_TOGGLE ' + id + '=' + enabled + ' took=' + (Date.now() - started) + 'ms')
    return { id: id, enabled: enabled, tookMs: Date.now() - started, configToggled: result.configToggled }
  }

  function enqueueToggle(id, enabled) {
    const current = toggles.get(id)
    if (current && current.target === enabled) return current.promise
    const base = current ? current.promise.catch(function () {}) : Promise.resolve()
    const promise = base.then(function () { return runToggle(id, enabled) })
    const record = { target: enabled, promise: promise }
    toggles.set(id, record)
    const clear = function () { if (toggles.get(id) === record) toggles.delete(id) }
    promise.then(clear, clear)
    return promise
  }

  function toggleRoute(req, res) {
    readJsonBody(req).then(function (body) {
      const id = String(body.id === undefined ? '' : body.id).trim()
      if (!id) {
        return sendJson(res, 400, { error: 'BAD_REQUEST', reason: '请求体缺少 id。可用的 id：' + registry.ids().join(' / ') })
      }
      if (typeof body.enabled !== 'boolean') {
        return sendJson(res, 400, { error: 'BAD_REQUEST', reason: 'enabled 必须显式传 true 或 false（收到：' + JSON.stringify(body.enabled) + '）' })
      }
      if (!registry.get(id)) {
        return sendJson(res, 404, { error: 'UNKNOWN_ROUTE', id: id, reason: '没有这条线路：' + id + '。已注册：' + registry.ids().join(' / ') })
      }
      enqueueToggle(id, body.enabled).then(function (result) {
        sendJson(res, 200, {
          ok: true,
          route: cardFor(id),
          toggled: { id: result.id, enabled: result.enabled, tookMs: result.tookMs, configToggled: result.configToggled },
          entries: entriesSummary(),
        })
      }).catch(function (error) {
        const verdict = humanToggleError(error)
        note('ROUTE_TOGGLE_FAIL ' + id + ' ' + String(error.code || error.message))
        sendJson(res, verdict.status, {
          error: String(error.code || 'ROUTE_ERROR'),
          reason: verdict.reason,
          route: cardFor(id),
          toggled: { id: id, enabled: body.enabled, ok: false },
        })
      })
    }).catch(function (error) {
      sendJson(res, 400, { error: 'BAD_REQUEST', reason: '请求体不是合法 JSON：' + String(error.message || '').slice(0, 120) })
    })
  }

  // ---- 日志尾巴 API（p19：GET /api/access/logs）---------------------------------
  function sendText(res, status, text, headers) {
    const body = Buffer.from(String(text), 'utf8')
    res.writeHead(status, Object.assign({
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': String(body.length),
      'x-robots-tag': 'noindex',
    }, headers || {}))
    res.end(body)
  }

  function logsApi(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('allow', 'GET, HEAD')
      return sendText(res, 405, 'METHOD_NOT_ALLOWED\n只有 GET /api/access/logs?route=<id>&limit=<n>\n')
    }
    const service = logsRef.current
    if (!service) return sendText(res, 503, 'LOGS_UNAVAILABLE\n宿主还没装配日志服务\n')
    const ip = (req.socket && req.socket.remoteAddress) || 'unknown'
    const verdict = service.allow(ip)
    if (!verdict.ok) {
      return sendText(res, 429, 'LOGS_RATE_LIMITED\n同一 IP 每分钟最多 ' + service.limits.perMinute + ' 次，请 ' + verdict.retryAfter + ' 秒后再试\n', {
        'retry-after': String(verdict.retryAfter),
      })
    }
    // route 缺省给 gateway（面板总会带上，但手敲 curl 时更友好）
    const routeId = String(url.searchParams.get('route') || 'gateway')
    const result = service.tail(routeId, url.searchParams.get('limit'))
    if (!result.ok) {
      return sendText(res, 404, 'LOGS_UNSUPPORTED\n没有这条线路的日志：' + routeId + '\n可用：' + result.known.join(' / ') + '\n')
    }
    note('LOGS tail route=' + routeId + ' lines=' + result.lines + ' source=' + result.source)
    return sendText(res, 200, result.text, { 'x-logs-source': result.source, 'x-logs-lines': String(result.lines) })
  }

  // ---- 面板 API ---------------------------------------------------------------
  function accessApi(req, res, url) {
    if (req.method === 'POST') return toggleRoute(req, res)
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('allow', 'GET, HEAD, POST')
      return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED', reason: '只有 GET（读线路表）和 POST（开关线路）' })
    }
    const withProbe = url.searchParams.get('probe') === '1'
    const build = function (timings) {
      const list = annotate(routeList()).map(function (item) {
        const timing = timings && timings.find(function (t) { return t.id === item.id })
        return Object.assign({}, item, {
          latencyMs: timing && timing.ok ? timing.ms : null,
          probeError: timing && !timing.ok ? timing.error : null,
        })
      })
      return {
        plugin: 'dsh-web-remote',
        contract: 1,
        target: { port: state.targetPort, authority: state.authority, error: state.lastDiscoverError || null },
        // 面板首屏要用：网关自己的监听（不是 DSH 的端口）+ 局域网 IPv4（探测不到时省略）
        snapshot: (function () {
          // F4：内网地址只认 RFC1918 物理网卡（排除 Tailscale 100.64/10 与虚拟网卡），选不到就不给
          const lanInfo = selectLanAddress()
          return {
            gateway: { host: host, port: port },
            lan: lanInfo.ip ? { ip: lanInfo.ip, iface: lanInfo.iface || null, source: lanInfo.source || 'auto' } : null,
            lanHint: lanInfo.ip ? '' : (lanInfo.hint || ''),
            target: { port: state.targetPort, authority: state.authority },
          }
        })(),
        key: { configured: keys.source !== 'generated', source: keys.source },
        auth: authRef.current ? authRef.current.snapshot() : null,
        entries: entriesRef.current ? entriesRef.current.snapshot() : null,
        routes: list,
        stats: Object.assign({}, stats, { startedAt: state.startedAt }),
      }
    }
    const send = function (payload) {
      const body = Buffer.from(JSON.stringify(payload), 'utf8')
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': String(body.length) })
      res.end(body)
    }
    if (!withProbe) return send(build(null))
    selectFastest(registry.list(), {
      probe: function (route, probeUrl, timeoutMs) { return probeHttp(probeUrl, timeoutMs) },
      timeoutMs: 2500,
    }).then(function (result) { send(Object.assign(build(result.timings), { selection: result })) })
      .catch(function (error) { send(Object.assign(build(null), { selectionError: error.message })) })
  }

  // ---- WebSocket --------------------------------------------------------------
  function acceptKey(key) {
    return crypto.createHash('sha1').update(String(key) + WS_GUID).digest('base64')
  }

  function encodeFrame(opcode, payload, rsv1) {
    const len = payload.length
    let header
    if (len < 126) {
      header = Buffer.alloc(2)
      header[1] = len
    } else if (len < 65536) {
      header = Buffer.alloc(4)
      header[1] = 126
      header.writeUInt16BE(len, 2)
    } else {
      header = Buffer.alloc(10)
      header[1] = 127
      header.writeBigUInt64BE(BigInt(len), 2)
    }
    header[0] = 0x80 | (rsv1 ? 0x40 : 0) | (opcode & 0x0f)
    return Buffer.concat([header, payload])
  }

  function deflateMessage(buffer) {
    const out = zlib.deflateRawSync(buffer, { finishFlush: zlib.constants.Z_SYNC_FLUSH })
    return out.length >= 4 ? out.subarray(0, out.length - 4) : out
  }

  function inflateMessage(buffer) {
    return zlib.inflateRawSync(buffer, { finishFlush: zlib.constants.Z_SYNC_FLUSH })
  }

  function compressionUsable() {
    return cfg.compress && cfg.compress.wsThresholdBytes >= 0 && Date.now() > compressDisabledUntil && typeof WebSocket === 'function'
  }

  function noteCompress(ok) {
    if (ok) { compressFails = 0; return }
    compressFails += 1
    if (compressFails >= 3 && cfg.compress) {
      compressDisabledUntil = Date.now() + 60000
      compressFails = 0
      stats.compressBreaks += 1
      note('WS COMPRESS_BREAKER off for 60s')
    }
  }

  function tunnelRaw(req, socket, head) {
    const upstream = net.connect({ port: state.targetPort, host: cfg.dsh.host, keepAlive: true }, function () {
      upstream.setNoDelay(true)
      socket.setNoDelay(true)
      socket.setKeepAlive(true, 30000)
      const headers = forwardHeaders(req)
      // DSH 的 WS 也要鉴权；raw 通道之前漏了这行，浏览器不带扩展头时会被 401 断开
      try {
        const authority = state.authority || (cfg.dsh.host + ':' + String(state.targetPort))
        headers.cookie = dshCookie(authority)
      } catch (e) {}
      headers.connection = 'Upgrade'
      headers.upgrade = req.headers.upgrade || 'websocket'
      let raw = req.method + ' ' + req.url + ' HTTP/1.1\r\n'
      for (const key of Object.keys(headers)) {
        const value = headers[key]
        if (value === undefined) continue
        if (Array.isArray(value)) for (const item of value) raw += key + ': ' + item + '\r\n'
        else raw += key + ': ' + value + '\r\n'
      }
      upstream.write(raw + '\r\n')
      if (head && head.length) upstream.write(head)
      upstream.pipe(socket)
      socket.pipe(upstream)
    })
    upstream.on('error', function (e) { try { note('WS_RAW_UP_ERR ' + String((e && e.message) || e).slice(0, 100)) } catch (e2) {} ; socket.destroy() })
    socket.on('error', function () { upstream.destroy() })
    socket.on('close', function () { upstream.destroy() })
  }

  function tunnelCompressed(req, socket, head) {
    const url = 'ws://' + cfg.dsh.host + ':' + state.targetPort + String(req.url || '/')
    const proto = String(req.headers['sec-websocket-protocol'] || '').split(',')[0].trim()
    let upstream
    try {
      // ws 的签名是 (url, protocols, options)；之前把 options 当 protocols 传，握手必然失败
      const wsOptions = { headers: { cookie: dshCookie(state.authority) }, handshakeTimeout: 8000 }
      upstream = proto ? new WebSocket(url, [proto], wsOptions) : new WebSocket(url, wsOptions)
    } catch (error) {
      note('WS COMPRESS_FAIL ' + error.message)
      socket.destroy()
      return
    }
    let closed = false
    const shutdown = function () {
      if (closed) return
      closed = true
      try { socket.destroy() } catch {}
      try { upstream.close() } catch {}
    }
    socket.setNoDelay(true)
    socket.setKeepAlive(true, 30000)
    let buffered = Buffer.alloc(0)
    let frags = []
    let fragOpcode = 0
    let fragCompressed = false
    let inBytes = 0
    let outBytes = 0
    let rawBytes = 0
    let messages = 0
    let counted = false
    const count = function () {
      if (counted) return
      counted = true
      stats.wsSessions += 1
      stats.wsUp += inBytes
    }
    const pump = function (opcode, payload, compressed) {
      let body = payload
      if (compressed) {
        try { body = inflateMessage(payload) } catch { note('WS INFLATE_FAIL'); shutdown(); return }
      }
      if (upstream.readyState !== 1) { shutdown(); return }
      try { upstream.send(opcode === 0x2 ? body : body.toString('utf8')) } catch { shutdown() }
    }
    const drain = function () {
      for (;;) {
        if (buffered.length < 2) return
        const b0 = buffered[0]
        const b1 = buffered[1]
        const fin = (b0 & 0x80) !== 0
        const rsv1 = (b0 & 0x40) !== 0
        const opcode = b0 & 0x0f
        const masked = (b1 & 0x80) !== 0
        let len = b1 & 0x7f
        let offset = 2
        if (len === 126) {
          if (buffered.length < 4) return
          len = buffered.readUInt16BE(2)
          offset = 4
        } else if (len === 127) {
          if (buffered.length < 10) return
          len = Number(buffered.readBigUInt64BE(2))
          offset = 10
        }
        const need = offset + (masked ? 4 : 0) + len
        if (buffered.length < need) return
        let payload = buffered.subarray(offset + (masked ? 4 : 0), need)
        if (masked) {
          const mask = buffered.subarray(offset, offset + 4)
          const copy = Buffer.allocUnsafe(len)
          for (let i = 0; i < len; i++) copy[i] = payload[i] ^ mask[i & 3]
          payload = copy
        }
        buffered = buffered.subarray(need)
        inBytes += len
        if (opcode === 0x8) { shutdown(); return }
        if (opcode === 0x9) { try { socket.write(encodeFrame(0xa, payload, false)) } catch {} continue }
        if (opcode === 0xa) continue
        if (opcode === 0x0) {
          frags.push(payload)
          if (fin) { const all = Buffer.concat(frags); frags = []; pump(fragOpcode, all, fragCompressed) }
          continue
        }
        fragOpcode = opcode
        fragCompressed = rsv1
        if (fin) { pump(opcode, payload, rsv1); frags = [] } else frags = [payload]
      }
    }
    upstream.addEventListener('open', function () {
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        'Sec-WebSocket-Accept: ' + acceptKey(req.headers['sec-websocket-key']) + '\r\n' +
        (proto ? 'Sec-WebSocket-Protocol: ' + proto + '\r\n' : '') +
        'Sec-WebSocket-Extensions: permessage-deflate; server_no_context_takeover; client_no_context_takeover\r\n\r\n')
      if (head && head.length) { buffered = Buffer.concat([buffered, head]); drain() }
      socket.on('data', function (chunk) { buffered = Buffer.concat([buffered, chunk]); drain() })
    })
    upstream.addEventListener('message', function (event) {
      const isText = typeof event.data === 'string'
      let payload
      if (isText) payload = Buffer.from(event.data, 'utf8')
      else if (event.data instanceof ArrayBuffer) payload = Buffer.from(event.data)
      else if (ArrayBuffer.isView(event.data)) payload = Buffer.from(event.data.buffer, event.data.byteOffset, event.data.byteLength)
      else { note('WS UNSUPPORTED_FRAME'); return }
      let body = payload
      let rsv1 = false
      const threshold = cfg.compress.wsThresholdBytes
      if (payload.length >= threshold) {
        try {
          const packed = deflateMessage(payload)
          const ratio = payload.length ? packed.length / payload.length : 1
          if (packed.length < payload.length && ratio <= cfg.compress.minGainRatio) { body = packed; rsv1 = true }
        } catch { body = payload; rsv1 = false }
      }
      outBytes += body.length
      rawBytes += payload.length
      // 下行字节实时累加：面板与自测在流未关闭时就要能算压缩比
      stats.wsDown += body.length
      stats.wsRawDown += payload.length
      messages += 1
      try { socket.write(encodeFrame(isText ? 0x1 : 0x2, body, rsv1)) } catch { shutdown() }
    })
    const startedAt = Date.now()
    upstream.addEventListener('close', function () {
      const life = Date.now() - startedAt
      const ratio = outBytes ? Math.round((rawBytes / outBytes) * 100) / 100 : 0
      note('WS close compr in=' + inBytes + ' out=' + outBytes + ' rawout=' + rawBytes + ' ratio=' + ratio + ' msgs=' + messages + ' life=' + life)
      noteCompress(outBytes > 0 || life < 1500 || life > 8000)
      count()
      shutdown()
    })
    upstream.addEventListener('error', function (event) { note('WS COMPRESS_UP_ERROR ' + (event && event.message ? event.message : 'error')); shutdown() })
    socket.on('error', shutdown)
    socket.on('close', function () { count(); shutdown() })
  }

  function upgrade(requireKey) {
    return function (req, socket, head) {
      let allowed = !requireKey
      if (!allowed) {
        if (authorized(req)) allowed = true
        else {
          const url = new URL(req.url || '/', 'http://gw.invalid')
          const token = url.searchParams.get('t')
          if (token && cfg.access.handoff.enabled && handoff.verify(token, null)) allowed = true
        }
      }
      if (!allowed) { note('WS DENY ' + String(req.url).slice(0, 80)); socket.destroy(); return }
      if (!state.targetPort) { socket.destroy(); return }
      const extensions = String(req.headers['sec-websocket-extensions'] || '')
      // 上游需要鉴权 cookie，而 Node 内置 WebSocket 不支持自定义 headers →
      // 压缩通道拿不到 cookie 会被 DSH 拒绝（日志里的 COMPRESS_UP_ERROR）。
      // 所以默认走 raw 通道（能注入 cookie），压缩需显式开启 cfg.compress.wsUpstreamAuth=false。
      if (compressionUsable() && /permessage-deflate/i.test(extensions) && cfg.compress && cfg.compress.wsUpstreamAuth === false) {
        note('WS compress ' + String(req.url).slice(0, 60) + ' target=' + state.targetPort)
        tunnelCompressed(req, socket, head)
        return
      }
      note('WS raw ' + String(req.url).slice(0, 60) + ' target=' + state.targetPort)
      tunnelRaw(req, socket, head)
    }
  }

  // ---- 请求入口 ---------------------------------------------------------------
  // 客户端选路页：按优先级在手机侧探测，谁先通用谁
  const ROUTE_PRIORITY = { lan: 0, 'tailnet-direct': 1, cloudflare: 2, 'tailnet-funnel': 3, frp: 4 }
  function priorityCandidates(timings, currentHost) {
    const list = (timings || []).filter(function (t) { return t && t.ok && t.url })
    list.sort(function (a, b) {
      const ra = ROUTE_PRIORITY[a.id] === undefined ? 9 : ROUTE_PRIORITY[a.id]
      const rb = ROUTE_PRIORITY[b.id] === undefined ? 9 : ROUTE_PRIORITY[b.id]
      if (ra !== rb) return ra - rb
      return (a.ms || 9999) - (b.ms || 9999)
    })
    return list.filter(function (t) {
      try { return new URL(t.url).host.toLowerCase() !== String(currentHost || '').toLowerCase() } catch (e) { return false }
    })
  }

  // 实时候选：不从过期探测结果里取，而是每次请求现算（Cloudflare 地址可能刚变）
  function buildLiveCandidates(req, keyValue) {
    const out = []
    const hostHeader = String((req && req.headers && req.headers.host) || '').toLowerCase()
    const hostOnly = hostHeader.split(':')[0]
    try {
      const lanCfg = (cfg.routes && cfg.routes.lan) || {}
      const lanPort = Number(lanCfg.port) || 41793
      const lan = lanFallback({ key: keyValue, lanPort: lanPort }) || ''
      if (lan) out.push({ id: 'lan', url: lan })
    } catch (e) {}
    if (/\.ts\.net$/.test(hostOnly)) {
      out.push({ id: 'tailnet-direct', url: 'https://' + hostOnly + ':8443/' })
    }
    if (!out.some(function (x) { return x.id === 'lan' })) {
      try {
        const nets = os.networkInterfaces()
        let ip = ''
        for (const name of Object.keys(nets)) {
          if (/tailscale|wireguard|utun|tun|tap|vmware|vethernet|vbox|docker|wsl|loopback|br-/i.test(name)) continue
          for (const info of nets[name] || []) {
            if (info.family !== 'IPv4' || info.internal) continue
            if (!/^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(info.address)) continue
            ip = info.address
            break
          }
          if (ip) break
        }
        if (ip) out.unshift({ id: 'lan', url: 'http://' + ip + ':41794' + (keyValue ? '/?k=' + encodeURIComponent(keyValue) : '/') })
      } catch (e) {}
    }
    // 隧道候选同样走 resolvePrimary（唯一数据源），不再自己遍历目录
    {
      const cfUrl = resolvePrimary(stateDirNow())
      if (cfUrl) out.push({ id: 'cloudflare', url: cfUrl })
    }
    out.push({ id: 'funnel', url: '?stay=1', fallback: true })
    return out
  }

  function serveChooser(res, cands, keyValue) {
    const META = {
      lan: { label: '局域网', note: '手机和电脑在同一个 Wi-Fi 时最快；在外面用流量打不开' },
      'tailnet-direct': { label: 'Tailscale 直连', note: '手机装了 Tailscale 并登录同一账号才可用，速度最快' },
      cloudflare: { label: 'Cloudflare 隧道', note: '用蜂窝网络时通常最快；地址由电脑自动维护' },
      funnel: { label: 'Tailscale 公网（兜底）', note: '最慢但最稳，就是你现在进的这条；选它等于不换线路' },
    }
    const list = (cands || []).map(function (c) {
      let url = c.url
      if (keyValue && url.indexOf('k=') === -1) url += (url.indexOf('?') === -1 ? '?' : '&') + 'k=' + encodeURIComponent(keyValue)
      const meta = META[c.id] || { label: c.id, note: '' }
      return { id: c.id, label: meta.label, note: meta.note, url: url, fallback: Boolean(c.fallback) }
    })
    const payload = JSON.stringify(list)
    const html = `<!doctype html><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>进入 DSH</title>
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="DSH">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="theme-color" content="#151517">
<link rel="manifest" href="/app.webmanifest">
<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="icon" type="image/png" sizes="192x192" href="/icon-192.png">
<style>
  :root{color-scheme:dark}
  body{margin:0;padding:22px 18px 40px;background:#151517;color:#e8e8ea;font:15px/1.65 system-ui,-apple-system,"Segoe UI",sans-serif}
  h1{margin:0 0 4px;font-size:19px;letter-spacing:.2px}
  .sub{margin:0 0 18px;font-size:13px;opacity:.6}
  .auto{display:block;width:100%;padding:16px;border:0;border-radius:14px;background:#3b82f6;color:#fff;
        font-size:16px;font-weight:700;letter-spacing:.3px;cursor:pointer}
  .auto:disabled{opacity:.65;cursor:default}
  .status{margin:10px 2px 20px;font-size:13px;min-height:20px;opacity:.85}
  .row{display:block;width:100%;text-align:left;margin:0 0 10px;padding:13px 15px;border-radius:12px;
       border:1px solid #2f2f36;background:#1c1c21;color:inherit;font:inherit;cursor:pointer}
  .row:active{background:#24242b}
  .row b{display:block;font-size:15px;margin-bottom:3px}
  .row span{display:block;font-size:12.5px;opacity:.62;line-height:1.5}
  .row.off{opacity:.45;cursor:default}
  .warn{margin:0 0 16px;padding:11px 13px;border-radius:12px;border:1px solid #6b4b1f;background:#241d12}
  .warn b{display:block;font-size:13px;color:#fbbf24;margin-bottom:4px}
  .warn span{display:block;font-size:12.5px;opacity:.72;line-height:1.6}
  .tip{margin-top:18px;padding:12px 14px;border:1px solid #2f2f36;border-radius:12px;background:#191920}
  .tip b{display:block;font-size:13px;margin-bottom:5px}
  .tip span{display:block;font-size:12.5px;opacity:.7;line-height:1.6}
  .foot{margin-top:18px;font-size:12.5px;opacity:.6}
  .foot a{color:#60a5fa;text-decoration:none}
</style>
<h1>进入 DSH</h1>
<p class="sub">推荐直接点下面的「自动选择」；也可以按你的网络情况手动挑一条。</p>
<div class="warn"><b>要存到主屏幕，就在这一页存</b><span>此时地址栏是固定地址（ts.net）；一旦点了下面的线路进入 DSH，地址会变，那时候再「添加到主屏幕」存的就是临时地址，下次可能打不开。</span></div>
<button id="auto" class="auto">自动选择（推荐）</button>
<div id="status" class="status">点一下就开始，约 1 秒内出结果。</div>
<div id="list"></div>
<div class="tip" id="tip">
  <b>存到手机主屏幕，下次一点就开</b>
  <span id="tipios">iPhone：Safari 底部「分享」→「添加到主屏幕」→ 添加</span>
  <span id="tipandroid">Android：浏览器右上「⋮」→「添加到主屏幕 / 安装应用」</span>
</div>
<p class="foot">都不合适？<a href="?stay=1">直接用当前这条线路打开</a></p>
<script>
(function () {
  var ua = navigator.userAgent || '';
  var ios = document.getElementById('tipios'), and = document.getElementById('tipandroid');
  if (/iPhone|iPad|iPod/i.test(ua)) { if (and) and.style.display = 'none'; }
  else { if (ios) ios.style.display = 'none'; }
})();
var C = ${payload};
var st = document.getElementById('status');
var auto = document.getElementById('auto');
var box = document.getElementById('list');

C.forEach(function (c) {
  var b = document.createElement('button');
  b.className = 'row';
  b.innerHTML = '<b>' + c.label + '</b><span>' + (c.note || '') + '</span>';
  b.onclick = function () { st.textContent = '正在打开 ' + c.label + ' …'; location.replace(c.url); };
  box.appendChild(b);
});

function probe(url) {
  return new Promise(function (resolve) {
    var ctl = new AbortController();
    var t = setTimeout(function () { ctl.abort(); resolve(false); }, 900);
    fetch(url + (url.indexOf('?') >= 0 ? '&' : '?') + '_probe=1', { mode: 'no-cors', cache: 'no-store', signal: ctl.signal })
      .then(function () { clearTimeout(t); resolve(true); })
      .catch(function () { clearTimeout(t); resolve(false); });
  });
}

auto.onclick = function () {
  if (!C.length) { st.textContent = '电脑还没准备好任何线路，先用当前这条打开吧。'; return; }
  auto.disabled = true;
  st.textContent = '正在同时测试 ' + C.length + ' 条线路…';
  var real = C.filter(function (c) { return !c.fallback; });
  Promise.all(real.map(function (c) { return probe(c.url).then(function (ok) { return { c: c, ok: ok }; }); }))
    .then(function (rs) {
      var hit = rs.filter(function (r) { return r.ok; })[0];
      if (hit) { st.textContent = '已选中：' + hit.c.label + '，正在打开…'; location.replace(hit.c.url); return; }
      var fb = C.filter(function (c) { return c.fallback; })[0];
      st.textContent = '自动测试都没通，改用兜底线路…';
      if (fb) { location.replace(fb.url); return; }
      auto.disabled = false;
      st.textContent = '所有线路都没通，请手动选一条。';
    });
};
</script>`
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    res.end(html)
  }

  function handler(requireKey) {
    return function (req, res) {
      applyCors(req, res)
      res.__acceptGzip = /gzip/i.test(String(req.headers['accept-encoding'] || ''))
      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }
      // ---- 一屏向导：状态 / 动作 / 唯一入口 ----
      {
        const rawPath = String(req.url || '').split('?')[0]
        if (rawPath === '/api/access/jobs') {
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify({ jobs: listJobs() }))
          return
        }
        // 自身标识：端口占用者是不是"自己的旧实例"全靠它，所以既不校验 x-dsh-panel 也不校验钥匙，
        // 只回身份字段，不回任何机密（token / 钥匙 / 地址一律不出现）。
        if (rawPath === '/api/access/self' && req.method === 'GET') {
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify({
            plugin: 'dsh-web-remote',
            instanceId: instanceId,
            pid: process.pid,
            startedAt: state.startedAt,
            version: pluginVersion,
            listening: Boolean(gatewayServer && gatewayServer.listening),
          }))
          return
        }
        // 私密模式下 cards 不再下发完整钥匙，面板复制链接时需要真值：
        // 折中做法是给一个独立端点，同样要过面板校验（回环 + x-dsh-panel + 回环 Origin）。
        if (rawPath === '/api/access/key' && req.method === 'GET') {
          if (rejectPanel(req, res)) return
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify({ ok: true, key: keys && keys.value, masked: maskKey(keys && keys.value), length: String((keys && keys.value) || '').length, privateMode: !publicMode }))
          return
        }
        // 健康端点（FR-4.2）：信任规则与 /api/access/cards 一致，缺 x-dsh-panel 直接 401。
        if (rawPath === '/api/access/health' && req.method === 'GET') {
          if (rejectPanel(req, res)) return
          const dir = stateDirNow()
          const syncState = readKvSync(dir)
          const syncLive = tunnelSync ? tunnelSync.snapshot() : null
          const body = {
            ok: true,
            gateway: { host: host, port: port, listening: Boolean(gatewayServer && gatewayServer.listening), policy: policySnapshot() },
            target: { port: state.targetPort, authority: state.authority, error: state.lastDiscoverError || null },
            tunnel: { value: readTunnelValue(dir), source: resolvePrimaryDetail(dir).dir, syncedAt: syncState.at, ok: syncState.ok !== false, error: syncState.error || null },
            // workerSource：本进程实际会部署的 Worker 源码路径（仓库自带 lib/cf-worker.js 或 CF_WORKER_DIR 覆盖），
            // 排障时一眼看出「用的是哪一份源码」，也方便验收脚本断言不依赖外部目录（P1）。
            worker: { domain: readQuiet(dir, 'worker-domain.txt'), source: workerSourcePath() },
            // D5：状态目录能不能写，直接决定「部署成功但重启后回退」这个坑会不会发生，排障第一眼要看到
            stateDir: { path: dir, writable: stateDirWritable(dir) },
            health: healthSnapshot(),
            sync: {
              lastAt: syncState.at,
              value: syncState.value,
              ok: syncState.ok !== false,
              error: syncState.error || null,
              running: Boolean(syncLive && syncLive.running),
              intervalMs: syncMs,
            },
            stats: Object.assign({}, stats),
          }
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify(body))
          return
        }
        if (rawPath === '/api/access/chooser.json') {
          const chHost = String(req.headers.host || '').toLowerCase()
          Promise.resolve()
            .then(function () { return (rootPick.at && Date.now() - rootPick.at < 15000) ? null : refreshRootPick() })
            .then(function () {
              const cands = buildLiveCandidates(req, keys && keys.value).map(function (c) {
                let url = c.url
                if (url.indexOf('k=') === -1) url += (url.indexOf('?') === -1 ? '?' : '&') + 'k=' + encodeURIComponent(keys.value)
                return { id: c.id, url: url }
              })
              res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
              res.end(JSON.stringify({ candidates: cands }))
            })
            .catch(function (e) { res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: String((e && e.message) || e) })) })
          return
        }
        // F1：handler 里的 stateDir 必须与 health / tunnel-sync / instanceId 同一套（stateDirNow()），
        // 否则 DSH_HOME 自定义时 cards 读 A 目录、health 读 B 目录；更危险的是失败部署会 rm 错目录的 cf-token。
        const stateDir = stateDirNow()
        const gwPort = cfg.gateway.port
        const dirFromQuery = String((new URL('http://x' + String(req.url || ''))).searchParams.get('dir') || '')
        // ROUTE_SELECT: 按后台探测结果 302 到最快线路（?stay=1 / ?k= / ?t= 跳过；localhost 不参与）。
        // 探测在 refreshRootPick() 里每 15 s 跑一次并缓存，请求路径上不做 IO；跳过一次后 8 s 内不再跳，避免两条线路互踢。
        if ((rawPath === '/' || rawPath === '') && req.method === 'GET' && (!requireKey || authorized(req) || panelTrusted(req)) &&
            !/[?&]stay=1/.test(String(req.url || '')) && !/[?&]k=/.test(String(req.url || '')) && !/[?&]t=/.test(String(req.url || ''))) {
          const hostHeader = String(req.headers.host || '').toLowerCase()
          const accept = String(req.headers.accept || '')
          const isLocal = /^(127\.0\.0\.1|localhost|\[::1\])(:|$)/.test(hostHeader)
          const wantsHtml = !accept || accept.indexOf('text/html') >= 0
          const hop = /(?:^|;\s*)dsh-route-hop=(\d+)/.exec(String(req.headers.cookie || ''))
          const cooled = hop ? Date.now() - Number(hop[1]) < 8000 : false
          // funnel/隧道会把 Host 改写成 127.0.0.1，靠 Host 判公网不可靠；
          // 只要不是面板 API、且客户端要 HTML，就先给选路页（本机 8 秒冷却避免来回跳）。
          // 默认直达 DSH；只有显式 ?pick=1 才出现选路页（调试用）
          // 自动切线路已移除，只有显式 ?pick=1 才出现选路页（调试/演示用）。
          // 以前这里 return 之后还挂着一段「按探测结果 302 到最快线路」的代码，永远不可达；
          // 另有一段「旧实现（保留但不生效）」的 pickFastest 分支 —— 两者形似自动切线路，与产品主张
          // （四通道并列、用户自选）冲突，且让后来者误以为存在自动切换，所以整体删除。
          if (wantsHtml && !cooled && /[?&]pick=1/.test(String(req.url || ''))) {
            if (!rootPick.at || Date.now() - rootPick.at > 15000) refreshRootPick()
            const cands = buildLiveCandidates(req, keys && keys.value)
            // 候选为空也要给页面：页面自己会 fallback 到 ?stay=1，不会白屏
            serveChooser(res, cands, keys.value)
            return
          }
        }
        // ---- 卡片模型 / 阶段推进 / 配置下载 ----
        if (rawPath === '/api/access/cards' && req.method === 'GET') {
          // D1：面板 API 必须带 x-dsh-panel + 本机回环 + 回环 Origin，规则与 /api/access/health 完全一致
          if (rejectPanel(req, res)) return
          const cardsDeps = {
            stateDir: stateDir,
            // 私密模式（access.public=false）下响应体里不再出现完整钥匙：链接不带 k=，
            // 面板需要真钥匙时走独立的 /api/access/key（同样要过面板校验）。
            key: publicMode ? (keys && keys.value) : '',
            lanIp: function () { const b = lanBase(); const m = /^http:\/\/([^:]+)/.exec(b || ''); return m ? m[1] : '' },
            lanPort: Number(cfg.routes && cfg.routes.lan && cfg.routes.lan.port) || 0,
            lanListening: Boolean(cfg.routes && cfg.routes.lan && cfg.routes.lan.enabled),
            tailscale: tailscaleState(),
            cloudflare: Object.assign({}, cloudflareState(stateDir), { running: cloudflareRouteRunning(), managed: cloudflareRouteWanted() }),
            frp: Object.assign({}, (cfg.routes && cfg.routes.frp) || {}, { running: false }),
            worker: (cfg.routes && cfg.routes.worker) || {},
            // t41：listening 来自真实探测（self）而不是「调过 startRelay」
            relay: {
              port: Number(cfg.routes && cfg.routes.relay && cfg.routes.relay.port) || 41901,
              listening: relayIsUp(),
              probe: relayProbeCache.state,
              pid: relayProbeCache.pid || 0,
            },
          }
          const body = {
            ok: true,
            cards: applyCfSyncHint(buildCards(cardsDeps), stateDir),
            vendorDir: vendorDirOf(stateDir),
            // 私密模式：告诉面板「链接里没有钥匙」，复制时去 /api/access/key 取；
            // keyMasked 只用于界面上说明钥匙存在，永远不是完整值。
            privateMode: !publicMode,
            keyMasked: publicMode ? '' : maskKey(keys && keys.value),
            // 面板顶部的「网关重试中（第 N 次）」横幅读这两段；cards[] 结构保持原样不动。
            gateway: { listening: Boolean(gatewayServer && gatewayServer.listening), port: port, policy: policySnapshot() },
            health: healthSnapshot(),
          }
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify(body))
          return
        }
        if (rawPath.indexOf('/api/access/card/') === 0) {
          // D1：卡片动作能改本机状态（用已存 cf-token 重新部署 Worker），必须与 cards 同规则
          if (rejectPanel(req, res)) return
          const rest = rawPath.slice('/api/access/card/'.length)
          const seg = rest.split('/')
          const cardId = seg[0]
          const op = seg[1] || ''
          if (op === 'download') {
            const q = new URL('http://x' + String(req.url || '')).searchParams
            const out = downloadPayload(cardId, q.get('file') || '', { stateDir: stateDir, lanIp: function () {}, lanPort: cfg.routes && cfg.routes.lan && cfg.routes.lan.port, key: keys && keys.value, frp: cfg.routes && cfg.routes.frp, tailscale: tailscaleState() })
            if (!out.ok) { res.writeHead(404, { 'content-type': 'application/json' }); res.end(JSON.stringify(out)); return }
            res.writeHead(200, {
              'content-type': out.contentType,
              'content-disposition': 'attachment; filename="' + out.filename + '"',
              'cache-control': 'no-store',
            })
            res.end(out.body)
            return
          }
          let raw2 = ''
          req.on('data', function (c) { raw2 += c })
          req.on('end', function () {
            let fields = {}
            try { fields = JSON.parse(raw2 || '{}').fields || {} } catch (e) {}
            Promise.resolve()
              .then(function () { return runCardOp(cardId, fields, {
                stateDir: stateDir, cfg: cfg, keys: keys, startRelay: startRelayOnce,
                probeRelay: probeRelayPort, waitRelay: waitRelaySelf, findRelayPid: findListeningPid,
                cloudflareInstalled: cloudflareState(stateDir).installed,
                cloudflareRunning: cloudflareRouteRunning(),
                cloudflareManaged: cloudflareRouteWanted(),
                startCloudflareTunnel: startCloudflareTunnel,
              }) })
              .then(function (out) {
                if (cardId === 'relay') { try { refreshRelayProbe(true).catch(function () {}) } catch (e) {} }
                // 需要用户登录/填 token 属于"待办"，不是"报错"，一律 200 让面板按提示样式展示
                const soft = out.code === 'NEED_LOGIN' || out.code === 'NEED_CONFIG' || out.code === 'NEED_ACCOUNT' || out.code === 'NEED_RESTART'
                res.writeHead(out.ok === false && !soft ? 400 : 200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
                res.end(JSON.stringify(out))
              })
              .catch(function (e) {
                res.writeHead(500, { 'content-type': 'application/json' })
                res.end(JSON.stringify({ ok: false, code: 'CARD_OP_FAILED', message: String((e && e.message) || e) }))
              })
          })
          return
        }
        if (rawPath === '/api/access/bootstrap' && req.method === 'GET') {
          // bootstrap 在主分派之前就被处理，所以闸要在这里也下一道（与 cards/health 同规则）
          if (rejectPanel(req, res)) return
          Promise.resolve()
            // t18：bootstrap 响应里不再出现明文钥匙（以前 link 直接带 ?k=<完整 key>，等于白送）。
            // 链接只给不含钥匙的地址；面板要真钥匙时走已鉴权的 /api/access/key（同闸）。
            .then(function () { return bootstrapState({ stateDir: stateDir, port: gwPort, dir: dirFromQuery, funnelPort: rootPick.funnelPort, lanPort: (cfg.routes && cfg.routes.lan && cfg.routes.lan.enabled) ? (Number(cfg.routes.lan.port) || 0) : 0, key: '' }) })
            .then(function (body) {
              const masked = maskKey(keys && keys.value)
              const payload = Object.assign({}, body, {
                privateMode: !publicMode,
                keyMasked: masked,
                keyLength: String((keys && keys.value) || '').length,
                // 兼容：老字段 key 只回打码值（绝不回明文）
                key: masked,
              })
              res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
              res.end(JSON.stringify(payload))
            })
            .catch(function (e) { res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: String((e && e.message) || e) })) })
          return
        }
        if (rawPath.indexOf('/api/access/bootstrap/') === 0 && req.method === 'POST') {
          // 动作会真的起/停本机隧道，同样必须过面板闸
          if (rejectPanel(req, res)) return
          const act = rawPath.slice('/api/access/bootstrap/'.length)
          Promise.resolve()
            .then(function () {
              const q = new URL('http://x' + String(req.url || '')).searchParams
              return bootstrapAction(act, {
                stateDir: stateDir, port: gwPort,
                dir: q.get('dir') || '',
                mirror: q.get('mirror') || '',
                funnelPort: rootPick.funnelPort, lanPort: (cfg.routes && cfg.routes.lan && cfg.routes.lan.enabled) ? (Number(cfg.routes.lan.port) || 0) : 0, key: keys && keys.value,
              })
            })
            .then(function (out) { res.writeHead(out.ok ? 200 : 400, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(out)) })
            .catch(function (e) { res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: String((e && e.message) || e) })) })
          return
        }
      }
      // ---- Service Worker：让主屏幕打开时先用本地缓存渲染，再后台更新 ----
      if (String(req.url || '').split('?')[0] === '/sw.js') {
        const swCode = [
          "const CACHE='wr-v5';",
          "self.addEventListener('install',e=>{self.skipWaiting();e.waitUntil(caches.open(CACHE).then(c=>c.add('/').catch(()=>{})).catch(()=>{}))});",
          "self.addEventListener('activate',e=>{e.waitUntil((async()=>{const ks=await caches.keys();await Promise.all(ks.filter(k=>k!==CACHE).map(k=>caches.delete(k)));await self.clients.claim()})())});",
          "self.addEventListener('fetch',e=>{const req=e.request;if(req.method!=='GET')return;const u=new URL(req.url);if(u.origin!==location.origin)return;",
          "const isAsset=u.pathname.indexOf('/assets/')===0;",
          "const isNav=req.mode==='navigate';",
          "if(isAsset){e.respondWith((async()=>{const c=await caches.open(CACHE);const hit=await c.match(req);if(hit)return hit;const r=await fetch(req);if(r&&r.ok){try{await c.put(req,r.clone())}catch(err){}}return r})());return}",
          "if(isNav){e.respondWith((async()=>{const c=await caches.open(CACHE);try{const ctl=new AbortController();const t=setTimeout(()=>ctl.abort(),2500);const r=await fetch(req,{signal:ctl.signal});clearTimeout(t);if(r&&r.ok){try{await c.put(req,r.clone())}catch(err){}}return r}catch(err){const hit=await c.match(req);if(hit)return hit;return fetch(req)}})())}",
          "});",
        ].join('')
        res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' })
        res.end(swCode)
        return
      }
      // ---- 轻量探活端点：只证明"这条线路通"，不碰上游 ----
      if (String(req.url || '').split('?')[0] === '/__probe') {
        res.writeHead(204, { 'cache-control': 'no-store', 'access-control-allow-origin': '*' })
        res.end()
        return
      }
      // ---- /assets 内存缓存：换域名/清缓存/新设备时不必回源，直接从内存吐 ----
      if (req.method === 'GET') {
        const cp = String(req.url || '').split('?')[0]
        if (cp.indexOf('/assets/') === 0) {
          const hit = ASSET_CACHE.get(cp)
          if (hit) {
            // 命中缓存：带上 ETag，客户端再请求同一文件时直接 304（0 字节）
            const etag = hit.etag || ('"wr-' + String(hit.buf.length) + '"')
            if (String(req.headers['if-none-match'] || '') === etag) {
              res.writeHead(304, { etag: etag, 'cache-control': 'public, max-age=315360000, immutable' })
              res.end()
              return
            }
            // 缓存里可能是 gzip 过的字节：必须带上 content-encoding，否则浏览器把压缩流当 JS 解析 → 白屏
            let buf = hit.buf
            const isGzip = buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b
            const h2 = { 'content-type': hit.type, 'cache-control': 'public, max-age=315360000, immutable' }
            if (isGzip) {
              if (res.__acceptGzip) h2['content-encoding'] = 'gzip'
              else { try { buf = zlib.gunzipSync(buf) } catch (e) {} }
            }
            h2['etag'] = etag
            h2['content-length'] = String(buf.length)
            res.writeHead(200, h2)
            res.end(buf)
            return
          }
        }
      }
      // ---- 主屏幕图标 / PWA 清单 ----
      {
        const p2 = String(req.url || '').split('?')[0]
        const iconMap = { '/icon-192.png': 'icon-192.png', '/icon-512.png': 'icon-512.png', '/icon-180.png': 'icon-180.png', '/apple-touch-icon.png': 'icon-180.png', '/apple-touch-icon-precomposed.png': 'icon-180.png' }
        if (iconMap[p2]) {
          // 主屏幕图标直接用 DSH 自己的图标（上游 /apple-touch-icon.png），保持一致
          const sendFallback = function () {
            // 老布局目录只由 env（DSH_WEB_REMOTE_LEGACY_TUNNEL_DIRS）提供，代码里不再写死盘符
            const dirs2 = [stateDirNow()].concat(legacyTunnelDirs()).filter(Boolean)
            for (const d of dirs2) {
              try {
                const buf = fs.readFileSync(path.join(d, iconMap[p2]))
                res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' })
                res.end(buf)
                return
              } catch (e) {}
            }
            res.writeHead(404, { 'content-type': 'text/plain' }); res.end('no icon')
          }
          if (!state.targetPort) return sendFallback()
          const up2 = http.request({ host: cfg.dsh.host, port: state.targetPort, path: '/apple-touch-icon.png', method: 'GET', timeout: 4000 }, function (r2) {
            if (r2.statusCode !== 200) { r2.resume(); return sendFallback() }
            const chunks = []
            r2.on('data', function (c) { chunks.push(c) })
            r2.on('end', function () {
              const buf = Buffer.concat(chunks)
              if (!buf.length) return sendFallback()
              res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' })
              res.end(buf)
            })
          })
          up2.on('error', sendFallback)
          up2.on('timeout', function () { try { up2.destroy() } catch (e) {} ; sendFallback() })
          up2.end()
          return
        }
        if (p2 === '/app.webmanifest') {
          const manifest = {
            name: 'DSH web remote', short_name: 'DSH', start_url: '/?stay=1', display: 'standalone',
            background_color: '#151517', theme_color: '#151517',
            icons: [
              { src: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' },
              { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
              { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
            ],
          }
          res.writeHead(200, { 'content-type': 'application/manifest+json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify(manifest))
          return
        }
      }
      // 面板 iframe 用：插件网关自带的只读控制台（无二维码，只有可复制的地址）
      if ((req.url || '').split('?')[0] === '/console') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
        res.end(CONSOLE_HTML)
        return
      }
      const started = Date.now()
      const counter = countDown(res)
      res.on('finish', function () { access(req, res, started, counter.out, res.__gwMark) })
      let url
      try { url = new URL(req.url || '/', 'http://gw.invalid') } catch { return deny(res, 400, 'bad request') }
      const pathname = url.pathname

      if (pathname === '/ping') {
        const body = 'pong'
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'content-length': String(body.length), 'cache-control': 'no-store' })
        return res.end(body)
      }
      // t27（P1）：pair 与 auth-* 不能直接塞进 PANEL_GUARDED_PATH —— 手机用 ?k= 打开后是 cookie 鉴权、
      // peer 又不是回环，硬套面板闸会把设备配对/登录链路 401 掉。这里用「混合闸」：
      //   已授权（cookie 有效）→ 放行；未授权 → 必须过面板闸（本机回环 + x-dsh-panel + 回环 Origin）。
      // 以前这两族完全没闸，public 模式下无头就能拿到一次性交接令牌（?t=…）直接绕过钥匙。
      if (/^\/api\/access\/(pair|auth-state|auth\/)/.test(pathname) && !authorized(req) && rejectPanel(req, res)) return
      // t18：面板管理面的 6 个端点先过面板闸（回环 peer + x-dsh-panel:1 + 回环 Origin），
      // 且必须在钥匙门禁之前判定 —— 否则 public=false 时 nostHead 请求会先被 gate() 拦成「输入访问钥匙」HTML 页，
      // 拿不到结构化的 PANEL_UNAUTHORIZED（面板 API 本来就不吃访问钥匙，它只给设置页用）。
      // 只闸这些：/api/access/self 是跨实例端口探测（必须无鉴权）、/ping 是探活、
      // /api/access/auth-* 与 /api/access/pair 属于设备侧一次性登录/配对链路。
      if (PANEL_GUARDED_PATH.test(pathname) && rejectPanel(req, res)) return
      if (requireKey && gate(req, res)) return
      if (pathname === '/go') return goPage(req, res)
      if (pathname === '/api/access/routes') return accessApi(req, res, url)
      if (pathname === '/api/access/auth-state' || pathname.indexOf('/api/access/auth/') === 0) return authApi(req, res, url)
      if (pathname === '/api/access/entries' || pathname === '/api/access/pair') return entriesApi(req, res, url)
      if (pathname === '/api/access/connect') return connectApi(req, res)
      if (pathname === '/api/access/logs') return logsApi(req, res, url)
      if (pathname === '/api/access/deploy' || pathname.indexOf('/api/access/deploy/') === 0) return deployApi(req, res, url)

      if (!state.targetPort) {
        refreshTarget().then(function () {
          if (!state.targetPort) {
            if (res.headersSent) return
            res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
            res.end('dsh-web-remote: 还没找到 DSH 的监听端口（' + (state.lastDiscoverError || '探测中') + '）\n')
            return
          }
          dispatch(req, res, pathname)
        }).catch(function () {
          if (!res.headersSent) res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
          res.end('dsh-web-remote: 端口发现失败\n')
        })
        return
      }
      dispatch(req, res, pathname)
    }
  }

  // ---- 中转端口状态 -----------------------------------------------------------
  let startRelayOnce = null

  // ---- 生命周期 ---------------------------------------------------------------
  async function start() {
    await refreshTarget()
    // 兜底：插件里的任何同步异常都只影响这一次请求，绝不冒泡成进程崩溃
    const rawHandler = handler(gateEnabled)
    const server = http.createServer(function (req, res) {
      try {
        rawHandler(req, res)
      } catch (error) {
        try {
          res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
          res.end('web remote 插件内部错误：' + String((error && error.message) || error))
        } catch (e2) {}
      }
    })
    // 主网关 server 提到闭包里：健康自检、/api/access/self、/api/access/health 都要看它的真实状态
    gatewayServer = server
    state.server = server
    // 中转端口：给外部内网穿透客户端（frpc/ngrok/其它）一个稳定的本机目标。
    // 幂等：健康自检、卡片动作、重绑都会调它 —— 已经在听就原样返回，掉线才重建。
    function startRelay() {
      const rc = (cfg.routes && cfg.routes.relay) || {}
      if (cfg.routes && cfg.routes.relay && cfg.routes.relay.enabled === false) return null
      if (relayServer && relayServer.listening) return relayServer
      const relayHost = String(rc.host || '127.0.0.1')
      const relayPort = Number(rc.port) || 41901
      try {
        if (relayServer) { try { relayServer.close() } catch (e) {} }
        const rs = http.createServer(function (req, res) {
          // t41：中转端口的自报身份探针。面板/卡片动作靠它区分「本插件 relay 在听」和「别的程序占着」，
          // 所以这条路径不代理、不读状态目录，只回身份。
          try {
            if (String(req.url || '').split('?')[0] === '/__relay_probe') {
              const probeBody = JSON.stringify({ plugin: 'dsh-web-remote', role: 'relay', pid: process.pid, port: relayPort })
              res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': String(Buffer.byteLength(probeBody)) })
              res.end(probeBody)
              return
            }
          } catch (e) {}
          try { rawHandler(req, res) } catch (e) { try { res.writeHead(500); res.end('relay error') } catch (e2) {} }
        })
        rs.on('upgrade', function (req, socket, head) {
          try { rawUpgrade(req, socket, head) } catch (e) { try { socket.destroy() } catch (e2) {} }
        })
        rs.on('error', function (e) {
          relayListening = false
          // 只清掉自己这一次：旧的 server 迟到的 error 不能把新 server 的引用抹掉
          if (relayServer === rs) relayServer = null
          try { note('RELAY error ' + String((e && e.message) || e).slice(0, 90)) } catch (e2) {}
        })
        rs.listen(relayPort, relayHost, function () {
          relayListening = true
          relayEverListening = true   // 从这一刻起 relay 才算「本应一直活着」，掉线才会重绑
          health.relayListening = true
          try { note('RELAY listening ' + relayHost + ':' + relayPort) } catch (e) {}
        })
        relayServer = rs
        state.relayServer = rs
        state.servers.push(rs)
        return rs
      } catch (e) { relayListening = false; relayServer = null; return null }
    }
    startRelayOnce = startRelay
    startRelay()
    // 启动即探一次并把结果等回来：cards 首屏直接读缓存（不再现场探测，NFR-7 ≤300ms）。
    // 探测本身 ≤600ms 且只在 start() 里发生一次，不影响面板首屏路径。
    try { await refreshRelayProbe(true) } catch (e) {}

    // 同理：WS 升级路径也要兜底，插件异常不允许掀翻宿主
    const rawUpgrade = upgrade(gateEnabled)
    server.on('upgrade', function (req, socket, head) {
      try { note('UPGRADE_IN ' + String(req.url || '/').slice(0, 60) + ' target=' + state.targetPort) } catch (e) {}
      const run = function () {
        try { rawUpgrade(req, socket, head) } catch (error) {
          try { note('WS_ERROR ' + String((error && error.message) || error).slice(0, 120)) } catch (e3) {}
          try { socket.destroy() } catch (e2) {}
        }
      }
      // 启动瞬间 targetPort 还没探到：等一次发现再升级，而不是直接把 socket 丢掉
      if (!state.targetPort) {
        refreshTarget().then(run).catch(function () { try { note('WS_NO_TARGET') } catch (e) {} ; try { socket.destroy() } catch (e2) {} })
        return
      }
      run()
    })
    server.keepAliveTimeout = 65000
    server.headersTimeout = 70000
    state.servers.push(server)
    // 绑端口：先探占用者再 listen。被占（自身旧实例 / 外部进程）只记状态 + 排退避，
    // 绝不 reject —— 插件启动失败会让面板只剩 Failed to fetch（NFR-1 / 事故 R2）。
    await attemptBind()
    // listen 成功之后挂常驻 error 监听：运行时错误不能再变成未捕获异常掀翻宿主。
    server.on('error', function (error) {
      health.listening = Boolean(server.listening)
      try { note('GW error ' + String((error && error.message) || error).slice(0, 120)) } catch (e2) {}
    })
    refreshRootPick()
    const pickTimer = setInterval(function () { refreshRootPick() }, 15000)
    if (pickTimer.unref) pickTimer.unref()
    state.timers.push(pickTimer)
    const interval = setInterval(function () {
      refreshTarget().catch(function () {})
    }, Math.max(3000, Number(cfg.dsh.refreshMs) || 30000))
    if (interval.unref) interval.unref()
    state.timers.push(interval)
    const statsTimer = setInterval(function () {
      if (!stats.http && !stats.wsSessions) return
      note('STATS http=' + stats.http + ' out=' + stats.out + 'B cache-hit=' + stats.cacheHit + '/' + (stats.cacheHit + stats.cacheMiss) +
        ' poll-hit=' + stats.pollHit + '/' + stats.pollTotal +
        ' ws=' + stats.wsSessions + ' ws-up=' + stats.wsUp + 'B ws-down=' + stats.wsDown + 'B ws-raw=' + stats.wsRawDown + 'B')
    }, Math.max(10000, Number(cfg.stats.intervalMs) || 60000))
    if (statsTimer.unref) statsTimer.unref()
    state.timers.push(statsTimer)
    // 健康自检（15s）与隧道漂移同步（5s）跟网关同生共死：stop() 里一起清掉。
    startHealthLoop()
    startTunnelSyncIfNeeded()
    const listeningNow = Boolean(server.listening)
    note('gateway ' + (listeningNow ? 'listening on ' : 'unbound（等端口释放，后台重试中）') + host + ':' + port +
      ' -> ' + (state.authority || 'discovering') + ' gate=' + gateEnabled + ' key=' + keys.source +
      ' policy=' + portPolicy.state + ' attempts=' + portPolicy.attempts)
    return {
      port: port,
      host: host,
      target: state.authority,
      listening: listeningNow,
      portPolicy: policySnapshot(),
      health: healthSnapshot(),
    }
  }

  async function stop() {
    // 先停自己新增的定时器：端口退避、健康自检、隧道同步都不能在 close 之后继续跑
    clearPortRetry()
    if (healthTimer) { clearInterval(healthTimer); healthTimer = null }
    if (tunnelSync) { tunnelSync.stop(); tunnelSync = null }
    for (const timer of state.timers) { try { clearInterval(timer) } catch {} }
    state.timers.length = 0
    for (const [id, child] of Array.from(state.children.entries())) {
      try { child.stop() } catch {}
      state.children.delete(id)
    }
    await Promise.all(state.servers.map(function (server) {
      return new Promise(function (resolve) {
        try { server.close(function () { resolve() }) } catch { resolve() }
        try { server.closeAllConnections && server.closeAllConnections() } catch {}
      })
    }))
    state.servers.length = 0
    relayServer = null
    gatewayServer = null
    health.listening = false
    health.relayListening = false
    try { agent.destroy() } catch {}
  }

  return {
    host: host,
    port: port,
    instanceId: instanceId,
    stateDir: m1StateDir,
    state: state,
    stats: stats,
    // 测试与健康端点直接读这两份状态（面板横幅、/api/access/health 同源）
    portPolicy: portPolicy,
    health: health,
    start: start,
    stop: stop,
    refreshTarget: refreshTarget,
    routeList: routeList,
    // 便于脚本强制模拟掉线：getter 直接给出真实 server，脚本 server.close() 后等健康自检重绑
    get server() { return gatewayServer },
    get relayServer() { return relayServer },
    get tunnelSyncRef() { return tunnelSync },
    dropListener: function () {
      try { if (gatewayServer) gatewayServer.close() } catch (e) {}
      health.listening = false
      return healthSnapshot()
    },
    handleAccess: function (req, res) {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      return accessApi(req, res, url)
    },
    snapshot: function () {
      return {
        target: { port: state.targetPort, authority: state.authority, error: state.lastDiscoverError || null },
        stats: Object.assign({}, stats),
        routes: routeList(),
        key: { source: keys.source },
        instance: { id: instanceId, pid: process.pid, version: pluginVersion },
        gateway: { host: host, port: port, listening: Boolean(gatewayServer && gatewayServer.listening), policy: policySnapshot() },
        health: healthSnapshot(),
        sync: (tunnelSync ? tunnelSync.snapshot() : { running: false, value: readKvSync(m1StateDir).value, at: readKvSync(m1StateDir).at, ok: readKvSync(m1StateDir).ok, error: readKvSync(m1StateDir).error }),
      }
    },
  }
}

