// dsh-web-remote / scripts/make-doc-shots.mjs
//
// 生成 docs/images/ 里的 5 张文档截图。
//
// 原则（见 docs/HANDOFF.md 与 t4 任务卡）：
//   1. 面板那 4 张必须由 **真实卡片模型** 渲染：数据来自 lib/cards.js 的 buildCards()，
//      渲染器直接用 client/index.js 本体（内联进页面，配一个极小的 React 运行时 +
//      mock fetch），所以标题/按钮文案/问号说明/工具标签/展开态都来自产品代码。
//      这里没有任何手写的假卡片 HTML。
//   2. 夹具一律占位：stateDir 指向临时空目录，且 tunnel 显式传入，绝不去读真实状态目录
//      （真实状态目录里的 access-key.txt / cf-token.txt / primary.txt 不参与）。
//   3. 中间 HTML 只落在系统临时目录（默认 C:/tmp/shot-src），截完删除；仓库里只留 PNG。
//   4. headless Chrome 用独立 --user-data-dir，避免和真机 E2E 抢默认 profile。
//
// 为什么还要裁图：headless Chrome 的 CSS 视口跟 --window-size 对不上（实测 760 的窗口只有
// 744 的视口），直接截会把右侧 16px / 底部一截切掉或缩放。所以页面用 #clip 固定成 W×H，
// 窗口开大一点，截完再用 Pillow 裁掉多余留白（只裁，不重绘不压缩内容）。
//
// 用法：node scripts/make-doc-shots.mjs [--scale 2] [--keep-html] [--debug]
// 输出：docs/images/01-panel.png … 05-channels.png

import fs from 'node:fs'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { buildCards, RELAY_PORT } from '../lib/cards.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const OUT_DIR = process.env.SHOT_OUT || path.join(ROOT, 'docs', 'images')
const SRC_DIR = process.env.SHOT_SRC || path.join('C:/tmp', 'shot-src')
const PROFILE_DIR = process.env.SHOT_PROFILE || path.join('C:/tmp', 'chrome-shots-docs')
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PYTHON = process.env.PYTHON || 'python'

const argv = process.argv.slice(2)
const argOf = (name, dflt) => {
  const i = argv.indexOf(name)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt
}
const SCALE = Number(argOf('--scale', '2')) || 2
const KEEP_HTML = argv.includes('--keep-html')
const DEBUG = argv.includes('--debug')

// ── 夹具 ─────────────────────────────────────────────────────────────────────
// 全部是明显占位：key 用 replace-with-your-key，域名用 example / <account>。
const FIXTURE_STATE = path.join(SRC_DIR, 'state-fixture') // 空目录，只为了让 buildCards 不回落读真实状态
const FIXTURE_KEY = 'replace-with-your-key'
const FIXTURE_TUNNEL = 'https://<random-words>.trycloudflare.com/'

function fixtures() {
  return buildCards({
    stateDir: FIXTURE_STATE,
    lanIp: () => '192.168.1.10',
    lanPort: 41794,
    key: FIXTURE_KEY,
    lanListening: true,
    tailscale: { loggedIn: true, hostname: 'dsh-demo.tailnet-example.ts.net', funnelOn: true },
    // 显式给 tunnel：buildCards 的回落链里有真实状态目录，绝不能让它去读
    tunnel: FIXTURE_TUNNEL,
    worker: {}, // 没部署 Worker：卡是「配置 Worker」未展开
    relay: { port: RELAY_PORT, listening: true },
  })
}

// 夹具必须干净：地址只能是下面这几种占位形态
function assertNoSecrets(cards) {
  const okLink = /^(https?:\/\/(192\.168\.1\.10:41794|dsh-demo\.tailnet-example\.ts\.net|127\.0\.0\.1:41901|<random-words>\.trycloudflare\.com)(\/|\?|$).*)$/
  for (const c of cards) {
    if (!c.link) continue
    if (!okLink.test(c.link)) throw new Error('夹具里出现了非占位地址：' + c.id + ' → ' + c.link)
    if (/[A-Za-z0-9_-]{28,}/.test(c.link)) throw new Error('夹具里出现了疑似真实 key：' + c.link)
  }
}

// ── 极简 React 运行时（只为在零 npm 依赖下把 client/index.js 真跑起来）────────
// 支持：createElement / 函数组件 / useState / useEffect(deps) / style 对象 /
// className / data-* 属性 / onClick / onChange / disabled / value。
const RUNTIME_JS = `
(function () {
  var UNITLESS = { opacity: 1, zIndex: 1, fontWeight: 1, lineHeight: 1, flex: 1, flexGrow: 1, flexShrink: 1, order: 1, zoom: 1, gridColumn: 1 };
  var hooks = [], hi = 0, pendingFx = [], scheduled = false, rootEl = null, Comp = null;

  function flat(list) {
    var out = [];
    (list || []).forEach(function (c) {
      if (Array.isArray(c)) out = out.concat(flat(c));
      else if (c === null || c === undefined || c === false || c === true) return;
      else out.push(c);
    });
    return out;
  }

  function h(type, props) {
    var children = Array.prototype.slice.call(arguments, 2);
    var p = props || {};
    if (p.children !== undefined && p.children !== null) children = flat([p.children]).concat(children);
    return { __el: 1, type: type, props: p, children: children };
  }

  function mount(v, parent) {
    if (v === null || v === undefined || v === false || v === true) return;
    if (Array.isArray(v)) { v.forEach(function (c) { mount(c, parent); }); return; }
    if (typeof v === 'string' || typeof v === 'number') { parent.appendChild(document.createTextNode(String(v))); return; }
    if (typeof v.type === 'function') {
      var kids = flat(v.children);
      var props = Object.assign({}, v.props);
      if (kids.length) props.children = kids.length === 1 ? kids[0] : kids;
      mount(v.type(props), parent);
      return;
    }
    var node = document.createElement(v.type);
    var p = v.props || {};
    Object.keys(p).forEach(function (k) {
      if (k === 'key' || k === 'children' || k === 'ref') return;
      var val = p[k];
      if (k === 'style') {
        Object.keys(val || {}).forEach(function (sk) {
          node.style[sk] = (typeof val[sk] === 'number' && !UNITLESS[sk]) ? val[sk] + 'px' : val[sk];
        });
        return;
      }
      if (k === 'className') { node.className = val == null ? '' : String(val); return; }
      if (k === 'onClick') { node.addEventListener('click', val); return; }
      if (k === 'onChange' || k === 'onInput') { node.addEventListener('input', function (e) { val(e); }); return; }
      if (k === 'disabled') { if (val) node.disabled = true; return; }
      if (k === 'value') { node.value = val == null ? '' : String(val); return; }
      if (val === false || val === null || val === undefined) return;
      node.setAttribute(k, String(val));
    });
    flat(v.children).forEach(function (c) { mount(c, node); });
    parent.appendChild(node);
  }

  function paint() {
    if (!rootEl || !Comp) return;
    hi = 0;
    rootEl.textContent = '';
    mount({ __el: 1, type: Comp, props: {}, children: [] }, rootEl);
    var fx = pendingFx;
    pendingFx = [];
    fx.forEach(function (f) { try { f(); } catch (e) { if (window.console) console.error('[shot] effect', e); } });
  }

  function schedule() {
    if (scheduled) return;
    scheduled = true;
    Promise.resolve().then(function () { scheduled = false; paint(); });
  }

  function useState(init) {
    var i = hi++;
    if (!hooks[i]) hooks[i] = { v: typeof init === 'function' ? init() : init };
    var slot = hooks[i];
    function set(upd) { slot.v = typeof upd === 'function' ? upd(slot.v) : upd; schedule(); }
    return [slot.v, set];
  }

  function useEffect(fn, deps) {
    var i = hi++;
    var prev = hooks[i];
    var run = !prev;
    if (prev && !deps) run = true;
    else if (prev && deps) {
      var pd = prev.deps;
      run = !pd || pd.length !== deps.length || deps.some(function (d, k) { return d !== pd[k]; });
    }
    hooks[i] = { deps: deps && deps.slice() };
    if (run) pendingFx.push(fn);
  }

  window.ReactShot = { createElement: h, useState: useState, useEffect: useEffect, Fragment: 'div' };
  window.__shotPaint = paint;
  window.__shotRoot = function (el) { rootEl = el; };
  window.__shotComp = function (c) { Comp = c; paint(); };
  window.__shotQsa = function (sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); };
  // 按卡片序号（= card.order，渲染在 num span 里）拿到卡片容器
  window.__shotCard = function (n) {
    var divs = document.querySelectorAll('#root div');
    for (var i = 0; i < divs.length; i++) {
      var head = divs[i].children && divs[i].children[0];
      if (head && head.children && head.children[0] && head.children[0].textContent === String(n)) return divs[i];
    }
    return null;
  };

  // 模块装载器必须在 client/index.js 之前就位（它在解析时立刻调用 load）
  window.__shotMod = null;
  window.__ModuleLoader__ = { load: function (m) { window.__shotMod = m; } };
  window.__shotRequire = function (name) {
    if (name === 'react') return window.ReactShot;
    throw new Error('shot-runtime: 未提供模块 ' + name);
  };

  // ?debug=1 时把运行时状态画在页面上（headless 下没有控制台可看）
  window.__shotDebug = function (msg) {
    if (!/debug=1/.test(location.search)) return;
    var box = document.getElementById('shot-debug');
    if (!box) {
      box = document.createElement('pre');
      box.id = 'shot-debug';
      box.style.cssText = 'position:fixed;left:0;top:0;z-index:99999;margin:0;padding:6px;font:11px/15px monospace;background:#fee;color:#900;white-space:pre-wrap';
      document.body.appendChild(box);
    }
    box.textContent += msg + '\\n';
  };
  window.addEventListener('error', function (e) { window.__shotDebug('ERR ' + (e.message || e.error)); });
})();
`

// mock fetch：/api/access/cards 返回真实 buildCards 的结果；延迟探测只给局域网(12ms)
// 和 Tailscale(48ms)，其余保持 pending（面板上就是不显示徽标 = "—"）。
//
// 为什么替换 Date.now：headless 的 --virtual-time-budget 会把虚拟时钟量化（实测 12/48
// 都被报成 60ms+），而文档图要的是固定 fixture 数值。这里换成 mock 精确推进的假时钟：
// measure() 的 t0 取「上一次 Date.now 的返回值」，探测结算时把 t0+ms 作为下一次返回值，
// 于是面板算出来的差值正好是 12 / 48。
function mockFetchJs(cardsPayload) {
  return `
window.__SHOT_PAYLOAD__ = ${JSON.stringify(cardsPayload)};
(function () {
  var vnow = 1700000000000, lastNow = vnow, answer = null;
  Date.now = function () {
    if (answer !== null) { var a = answer; answer = null; return a; }
    vnow += 1; lastNow = vnow; return vnow;
  };
  window.__shotLatency = function (ms) {
    var t0 = lastNow;
    return new Promise(function (res) { setTimeout(function () { answer = t0 + ms; res({ ok: true, status: 200 }); }, 0); });
  };
})();
window.fetch = function (url) {
  var u = String(url);
  if (/\\/__probe$/.test(u)) {
    if (/192\\.168\\.1\\.10/.test(u)) return window.__shotLatency(12);
    if (/tailnet-example\\.ts\\.net/.test(u)) return window.__shotLatency(48);
    return new Promise(function () {});
  }
  if (/\\/api\\/access\\/cards/.test(u)) {
    return Promise.resolve({
      ok: true, status: 200,
      text: function () { return Promise.resolve(JSON.stringify(window.__SHOT_PAYLOAD__)); },
    });
  }
  return Promise.reject(new Error('shot-fixture: offline ' + u));
};
`
}

const INIT_JS = `
(function () {
  window.addEventListener('load', function () {
    var root = document.getElementById('root');
    window.__shotRoot(root);
    if (!window.__shotMod) { window.__shotDebug('模块未装载：__ModuleLoader__ 没收到 client 模块'); return; }
    try {
      var exported = window.__shotMod.factory(window.__shotRequire);
      exported.apply({ slots: { inject: function (n, fn) { fn(); }, register: function (meta, C) { window.__shotComp(C); } } });
    } catch (e) {
      window.__shotDebug('BOOT ERR ' + (e && e.stack || e));
      throw e;
    }
    setTimeout(function () {
      try { __PLAN__ } catch (e) { window.__shotDebug('PLAN ERR ' + (e && e.stack || e)); }
      setTimeout(function () {
        window.__shotPaint();
        setTimeout(function () {
          try { __POST__ } catch (e) { window.__shotDebug('POST ERR ' + (e && e.stack || e)); }
          var clip = document.getElementById('clip');
          window.__shotDebug('clip=' + (clip ? clip.clientWidth + 'x' + clip.clientHeight + ' scrollTop=' + Math.round(clip.scrollTop) + ' scrollH=' + clip.scrollHeight : 'none'));
          // 卡片 head 行的硬指标：name 的高度/截断，以及「毫秒徽标是否在标题旁、在标题与按钮之间」
          for (var ci = 1; ci <= 4; ci++) {
            var card = window.__shotCard(ci);
            if (!card) continue;
            var head = card.children[0];
            var nm = head && head.children[1];
            if (!nm) continue;
            var rect = nm.getBoundingClientRect();
            var msEl = null, btnEl = null;
            for (var k = 0; k < head.children.length; k++) {
              var el = head.children[k];
              var txt = (el.textContent || '').trim();
              if (/^(\\d+ms|超时)$/.test(txt)) msEl = el;
              if (el.getAttribute && el.getAttribute('data-wr') === 'action') btnEl = el;
            }
            var msR = msEl ? msEl.getBoundingClientRect() : null;
            var btnR = btnEl ? btnEl.getBoundingClientRect() : null;
            var gapToTitle = (msR && rect) ? Math.round((msR.left - rect.right) * 10) / 10 : null;
            var between = (msR && btnR && rect) ? (msR.left >= rect.right - 0.5 && msR.right <= btnR.left + 0.5) : null;
            window.__shotDebug('card' + ci + ' name="' + nm.textContent + '" w=' + Math.round(nm.clientWidth) +
              ' scrollW=' + nm.scrollWidth + ' h=' + Math.round(rect.height) +
              ' wrap=' + (rect.height > 26 ? 'YES' : 'no') + ' ellipsis=' + (nm.scrollWidth > nm.clientWidth + 1 ? 'YES' : 'no') +
              ' nameR=' + Math.round(rect.right) +
              ' msLeft=' + (msR ? Math.round(msR.left) : '-') +
              ' btnLeft=' + (btnR ? Math.round(btnR.left) : '-') +
              ' gapToTitle=' + (gapToTitle === null ? '-' : gapToTitle) +
              ' msBetweenTitleAndBtn=' + (between === null ? '-' : (between ? 'yes' : 'NO')));
          }
        }, 120);
      }, 150);
    }, 150);
  });
})();
`

const PLAN = {
  overview: '',
  'cf-open': "var b = window.__shotQsa('[data-wr=\"action\"]'); if (b[2]) b[2].click();",
  'relay-frpee': "var bs = window.__shotQsa('button'); for (var i = 0; i < bs.length; i++) { if ((bs[i].textContent || '').indexOf('frpee') === 0) { bs[i].click(); break; } }",
}

// 展开态比视口高时滚到底，让「展开后的内容」完整入镜（真实面板里用户也是这么滚的）
const POST = {
  overview: '',
  'cf-open': '',
  'relay-frpee': "var clip = document.getElementById('clip'); if (clip) clip.scrollTop = 99999;",
}

function baseCss(w, h) {
  // #clip 把页面钉死在 W×H：headless 的视口尺寸不可靠，布局宽度必须由 CSS 决定
  return `
html, body { margin: 0; padding: 0; background: #ffffff; color: #1b1b1f; }
body { font: 13px/20px -apple-system, 'Segoe UI', system-ui, 'Microsoft YaHei', sans-serif; -webkit-font-smoothing: antialiased; }
#clip { width: ${w}px; height: ${h}px; overflow: hidden; position: relative; background: #ffffff; }
#root { width: ${w}px; }
input::placeholder { color: inherit; opacity: .38; }
`
}

function panelHtml({ title, cards, w, h, plan, post }) {
  const payload = { cards, gateway: { listening: true, port: 41790, policy: { state: 'ok', attempts: 1 } }, health: { state: 'ok' } }
  const client = fs.readFileSync(path.join(ROOT, 'client', 'index.js'), 'utf8')
  return [
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">',
    '<title>' + title + '</title>',
    '<style>' + baseCss(w, h) + '</style></head><body>',
    '<div id="clip"><div id="root"></div></div>',
    '<script>' + RUNTIME_JS + '</script>',
    '<script>' + mockFetchJs(payload) + '</script>',
    '<script>' + client + '</script>',
    '<script>' + INIT_JS.replace('__PLAN__', plan || '').replace('__POST__', post || '') + '</script>',
    '</body></html>',
  ].join('\n')
}

// ── 05：四通道示意图（纯 HTML/CSS，图不是数据）────────────────────────────────
const CHANNELS = [
  { name: '局域网', path: '同一 Wi-Fi，直连本机，不经中继', lat: '5–30ms' },
  { name: 'Tailscale', path: '组网地址固定，P2P 打洞或走中继', lat: '30–80ms' },
  { name: 'Cloudflare Worker', path: '固定域名 → Cloudflare 隧道', lat: '200–600ms' },
  { name: '中转端口', path: '任意内网穿透工具映射 41901', lat: '取决于线路' },
]

function channelsHtml(w, h) {
  const rows = CHANNELS.map((c) => [
    '<div class="row">',
    '<div class="rt"><b>' + c.name + '</b><span>' + c.path + '</span></div>',
    '<div class="lat">' + c.lat + '</div>',
    '<i class="tip"></i>',
    '</div>',
  ].join('')).join('\n')

  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>四条通道</title>
<style>
html, body { margin: 0; padding: 0; background: #f8fafc; }
body { font: 13px/20px -apple-system, 'Segoe UI', system-ui, 'Microsoft YaHei', sans-serif; color: #334155; -webkit-font-smoothing: antialiased; }
#clip { width: ${w}px; height: ${h}px; overflow: hidden; background: #f8fafc; }
.wrap { box-sizing: border-box; height: 100%; display: flex; flex-direction: column; justify-content: center; padding: 20px 26px; }
h1 { margin: 0 0 5px; font-size: 17px; font-weight: 700; letter-spacing: .2px; }
.sub { font-size: 12px; color: #64748b; margin-bottom: 18px; }
.grid { position: relative; display: flex; align-items: stretch; gap: 52px; }
.grid::before { content: ''; position: absolute; left: 129px; top: 37px; height: 264px; width: 2px; background: #cbd5e1; }
.col-mid { flex: 1; display: flex; flex-direction: column; gap: 14px; }
.col-left { width: 104px; display: flex; flex-direction: column; justify-content: center; }
.col-right { width: 186px; display: flex; flex-direction: column; justify-content: center; }
.node { background: #fff; border: 1px solid #cbd5e1; border-radius: 12px; padding: 10px 12px; text-align: center; font-size: 12.5px; color: #334155; }
.gw { background: #eef2f7; }
.gw b { display: block; font-size: 12.5px; color: #1e293b; margin-bottom: 4px; }
.gw code { font-family: ui-monospace, Menlo, monospace; font-size: 11.5px; color: #475569; }
.gw .dsh { display: block; margin-top: 8px; padding-top: 7px; border-top: 1px dashed #cbd5e1; font-size: 11.5px; color: #64748b; letter-spacing: .6px; }
.row { position: relative; display: flex; align-items: center; gap: 12px; background: #fff; border: 1px solid #cbd5e1; border-radius: 12px; padding: 12px 14px; height: 74px; box-sizing: border-box; }
.row::before { content: ''; position: absolute; left: -52px; top: 50%; width: 52px; height: 2px; background: #cbd5e1; }
.row::after { content: ''; position: absolute; right: -52px; top: 50%; width: 52px; height: 2px; background: #cbd5e1; }
.tip { position: absolute; right: -56px; top: 50%; margin-top: -5px; width: 0; height: 0; border-left: 7px solid #cbd5e1; border-top: 5px solid transparent; border-bottom: 5px solid transparent; }
.rt { flex: 1; min-width: 0; }
.rt b { display: block; font-size: 13.5px; color: #1e293b; font-weight: 600; margin-bottom: 3px; }
.rt span { display: block; font-size: 11.5px; color: #64748b; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.lat { flex: 0 0 auto; font-size: 11px; color: #475569; background: #eef2f7; border: 1px solid #dbe3ec; border-radius: 999px; padding: 2px 9px; white-space: nowrap; }
.foot { margin-top: 20px; font-size: 11.5px; color: #64748b; }
</style></head><body>
<div id="clip"><div class="wrap">
  <h1>四条通道</h1>
  <div class="sub">同一台手机，四条到达本机 DSH 的路径；任选一条能通的即可，其余不用关。延迟是典型区间，实测值见面板每张卡标题旁的毫秒数。</div>
  <div class="grid">
    <div class="col-left"><div class="node">手机<br>浏览器</div></div>
    <div class="col-mid">${rows}</div>
    <div class="col-right"><div class="node gw"><b>本机 DSH 网关</b><code>127.0.0.1:41790</code><span class="dsh">DSH</span></div></div>
  </div>
  <div class="foot">换网络、换设备时先看面板里哪条卡是「可用」，再点「复制」把链接发到手机。</div>
</div></div>
</body></html>`
}

// ── 截图 ─────────────────────────────────────────────────────────────────────
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function crop(src, dst, w, h) {
  const code = [
    'import sys',
    'from PIL import Image',
    'im = Image.open(sys.argv[1])',
    'im = im.crop((0, 0, int(sys.argv[3]), int(sys.argv[4])))',
    'im.save(sys.argv[2], optimize=True)',
    'print(im.size[0], im.size[1])',
  ].join('\n')
  const r = spawnSync(PYTHON, ['-c', code, src, dst, String(w), String(h)], { encoding: 'utf8' })
  if (r.status !== 0) throw new Error('裁图失败：' + (r.stderr || r.error))
  return r.stdout.trim()
}

async function shoot(png, w, h, htmlPath, debug) {
  const raw = path.join(SRC_DIR, path.basename(png, '.png') + '.raw.png')
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-sync',
    '--user-data-dir=' + PROFILE_DIR,
    '--force-device-scale-factor=' + SCALE,
    '--virtual-time-budget=4000',
    // 窗口开得比页面大：headless 的 CSS 视口比 --window-size 小一圈，留足余量再裁
    '--window-size=' + (w + 120) + ',' + (h + 220),
    '--screenshot=' + raw,
    pathToFileURL(htmlPath).href + (debug ? '?debug=1' : ''),
  ]
  for (const f of [raw, png]) { try { fs.rmSync(f, { force: true }) } catch (e) {} }
  spawn(CHROME, args, { stdio: 'ignore', windowsHide: true })
  // Chrome 是异步的：命令立刻返回，PNG 2–6 秒后才落盘，所以轮询等文件稳定
  let last = -1
  let stable = 0
  for (let i = 0; i < 120; i++) {
    await sleep(250)
    let size = 0
    try { size = fs.statSync(raw).size } catch (e) { size = 0 }
    if (size > 3000 && size === last) {
      stable += 1
      if (stable >= 2) break
    } else {
      stable = 0
    }
    last = size
    if (i === 119) throw new Error('截图超时/为空白：' + raw + '（最后尺寸 ' + last + ' bytes）')
  }
  const size = crop(raw, png, Math.round(w * SCALE), Math.round(h * SCALE))
  try { fs.rmSync(raw, { force: true }) } catch (e) {}
  return { bytes: fs.statSync(png).size, pixels: size }
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  fs.mkdirSync(SRC_DIR, { recursive: true })
  fs.mkdirSync(FIXTURE_STATE, { recursive: true })
  fs.mkdirSync(PROFILE_DIR, { recursive: true })

  const cards = fixtures()
  assertNoSecrets(cards)

  const jobs = [
    { file: '01-panel.png', w: 760, h: 560, title: '01 面板总览', plan: PLAN.overview, post: POST.overview, kind: 'panel' },
    { file: '02-cf-expand.png', w: 760, h: 600, title: '02 Cloudflare 展开', plan: PLAN['cf-open'], post: POST['cf-open'], kind: 'panel' },
    { file: '03-relay-tools.png', w: 760, h: 520, title: '03 中转工具', plan: PLAN['relay-frpee'], post: POST['relay-frpee'], kind: 'panel' },
    { file: '04-mobile.png', w: 390, h: 844, title: '04 移动端', plan: PLAN.overview, post: POST.overview, kind: 'panel' },
    { file: '05-channels.png', w: 900, h: 520, title: '05 四通道', kind: 'channels' },
  ]

  const results = []
  for (const j of jobs) {
    const htmlPath = path.join(SRC_DIR, j.file.replace(/\.png$/, '.html'))
    const html = j.kind === 'channels'
      ? channelsHtml(j.w, j.h)
      : panelHtml({ title: j.title, cards, w: j.w, h: j.h, plan: j.plan, post: j.post })
    fs.writeFileSync(htmlPath, html, 'utf8')
    const png = path.join(OUT_DIR, j.file)
    const r = await shoot(png, j.w, j.h, htmlPath, DEBUG)
    const ok = r.bytes <= 200 * 1024
    results.push({ file: j.file, w: j.w, h: j.h, ...r, ok })
    console.log(j.file, j.w + '×' + j.h + ' → ' + r.pixels + 'px', r.bytes + ' bytes', ok ? 'OK' : '>200KB')
    if (!KEEP_HTML) fs.rmSync(htmlPath, { force: true })
  }

  console.log('\n卡片状态（来自 lib/cards.js buildCards）：')
  for (const c of cards) console.log('  ' + c.order + '. ' + c.title + ' | ' + c.action.label + ' | ' + (c.link || '— ' + c.reason))

  const bad = results.filter((r) => !r.ok)
  if (bad.length) throw new Error('有图超过 200KB：' + bad.map((b) => b.file).join(', '))
  console.log('\n输出目录：' + OUT_DIR)
}

main().catch((e) => {
  console.error(e && e.stack || e)
  process.exit(1)
})
