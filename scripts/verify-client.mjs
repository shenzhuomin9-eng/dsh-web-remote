// dsh-web-remote / scripts/verify-client.mjs
// 面板本体（client/index.js）的离线验收：不联网、不起进程、不开浏览器。
//
// 上一版是历史脚本：它按包根去找 client.panel.js / client.sheet.js / client.cards.js … 等
// 早已被合并掉的 chunk，HEAD 里只有 client/index.js，于是读文件阶段就 ENOENT（整脚本跑不动）。
// 现在入口已经收敛成单文件（module loader + 一个 Section 组件），所以改成两层验收：
//   A. 静态结构：loader id / inject / settings.section 注册 / 关键渲染路径 / 不该出现的东西
//   B. 真跑一遍：用 node:vm 把 client/index.js 当模块加载（给一个 30 行的 React 桩），
//      拿到 apply() 真正注册的组件，再用夹具 state 渲染出视图树，逐项断言展开/折叠/徽标/提示。
// 这样断言的是「面板真的会这样渲染」，而不是「源码里有这串字」。
//   node scripts/verify-client.mjs  → 全过 exit 0；任一失败 exit 1。
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const entry = path.join(root, 'client', 'index.js')
const src = readFileSync(entry, 'utf8')

let pass = 0
let skipped = 0
let fail = 0
const chk = (name, ok, extra) => {
  ok ? pass++ : fail++
  console.log((ok ? 'ok   ' : 'FAIL ') + name + (extra ? '  [' + String(extra).slice(0, 130) + ']' : ''))
}

// ---------------------------------------------------------------- A. 静态结构
chk('入口是单文件 module loader（id=dsh-web-remote）',
  src.indexOf('window.__ModuleLoader__.load({') >= 0 && /id:\s*'dsh-web-remote'/.test(src),
  'loader=' + (src.indexOf('__ModuleLoader__.load') >= 0) + ' id=' + /id:\s*'dsh-web-remote'/.test(src))
chk('声明 inject: [\'slots\'] 并导出 apply',
  src.indexOf("inject: ['slots']") >= 0 && /const apply = \(ctx\) =>/.test(src), 'slots+apply')
chk('注册 settings.section（id=dsh-web-remote-settings，order:23）',
  src.indexOf("ctx.slots.inject('settings.section'") >= 0 && src.indexOf("name: 'settings.section'") >= 0 && /order:\s*23/.test(src),
  'order=' + (/'settings\.section',[\s\S]{0,160}?order:\s*(\d+)/.exec(src) || [])[1])
chk('分区标题含「远程访问」', /label:\s*\(\)\s*=>\s*'[^']*远程访问'/.test(src),
  (/label:\s*\(\)\s*=>\s*'([^']*)'/.exec(src) || [])[1])
chk('渲染入口是 cards.forEach（不是写死的四段 JSX）', src.indexOf('s.cards.forEach(') >= 0, 'forEach')
chk('call() 基址顺序：41790 在 41791 之前',
  src.indexOf("'http://127.0.0.1:41790'") >= 0 &&
  src.indexOf("'http://127.0.0.1:41790'") < src.indexOf("'http://127.0.0.1:41791'"),
  '41790<' + (src.indexOf("'http://127.0.0.1:41790'") < src.indexOf("'http://127.0.0.1:41791'")))
chk('t46 同源基址排在 41790 之前（localhost 面板不会被 localhost↔127.0.0.1 的 cross-site 401 卡死）',
  src.indexOf('[savedBase, SAME_ORIGIN,') >= 0 &&
  src.indexOf('[savedBase, SAME_ORIGIN,') < src.indexOf("'http://127.0.0.1:41790'"),
  'same-origin<' + (src.indexOf('[savedBase, SAME_ORIGIN,') < src.indexOf("'http://127.0.0.1:41790'")))
chk('t46 面板 401 不再被当成业务数据渲染成 0 张卡（有 PANEL_UNAUTHORIZED 分支）',
  src.indexOf("d.code === 'PANEL_UNAUTHORIZED'") >= 0 && src.indexOf("code: 'PANEL_UNAUTHORIZED'") >= 0,
  'panel-401-handled')
chk('S.head 用 flexWrap 兜底窄屏（390 宽不挤爆）', /head:\s*\{[^}]*flexWrap:\s*'wrap'/.test(src),
  /head:\s*\{[^}]*flexWrap:\s*'([^']*)'/.exec(src) ? RegExp.$1 : 'none')
chk('不再有下载调用的残留（/download、downloadPayload）',
  src.indexOf('/download') < 0 && src.indexOf('downloadPayload') < 0, 'no-download')
chk('没有「存到主屏幕」这种常驻提示（只在复制按钮的 title/sub 文案里出现「添加到主屏幕」）',
  src.indexOf('存到主屏幕') < 0 &&
  src.split('\n').filter((l) => l.indexOf('添加到主屏幕') >= 0).every((l) => /title:|S\.sub/.test(l)),
  '存到主屏幕=' + (src.indexOf('存到主屏幕') >= 0))
chk('失败文案是「网关未就绪」而不是原始 fetch 错误',
  src.indexOf('网关未就绪，正在重试') >= 0 && src.indexOf("code: 'GATEWAY_OFFLINE'") >= 0, 'GATEWAY_OFFLINE')
chk('Failed to fetch 只出现在注释里（没有直接展示给用户的路径）',
  src.split('\n').filter((l) => l.indexOf('Failed to fetch') >= 0).every((l) => /^\s*(\/\/|\*|\/\*)/.test(l)),
  src.split('\n').filter((l) => l.indexOf('Failed to fetch') >= 0).length + ' 处，均为注释')

// ---------------------------------------------------------------- B. vm 里真跑
// 只桩三样东西：React（createElement / useState / useEffect）、window、fetch/navigator。
const ReactStub = {
  createElement: (type, props, ...kids) => ({ type: type, props: props || {}, kids: kids }),
  useState: (init) => [(typeof init === 'function' ? init() : init), () => {}],
  useEffect: () => {},
}
const sandbox = {
  console: console,
  setTimeout: setTimeout,
  clearTimeout: clearTimeout,
  setInterval: setInterval,
  clearInterval: clearInterval,
  AbortController: AbortController,
  navigator: { clipboard: { writeText: () => {} } },
  fetch: () => Promise.resolve({ ok: true, text: () => Promise.resolve('{}') }),
  __modules: [],
}
sandbox.window = sandbox
sandbox.globalThis = sandbox
sandbox.window.__ModuleLoader__ = { load: (def) => { sandbox.__modules.push(def) } }

let loaded = null
try {
  const ctx = vm.createContext(sandbox)
  vm.runInContext(src, ctx, { filename: 'client/index.js' })
  loaded = sandbox.__modules[0] || null
} catch (e) {
  chk('client/index.js 能在沙盒里加载', false, String((e && e.message) || e))
}
chk('沙盒里注册了且只注册了一个模块', Boolean(loaded) && sandbox.__modules.length === 1,
  'modules=' + sandbox.__modules.length + ' id=' + (loaded && loaded.id))

let mod = null
try {
  mod = loaded ? loaded.factory((name) => {
    if (name === 'react') return ReactStub
    throw new Error('意外的 require：' + name)
  }) : null
} catch (e) {
  chk('factory 只 require react（不依赖别的外部模块）', false, String((e && e.message) || e))
}
chk('factory 只 require react（不依赖别的外部模块）', Boolean(mod), mod ? 'ok' : 'factory 调用失败')

let registered = null
let injectedSlot = ''
try {
  mod.apply({
    slots: {
      inject: (name, fn) => { injectedSlot = name; fn() },
      register: (desc, comp) => { registered = { desc: desc, comp: comp }; return () => {} },
    },
  })
} catch (e) {
  chk('apply() 能装配进宿主 slots', false, String((e && e.message) || e))
}
chk('apply() 往 settings.section 注入了一个组件',
  injectedSlot === 'settings.section' && Boolean(registered) && typeof registered.comp === 'function',
  'slot=' + injectedSlot + ' comp=' + typeof (registered && registered.comp))
chk('注册描述：name/id/order 与静态断言一致（order=23）',
  Boolean(registered) && registered.desc.name === 'settings.section' &&
  registered.desc.id === 'dsh-web-remote-settings' && registered.desc.order === 23,
  registered ? JSON.stringify({ name: registered.desc.name, id: registered.desc.id, order: registered.desc.order }) : 'n/a')
chk('label() 返回「🌐 远程访问」',
  Boolean(registered) && typeof registered.desc.label === 'function' && /远程访问/.test(registered.desc.label()),
  registered && String(registered.desc.label()))

// ---------------------------------------------------------------- 视图树工具
function walk(node, visit) {
  if (node === null || node === undefined || node === false || node === true) return
  if (typeof node === 'string' || typeof node === 'number') { visit({ text: String(node) }); return }
  if (Array.isArray(node)) { for (const n of node) walk(n, visit); return }
  visit(node)
  for (const k of node.kids || []) walk(k, visit)
}
const texts = (tree) => { const out = []; walk(tree, (n) => { if (n.text !== undefined) out.push(n.text) }); return out }
const nodes = (tree) => { const out = []; walk(tree, (n) => { if (n.type) out.push(n) }); return out }
const allText = (tree) => texts(tree).join(' | ')
const findNode = (tree, pred) => nodes(tree).find(pred) || null

const baseState = (over) => Object.assign({
  loading: false, cards: [], err: '', copying: '', open: '', fields: {}, folding: {},
  msgs: {}, needAccount: {}, lat: {}, offline: 0, gateway: null, health: null, tool: {},
}, over || {})

const CARD = {
  lan: { id: 'lan', order: 1, title: '局域网', desc: '同一 Wi-Fi 下最快', link: 'http://192.168.1.10:41794/?k=<your-access-key>', reason: null, note: '', fields: [], snippet: '', badge: '', guide: [], tools: [], loginUrl: '', action: { label: '可用', op: 'lan', terminal: true } },
  ts: { id: 'tailscale', order: 2, title: 'Tailscale', desc: '地址固定不变', link: 'https://dsh-demo.tailnet-example.ts.net/', note: '', fields: [], badge: '推荐', guide: [], tools: [], loginUrl: '', action: { label: '可用', op: 'tailscale', terminal: true } },
  cf: {
    id: 'cf-fixed', order: 3, title: 'Cloudflare 固定域名', desc: 'Worker 做固定域名', link: 'https://random-words.trycloudflare.com/',
    note: '', badge: '临时可用', snippet: '',
    fields: [
      { key: 'token', label: 'Cloudflare API Token', placeholder: '粘贴一次，仅存本地', secret: true },
      { key: 'accountId', label: 'Account ID', placeholder: '可选', secret: false },
    ],
    guide: ['跳过去直接点「创建令牌」，复制后粘回来，其余我来做'],
    loginUrl: 'https://dash.cloudflare.com/profile/api-tokens',
    tools: [], action: { label: '配置 Worker', op: 'cf-fixed', terminal: false },
  },
  relay: {
    id: 'relay', order: 4, title: '中转代理', desc: '本机固定端口', link: 'http://127.0.0.1:41901/', note: '', fields: [], badge: '', guide: [], loginUrl: '',
    snippet: '', action: { label: '可用', op: 'relay', terminal: true },
    tools: [
      { id: 'frpee', name: 'frpee', note: '你已安装的这个', docs: 'https://www.frpee.com/docs/', steps: ['客户端新建 TCP 隧道', '本地端口填上面的端口', '远端端口留空'], prompt: '帮我把本机 127.0.0.1:41901 映射出去' },
      { id: 'cpolar', name: 'cpolar', note: '免费版可用', docs: 'https://www.cpolar.com/', steps: ['安装', 'cpolar http 41901', '复制地址'], prompt: '帮我用 cpolar 映射' },
    ],
  },
}

function render(state) {
  ReactStub.useState = (init) => [state, () => {}]
  return registered.comp()
}

if (registered && typeof registered.comp === 'function') {
  // R1 首帧（读取中）
  const first = render(baseState({ loading: true }))
  chk('首帧渲染标题与「读取中…」，且没有卡片', allText(first).indexOf('web remote') >= 0 && allText(first).indexOf('读取中…') >= 0 &&
    findNode(first, (n) => n.props && n.props['data-wr'] === 'action') === null,
    allText(first).slice(0, 90))

  // R2 四张卡按 order 渲染
  const four = render(baseState({ cards: [CARD.lan, CARD.ts, CARD.cf, CARD.relay] }))
  const actionButtons = nodes(four).filter((n) => n.props && n.props['data-wr'] === 'action')
  const numTexts = nodes(four).filter((n) => n.props && n.props.style && n.props.style.width === 20).map((n) => texts(n).join(''))
  chk('四张卡的按钮都渲染出来（卡片数=4）', actionButtons.length === 4, 'buttons=' + actionButtons.length)
  chk('卡片按 order 1→4 排（序号列 1/2/3/4）', numTexts.join('') === '1234', 'nums=' + numTexts.join(''))

  // R3 终态卡折叠 + 按钮置灰
  const doneBtn = actionButtons[0]
  chk('终态卡：按钮 disabled 且用「已完成」样式（不再是可点蓝按钮）',
    doneBtn.props.disabled === true && String(doneBtn.props.style.border).indexOf('#2f9e63') >= 0,
    'disabled=' + doneBtn.props.disabled)
  chk('终态卡折叠：不再渲染输入框/片段（lan 卡没有 input）',
    nodes(four).filter((n) => n.type === 'input').length === 0,
    'inputs=' + nodes(four).filter((n) => n.type === 'input').length)

  // R4 CF 卡展开：引导句 + 创建页按钮 + 密码型输入框 + 开始部署
  const cfOpen = render(baseState({ cards: [CARD.cf], folding: { 'cf-fixed': true } }))
  const inputs = nodes(cfOpen).filter((n) => n.type === 'input')
  chk('CF 展开：渲染引导句与「打开 Cloudflare 创建页」',
    allText(cfOpen).indexOf('创建令牌') >= 0 && allText(cfOpen).indexOf('打开 Cloudflare 创建页') >= 0, 'guide+login')
  chk('CF 展开：Token 输入框是 password 型 + 占位「粘贴一次，仅存本地」',
    inputs.length >= 1 && inputs[0].props.type === 'password' && String(inputs[0].props.placeholder).indexOf('粘贴一次') >= 0,
    inputs.length ? inputs[0].props.type + '/' + inputs[0].props.placeholder : 'no-input')
  chk('CF 展开：Account ID 平时不出现（只有 needAccount 才显示）', inputs.length === 1, 'inputs=' + inputs.length)
  chk('CF 展开：有「开始部署」按钮', allText(cfOpen).indexOf('开始部署') >= 0, 'start')

  // R5 needAccount 时才冒 Account ID
  const needAcc = render(baseState({ cards: [CARD.cf], folding: { 'cf-fixed': true }, needAccount: { 'cf-fixed': true } }))
  chk('needAccount=true 时 Account ID 输入框才出现', nodes(needAcc).filter((n) => n.type === 'input').length === 2,
    'inputs=' + nodes(needAcc).filter((n) => n.type === 'input').length)

  // R6 延迟徽标
  const lat = render(baseState({ cards: [CARD.lan, CARD.ts], lat: { lan: 12, tailscale: -1 } }))
  chk('延迟徽标：12ms 正常显示，探测失败显示「超时」',
    allText(lat).indexOf('12ms') >= 0 && allText(lat).indexOf('超时') >= 0, 'lat')
  chk('推荐徽标渲染（badge=推荐）', allText(lat).indexOf('推荐') >= 0, 'badge')

  // R7 中转卡工具标签 + 展开步骤
  const relayPlain = render(baseState({ cards: [CARD.relay] }))
  chk('中转卡渲染穿透工具标签（frpee · 你已安装的这个）',
    allText(relayPlain).indexOf('frpee · 你已安装的这个') >= 0 && allText(relayPlain).indexOf('cpolar') >= 0, 'chips')
  const relayOpen = render(baseState({ cards: [CARD.relay], tool: { relay: 'frpee' } }))
  chk('点开工具后渲染步骤 1/2/3 + 打开文档 + 复制提示词',
    allText(relayOpen).indexOf('1. 客户端新建 TCP 隧道') >= 0 && allText(relayOpen).indexOf('打开文档') >= 0 &&
    allText(relayOpen).indexOf('复制提示词') >= 0, 'toolbox')

  // R8 终态卡也要能报警（隧道同步失败）
  const warned = render(baseState({ cards: [Object.assign({}, CARD.cf, { note: 'Worker 指向的隧道已失效，正在重试同步' })] }))
  const noteNode = findNode(warned, (n) => n.props && n.props.style && String(n.props.style.color) === '#b8860b')
  chk('终态卡仍显示隧道失效 note（用警示色，不是浅灰 hint）', Boolean(noteNode) && allText(warned).indexOf('已失效') >= 0,
    noteNode ? 'noteWarn' : 'missing')

  // R9 网关未就绪：重试中 / 超限重启
  const off3 = render(baseState({ cards: [], offline: 3 }))
  const off41 = render(baseState({ cards: [], offline: 41 }))
  chk('网关未就绪：第 3 次显示「正在重试…（第 3 次）」',
    allText(off3).indexOf('网关未就绪，正在重试…（第 3 次）') >= 0, 'offline=3')
  chk('网关未就绪：超过 40 次改成「请重启 DSH」（不再无限重试）',
    allText(off41).indexOf('网关未就绪，请重启 DSH') >= 0, 'offline=41')

  // R10 端口被占时的顶部横幅，且必须排在标题之前
  const banner = render(baseState({
    cards: [CARD.lan],
    gateway: { listening: false, port: 41790, policy: { state: 'occupied-foreign', attempts: 2 } },
  }))
  const bannerText = allText(banner)
  chk('policy!=ok 时顶部显示「网关重试中（第 N 次）」',
    bannerText.indexOf('网关重试中（第 2 次）') >= 0, 'banner')
  // render() 返回的就是根 div：直接看它的孩子顺序，横幅必须排在标题之前
  const short = (k) => (typeof k === 'string' ? k : texts(k).filter((t) => t.length < 40).join(''))
  const seq = (banner.kids || []).map(short).filter(Boolean).join(' ⁄ ')
  chk('横幅排在标题之前（第一眼看得到）',
    seq.indexOf('网关重试中') >= 0 && seq.indexOf('网关重试中') < seq.indexOf('web remote'),
    seq.slice(0, 90))

  // R11 错误走 err 行（红字），不塞进正文
  const errLine = render(baseState({ cards: [], err: '读取失败：网关未就绪，正在重试…' }))
  chk('错误信息单独一行渲染（S.err 红色，而不是塞进标题/副标题）',
    Boolean(findNode(errLine, (n) => n.props && n.props.style && String(n.props.style.color || '').indexOf('f87171') >= 0)),
    'err-line')
}

console.log('\nSUMMARY total=' + (pass + fail) + ' pass=' + pass + ' fail=' + fail + (skipped ? ' skipped=' + skipped : ''))
if (skipped) console.log('注意：' + skipped + ' 条断言未真跑（看上面的 SKIP 行）')
process.exit(fail ? 1 : 0)
