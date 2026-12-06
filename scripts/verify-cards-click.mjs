import fs from "node:fs";
import vm from "node:vm";
import { buildCards, RELAY_PORT } from "../lib/cards.js";
const cards = buildCards({ stateDir: "C:/tmp/none", lanIp: () => "192.168.1.10", lanPort: 41794, key: "k", lanListening: true,
  tailscale: { installed: true, loggedIn: true, hostname: "h.ts.net", funnelOn: true }, worker: {}, tunnel: "https://abc.trycloudflare.com", relay: { port: RELAY_PORT, listening: false } });
cards.forEach((c, i) => { if (c.order !== i + 1) throw new Error("order mismatch " + c.id) });
const posts = [];
const React = { createElement: (t, p, ...k) => ({ t, p: p || {}, k: k.flat().filter((x) => x != null) }),
  useState: (i) => { const s = i && typeof i === "object" && "cards" in i ? Object.assign({}, i, { cards, loading: false }) : i; return [s, () => {}] }, useEffect: (f) => f && f() };
const ctx = { window: { __ModuleLoader__: { load: (d) => { ctx.def = d } }, open: () => {} }, require: (n) => (n === "react" ? React : {}),
  fetch: async (u, i) => {
    // 真实 DSH 页面在 5188，面板 API 不在同源；同源先探一次会 404，再落到 41790。
    // 这里把 5188 的 /api/access/* 明确模拟成 404，验证「同源优先 + 失败回落」而不是让桩把 404 也当成功。
    const sameOriginApi = /^http:\/\/127\.0\.0\.1:5188\/api\/access\//.test(String(u));
    posts.push({ u, m: (i && i.method) || "GET", ok: !sameOriginApi });
    if (sameOriginApi) return { ok: false, status: 404, text: async () => "not found", json: async () => ({}) };
    const payload = /cards$/.test(u) ? { ok: true, cards } : { ok: true, message: "done" };
    return { ok: true, text: async () => JSON.stringify(payload), json: async () => payload };
  },
  location: { hostname: "127.0.0.1", origin: "http://127.0.0.1:5188" }, navigator: { clipboard: { writeText: async () => {} } },
  console, setInterval: () => 0, clearInterval: () => {}, setTimeout: () => 0 };
vm.createContext(ctx); vm.runInContext(fs.readFileSync(new URL("../client/index.js", import.meta.url), "utf8"), ctx);
let Section = null;
ctx.def.factory(ctx.require, {}, {}).apply({ require: ctx.require, slots: { inject: (n, cb) => cb(), register: (o, f) => { Section = f } } });
const tree = Section();
const buttons = [];
(function walk(n) { if (!n) return; if (Array.isArray(n)) return n.forEach(walk); if (typeof n !== "object") return;
  if (n.t === "button") buttons.push(n); (n.k || []).forEach(walk); })(tree);

let pass = 0, fail = 0;
const chk = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? "ok   " : "FAIL ") + n + (x ? "  [" + x + "]" : "")) };
const actions = buttons.filter((b) => b.p && b.p["data-wr"] === "action");
const live = actions.filter((b) => !(b.p && b.p.disabled));
chk("动作按钮共 4 个，可点 = 4 减终态", actions.length === 4 && live.length <= 4, "actions=" + actions.length + " live=" + live.length);
before: { }
const before = posts.length;
for (const b of live) b.p.onClick();
await new Promise((r) => setTimeout(r, 30));
const newPosts = posts.slice(before).filter((x) => x.m === "POST");
// 带输入框的卡片第一次点击只是展开表单，不发 POST
const expectPosts = live.filter((b) => {
  const card = cards.find((c) => (b.k || []).join("") === c.action.label && !c.action.terminal);
  return !card || (card.fields || []).length === 0;
}).length;
const actionPosts = newPosts.filter((x) => /\/api\/access\/card\//.test(x.u));
const okPosts = actionPosts.filter((x) => x.ok);
chk("无表单的可点按钮各发一次成功 POST（同源 404 试探不算）", okPosts.length === expectPosts, "ok=" + okPosts.length + " expect=" + expectPosts + " all=" + actionPosts.length);
chk("成功的动作 POST 全部指向 41790", okPosts.every((x) => x.u.startsWith("http://127.0.0.1:41790/api/access/card/")), okPosts[0] && okPosts[0].u);
const disabled = actions.filter((b) => b.p && b.p.disabled);
const before2 = posts.length;
for (const b of disabled) b.p.onClick();
await new Promise((r) => setTimeout(r, 20));
chk("终态按钮点击无请求", posts.length === before2, "delta=" + (posts.length - before2));
chk("没有任何下载调用", !posts.some((x) => /download/.test(x.u)), "no-download");
// 有输入项的卡片：第一次点击只展开表单，不发请求
const cfBtn = actions.find((b) => (b.k || []).join("") === "配置 Worker");
if (cfBtn) {
  const beforeCf = posts.length;
  cfBtn.p.onClick();
  await new Promise((r) => setTimeout(r, 20));
  chk("部署 Worker 第一次点击只展开表单", posts.length === beforeCf, "delta=" + (posts.length - beforeCf));
}
console.log("\nSUMMARY total=" + (pass + fail) + " pass=" + pass + " fail=" + fail);
process.exit(fail ? 1 : 0);
