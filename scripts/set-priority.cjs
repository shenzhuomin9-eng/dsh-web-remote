const fs=require("node:fs");
const b="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/bootstrap.js";
let s=fs.readFileSync(b,"utf8");
// 1) 严格优先级：lan > tailnet-direct > cloudflare > tailnet-funnel > frp；延迟只做同优先级排序
const oldPick=/export function pickFastest\(routes\) \{[\s\S]*?\n\}/;
const newPick=[
"export function pickFastest(routes) {",
"  const up = (routes || []).filter((r) => r && r.url && r.reachable !== false)",
"  if (!up.length) return null",
"  // 用户指定优先级：局域网 > Tailscale 打洞 > Cloudflare > Tailscale funnel > frp",
"  const rank = { lan: 0, 'tailnet-direct': 1, cloudflare: 2, 'tailnet-funnel': 3, frp: 4 }",
"  up.sort(function (a, b) {",
"    const ra = rank[a.id] ?? 9, rb = rank[b.id] ?? 9",
"    if (ra !== rb) return ra - rb",
"    return (a.latencyMs ?? 9999) - (b.latencyMs ?? 9999)",
"  })",
"  return up[0]",
"}",
].join("\n");
if(!oldPick.test(s)){console.log("PICK_PATTERN_MISS")} else { s=s.replace(oldPick,newPick); fs.writeFileSync(b,s); console.log("PRIORITY_ORDER_SET") }
