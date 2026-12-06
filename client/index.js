// dsh-web-remote / client/index.js —— 5 张连接方式卡片
window.__ModuleLoader__.load({
  id: 'dsh-web-remote',
  factory: (require) => {
  const React = require('react')
  const h = React.createElement

  const CSS = '.wrq{border:1px solid #4b5563;border-radius:999px;width:16px;height:16px;flex:0 0 16px;display:inline-flex;align-items:center;justify-content:center;font-size:11px;opacity:.7;cursor:help;position:relative;margin-left:2px}.wrq:hover{opacity:1;border-color:#60a5fa}.wrq>span{display:none;position:absolute;right:-8px;top:22px;width:260px;padding:10px 12px;background:#1b1b20;color:#e5e7eb;border:1px solid #3a3a42;border-radius:10px;font-size:12px;line-height:1.55;z-index:9999;box-shadow:0 10px 30px rgba(0,0,0,.5);white-space:normal;text-align:left;font-weight:400}.wrq:hover>span,.wrq.open>span{display:block}'

  const S = {
    wrap: { padding: '16px', fontSize: 13, lineHeight: '20px' },
    title: { fontWeight: 700, fontSize: 15, marginBottom: 2 },
    sub: { opacity: .55, fontSize: 12, marginBottom: 14 },
    card: { border: '1px solid rgba(127,127,127,.35)', borderRadius: 12, padding: '12px 14px', marginBottom: 10 },
    // 390 宽（手机）：标题行允许换行兜底，但靠下面 name 的省略号 + 按钮/徽标 flexShrink:0
    // 保证正常情况下仍是一行，按钮不会被压扁、问号不会盖住按钮。
    // gap 取 4：390 宽下 head 可用宽度只有 ~328px（页面 16 边距 + 卡片 14 内边距），
    // 「序号 10 + 标题 133 + 临时可用 70 + 配置 Worker 93 + 问号 18」加间距刚刚好；
    // gap 8 会超 20px —— 那样标题要么被省略号截断、要么把按钮挤到第二行。
    head: { display: 'flex', alignItems: 'center', gap: 4, marginBottom: 8, flexWrap: 'wrap' },
    num: { width: 20, height: 20, flexShrink: 0, borderRadius: 6, border: '1px solid rgba(127,127,127,.45)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, opacity: .85, color: 'inherit' },
    // 标题可以缩：min-width:0 + 省略号，宁可标题显示不全，也不让整行折行/溢出
    // FR-1.6：延迟徽标必须紧贴标题（标题旁），所以 name 不能 grow —— 一旦 flex-grow，
    // 后面的徽标就会被推到行右端贴按钮。这里用 0 1 auto + maxWidth 55%：
    // 标题本身占位但在 55% 处封顶，超长才省略；徽标/毫秒自然跟在标题右边，按钮靠 marginLeft:auto 顶到最右。
    name: { fontWeight: 600, fontSize: 13.5, flex: '0 1 auto', minWidth: 0, maxWidth: '55%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
    pill: (on) => ({ marginLeft: 'auto', fontSize: 11, padding: '1px 8px', borderRadius: 999, border: '1px solid ' + (on ? '#2f9e63' : 'rgba(127,127,127,.5)'), color: on ? '#1a9c5b' : 'inherit', opacity: on ? 1 : .6 }),
    linkRow: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 },
    mono: { flex: 1, fontFamily: 'ui-monospace,Menlo,monospace', fontSize: 12, padding: '7px 9px', border: '1px solid rgba(127,127,127,.4)', borderRadius: 8, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'inherit' },
    btn: { background: '#3b82f6', color: '#fff', border: 0, borderRadius: 8, padding: '6px 12px', fontSize: 12.5, cursor: 'pointer' },
    btnSm: { background: '#3b82f6', color: '#fff', border: 0, borderRadius: 8, padding: '4px 9px', fontSize: 12, cursor: 'pointer', marginLeft: 'auto', flexShrink: 0 },
    btnBusy: { background: '#3b82f6', color: '#fff', border: 0, borderRadius: 8, padding: '4px 9px', fontSize: 12, opacity: .6, cursor: 'default', marginLeft: 'auto', flexShrink: 0 },
    btnDone: { background: 'rgba(47,158,99,.14)', color: '#1a9c5b', border: '1px solid #2f9e63', borderRadius: 8, padding: '4px 9px', fontSize: 12, cursor: 'default', marginLeft: 'auto', flexShrink: 0 },
    btnGhost: { background: 'transparent', color: 'inherit', border: '1px solid rgba(127,127,127,.45)', borderRadius: 8, padding: '5px 10px', fontSize: 12, cursor: 'pointer', opacity: .85 },
    field: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 },
    input: { flex: 1, background: 'transparent', color: 'inherit', border: '1px solid rgba(127,127,127,.4)', borderRadius: 7, padding: '5px 8px', fontSize: 12 },
    hint: { opacity: .55, fontSize: 11.5, marginTop: 6 },
    err: { color: '#f87171', fontSize: 12, marginTop: 6 },
    // 网关还没就绪时的浅色提示：这不是报错（网关会自己重试上来），所以不用红字
    offline: { opacity: .7, fontSize: 12, marginTop: 8 },
    banner: { background: 'rgba(234,179,8,.12)', border: '1px solid rgba(234,179,8,.45)', color: '#b8860b', borderRadius: 8, padding: '6px 10px', fontSize: 12, marginBottom: 10 },
    noteWarn: { color: '#b8860b', fontSize: 11.5, marginTop: 6, opacity: 1 },
  }

  // 所有基址都连不上时的统一返回：面板据此显示浅色「网关未就绪」，
  // 绝不把 `Failed to fetch` 这种原始错误甩到用户脸上（NFR-5 / FR-3.6）。
  const GATEWAY_OFFLINE = { ok: false, code: 'GATEWAY_OFFLINE', message: '网关未就绪，正在重试…' }
  const OFFLINE_RETRY_MS = 3000
  const OFFLINE_MAX = 40
  let offlineTimer = 0
  // O1：横幅倒计时只在 cards 请求成功时才会更新 —— 页面停着不动时，本地每秒减到 0 就冻住了
  //（后台其实已重试到第 19 次）。这里用两个模块级变量：最新的 policy 快照 + 上次重取时间，
  // 让 1s 计时器在倒计时归零时真的去重新取一次 cards，同时在服务端恢复后能及时收掉横幅。
  const livePolicy = { value: null }
  let lastRetryRefetchAt = 0

  // t20/F4：默认仍然回退到 41790/41791（救「网关换了端口」的场景），但两个口子让状态可见：
  //  ① URL 带 ?nofallback=1 时只走「上次成功的基址 + 同源」，用来复现「网关未就绪」；
  //  ② 命中非 savedBase 的备用基址时，面板显示一行浅色「已连接到备用基址 …」。
  const SAME_ORIGIN = (typeof location !== 'undefined' && /^https?:/.test(location.origin || '')) ? location.origin : ''
  function noFallbackRequested() {
    if (typeof location === 'undefined') return false
    var search = String(location.search || '')
    if (/[?&]nofallback=1(&|$)/.test(search)) return true
    return /[?&]nofallback=1(&|$)/.test(String(location.href || ''))
  }

  function call(path, method, body) {
    // 只认 http(s)；把上次成功的基址排在最前，避免每次都先撞死端口（一次能省 2 秒）
    var savedBase = ''
    try { savedBase = localStorage.getItem('wr_base') || '' } catch (e) {}
    const noFallback = noFallbackRequested()
    // 同源优先：面板如果本来就是网关自己发的（http://localhost:41790/），同源请求的
    // Sec-Fetch-Site 是 same-origin，不会被「跨站」闸拦；先撞 127.0.0.1:41790 反而会被
    // 判成 cross-site（localhost 与 127.0.0.1 不同站）→ 401 → 以前 call() 把 401 当数据返回，
    // 于是面板静默显示 0 张卡。DSH 页面在 5188 时同源请求会 404，再落到 41790/41791，代价很小。
    const bases = noFallback
      ? [savedBase, SAME_ORIGIN].filter(Boolean)
      : [savedBase, SAME_ORIGIN, 'http://127.0.0.1:41790', 'http://127.0.0.1:41791'].filter(Boolean)
    const seen = {}
    const list = bases.filter((b) => (seen[b] ? false : (seen[b] = 1)))
    let last = null
    let denied = null
    const at = (i) => {
      // 一个基址都没答上：折叠成结构化结果，交给 Section 显示「网关未就绪，正在重试…」。
      // 最后一个原始错误只放进 detail（给排障/日志用），message 永远是给人看的那句话。
      if (i >= list.length) {
        // 所有基址都被面板闸拒绝：这不是「网关没起来」，而是「本页不允许读管理接口」。
        // 必须明说，否则 cards 会是空数组，用户只看到一张卡都没有。
        if (denied) {
          return Promise.resolve({
            ok: false,
            code: 'PANEL_UNAUTHORIZED',
            message: '面板接口拒绝：' + (denied.reason || '需要本机直连网关'),
            detail: last ? last.message : '',
          })
        }
        return Promise.resolve(Object.assign({}, GATEWAY_OFFLINE, { detail: last ? last.message : '' }))
      }
      const init = { method: method || 'GET', headers: { 'x-dsh-panel': '1' }, cache: 'no-store' }
      // 每个基址最多等 1.2 秒：死端口不再拖住首屏
      if (typeof AbortController !== 'undefined') {
        init.signal = (function () { var ctl = new AbortController(); setTimeout(function () { try { ctl.abort() } catch (e) {} }, 1200); return ctl.signal })()
      }
      if (body) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(body) }
      return fetch(list[i] + path, init)
        .then(function (r) {
          return r.text().then(function (t) {
            var body = null
            try { body = JSON.parse(t) } catch (e2) {}
            // 面板闸拒绝不是业务数据：必须换下一个基址（同源/回环），不能把 401 当 cards=[] 渲染。
            if (!r.ok && body && body.code === 'PANEL_UNAUTHORIZED') {
              denied = body
              throw new Error('PANEL_UNAUTHORIZED')
            }
            // 4xx 但带结构化 body（code/message）时按数据返回，让"待办"提示能显示出来
            if (!r.ok && !(body && body.code)) throw new Error('HTTP ' + r.status)
            if (!body) throw new Error('HTTP ' + r.status)
            try { localStorage.setItem('wr_base', list[i]) } catch (e3) {}
            // 让 Section 知道「这次是从备用基址拿到数据的」（savedBase/同源之外的地址）
            if (list[i] !== savedBase && list[i] !== SAME_ORIGIN) {
              try { body.__fallbackBase = String(list[i]).replace(/^https?:\/\//, '') } catch (e4) {}
            }
            return body
          })
        })
        .catch((e) => {
          // 只记第一个（通常就是真正的网关），避免最后报出自定义协议的 404 误导
          if (!last) last = new Error(list[i] + ' → ' + (e && e.message ? e.message : e))
          return at(i + 1)
        })
    }
    return at(0)
  }

  function Section() {
    const [s, setS] = React.useState({ loading: true, cards: [], err: '', copying: '', open: '', fields: {}, folding: {}, msgs: {}, needAccount: {}, lat: {}, offline: 0, gateway: null, health: null, privateMode: false, keyMasked: '', fallbackBase: '', now: Date.now() })

    // 取卡片：网关一句都没答上时不报错，改成浅色「网关未就绪」+ 每 3s 自动重试（最多 40 次 ≈ 2 分钟）。
    // 40 次之后仍不通就明确让用户重启 DSH —— 再无限重试只会让人以为卡死了。
    function loadCards(attempt) {
      return call('/api/access/cards').then((d) => {
        // 面板闸拒绝：明确告诉用户「本页不能读管理接口」，不要渲染成 0 张卡的空白面板。
        if (d && d.code === 'PANEL_UNAUTHORIZED') {
          setS((p) => Object.assign({}, p, { loading: false, offline: 0, err: d.message || '面板接口拒绝：需要本机直连网关' }))
          return null
        }
        if (!d || d.code === 'GATEWAY_OFFLINE') {
          const n = Number(attempt || 0) + 1
          setS((p) => Object.assign({}, p, { loading: false, offline: n, err: '' }))
          if (n <= OFFLINE_MAX) {
            if (offlineTimer) clearTimeout(offlineTimer)
            offlineTimer = setTimeout(() => { loadCards(n) }, OFFLINE_RETRY_MS)
            if (offlineTimer && offlineTimer.unref) offlineTimer.unref()
          }
          return null
        }
        setS((p) => Object.assign({}, p, { loading: false, offline: 0, err: '', cards: d.cards || [], gateway: d.gateway || null, health: d.health || null, privateMode: d.privateMode === true, keyMasked: d.keyMasked || '', fallbackBase: d.__fallbackBase || '' }))
        ;(d.cards || []).forEach((c) => measure(c))
        return d
      }).catch((e) => setS((p) => Object.assign({}, p, { loading: false, err: (e && e.message) || String(e) })))
    }

    React.useEffect(() => { loadCards(0) }, [])

    // 重试倒计时用的本地时钟：只在「网关重试中」时每秒走一次（timer unref，退出即释放）
    const policyState = (s.gateway && s.gateway.policy && s.gateway.policy.state) || 'ok'
    React.useEffect(() => {
      if (policyState === 'ok') return   // 横幅消失后立刻停止轮询
      const timer = setInterval(() => {
        setS((p) => Object.assign({}, p, { now: Date.now() }))
        const pol = livePolicy.value
        if (!pol || pol.state === 'ok') return
        const nextAt = Number(pol.nextRetryAt) || 0
        if (nextAt <= 0) return                       // 老网关没有 nextRetryAt，别瞎轮询
        if (nextAt - Date.now() > 0) return            // 还没到点，等下一拍
        // 倒计时归零 → 真的去重新取数（1s 一次上限，避免请求风暴）
        if (Date.now() - lastRetryRefetchAt < 900) return
        lastRetryRefetchAt = Date.now()
        loadCards(0)
      }, 1000)
      if (timer && timer.unref) timer.unref()
      return () => { try { clearInterval(timer) } catch (e) {} }
    }, [policyState])

    // 每张卡探测一次延迟，给个"12ms / 超时"的小徽标
    const measure = (card) => {
      if (!card.link || !/^https?:/.test(card.link)) return
      const base = card.link.replace(/\/[^/]*$/, '').replace(/\/$/, '')
      const url = base + '/__probe'
      const t0 = Date.now()
      const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null
      const timer = ctl ? setTimeout(() => { try { ctl.abort() } catch (e) {} }, 4000) : 0
      fetch(url, { mode: 'no-cors', cache: 'no-store', signal: ctl ? ctl.signal : undefined })
        .then(() => {
          if (timer) clearTimeout(timer)
          setS((p) => Object.assign({}, p, { lat: Object.assign({}, p.lat, { [card.id]: Date.now() - t0 }) }))
        })
        .catch(() => {
          if (timer) clearTimeout(timer)
          setS((p) => Object.assign({}, p, { lat: Object.assign({}, p.lat, { [card.id]: -1 }) }))
        })
    }
    // 私密模式（access.public=false）下 cards 不再下发完整钥匙，链接里也就没有 k=；
    // 复制链接时向 /api/access/key（同样要过面板校验）取一次真值拼上，用户拿到的仍是可直接打开的地址。
    const copyLink = (card) => {
      if (!card || !card.link) return
      if (!s.privateMode || /[?&]k=/.test(card.link)) return copy(card.link)
      call('/api/access/key').then(function (r) {
        const key = r && r.key ? String(r.key) : ''
        if (!key) return copy(card.link)
        const url = card.link + (card.link.indexOf('?') < 0 ? '?' : '&') + 'k=' + encodeURIComponent(key)
        copy(url)
      }).catch(function () { copy(card.link) })
    }
    const copy = (text) => {
      try { navigator.clipboard.writeText(text) } catch (e) {}
      setS((p) => Object.assign({}, p, { copying: text }))
      setTimeout(() => setS((p) => Object.assign({}, p, { copying: '' })), 1200)
    }
    const setField = (id, key, v) => setS((p) => Object.assign({}, p, { fields: Object.assign({}, p.fields, { [id]: Object.assign({}, p.fields[id] || {}, { [key]: v }) }) }))
    const next = (card) => {
      if (card.action && card.action.terminal) return
      // 有输入项的卡片：第一次点只展开表单，不直接提交
      if ((card.fields || []).length && !(s.folding || {})[card.id]) {
        setS((p) => Object.assign({}, p, {
          folding: Object.assign({}, p.folding, { [card.id]: true }),
          msgs: Object.assign({}, p.msgs, { [card.id]: '· 粘贴 Token 后点下面按钮' }),
        }))
        return
      }
      // 主按钮永远是"把这个通道打通"；下载只是 FRP 这类真的需要文件的次要入口
      doPost(card)
    }
    const doPost = (card) => {
      setS((p) => Object.assign({}, p, { busy: card.id, msgs: Object.assign({}, p.msgs, { [card.id]: '正在执行：' + card.action.label + ' …' }) }))
      call('/api/access/card/' + card.id + '/next', 'POST', { fields: s.fields[card.id] || {} })
        .then((r) => {
          const text = r.message || (r.ok ? '已完成' : (r.code || '失败'))
          const isTodo = r.code === 'NEED_LOGIN' || r.code === 'NEED_CONFIG' || r.code === 'NEED_ACCOUNT' || r.code === 'NEED_RESTART' || r.code === 'TUNNEL_STARTING'
          if (r.code === 'NEED_ACCOUNT') setS((p) => Object.assign({}, p, { needAccount: Object.assign({}, p.needAccount, { [card.id]: true }), folding: Object.assign({}, p.folding, { [card.id]: true }) }))
          setS((p) => Object.assign({}, p, { msgs: Object.assign({}, p.msgs, { [card.id]: (r.ok ? '✓ ' : '· ') + text }), err: (r.ok || isTodo) ? '' : text }))
          if (r.loginUrl) { try { window.open(r.loginUrl, '_blank') } catch (e) {} }
          // 临时隧道启动是后台任务：5s 后自动重取卡片，成功后按钮会变成「配置 Worker」。
          if (r.code === 'TUNNEL_STARTING') setTimeout(() => { loadCards(0) }, 5000)
          return call('/api/access/cards')
        })
        .then((d) => {
          // 动作成功但网关随即掉线：保留现有卡片，走「网关未就绪」重试，不要清空列表
          if (!d || d.code === 'GATEWAY_OFFLINE') { setS((p) => Object.assign({}, p, { busy: '' })); return loadCards(0) }
          setS((p) => Object.assign({}, p, { cards: d.cards || [], gateway: d.gateway || null, health: d.health || null, privateMode: d.privateMode === true, keyMasked: d.keyMasked || '', busy: '' }))
          return null
        })
        .catch((e) => setS((p) => Object.assign({}, p, { busy: '', msgs: Object.assign({}, p.msgs, { [card.id]: '✗ ' + e.message }) })))
    }

    const kids = [h('style', { key: 'css' }, CSS)]
    // 端口被自身旧实例 / 其它进程占着时网关在后台退避重试：顶部横幅说明"不是坏了，是在等"。
    // t21：再补一句「约 Xs 后重试」—— 倒计时来自网关的 gateway.policy.nextRetryAt（面板每秒刷新本地时钟），
    // 让用户知道「还要等多久」，而不是盯着一个看不到进度的横幅。只在 state !== 'ok' 时出现，不是常驻提示。
    const policy = (s.gateway && s.gateway.policy) || null
    livePolicy.value = policy
    if (policy && policy.state !== 'ok') {
      const attempt = Number(policy.attempts) || 1
      const nextAt = Number(policy.nextRetryAt) || 0
      let text = '网关重试中（第 ' + attempt + ' 次）'
      if (nextAt > 0) {
        const nowMs = Number(s.now) || Date.now()
        const left = Math.max(0, Math.round((nextAt - nowMs) / 1000))
        text += '，约 ' + left + ' 秒后重试'
      }
      kids.push(h('div', { key: 'banner', style: S.banner }, text))
    }
    kids.push(h('div', { key: 't', style: S.title }, 'web remote'))
    kids.push(h('div', { key: 's', style: S.sub }, '复制链接后在手机浏览器打开，可「添加到主屏幕」。四条通道并列，用哪条你自己挑；标题旁的毫秒数是实测延迟。'))
    if (s.loading) kids.push(h('div', { key: 'l', style: S.hint }, '读取中…'))
    // 网关没就绪：浅色提示 + 自动重试，绝不出现 `Failed to fetch`
    if (s.offline) kids.push(h('div', { key: 'off', style: S.offline }, s.offline > OFFLINE_MAX ? '网关未就绪，请重启 DSH' : '网关未就绪，正在重试…（第 ' + s.offline + ' 次）'))
    // t20/F4：命中了非「上次成功/同源」的备用基址时，把这件事显式说出来（否则用户以为一切正常）
    if (s.fallbackBase) kids.push(h('div', { key: 'fb', style: S.offline }, '已连接到备用基址 ' + s.fallbackBase))

    s.cards.forEach((c) => {
      // 旧网关返回的卡片可能还没有 action 字段：降级成不可点，避免整页报错
      if (!c.action) c = Object.assign({}, c, { action: { label: '需更新插件', op: '', terminal: true }, fields: c.fields || [], snippet: c.snippet || '' })
      const on = c.state === 'ready' || c.state === 'running'
      const head = h('div', { key: 'h', style: S.head },
        h('span', { style: S.num }, String(c.order)),
        h('span', { style: S.name }, c.title),
        c.badge ? h('span', { style: { fontSize: 10.5, padding: '1px 6px', borderRadius: 999, background: 'rgba(47,158,99,.14)', color: '#1a9c5b', border: '1px solid rgba(47,158,99,.5)', flexShrink: 0, whiteSpace: 'nowrap' } }, c.badge) : null,
        (function () {
          const ms = (s.lat || {})[c.id]
          if (ms === undefined) return null
          const text = ms < 0 ? '超时' : ms + 'ms'
          const color = ms < 0 ? '#e05252' : (ms < 50 ? '#1a9c5b' : (ms < 200 ? '#b8860b' : '#e05252'))
          return h('span', { style: { fontSize: 11, marginLeft: 2, color: color, flexShrink: 0 } }, text)
        })(),
        h('button', {
          'data-wr': 'action',
          style: c.action.terminal ? S.btnDone : (s.busy === c.id ? S.btnBusy : S.btnSm),
          disabled: c.action.terminal || s.busy === c.id,
          onClick: () => next(c),
        }, s.busy === c.id ? '执行中…' : c.action.label),
        h('span', {
          className: 'wrq' + (s.open === c.id ? ' open' : ''),
          onClick: (e) => { e.stopPropagation(); setS((p) => Object.assign({}, p, { open: p.open === c.id ? '' : c.id })) },
        }, '?', h('span', {}, c.desc)),
      )
      const linkRow = h('div', { key: 'l', style: S.linkRow },
        h('div', { style: S.mono }, c.link || ('— ' + (c.reason || '暂无地址'))),
        c.link ? h('button', {
          style: S.btnGhost,
          title: '复制后可在手机浏览器打开，并「添加到主屏幕」',
          onClick: () => copyLink(c),
        }, s.copying === c.link ? '✓ 已复制' : '复制') : null,
      )
      const collapsed = c.action.terminal
      const showFields = !collapsed && (c.fields || []).length > 0 && Boolean((s.folding || {})[c.id])
      // Account ID 平时不显示；只有 Cloudflare 明确说读不到账号时才冒出来
      const visibleFields = (c.fields || []).filter((f) => f.key !== 'accountId' || (s.needAccount || {})[c.id])
      const fields = visibleFields.map((f) => h('div', { key: f.key, style: S.field },
        h('span', { style: { width: 96, opacity: .7, fontSize: 12 } }, f.label),
        h('input', {
          style: S.input, placeholder: f.placeholder || '', type: f.secret ? 'password' : 'text',
          value: (s.fields[c.id] || {})[f.key] || '',
          onChange: (e) => setField(c.id, f.key, e.target.value),
        }),
      ))
      const snippet = c.snippet ? h('div', { style: Object.assign({}, S.mono, { marginBottom: 8, whiteSpace: 'pre-wrap', fontFamily: 'ui-monospace,Menlo,monospace' }) }, c.snippet) : null
      // 中转卡：穿透工具小标签，点开看步骤 / 复制给 agent 的提示词
      const chips = (c.tools || []).length ? h('div', { key: 'chips', style: { display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 } },
        ...(c.tools || []).map((t) => h('button', {
          key: t.id,
          style: Object.assign({}, S.btnGhost, { fontSize: 11.5, padding: '3px 9px' }, (s.tool || {})[c.id] === t.id ? { borderColor: '#3b82f6', color: '#3b82f6' } : {}),
          onClick: () => setS((p) => Object.assign({}, p, { tool: Object.assign({}, p.tool, { [c.id]: (p.tool || {})[c.id] === t.id ? '' : t.id }) })),
        }, t.name + (t.note ? ' · ' + t.note : ''))),
      ) : null
      const openTool = (c.tools || []).find((t) => t.id === (s.tool || {})[c.id])
      const toolBox = openTool ? h('div', { key: 'tool', style: { border: '1px dashed rgba(127,127,127,.45)', borderRadius: 10, padding: '8px 10px', marginBottom: 8 } },
        ...openTool.steps.map((st, i) => h('div', { key: 'st' + i, style: { fontSize: 12, opacity: .8, marginBottom: 3 } }, (i + 1) + '. ' + st)),
        h('div', { key: 'act', style: { display: 'flex', gap: 8, marginTop: 6 } },
          h('button', { style: S.btnGhost, onClick: () => { try { window.open(openTool.docs, '_blank') } catch (e) {} } }, '打开文档'),
          h('button', { style: S.btnGhost, onClick: () => copy(openTool.prompt) }, s.copying === openTool.prompt ? '✓ 已复制' : '复制提示词'),
          h('span', { style: { fontSize: 11, opacity: .55 } }, '粘到 DSH 新会话里，让 agent 帮你配'),
        ),
      ) : null
      const line = (s.msgs || {})[c.id]
      // 可用之后折叠：只留标题 + 链接 + 复制，不再显示输入框/片段/说明
      kids.push(h('div', { key: c.id, style: S.card }, head, linkRow, chips, toolBox,
        collapsed ? null : snippet,
        showFields ? h('div', { key: 'f' },
          ...(c.guide || []).map((g, i) => h('div', { key: 'g' + i, style: { fontSize: 12, opacity: .6, marginBottom: 6 } }, g)),
          c.loginUrl ? h('div', { key: 'lg', style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 } },
            h('button', { style: S.btnGhost, onClick: () => { try { window.open(c.loginUrl, '_blank') } catch (e) {} } }, '打开 Cloudflare 创建页'),
            h('button', { style: S.btnGhost, onClick: () => copy(c.loginUrl) }, s.copying === c.loginUrl ? '✓ 已复制' : '复制链接'),
            h('span', { style: { fontSize: 11, opacity: .55 } }, '没弹出就用复制的链接'),
          ) : null,
          ...fields,
          h('button', { style: S.btn, onClick: () => doPost(c) }, '开始部署'),
        ) : null,
        (line && !c.action.terminal) ? h('div', { style: { fontSize: 12, marginTop: 4, color: /^✗/.test(line) ? '#e05252' : 'inherit', opacity: /^✓|^·/.test(line) ? .85 : 1 } }, line) : null,
        // 隧道同步失败这类提示必须一直可见（终态卡也要能报警），否则 Worker 502 时用户查不到原因
        c.note ? h('div', { style: /失效/.test(c.note) ? S.noteWarn : S.hint }, c.note) : null))
    })
    if (s.msg) kids.push(h('div', { key: 'm', style: S.hint }, s.msg))
    if (s.err) kids.push(h('div', { key: 'e', style: S.err }, s.err))
    return h('div', { style: S.wrap }, ...kids)
  }

  const apply = (ctx) => {
    ctx.slots.inject('settings.section', () => ctx.slots.register({
      name: 'settings.section',
      id: 'dsh-web-remote-settings',
      order: 23,
      label: () => '🌐 远程访问',
    }, Section))
  }
  return { name: 'dsh-web-remote', inject: ['slots'], apply }
  },
})
