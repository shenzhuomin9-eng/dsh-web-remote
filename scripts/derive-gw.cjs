const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/client/index.js";
let s=fs.readFileSync(p,"utf8");
s=s.replace("    var GW = 'http://127.0.0.1:41790'",
 "    // 本地设置页 → 直连插件网关；从公网固定链接打开 → 同源（funnel 已反代到网关）。\n    var GW = /\\.ts\\.net$/i.test(location.hostname) ? location.origin : 'http://127.0.0.1:41790'");
fs.writeFileSync(p,s);
console.log("GW_DERIVED");
