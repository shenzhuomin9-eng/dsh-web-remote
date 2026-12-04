const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/scripts/verify-panel-ui.mjs";
let s=fs.readFileSync(p,"utf8");
s=s.replace('showsPerStepPath: flat.includes("下一步")','showsPerStepPath: flat.indexOf("固定链接") < flat.indexOf("Tailscale")');
fs.writeFileSync(p,s);
console.log("ORDER_ASSERT");
