import fs from "node:fs";
import vm from "node:vm";
import { buildCards, RELAY_PORT } from "file:///C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/cards.js";
const cards = buildCards({ stateDir: "C:/tmp/none", lanIp: () => "192.168.76.75", lanPort: 41794, key: "k", lanListening: true,
  tailscale: { loggedIn: true, hostname: "h.ts.net", funnelOn: true }, worker: {}, relay: { port: RELAY_PORT, listening: false } });
cards.forEach((c, i) => { if (c.order !== i + 1) throw new Error("order mismatch " + c.id) });
const posts = [];
const React = { createElement: (t, p, ...k) => ({ t, p: p || {}, k: k.flat().filter((x) => x != null) }),
  useState: (i) => { const s = i && typeof i === "object" && "cards" in i ? Object.assign({}, i, { cards, loading: false }) : i; return [s, () => {}] }, useEffect: (f) => f && f() };
const ctx = { window: { __ModuleLoader__: { load: (d) => { ctx.def = d } }, open: () => {} }, require: (n) => (n === "react" ? React : {}),
  fetch: async (u, i) => {
    posts.push({ u, m: (i && i.method) || "GET" });
    const payload = /cards$/.test(u) ? { ok: true, cards } : { ok: true, message: "done" };
    return { ok: true, text: async () => JSON.stringify(payload), json: async () => payload };
  },
  location: { hostname: "127.0.0.1", origin: "http://127.0.0.1:5188" }, navigator: { clipboard: { writeText: async () => {} } },
  console, setInterval: () => 0, clearInterval: () => {}, setTimeout: () => 0 };
vm.createContext(ctx); vm.runInContext(fs.readFileSync("C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/client/index.js", "utf8"), ctx);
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
chk("无表单的可点按钮各发一次 POST", newPosts.length === expectPosts, "posts=" + newPosts.length + " expect=" + expectPosts);
chk("POST 全部指向 41790", newPosts.every((x) => x.u.startsWith("http://127.0.0.1:41790/api/access/card/")), newPosts[0] && newPosts[0].u);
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
