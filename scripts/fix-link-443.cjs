const fs=require("node:fs");
const b="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/bootstrap.js";
let s=fs.readFileSync(b,"utf8");
s=s.replace("  const primary = host ? 'https://' + host + (port === 443 ? '/' : ':' + port + '/') : ''",
            "  const primary = host ? 'https://' + host + '/' : ''");
fs.writeFileSync(b,s);
console.log("LINK_443");
