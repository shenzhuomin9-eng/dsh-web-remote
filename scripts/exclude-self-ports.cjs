const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/gateway.js";
let s=fs.readFileSync(p,"utf8");
if(s.includes("selfPorts")){console.log("ALREADY");process.exit(0)}
const anchor="      if (state.targetPort && await probeTarget(state.targetPort)) return state.targetPort";
const ins=[
"      // 自身端口（网关/各线路）也在代理 DSH，探活必然成功——必须排除，否则会把自己认成宿主。",
"      const selfPorts = new Set([",
"        Number(cfg.gateway.port),",
"        Number(cfg.routes && cfg.routes.lan && cfg.routes.lan.port),",
"        Number(cfg.routes && cfg.routes['tailnet-direct'] && cfg.routes['tailnet-direct'].port),",
"        Number(cfg.routes && cfg.routes['tailnet-funnel'] && cfg.routes['tailnet-funnel'].funnelPort),",
"        Number(cfg.routes && cfg.routes.cloudflare && cfg.routes.cloudflare.port),",
"      ].filter(function (n) { return Number.isFinite(n) && n > 0 }))",
"      if (state.targetPort && !selfPorts.has(Number(state.targetPort)) && await probeTarget(state.targetPort)) return state.targetPort",
].join("\n");
if(!s.includes(anchor)){console.log("NO_ANCHOR");process.exit(1)}
s=s.replace(anchor, ins);
s=s.replace("      for (const candidate of candidates) {",
            "      candidates = candidates.filter(function (c) { return !selfPorts.has(Number(c)) })\n      for (const candidate of candidates) {");
fs.writeFileSync(p,s);
console.log("SELF_PORT_EXCLUDED");
