const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/gateway.js";
let s=fs.readFileSync(p,"utf8");
const start=s.indexOf("const WR_INJECT = [");
const endMarker="export function injectHtml(html, req) {";
const endIdx=s.indexOf(endMarker);
if(start<0||endIdx<0){console.log("ANCHOR_MISS",start,endIdx);process.exit(1)}
// 找到 injectHtml 函数结束（下一个顶层空行 + 非缩进字符）
let i=endIdx, depth=0, started=false, end=endIdx;
for(; i<s.length; i++){ if(s[i]==="{"){depth++;started=true} else if(s[i]==="}"){depth--; if(started&&depth===0){end=i+1;break}} }
s = s.slice(0,start) + s.slice(end+1);
s = s.replace("const ASSET_CACHE = new Map()", "import { injectHtml } from './inject.js'\n\nconst ASSET_CACHE = new Map()");
fs.writeFileSync(p,s);
console.log("BLOCK_REMOVED");
