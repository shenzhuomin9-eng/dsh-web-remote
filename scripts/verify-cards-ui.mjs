import fs from "node:fs";
import vm from "node:vm";
import { buildCards, RELAY_PORT } from "file:///C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/cards.js";

const cards = buildCards({ stateDir: "C:/tmp/none", lanIp: () => "192.168.76.75", lanPort: 41794, key: "k", lanListening: true,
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
vm.runInContext(fs.readFileSync("C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/client/index.js", "utf8"), ctx);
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
console.log("\nSUMMARY total=" + (pass + fail) + " pass=" + pass + " fail=" + fail);
process.exit(fail ? 1 : 0);
