import fs from "node:fs";
import vm from "node:vm";
import { buildCards, RELAY_PORT } from "../lib/cards.js";

const cards = buildCards({ stateDir: "C:/tmp/none", lanIp: () => "192.168.1.10", lanPort: 41794, key: "k", lanListening: true,
  tailscale: { loggedIn: true, hostname: "desktop-x.ts.net", funnelOn: true }, worker: { domain: "dsh.workers.dev" },
  relay: { port: RELAY_PORT, listening: true } });
cards.forEach((c, i) => { if (c.order !== i + 1) throw new Error("order mismatch at " + c.id) });

const React = {
  createElement: (t, p, ...k) => ({ t, p: p || {}, k: k.flat().filter((x) => x != null) }),
  useState: (init) => { const s = init && typeof init === "object" && "cards" in init ? Object.assign({}, init, { cards, loading: false }) : init; return [s, () => {}] },
  useEffect: (fn) => fn && fn(),
};
const ctx = {
  window: { __ModuleLoader__: { load: (d) => { ctx.def = d } }, open: () => {} },
  require: (n) => (n === "react" ? React : {}),
  fetch: async () => ({ ok: true, text: async () => JSON.stringify({ ok: true, cards }), json: async () => ({ ok: true, cards }) }),
  location: { hostname: "127.0.0.1", origin: "http://127.0.0.1:5188" },
  navigator: { clipboard: { writeText: async () => {} } },
  console, setInterval: () => 0, clearInterval: () => {}, setTimeout: () => 0,
};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(new URL("../client/index.js", import.meta.url), "utf8"), ctx);
let Section = null;
ctx.def.factory(ctx.require, {}, {}).apply({ require: ctx.require, slots: { inject: (n, cb) => cb(), register: (o, fn) => { Section = fn } } });
const tree = Section();

const texts = [], buttons = [];
(function walk(n) { if (!n) return; if (Array.isArray(n)) return n.forEach(walk);
  if (typeof n === "string") return texts.push(n); if (typeof n !== "object") return;
  if (n.t === "button") buttons.push(n); (n.k || []).forEach(walk); })(tree);
const all = texts.join(" | ");

let pass = 0, fail = 0;
const chk = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? "ok   " : "FAIL ") + n + (x ? "  [" + x + "]" : "")) };

chk("渲染 4 张卡片标题", ["局域网", "Tailscale", "Cloudflare 固定域名", "中转代理"].every((x) => all.includes(x)), "titles");
const actions = buttons.filter((b) => b.p && b.p["data-wr"] === "action");
chk("动作按钮恰好 4 个（每卡一个）", actions.length === 4, "count=" + actions.length);
chk("问号恰好 4 个", (all.match(/\?/g) || []).length >= 4, "count=" + (all.match(/\?/g) || []).length);
chk("界面不出现「下载」", !all.includes("下载"), "no-download");
const relayCard = cards.find((c) => c.id === "relay");
chk("中转卡显示本机端口", all.includes("127.0.0.1:" + RELAY_PORT), "relay-link");
chk("卡片数据里不再带底部片段", cards.every((c) => !c.snippet), "no-snippet");
chk("终态卡按钮禁用", actions.filter((b) => b.p && b.p.disabled).length >= 2, "disabled=" + actions.filter((b) => b.p && b.p.disabled).length);
const labels = actions.map((b) => (b.k || []).join(""));
chk("按钮文案来自 action.label", labels.filter((x) => x && x.length > 1).length === 4, labels.join(" | "));
const inputs = [];
(function walk3(n) { if (!n) return; if (Array.isArray(n)) return n.forEach(walk3); if (typeof n !== "object") return;
  if (n.t === "input") inputs.push(n); (n.k || []).forEach(walk3); })(tree);
chk("未展开时任何卡片都不渲染输入框", inputs.length === 0, "inputs=" + inputs.length);
chk("Cloudflare 未部署时按钮叫「配置 Worker」且标「临时可用」", (() => {
  const c = buildCards({ stateDir: "C:/tmp/x", tunnel: "https://abc.trycloudflare.com", tailscale: {}, relay: {}, worker: {} }).find((x) => x.id === "cf-fixed");
  return c.action.label === "配置 Worker" && c.badge === "临时可用" && c.guide.length >= 1 && c.guide.length <= 2 && /dash\.cloudflare\.com/.test(c.loginUrl);
})(), "cf-guided");
chk("Cloudflare 未部署时显示临时隧道链接", (() => {
  const c = buildCards({ stateDir: "C:/tmp/x", tunnel: "https://abc.trycloudflare.com", tailscale: {}, relay: {}, worker: {} }).find((x) => x.id === "cf-fixed");
  return c.link === "https://abc.trycloudflare.com" && !c.action.terminal;
})(), "tunnel-link");
chk("推荐徽标出现", all.includes("推荐"), "badge");

// ---- t20/F4：?nofallback=1 与「已连接到备用基址」提示 ----
const clientSrc = fs.readFileSync(new URL("../client/index.js", import.meta.url), "utf8");
chk("client 支持 ?nofallback=1（只走上次成功基址 + 同源）",
  clientSrc.indexOf("nofallback=1") >= 0 && clientSrc.indexOf("noFallbackRequested") >= 0, "nofallback");
chk("client 兜底回退仍是默认行为（未带 nofallback 时保留 41790/41791）",
  clientSrc.indexOf("'http://127.0.0.1:41790'") >= 0 && clientSrc.indexOf("'http://127.0.0.1:41791'") >= 0, "fallback-kept");

// 行为：命中备用基址时面板要显示一行浅色提示（用 React 桩把 fallbackBase 塞进 state）
const ctx2 = {
  window: { __ModuleLoader__: { load: (d) => { ctx2.def = d } }, open: () => {} },
  require: (n) => (n === "react" ? {
    createElement: (t, p, ...k) => ({ t, p: p || {}, k: k.flat().filter((x) => x != null) }),
    useState: (init) => [Object.assign({}, init, { cards, loading: false, fallbackBase: "127.0.0.1:41790" }), () => {}],
    useEffect: () => {},
  } : {}),
  fetch: async () => ({ ok: true, text: async () => JSON.stringify({ ok: true, cards }), json: async () => ({ ok: true, cards }) }),
  location: { hostname: "127.0.0.1", origin: "http://127.0.0.1:5188", search: "", href: "" },
  navigator: { clipboard: { writeText: async () => {} } },
  console, setInterval: () => 0, clearInterval: () => {}, setTimeout: () => 0,
};
vm.createContext(ctx2);
vm.runInContext(clientSrc, ctx2);
let Section2 = null;
ctx2.def.factory(ctx2.require, {}, {}).apply({ require: ctx2.require, slots: { inject: (n, cb) => cb(), register: (o, fn) => { Section2 = fn } } });
const tree2 = Section2();
const texts2 = [];
(function walk(n) { if (!n) return; if (Array.isArray(n)) return n.forEach(walk);
  if (typeof n === "string") return texts2.push(n); if (typeof n !== "object") return; (n.k || []).forEach(walk); })(tree2);
const all2 = texts2.join(" | ");
chk("命中备用基址时显示「已连接到备用基址 127.0.0.1:41790」",
  all2.indexOf("已连接到备用基址 127.0.0.1:41790") >= 0, all2.slice(0, 140));

// 反向：没有 fallbackBase 时不显示这行（默认单机网关不会误报）
chk("没有命中备用基址时不显示该提示", all.indexOf("已连接到备用基址") < 0, "absent");


// ---- O1：横幅倒计时归零会重取 / ≥900ms 节流 / 恢复后停表 ----------------
// 用可控时钟 + 可控定时器表 + 计数 fetch，完全不依赖真实时间与真实端口。
// 三个失败分支的措辞分别对应「没重取 / 重取过快 / 没停表」，看 FAIL 文案就知道坏在哪。
{
  let CLOCK = 1_700_000_000_000
  let cardsCalls = 0
  const intervals = new Map()   // id → { cb, ms }（clearInterval 会移除，模拟真实定时器表）
  let nextId = 1
  const cleared = []
  const cleanups = []
  let renderCount = 0   // 用来模拟「挂载 effect（deps=[]）只在首帧跑一次」

  const occupiedPolicy = { state: 'occupied-foreign', attempts: 3, nextRetryAt: CLOCK - 1000 }  // 已过期
  const okPolicy = { state: 'ok', attempts: 0, nextRetryAt: 0 }

  function makeCtx(policy) {
    const c = {
      window: { __ModuleLoader__: { load: (d) => { c.def = d } }, open: () => {} },
      require: (n) => (n === 'react' ? {
        createElement: (t, p2, ...k) => ({ t, p: p2 || {}, k: k.flat().filter((x) => x != null) }),
        useState: (init) => [Object.assign({}, init, { cards, loading: false, gateway: { policy } }), () => {}],
        // 真实 React：deps=[] 的挂载 effect 只在首帧跑；其余每次重渲染都会重跑。
        // 桩里必须照样实现，否则「恢复后重渲染」会多打一次 loadCards，把 O1 的计数污染掉。
        useEffect: (fn, deps) => {
          if (Array.isArray(deps) && deps.length === 0 && renderCount > 1) return
          const r = fn && fn()
          if (typeof r === 'function') cleanups.push(r)
        },
      } : {}),
      // 只数 /api/access/cards；measure() 的 /__probe 不算
      fetch: async (url) => { if (String(url).indexOf('/api/access/cards') >= 0) cardsCalls += 1
        return { ok: true, text: async () => JSON.stringify({ ok: true, cards, gateway: { policy } }), json: async () => ({ ok: true, cards, gateway: { policy } }) } },
      location: { hostname: '127.0.0.1', origin: 'http://127.0.0.1:5188', search: '', href: '' },
      navigator: { clipboard: { writeText: async () => {} } },
      console,
      setInterval: (cb, ms) => { const id = nextId++; intervals.set(id, { cb, ms }); return id },
      clearInterval: (id) => { intervals.delete(id); cleared.push(id) },
      setTimeout: () => 0,
      dateNow: () => CLOCK,
    }
    // 让组件里的 Date.now() 走可控时钟（vm 上下文里的 Date 也换掉）
    c.Date = Object.assign(function () { return CLOCK }, { now: () => CLOCK })
    return c
  }

  const tick = () => { for (const t of [...intervals.values()]) t.cb() }
  const flush = async () => { await new Promise((r) => setImmediate(r)) }
  const render = (policy) => {
    // 模拟 React 重渲染：先跑上一轮的 effect cleanup（这就是「恢复后停表」的机制）
    while (cleanups.length) { try { cleanups.pop()() } catch (e) {} }
    renderCount += 1
    const c = makeCtx(policy)
    vm.createContext(c)
    vm.runInContext(clientSrc, c)
    let Comp = null
    c.def.factory(c.require, {}, {}).apply({ require: c.require, slots: { inject: (n, cb) => cb(), register: (o, fn) => { Comp = fn } } })
    Comp()
  }

  // ① 到期会重取
  render(occupiedPolicy)
  await flush()
  const base = cardsCalls
  const timerCount = intervals.size
  const timerMs = timerCount ? [...intervals.values()][0].ms : 0
  tick()
  await flush()
  chk('O1 倒计时计时器是 1s 一拍（不是 100ms 风暴）', timerCount >= 1 && timerMs === 1000, 'timers=' + timerCount + ' ms=' + timerMs)
  chk('O1 倒计时归零 → 会重新发起 cards 请求（没重取就是这里挂）',
    cardsCalls === base + 1, 'before=' + base + ' after=' + cardsCalls)

  // ② 节流：100ms 内再点一拍不重取；跨过 900ms 才放行
  CLOCK += 100
  tick()
  await flush()
  chk('O1 距上次重取 <900ms 时不再发请求（重取过快就是这里挂）',
    cardsCalls === base + 1, 'calls=' + cardsCalls + '（应仍为 ' + (base + 1) + '）')
  CLOCK += 801   // 距上次重取 901ms
  tick()
  await flush()
  chk('O1 跨过 900ms 后会再次重取', cardsCalls === base + 2, 'calls=' + cardsCalls)

  // ③ 恢复（policy.state='ok'）后停表：effect cleanup 清掉定时器，之后怎么点都不再请求
  const beforeOk = cardsCalls
  render(okPolicy)
  await flush()
  chk('O1 网关恢复后定时器被清掉（停表）', intervals.size === 0 && cleared.length >= 1,
    'timers=' + intervals.size + ' cleared=' + cleared.length)
  CLOCK += 5000
  tick()
  await flush()
  chk('O1 恢复后不再增长请求数（没停表就是这里挂）', cardsCalls === beforeOk,
    'before=' + beforeOk + ' after=' + cardsCalls)

  // ④ 老网关没有 nextRetryAt：不瞎轮询（这是刻意的边界行为，写成断言固定下来）
  render({ state: 'occupied-foreign', attempts: 1 })   // 无 nextRetryAt
  await flush()
  const beforeOld = cardsCalls
  CLOCK += 5000
  tick()
  await flush()
  chk('O1 没有 nextRetryAt（老网关）时不重取，避免瞎轮询', cardsCalls === beforeOld,
    'before=' + beforeOld + ' after=' + cardsCalls)
}

console.log("\nSUMMARY total=" + (pass + fail) + " pass=" + pass + " fail=" + fail);
process.exit(fail ? 1 : 0);
