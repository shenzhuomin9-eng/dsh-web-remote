const fs=require("node:fs");
const b="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/bootstrap.js";
let lines=fs.readFileSync(b,"utf8").split(String.fromCharCode(10));
const seen=new Set(); const out=[];
for(const l of lines){
  if(/^import .*mobile-bridge\.js'/.test(l)){
    const key="bridge";
    if(seen.has(key)) continue;
    seen.add(key);
    out.push("import { installMobile, mobileState } from './mobile-bridge.js'");
    continue;
  }
  out.push(l);
}
let s=out.join(String.fromCharCode(10));
s=s.replace(/export function mobileInfo\(\) \{[\s\S]*?\n\}/, "export function mobileInfo() {\n  try { return mobileState() } catch { return { installed: false, version: '', inBundles: false, ready: false } }\n}");
fs.writeFileSync(b,s);
console.log("DEDUPED");
