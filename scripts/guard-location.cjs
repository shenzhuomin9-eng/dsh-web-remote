const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/client/index.js";
let s=fs.readFileSync(p,"utf8");
s=s.replace("var GW = /\\.ts\\.net$/i.test(location.hostname) ? location.origin : 'http://127.0.0.1:41790'",
 "var GW = (typeof location !== 'undefined' && /\\.ts\\.net$/i.test(location.hostname)) ? location.origin : 'http://127.0.0.1:41790'");
fs.writeFileSync(p,s);
console.log("GUARDED");
