const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/gateway.js";
let s=fs.readFileSync(p,"utf8");
// 1) 去掉内联定义
s=s.replace(/\n\s*const dirFromQuery = new URL\('http:\/\/x' \+ String\(req\.url\|\|''\)\)\.searchParams\.get\('dir'\) \|\| ''/g, "");
// 2) 在 gwPort 之后统一定义
const anchor="        const gwPort = cfg.gateway.port";
if(!s.includes(anchor)){console.log("NO_ANCHOR");process.exit(1)}
if(!s.includes("const dirFromQuery = String")){
  s=s.replace(anchor, anchor + "\n        const dirFromQuery = String((new URL('http://x' + String(req.url || ''))).searchParams.get('dir') || '')");
}
fs.writeFileSync(p,s);
console.log("DIR_DEFINED", (s.match(/dirFromQuery/g)||[]).length);
