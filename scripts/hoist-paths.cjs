const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/bootstrap.js";
let s=fs.readFileSync(p,"utf8");
const pathsBlock=/  const paths = \{[\s\S]*?\n  \}\n/;
const m=pathsBlock.exec(s);
if(!m){console.log("NO_BLOCK");process.exit(1)}
const block=m[0];
s=s.replace(block,"");
const anchor="  const steps = [";
if(!s.includes(anchor)){console.log("NO_ANCHOR");process.exit(1)}
s=s.replace(anchor, block + anchor);
fs.writeFileSync(p,s);
console.log("HOISTED");
