const fs=require("node:fs");
const b="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/bootstrap.js";
let s=fs.readFileSync(b,"utf8");
if(!s.includes("export async function selectRootRoute")){
  s = s.replace("export function pickFastest(routes) {", "export async function selectRootRoute(list, opts) {\n  const probe = (opts && opts.probe) || function () { return Promise.resolve(null) }\n  const timeoutMs = (opts && opts.timeoutMs) || 1500\n  const timings = []\n  for (const route of list || []) {\n    const url = route && route.url\n    if (!url) continue\n    const started = Date.now()\n    let ok = false\n    try {\n      const r = await probe(route, url, timeoutMs)\n      ok = r && typeof r === 'object' ? (r.status ? r.status < 500 : r.ok !== false) : Boolean(r)\n    } catch { ok = false }\n    timings.push({ id: route.id, url, ms: Date.now() - started, ok })\n  }\n  timings.sort(function (a, b) { return a.ok !== b.ok ? (a.ok ? -1 : 1) : a.ms - b.ms })\n  const winner = timings.find(function (t) { return t.ok }) || timings[0] || null\n  return { winner: winner ? winner.id : null, entry: winner ? winner.url : '', timings }\n}\n" + "\nexport function pickFastest(routes) {");
  fs.writeFileSync(b,s);
  console.log("EXPORTED");
} else console.log("ALREADY");
const g="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/gateway.js";
let t=fs.readFileSync(g,"utf8");
const start=t.indexOf("  // HOTFIX: 团队版本引用了未定义的 selectRootRoute");
const end=t.indexOf("  function refreshRootPick() {");
if(start>=0 && end>start){ t = t.slice(0,start) + t.slice(end); fs.writeFileSync(g,t); console.log("LOCAL_DUP_REMOVED") } else console.log("NO_LOCAL_DUP");
