const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/gateway.js";
let s=fs.readFileSync(p,"utf8");
const start=s.indexOf("const WR_INJECT = [");
if(start<0){console.log("NO_WR");process.exit(1)}
const fIdx=s.indexOf("function injectHtml(html, req) {");
if(fIdx<0){console.log("NO_FN");process.exit(1)}
let depth=0, started=false, end=fIdx;
for(let i=fIdx;i<s.length;i++){ if(s[i]==="{"){depth++;started=true} else if(s[i]==="}"){depth--; if(started&&depth===0){end=i+1;break}} }
s = s.slice(0,start) + s.slice(end).replace(/^\s*\n/, "");
s = s.replace("const ASSET_CACHE = new Map()", "import { injectHtml } from './inject.js'\n\nconst ASSET_CACHE = new Map()");
fs.writeFileSync(p,s);
console.log("REMOVED ok", s.includes("function injectHtml"));
