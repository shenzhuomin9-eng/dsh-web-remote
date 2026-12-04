const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/client/index.js";
let s=fs.readFileSync(p,"utf8");
if(s.includes("DEFAULT_VENDOR_HINT")){console.log("ALREADY");process.exit(0)}
s=s.replace("    var SECTION_ORDER = 23",
"    var SECTION_ORDER = 23\n    // 后端没给路径时也要有可见默认值（%USERPROFILE% 在浏览器里无法展开，只作提示）\n    var DEFAULT_VENDOR_HINT = '(默认) %USERPROFILE%\\\\\\\\.dsh\\\\dsh-web-remote\\\\vendor'");
s=s.replace("placeholder: s.savedDir || ''","placeholder: s.savedDir || DEFAULT_VENDOR_HINT");
s=s.replace("'默认：' + (s.savedDir || '(读取中)') +","'默认：' + (s.savedDir || DEFAULT_VENDOR_HINT) +");
fs.writeFileSync(p,s);
console.log("FALLBACK_HINT", s.includes("DEFAULT_VENDOR_HINT"));
