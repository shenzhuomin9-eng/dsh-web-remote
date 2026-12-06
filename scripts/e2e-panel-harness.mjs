#!/usr/bin/env node
// dsh-web-remote / scripts/e2e-panel-harness.mjs
// 真机 E2E 的「独立调试面板页」：在真实 Chrome 里加载仓库里真实的 client/index.js，
// 用真实 React 18 渲染，真实 fetch 打真实网关，因此每一次点击都是真点击、不是 mock DOM。
//
// 为什么需要它：面板是 DSH 宿主里 settings.section 的 React 组件（window.__ModuleLoader__ 注册），
// 宿主必须重启才加载新的 client 代码；重启会中断当前会话，所以这里用一个等价的挂载壳把同一个
// 组件渲染出来做点击级验收（组件源码一行未改）。
//
//   node scripts/e2e-panel-harness.mjs [--port 41797]
//
// 页面：http://127.0.0.1:41797/?base=http://127.0.0.1:41796[&w=390][&tag=xx]
//   页面会先写 localStorage.wr_base=base（每个基址最多等 1.2s，所以最近成功的基址排第一）
//   然后加载 /client.js、挂载 Section、在 #evt 里实时打印 fetch / window.open / clipboard 事件，
//   在 #metrics 里实时打印布局指标（是否横向溢出、动作按钮是否在问号左侧且可点）。
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..')
const ASSETS = process.env.WR_E2E_ASSETS || path.join('C:', 'tmp', 'wr-e2e-harness')
const argv = process.argv.slice(2)
const argOf = (name, fallback) => {
  const i = argv.indexOf(name)
  return i >= 0 && argv[i + 1] ? Number(argv[i + 1]) : fallback
}
const PORT = argOf('--port', 41797)

const HARNESS_HTML = `<!doctype html><html lang=zh><head><meta charset=utf-8>
<meta name=viewport content="width=device-width,initial-scale=1">
<title>web remote 面板调试页（真组件真点击）</title>
<style>
html,body{margin:0;background:#151517;color:#e8e8ea;font:13px/20px system-ui,-apple-system,"Segoe UI",sans-serif}
#top{padding:10px 16px;border-bottom:1px solid #2a2a30;font-size:12px;opacity:.75}
#box{display:flex;gap:14px;align-items:flex-start;padding:14px;max-width:100%;box-sizing:border-box}
#root{background:#151517;flex:1 1 560px;min-width:0;overflow:hidden}
#root.narrow{flex:0 0 390px;width:390px;max-width:390px;border-right:1px dashed #2a2a30}
#side{flex:0 0 330px;min-width:280px;border:1px solid #2a2a30;border-radius:10px;padding:8px 10px;background:#101013}
#side b{display:block;font-size:12px;margin:6px 0 4px;opacity:.8}
#evt,#metrics{font:11px/16px ui-monospace,Consolas,monospace;white-space:pre-wrap;word-break:break-all;max-height:300px;overflow:auto}
#metrics{color:#4ade80}
</style></head>
<body>
<div id=top>web remote 面板调试页 · 加载的是仓库里真实的 client/index.js（React 真实渲染）· base=<span id=baseLabel></span></div>
<div id=box><div id=root></div>
<div id=side><b>页面事件（fetch / window.open / clipboard 真实调用）</b><div id=evt></div>
<b>布局指标（每 500ms 重算）</b><div id=metrics>…</div></div></div>
<script src="/react.js"></script>
<script src="/react-dom.js"></script>
<script>
var q = new URLSearchParams(location.search);
var base = q.get('base') || 'http://127.0.0.1:41796';
var narrow = q.get('w') === '390';
var bare = q.get('bare') === '1';
document.getElementById('baseLabel').textContent = base + (narrow ? ' （容器 390px）' : '') + (bare ? ' （隐藏侧栏）' : '');
if (narrow) document.getElementById('root').className = 'narrow';
if (bare) { document.getElementById('side').style.display = 'none'; document.getElementById('box').style.padding = '0' }
try { localStorage.setItem('wr_base', base) } catch (e) {}
window.__WR_EVT__ = [];
var _raw = window.fetch.bind(window); // 埋点上报走原始 fetch，避免自己套自己
function _post(o) {
  o.at = new Date().toISOString();
  try { return _raw('/__log', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(o) }) } catch (e) { return null }
}
function evt(kind, text) {
  window.__WR_EVT__.push({ t: Date.now(), kind: kind, text: String(text) });
  var el = document.getElementById('evt');
  var d = document.createElement('div');
  d.textContent = new Date().toISOString().slice(11, 23) + ' ' + kind + ' ' + String(text).slice(0, 160);
  el.insertBefore(d, el.firstChild);
  // 同时回传给 harness 进程打到 stdout：截图之外的机器可读证据
  _post({ kind: kind, text: String(text).slice(0, 400) });
}
// 真事件埋点：证明「只展开表单不打网络」「复制写了什么」「window.open 打开到哪」
var _fetch = window.fetch;
window.fetch = function (u, o) {
  evt('FETCH', (o && o.method || 'GET') + ' ' + String(u));
  var p = _fetch.apply(window, arguments);
  p.then(function (r) { evt('RESP', r.status + ' ' + String(u).replace(base, '')) })
   .catch(function (e) { evt('FETCHFAIL', String(u) + ' ' + (e && e.message ? e.message : e)) });
  return p;
};
var _open = window.open;
window.open = function (u) { evt('WINDOW.OPEN', String(u)); return _open.apply(window, arguments) };
if (navigator.clipboard && navigator.clipboard.writeText) {
  var _write = navigator.clipboard.writeText.bind(navigator.clipboard);
  navigator.clipboard.writeText = function (t) { evt('CLIPBOARD.WRITE', t); return _write(t) };
}
window.__ModuleLoader__ = { defs: {}, load: function (d) { this.defs[d.id] = d } };
</script>
<script src="/client.js"></script>
<script>
(function () {
  var def = window.__ModuleLoader__.defs['dsh-web-remote'];
  if (!def) { evt('ERROR', 'client.js 没有注册 dsh-web-remote'); return }
  var mod = def.factory(function (name) {
    if (name === 'react') return window.React;
    throw new Error('harness: 未提供的模块 ' + name);
  });
  var Section = null;
  var slots = {
    inject: function (name, fn) { fn({ register: function (spec, comp) { Section = comp; evt('SLOT.REGISTER', spec.name + '/' + spec.id) ; return { dispose: function () {} } } }) },
    register: function (spec, comp) { Section = comp; evt('SLOT.REGISTER', spec.name + '/' + spec.id); return { dispose: function () {} } },
  };
  mod.apply({ slots: slots });
  if (!Section) { evt('ERROR', 'Section 没有注册'); return }
  ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(Section));
  evt('MOUNTED', 'Section 已挂载');

  // 布局指标：横向溢出 + 动作按钮是否在问号左侧且可点（task 阶段 2 的 ②/⑩ 断言）
  function metrics() {
    var root = document.getElementById('root');
    var out = [];
    out.push('root scrollWidth=' + root.scrollWidth + ' clientWidth=' + root.clientWidth + ' overflowX=' + (root.scrollWidth > root.clientWidth + 1 ? 'YES' : 'no'));
    var btns = [].slice.call(root.querySelectorAll('button[data-wr=action]'));
    out.push('action buttons=' + btns.length);
    btns.forEach(function (b) {
      var head = b.parentElement;
      var q = head ? head.querySelector('.wrq') : null;
      var br = b.getBoundingClientRect(), qr = q ? q.getBoundingClientRect() : null;
      out.push('  [' + (b.textContent || '').trim() + '] disabled=' + b.disabled + ' w=' + Math.round(br.width) + ' h=' + Math.round(br.height) +
        ' leftOfQ=' + (qr ? (br.right <= qr.left + 1 ? 'yes' : 'NO') : 'n/a') +
        ' hit=' + (function () { var el = document.elementFromPoint(Math.round(br.left + br.width / 2), Math.round(br.top + br.height / 2)); return el === b ? 'self' : (el ? (el.tagName + '.' + (el.className || '')) : 'none') })());
    });
    var inputs = [].slice.call(root.querySelectorAll('input'));
    out.push('inputs=' + inputs.length + (inputs.length ? ' firstType=' + inputs[0].type + ' ph=' + (inputs[0].placeholder || '') : ''));
    // 卡片顺序 / 标题 / 关注释：都从真实 DOM 里读（面板用的是内联样式，没有 class，只能按结构走）
    var wrap = root.firstElementChild;
    var cds = wrap ? [].slice.call(wrap.children).filter(function (el) { return el.querySelector && el.querySelector('button[data-wr=action]') }) : [];
    out.push('cards=' + cds.length);
    cds.forEach(function (cd, i) {
      var hd = cd.children[0];
      var num = hd && hd.children[0] ? hd.children[0].textContent : '?';
      var name = hd && hd.children[1] ? hd.children[1].textContent : '?';
      var btn = hd ? hd.querySelector('button[data-wr=action]') : null;
      var q = hd ? hd.querySelector('.wrq') : null;
      var tip = q ? q.querySelector('span') : null;
      var vis = tip ? getComputedStyle(tip).display !== 'none' : false;
      out.push('  card[' + num + '] ' + name + ' btn=' + (btn ? btn.textContent : '?') + ' disabled=' + (btn ? btn.disabled : '?') +
        ' | tipOpen=' + (q ? /open/.test(q.className) : '?') + ' tipVisible=' + vis + ' tipChars=' + (tip ? tip.textContent.length : 0) +
        (vis ? ' tip=' + tip.textContent.slice(0, 60) : ''));
    });
    // 真机回归用：面板自身可见文字里的端口出现次数 + 两个横幅文案是否出现。
    // 只扫 #root（面板本体）：本文件的调试侧栏与 #metrics 自己会打印 “41901=…” 字样，
    // 扫 document.body 会自我污染（首轮实测 41901 从 0 变 1 就是这个原因）。
    var bodyText = (root.innerText || '') + ' ';
    out.push('scan(panel-only) 41901=' + (bodyText.split('41901').length - 1) + ' 41819=' + (bodyText.split('41819').length - 1) +
      ' fallbackBanner=' + (/已连接到备用基址/.test(bodyText) ? 'yes' : 'no') +
      ' offlineText=' + (/网关未就绪/.test(bodyText) ? 'yes' : 'no'));
    document.getElementById('metrics').textContent = out.join('\\n');
    window.__WR_METRICS__ = out.join('\\n');
    if (out.join('|') !== window.__WR_LAST_METRICS__) {
      window.__WR_LAST_METRICS__ = out.join('|');
      _post({ kind: 'METRICS', text: out.join(' | ') });
    }
  }
  metrics();
  setInterval(metrics, 2000);
})();
</script>
</body></html>`

const MIME = { '.js': 'application/javascript; charset=utf-8', '.html': 'text/html; charset=utf-8', '.json': 'application/json; charset=utf-8' }

const server = http.createServer(function (req, res) {
  const url = new URL(req.url || '/', 'http://harness.invalid')
  if (url.pathname === '/' || url.pathname === '/index.html') {
    res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-store' })
    return res.end(HARNESS_HTML)
  }
  if (url.pathname === '/client.js') {
    const file = path.join(REPO, 'client', 'index.js')
    res.writeHead(200, { 'content-type': MIME['.js'], 'cache-control': 'no-store' })
    return res.end(fs.readFileSync(file))
  }
  if (url.pathname === '/react.js' || url.pathname === '/react-dom.js') {
    const file = path.join(ASSETS, url.pathname.slice(1))
    if (!fs.existsSync(file)) { res.writeHead(404); return res.end('missing ' + file) }
    res.writeHead(200, { 'content-type': MIME['.js'], 'cache-control': 'no-store' })
    return res.end(fs.readFileSync(file))
  }
  if (url.pathname === '/__log' && req.method === 'POST') {
    let body = ''
    req.on('data', (c) => { body = (body + c).slice(0, 8192) })
    req.on('end', () => {
      let o = null
      try { o = JSON.parse(body) } catch (e) { o = { kind: 'RAW', text: body } }
      // 机器可读证据：页面里发生的真实 fetch / window.open / clipboard / 布局指标
      process.stdout.write('PAGE ' + JSON.stringify(o) + '\n')
      res.writeHead(204, { 'cache-control': 'no-store' })
      res.end()
    })
    return
  }
  if (url.pathname === '/__harness') {
    res.writeHead(200, { 'content-type': MIME['.json'], 'cache-control': 'no-store' })
    return res.end(JSON.stringify({ ok: true, port: PORT, assets: ASSETS, repo: REPO }))
  }
  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
  res.end('not found: ' + url.pathname + '\n')
})

server.listen(PORT, '127.0.0.1', function () {
  process.stdout.write('HARNESS_READY http://127.0.0.1:' + PORT + '/\n')
})
process.on('SIGTERM', function () { server.close(function () { process.exit(0) }) })
process.on('SIGINT', function () { server.close(function () { process.exit(0) }) })
