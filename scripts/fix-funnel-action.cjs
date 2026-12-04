const fs=require("node:fs");
const b="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/bootstrap.js";
let s=fs.readFileSync(b,"utf8");
s=s.replace("const on = run('tailscale', ['funnel', String(port), 'on'], 20000)",
            "const on = run('tailscale', ['funnel', '--bg', String(port)], 25000)");
s=s.replace("const funnelOn = /10000/.test(funnelOut)", "const funnelOn = /Funnel on/.test(funnelOut) && new RegExp(String(portForFunnel())).test(funnelOut)");
fs.writeFileSync(b,s);
console.log("FUNNEL_ACTION_UPDATED");
