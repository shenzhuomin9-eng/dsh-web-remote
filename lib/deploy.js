// dsh-web-remote / lib/deploy.js
// 一键部署 → 直接交付网址（REQUIREMENTS 12.2）：
//   依赖(能免安装就装) → 授权(需要才做) → 起线路 → 探测可达 → 交付 {url, qr, dependency, stable, nextStep}
//
// 三条设计原则：
//   1. 每一步都可解释：stage 只允许 downloading / awaiting-auth / starting / probing（面板按这四值渲染）；
//   2. 失败一律给「可执行的下一步」，不把 code 甩给用户（429 / cert.pem / 权限不足各有专门文案）；
//   3. 部署是可取消的：cancel 会停线路、清 job，不留半截状态。

import path from 'node:path'
import { INSTALL_HINTS, detectBinary, sanitize } from './auth.js'
import { installBinary, planInstall, installDir, legacyDirs } from './install.js'
import { qrPngDataUrl, qrSvg } from './qr.js'
import { probeHttp } from './support.js'

/** 面板认这四个 stage（client.cards.js DEPLOY_STAGES），别再发明新值。 */
export const DEPLOY_STAGES = ['downloading', 'awaiting-auth', 'starting', 'probing']

export const DEPLOY_DEFAULTS = {
  probeAttempts: 6,
  probeIntervalMs: 1500,
  probeTimeoutMs: 2500,
  routeStartTimeoutMs: 60000,
}

/** 哪些线路能被一键部署，各自依赖谁。lan / frp 不在其中（不需要下载，也不由插件托管安装）。 */
const DEPENDENCIES = {
  cloudflare: 'cloudflare',
  'tailnet-direct': 'tailscale',
  'tailnet-funnel': 'tailscale',
}

const PROVIDER_BIN = {
  cloudflare: { name: 'cloudflared', envVar: 'DSH_ACCESS_CONSOLE_CLOUDFLARED_BIN', versionArgs: ['--version'], portable: true, service: false },
  tailscale: { name: 'tailscale', envVar: 'DSH_ACCESS_CONSOLE_TAILSCALE_BIN', versionArgs: ['version'], portable: false, service: true },
}

function deployError(code, message, extra) {
  const error = new Error(message)
  error.code = code
  if (extra) Object.assign(error, extra)
  return error
}

function sleep(ms) {
  return new Promise(function (resolve) { const timer = setTimeout(resolve, ms); if (timer.unref) timer.unref() })
}

/** 平台无关的「加到主屏」文案（12.2 第三条）。 */
export function homeScreenGuide() {
  return {
    title: '加到主屏，之后像 App 一样一点就开',
    ios: 'Safari 打开 → 分享（方框向上箭头）→ 添加到主屏幕',
    android: 'Chrome 打开 → 右上角 ⋮ → 添加到主屏幕',
    harmony: '华为浏览器 → 菜单 → 添加到桌面',
    text: 'iPhone/iPad：Safari 打开 → 分享 → 添加到主屏幕；Android：Chrome → ⋮ → 添加到主屏幕；鸿蒙：华为浏览器 → 菜单 → 添加到桌面。',
  }
}

/**
 * 失败文案表（12.2 第四条）。每行：面板给人看的 reasonCode + 一句可执行的下一步 + 可点的动作。
 * 动作名对面板是稳定的：retry / confirm-install / install-guide / auth / cancel / open-console。
 */
export const FAILURE_TABLE = {
  INSTALL_CONFIRM_REQUIRED: {
    reasonCode: 'install-confirm',
    nextStep: '确认后我会把 cloudflared 下载到本机（不写系统目录、不提权）。点「确认下载」继续。',
    actions: ['confirm-install', 'cancel'],
  },
  INSTALL_UNSUPPORTED: {
    reasonCode: 'install-guide',
    nextStep: '这个平台没有官方便携包：按面板给的官方命令装一次（装在本机、不是手机），装好回来点「重新部署」。',
    actions: ['install-guide', 'retry'],
  },
  INSTALL_HOST_DENIED: {
    reasonCode: 'install-blocked',
    nextStep: '下载地址不在官方白名单：插件不会去下它。改装官方 cloudflared，或把 DSH_ACCESS_CONSOLE_CLOUDFLARED_BIN 指向已有二进制。',
    actions: ['install-guide'],
  },
  INSTALL_DOWNLOAD_FAILED: {
    reasonCode: 'download-failed',
    nextStep: '下载没完成：检查网络/代理后重试；也可以按官方命令手动装，装好回来点「重新部署」。',
    actions: ['retry', 'install-guide'],
  },
  INSTALL_SIZE_INVALID: {
    reasonCode: 'download-corrupt',
    nextStep: '下到的不是真二进制（多半是代理返回了错误页）：关掉代理重试，或手动安装。',
    actions: ['retry', 'install-guide'],
  },
  INSTALL_PERMISSION_DENIED: {
    reasonCode: 'permission-denied',
    nextStep: '当前用户写不了安装目录：不需要管理员——把 DSH_ACCESS_CONSOLE_BIN_DIR 指到可写目录（例如 ~/bin）再点部署。',
    actions: ['retry'],
  },
  INSTALL_NOT_EXECUTABLE: {
    reasonCode: 'not-executable',
    nextStep: '下载的文件跑不起来（杀软/沙箱拦截或平台不对）：手动安装 cloudflared，或用 DSH_ACCESS_CONSOLE_CLOUDFLARED_BIN 指定路径。',
    actions: ['retry', 'install-guide'],
  },
  INSTALL_GUIDE: {
    reasonCode: 'needs-install',
    nextStep: '先装 Tailscale（官方安装器，需要系统服务；插件不会代装、不提权）。装好登录后再回来点部署。',
    actions: ['install-guide'],
  },
  AUTH_REQUIRED: {
    reasonCode: 'needs-auth',
    nextStep: '还差一步授权：打开面板里的授权链接完成登录，回到这里点「继续部署」。',
    actions: ['auth', 'retry'],
  },
  CERT_MISSING: {
    reasonCode: 'needs-auth',
    nextStep: '缺 cloudflared 的 cert.pem（named tunnel 必需）：先点「授权 Cloudflare」完成一次登录，再部署。',
    actions: ['auth'],
  },
  RATE_LIMITED: {
    reasonCode: 'rate-limited',
    nextStep: 'Cloudflare 限流（429）：等 1–2 分钟会自动重试，或先用局域网入口顶着。',
    actions: ['retry'],
  },
  ROUTE_DEP_MISSING: {
    reasonCode: 'needs-install',
    nextStep: '这台机器还没装好依赖：按面板的安装指引装一次（装在本机，不是手机），回来点「重新部署」。',
    actions: ['install-guide', 'retry'],
  },
  ROUTE_TIMEOUT: {
    reasonCode: 'start-timeout',
    nextStep: 'cloudflared 30 秒内没拿到域名：常见原因是代理拦了 QUIC——把 routes.cloudflare.protocol 改成 http2 再点部署。',
    actions: ['retry'],
  },
  ROUTE_CHILD_EXIT: {
    reasonCode: 'process-exited',
    nextStep: '进程起来又退了：看「详情」最后几行；多半是 429 或端口被占。改好再点「重新部署」。',
    actions: ['retry'],
  },
  ADDRESS_UNKNOWN: {
    reasonCode: 'address-unknown',
    nextStep: '线路起来了但地址还没回填：等 5 秒点「继续部署」，或看线路详情里 cloudflared 的输出。',
    actions: ['retry'],
  },
  PROBE_TIMEOUT: {
    reasonCode: 'timeout',
    nextStep: '地址已生成但探测超时：等 10 秒再点「继续部署」；手机侧也确认没开「限制后台网络」。',
    actions: ['retry'],
  },
  DNS_POLLUTION: {
    reasonCode: 'dns-pollution',
    nextStep: '域名解析不了（*.trycloudflare.com / *.ts.net 在部分地区被污染）：挂上代理再试，或改用局域网入口。',
    actions: ['retry'],
  },
  DEPLOY_UNSUPPORTED: {
    reasonCode: 'unsupported',
    nextStep: '这条线路不走一键部署：在卡片里直接启用；frp/VPS 需要你填自己的 server 与 token。',
    actions: ['open-console'],
  },
  DEPLOY_IN_PROGRESS: {
    reasonCode: 'in-progress',
    nextStep: '已经在部署了：等它跑完，或点「取消部署」再来一次。',
    actions: ['cancel'],
  },
  DEPLOY_CANCELLED: {
    reasonCode: 'cancelled',
    nextStep: '已取消（线路已停、没有残留进程）。点「重新部署」可以再来一次。',
    actions: ['retry'],
  },
  UNKNOWN_ROUTE: {
    reasonCode: 'unknown-route',
    nextStep: '没有这条线路：刷新面板，或检查配置里 routes 的 id。',
    actions: ['retry'],
  },
  DEPLOY_FAILED: {
    reasonCode: 'failed',
    nextStep: '这次没成功：点「详情」看最后一行原因，再点「重新部署」。',
    actions: ['retry'],
  },
}

/** 把任意错误翻成面板能用的 {code, reasonCode, nextStep}。 */
export function failureOf(code, context) {
  const opts = context || {}
  const raw = String(code || 'DEPLOY_FAILED')
  let key = raw
  const message = String(opts.detail || '')
  if (!FAILURE_TABLE[key]) {
    if (/429|rate.?limit|too many requests/i.test(message)) key = 'RATE_LIMITED'
    else if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(message)) key = 'DNS_POLLUTION'
    else if (/EACCES|EPERM|permission/i.test(message)) key = 'INSTALL_PERMISSION_DENIED'
    else if (/timeout/i.test(message)) key = 'PROBE_TIMEOUT'
    else key = 'DEPLOY_FAILED'
  }
  const row = FAILURE_TABLE[key]
  return {
    code: key,
    reasonCode: row.reasonCode,
    nextStep: typeof row.nextStep === 'function' ? row.nextStep(opts) : row.nextStep,
    actions: row.actions.slice(),
  }
}

function failureResult(code, context) {
  const opts = context || {}
  const verdict = failureOf(code, opts)
  return {
    ok: false,
    code: verdict.code,
    reasonCode: verdict.reasonCode,
    url: null,
    qr: null,
    dependency: opts.dependency || null,
    stable: false,
    nextStep: verdict.nextStep,
    actions: verdict.actions,
    detail: String(opts.detail || '').slice(0, 400),
    install: opts.plan || null,
    auth: opts.authUrl ? { provider: opts.provider || '', url: opts.authUrl } : null,
    steps: opts.steps || [],
    tookMs: opts.tookMs || 0,
  }
}

function probeReason(error) {
  const code = String((error && error.code) || '')
  const message = String((error && error.message) || '')
  if (code === 'PROBE_TIMEOUT') return 'PROBE_TIMEOUT'
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'DNS_POLLUTION'
  if (/HTTP 429/.test(message)) return 'RATE_LIMITED'
  if (code === 'PROBE_STATUS') return 'PROBE_TIMEOUT'
  return 'DEPLOY_FAILED'
}

/**
 * 部署服务。options:
 *   config, logger, routes(registry), auth(authManager), handoff, probe, binDir,
 *   install:{ planInstall, installBinary }, defaults?
 */
// ---- p20：面板契约的固定枚举与单线路状态视图 --------------------------------
// docs/panel.md §11 / docs/deploy-api.md：failureCode 只有这六个值，面板据此出人话。
export const FAILURE_CODES = ['RATE_LIMITED', 'NEEDS_AUTH', 'NOT_INSTALLED', 'PORT_CONFLICT', 'PERMISSION', 'UNKNOWN']
export const STATUS_STAGES = ['idle', 'downloading', 'awaiting-auth', 'starting', 'probing', 'ready', 'failed']

/** 内部错误码 → 面板固定的 6 个 failureCode（未知一律 UNKNOWN，绝不把内部码漏给面板）。 */
export function failureCodeOf(code) {
  const raw = String(code || '').toUpperCase()
  if (!raw) return ''
  if (raw === 'DEPLOY_CANCELLED') return ''
  if (/RATE_LIMITED|TOO_MANY|429/.test(raw)) return 'RATE_LIMITED'
  if (/AUTH|CERT|LOGIN|NEEDS_LOGIN/.test(raw)) return 'NEEDS_AUTH'
  if (/INSTALL|DEP_MISSING|DOWNLOAD|NOT_FOUND_BIN|UNSUPPORTED|DEPENDENC/.test(raw)) return 'NOT_INSTALLED'
  if (/PORT_BUSY|PORT_CONFLICT|EADDRINUSE/.test(raw)) return 'PORT_CONFLICT'
  if (/PERMISSION|EACCES|EPERM/.test(raw)) return 'PERMISSION'
  return 'UNKNOWN'
}

export function createDeployService(options) {
  const opts = options || {}
  const config = opts.config || {}
  const logger = opts.logger || { info: function () {}, warn: function () {}, error: function () {} }
  const routes = opts.routes
  const auth = opts.auth || null
  const handoff = opts.handoff || null
  const probe = opts.probe || probeHttp
  const install = opts.install || { planInstall: planInstall, installBinary: installBinary }
  const defaults = Object.assign({}, DEPLOY_DEFAULTS, opts.defaults || {})
  const binDir = opts.binDir || installDir()
  // 依赖探测可注入（测试用桩；生产走 detectDependency）。
  const detectDependencyImpl = typeof opts.detect === 'function' ? opts.detect : detectDependency

  const jobs = new Map()
  const last = new Map()
  let seq = 0

  function log(level, message) {
    const fn = logger[level] || logger.info
    if (typeof fn === 'function') fn.call(logger, 'deploy', message)
  }

  function jobView(routeId) {
    const job = jobs.get(routeId)
    if (!job) return null
    return { stage: job.stage, detail: job.detail, cancelable: job.cancelable !== false, startedAt: job.startedAt }
  }

  function jobsView() {
    const out = {}
    for (const [id, job] of jobs) out[id] = { stage: job.stage, detail: job.detail, cancelable: job.cancelable !== false, startedAt: job.startedAt }
    return out
  }

  function lastView() {
    const out = {}
    for (const [id, value] of last) out[id] = value
    return out
  }

  function setStage(routeId, ctx, stage, detail) {
    if (ctx.cancelled) throw deployError('DEPLOY_CANCELLED', '部署已取消')
    const job = jobs.get(routeId)
    if (job) {
      job.stage = DEPLOY_STAGES.indexOf(stage) >= 0 ? stage : job.stage
      job.detail = String(detail || '')
    }
    ctx.steps.push({ stage: stage, detail: String(detail || ''), at: Date.now() })
    return job
  }

  async function detectDependency(provider) {
    const spec = PROVIDER_BIN[provider]
    if (!spec) return { found: false, path: null, version: '', origin: null }
    const dirs = [binDir].concat(legacyDirs().filter(function (dir) { return dir !== binDir }))
    for (const dir of dirs) {
      // 目录里可能有半截文件/别的平台产物：探测失败按「没装」处理，绝不把 spawn 异常抛给面板。
      let found = null
      try { found = await detectBinary({ name: spec.name, envVar: spec.envVar, binDir: dir, versionArgs: spec.versionArgs }) } catch { found = null }
      if (found && found.found) return found
    }
    return { found: false, path: null, version: '', origin: null }
  }

  async function planInstallFor(provider) {
    try {
      // plan 只回答「可以怎么装」，不应该为了一个可选的文件大小去 HEAD github.com：
      // 网络慢/被代理拦截时，这一步会把 /api/access/deploy/plan 拖过 20s（全量跑测里实测过）。
      // 真正的下载路径 installBinary() 仍会自己探测大小并做 content-length 校验。
      return await install.planInstall({ provider: provider, dir: binDir, head: false })
    } catch (error) {
      return { provider: provider, supported: false, method: 'guide', reasonCode: 'INSTALL_UNSUPPORTED', note: sanitize(error.message) }
    }
  }

  async function plan(routeId) {
    const provider = DEPENDENCIES[routeId]
    if (!provider) {
      return {
        routeId: routeId,
        deployable: false,
        dependency: null,
        code: 'DEPLOY_UNSUPPORTED',
        nextStep: failureOf('DEPLOY_UNSUPPORTED', {}).nextStep,
      }
    }
    const dep = await detectDependencyImpl(provider)
    const spec = PROVIDER_BIN[provider]
    const installPlan = dep.found ? null : await planInstallFor(provider)
    return {
      routeId: routeId,
      deployable: true,
      dependency: {
        name: spec.name,
        provider: provider,
        kind: spec.service ? 'system-service' : 'binary',
        installed: dep.found === true,
        path: dep.path || null,
        version: dep.version || '',
        origin: dep.origin || null,
        portable: spec.portable === true,
        installUrl: (INSTALL_HINTS[provider] || {}).url || null,
        installCommands: (INSTALL_HINTS[provider] || {}).commands || null,
        installNote: (INSTALL_HINTS[provider] || {}).note || null,
      },
      install: installPlan,
      needsConfirm: Boolean(installPlan && installPlan.supported),
      nextStep: dep.found
        ? '依赖就绪，可以直接部署'
        : (installPlan && installPlan.supported
          ? '可以免安装：确认后把 ' + installPlan.asset + ' 下到 ' + installPlan.dir
          : '需要先按官方命令安装 ' + spec.name),
    }
  }

  async function ensureAuth(provider) {
    if (!auth) return { ok: true, skipped: true }
    let snapshot = null
    try { snapshot = auth.providerSnapshot(provider) } catch (error) { return { ok: false, code: 'AUTH_REQUIRED', detail: error.message } }
    if (snapshot && snapshot.state === 'ready') return { ok: true, state: 'ready', snapshot: snapshot }
    if (snapshot && snapshot.state === 'not-installed') return { ok: false, code: provider === 'tailscale' ? 'INSTALL_GUIDE' : 'CERT_MISSING', snapshot: snapshot }
    try {
      await auth.begin(provider, {})
    } catch (error) {
      return { ok: false, code: error.code || 'AUTH_REQUIRED', detail: sanitize(error.message), snapshot: snapshot }
    }
    const after = auth.providerSnapshot(provider)
    if (after && after.state === 'ready') return { ok: true, state: 'ready', snapshot: after }
    return { ok: false, code: 'AUTH_REQUIRED', authUrl: after && after.authUrl ? after.authUrl : null, snapshot: after }
  }

  async function run(routeId, route, options, ctx) {
    const settings = options || {}
    const provider = DEPENDENCIES[routeId]
    const steps = ctx.steps
    const startedAt = Date.now()

    // 1) 依赖：能免安装就装，不能就引导
    setStage(routeId, ctx, 'downloading', '检查 ' + PROVIDER_BIN[provider].name)
    let dep = await detectDependencyImpl(provider)
    let installed = null
    if (!dep.found) {
      if (provider === 'tailscale') {
        const hint = INSTALL_HINTS.tailscale
        log('info', routeId + ' 缺 tailscale，给安装引导')
        const result = failureResult('INSTALL_GUIDE', {
          steps: steps, tookMs: Date.now() - startedAt,
          dependency: { name: 'tailscale', kind: 'system-service', installed: false, portable: false, installUrl: hint.url, installCommands: hint.commands, installNote: hint.note },
        })
        result.install = { provider: 'tailscale', method: 'guide', url: hint.url, commands: hint.commands, note: hint.note }
        last.set(routeId, result)
        return result
      }
      const installPlan = await planInstallFor(provider)
      if (!installPlan.supported) {
        const result = failureResult('INSTALL_UNSUPPORTED', { steps: steps, plan: installPlan, tookMs: Date.now() - startedAt })
        last.set(routeId, result)
        return result
      }
      if (settings.confirmDownload !== true && settings.confirm !== true) {
        log('info', routeId + ' 待确认下载 ' + installPlan.url)
        const result = failureResult('INSTALL_CONFIRM_REQUIRED', { steps: steps, plan: installPlan, tookMs: Date.now() - startedAt })
        last.set(routeId, result)
        return result
      }
      setStage(routeId, ctx, 'downloading', installPlan.asset + ' → ' + installPlan.dir)
      installed = await install.installBinary({
        plan: installPlan,
        confirm: true,
        hosts: settings.downloadHosts,
        allowHttp: settings.downloadAllowHttp === true,
        onProgress: function (received, total) {
          if (ctx.cancelled) return
          const percent = total ? Math.round((received / total) * 100) : null
          const job = jobs.get(routeId)
          if (job) job.detail = installPlan.binary + (percent === null ? ' 下载中' : ' 下载中 ' + percent + '%')
        },
      })
      log('info', routeId + ' 便携安装完成 ' + installed.path + ' ' + installed.version)
      dep = { found: true, path: installed.path, version: installed.version, origin: 'portable' }
    }

    const dependency = {
      name: PROVIDER_BIN[provider].name,
      kind: PROVIDER_BIN[provider].service ? 'system-service' : 'binary',
      installed: true,
      path: dep.path || null,
      version: dep.version || '',
      origin: dep.origin || null,
      portable: installed !== null,
      note: installed ? '插件已放到 ' + path.dirname(installed.path) + '（不写系统目录、不提权）' : '使用本机已有的 ' + PROVIDER_BIN[provider].name,
    }

    // 2) 授权：quick tunnel 不需要登录；tailscale / named tunnel 需要
    const wantsNamed = Boolean(settings.hostname)
    const needsAuth = provider === 'tailscale' || wantsNamed
    if (needsAuth) {
      setStage(routeId, ctx, 'awaiting-auth', '检查授权状态')
      const verdict = await ensureAuth(provider)
      if (!verdict.ok) {
        const code = verdict.code === 'AUTH_REQUIRED' ? (wantsNamed ? 'CERT_MISSING' : 'AUTH_REQUIRED') : verdict.code
        const result = failureResult(code, {
          steps: steps, dependency: dependency, detail: verdict.detail || '',
          authUrl: verdict.authUrl, provider: provider, tookMs: Date.now() - startedAt,
        })
        result.auth = result.auth || { provider: provider, url: (verdict.snapshot && verdict.snapshot.authUrl) || null }
        last.set(routeId, result)
        return result
      }
    }

    // 3) 起线路
    setStage(routeId, ctx, 'starting', '启动 ' + route.title)
    try {
      await Promise.race([
        Promise.resolve().then(function () { return settings.hostname ? route.start({ hostname: settings.hostname }) : route.start() }),
        sleep(defaults.routeStartTimeoutMs).then(function () { throw deployError('ROUTE_TIMEOUT', '启动超过 ' + defaults.routeStartTimeoutMs + 'ms') }),
      ])
    } catch (error) {
      const result = failureResult(error.code || 'ROUTE_CHILD_EXIT', { steps: steps, dependency: dependency, detail: sanitize(error.message), tookMs: Date.now() - startedAt })
      last.set(routeId, result)
      return result
    }
    if (ctx.cancelled) throw deployError('DEPLOY_CANCELLED', '部署已取消')

    // 4) 探测可达（quick tunnel 的 DNS 会滞后，按间隔重试）
    setStage(routeId, ctx, 'probing', '探测可达性')
    let ms = null
    let lastError = null
    let entryUrl = null
    for (let attempt = 0; attempt < defaults.probeAttempts; attempt++) {
      if (ctx.cancelled) throw deployError('DEPLOY_CANCELLED', '部署已取消')
      try { entryUrl = route.entryUrl() } catch { entryUrl = null }
      let probeUrl = null
      try { probeUrl = route.probeUrl() } catch { probeUrl = null }
      if (!probeUrl) {
        lastError = deployError('ADDRESS_UNKNOWN', '线路还没有可探测地址')
      } else {
        try {
          ms = await probe(probeUrl, defaults.probeTimeoutMs)
          lastError = null
          break
        } catch (error) {
          lastError = error
        }
      }
      if (attempt < defaults.probeAttempts - 1) await sleep(defaults.probeIntervalMs)
    }
    let finalUrl = null
    try { finalUrl = route.entryUrl() } catch { finalUrl = null }
    if (lastError || !finalUrl) {
      const code = lastError ? probeReason(lastError) : 'ADDRESS_UNKNOWN'
      const result = failureResult(code, { steps: steps, dependency: dependency, detail: sanitize((lastError && lastError.message) || ''), tookMs: Date.now() - startedAt })
      last.set(routeId, result)
      return result
    }

    // 5) 交付
    const dynamic = route.addressDynamic === true
    const guide = homeScreenGuide()
    const result = {
      ok: true,
      routeId: routeId,
      url: finalUrl,
      qr: { svg: qrSvg(finalUrl, { scale: 5 }), pngDataUrl: qrPngDataUrl(finalUrl, { scale: 5 }) },
      dependency: dependency,
      stable: !dynamic,
      stability: dynamic
        ? { stable: false, level: 'dynamic', text: '地址会变：由插件自动维护，重启后自动更新，无需你手动改' }
        : { stable: true, level: 'stable', text: '地址固定，重启后不变' },
      nextStep: guide.text,
      homeScreen: guide,
      note: dynamic
        ? '此地址由插件自动维护，重启后自动更新，无需你手动改；*.trycloudflare.com 在部分地区 DNS 污染，打不开就把代理开成全局。'
        : '这条线路走你自己的网络，地址固定。',
      mode: wantsNamed ? 'named' : (provider === 'cloudflare' ? 'quick' : 'serve'),
      probeMs: ms,
      tookMs: Date.now() - startedAt,
      steps: steps,
    }
    setStage(routeId, ctx, 'probing', '完成')
    last.set(routeId, result)
    log('info', routeId + ' 部署完成 ' + finalUrl + ' probe=' + ms + 'ms took=' + result.tookMs + 'ms')
    return result
  }

  async function deploy(routeId, options) {
    const settings = options || {}
    const id = String(routeId || '').trim()
    const registered = routes && typeof routes.list === 'function'
      ? routes.list().some(function (item) { return item.id === id })
      : false
    // 先分清「线路在但不支持一键部署」和「根本没这条线路」，两种给不同文案。
    if (!registered && ['lan', 'frp'].indexOf(id) < 0) return failureResult('UNKNOWN_ROUTE', { detail: '没有这条线路：' + id })
    if (!DEPENDENCIES[id]) return failureResult('DEPLOY_UNSUPPORTED', { detail: id + ' 不走一键部署' })
    const route = routes && typeof routes.get === 'function' ? routes.get(id) : null
    if (!route) return failureResult('UNKNOWN_ROUTE', { detail: '没有这条线路：' + id })
    // 一键部署 = 启用这条线路：否则 route.enabled() 会把 entryUrl()/probeUrl() 置空，
    // 隧道明明起来了却「线路还没有可探测地址」（实测踩到）。与 p13 的开关语义保持一致。
    const routeCfg = config.routes && config.routes[id]
    if (routeCfg && typeof routeCfg === 'object' && 'enabled' in routeCfg && routeCfg.enabled !== true) {
      routeCfg.enabled = true
      log('info', id + ' 部署时自动启用该线路（config.routes.' + id + '.enabled = true）')
    }
    if (jobs.has(id)) {
      const result = failureResult('DEPLOY_IN_PROGRESS', {})
      result.job = jobView(id)
      return result
    }
    const ctx = { cancelled: false, steps: [], id: 'dep-' + (++seq), startedAt: Date.now() }
    jobs.set(id, { stage: 'downloading', detail: '准备中', cancelable: true, startedAt: ctx.startedAt, ctx: ctx })
    try {
      return await run(id, route, settings, ctx)
    } catch (error) {
      const result = failureResult(error.code || 'DEPLOY_FAILED', { steps: ctx.steps, detail: sanitize(error.message), tookMs: Date.now() - ctx.startedAt })
      last.set(id, result)
      return result
    } finally {
      jobs.delete(id)
    }
  }

  async function cancel(routeId) {
    const id = String(routeId || '').trim()
    const job = jobs.get(id)
    if (job && job.ctx) job.ctx.cancelled = true
    jobs.delete(id)
    const route = routes && typeof routes.get === 'function' ? routes.get(id) : null
    if (route && typeof route.stop === 'function') {
      try { await route.stop() } catch (error) { log('warn', id + ' 取消时停线路失败 ' + sanitize(error.message)) }
    }
    const result = failureResult('DEPLOY_CANCELLED', {})
    last.set(id, result)
    log('info', id + ' 部署已取消')
    return { ok: true, cancelled: true, routeId: id, result: result, jobs: jobsView(), last: lastView() }
  }

  return {
    defaults: defaults,
    binDir: binDir,
    stages: DEPLOY_STAGES,
    deployable: Object.keys(DEPENDENCIES),
    deploy: deploy,
    cancel: cancel,
    plan: plan,
    jobs: jobsView,
    last: lastView,
    jobFor: function (routeId) { return jobView(String(routeId || '')) },
    /** p20 契约视图：单条线路的 { stage, detail, failureCode, url, qr, dependency, stable, nextStep }。 */
    status: function (routeId) {
      const id = String(routeId || '')
      const job = jobs.get(id)
      const result = last.get(id) || null
      if (job) {
        return {
          route: id,
          stage: DEPLOY_STAGES.indexOf(job.stage) >= 0 ? job.stage : 'downloading',
          detail: String(job.detail || ''),
          failureCode: '',
          url: null,
          qr: null,
          dependency: PROVIDER_BIN && PROVIDER_BIN[id] ? id : null,
          stable: false,
          nextStep: '进行中：不需要你再点别的，进度会自动更新',
          cancelable: job.cancelable !== false,
          startedAt: job.startedAt,
        }
      }
      if (result) {
        // 取消不是失败：状态回 idle，面板可以重新点部署
        if (result.code === 'DEPLOY_CANCELLED') {
          return { route: id, stage: 'idle', detail: '已取消，可重新部署', failureCode: '', url: null, qr: null, dependency: null, stable: false, nextStep: '点「一键部署」重新开始', cancelable: false }
        }
        if (result.ok === true) {
          return {
            route: id,
            stage: 'ready',
            detail: '已就绪：' + String(result.url || ''),
            failureCode: '',
            url: result.url || null,
            qr: result.qr || null,
            dependency: result.dependency || null,
            stable: result.stable === true,
            nextStep: result.nextStep || '',
            cancelable: false,
            probeMs: result.probeMs === undefined ? null : result.probeMs,
          }
        }
        return {
          route: id,
          stage: 'failed',
          detail: String(result.detail || result.nextStep || '部署失败'),
          failureCode: failureCodeOf(result.code) || 'UNKNOWN',
          url: null,
          qr: null,
          dependency: result.dependency || null,
          stable: false,
          nextStep: result.nextStep || '',
          cancelable: false,
          actions: Array.isArray(result.actions) ? result.actions : [],
        }
      }
      return { route: id, stage: 'idle', detail: '还没部署过', failureCode: '', url: null, qr: null, dependency: null, stable: false, nextStep: '点「一键部署」开始', cancelable: false }
    },
    failureFor: function (routeId) {
      const value = last.get(String(routeId || ''))
      return value && value.ok !== true && value.code ? value.code : ''
    },
    snapshot: function () {
      return {
        generatedAt: Date.now(),
        binDir: binDir,
        stages: DEPLOY_STAGES,
        deployable: Object.keys(DEPENDENCIES),
        jobs: jobsView(),
        last: lastView(),
        homeScreen: homeScreenGuide(),
      }
    },
    async dispose() {
      for (const [id, job] of jobs) {
        if (job.ctx) job.ctx.cancelled = true
        jobs.delete(id)
      }
    },
  }
}

