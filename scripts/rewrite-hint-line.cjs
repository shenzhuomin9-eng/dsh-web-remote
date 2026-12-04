const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/client/index.js";
let lines=fs.readFileSync(p,"utf8").split(String.fromCharCode(10));
const i=lines.findIndex(l=>l.trim().startsWith("var DEFAULT_VENDOR_HINT"));
if(i<0){console.log("NO_LINE");process.exit(1)}
lines[i]="    var DEFAULT_VENDOR_HINT = '%USERPROFILE%\\\\.dsh\\\\dsh-web-remote\\\\vendor'";
fs.writeFileSync(p, lines.join(String.fromCharCode(10)));
console.log("LINE_REWRITTEN");
