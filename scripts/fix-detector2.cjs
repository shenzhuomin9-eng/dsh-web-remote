const fs=require("node:fs");
const b="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/bootstrap.js";
let s=fs.readFileSync(b,"utf8");
s=s.replace("const funnelOn = /Funnel on/.test(funnelOut) && new RegExp(String(portForFunnel())).test(funnelOut)",
            "const funnelOn = /Funnel on/.test(funnelOut) && /41790|:10000/.test(funnelOut)");
fs.writeFileSync(b,s);
console.log("DETECTOR_OK");
