const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/client/index.js";
let s=fs.readFileSync(p,"utf8");
s=s.replace("label: function () { return 'web remote' }", "label: function () { return '🌐 web remote' }");
fs.writeFileSync(p,s);
console.log("LABEL_ICON", s.includes('🌐 web remote'));
