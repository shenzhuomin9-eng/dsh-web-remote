const fs=require("node:fs");
const b="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/bootstrap.js";
let s=fs.readFileSync(b,"utf8");
s=s.replace("const funnelOn = /10000|443/.test(funnel.out || '') && /on/i.test(funnel.out || '')",
            "const funnelOut = String(funnel.out || '')\n  const funnelOn = /10000/.test(funnelOut)");
fs.writeFileSync(b,s);
console.log("DETECTOR_FIXED");
