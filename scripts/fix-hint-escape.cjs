const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/client/index.js";
let s=fs.readFileSync(p,"utf8");
const bad=/var DEFAULT_VENDOR_HINT = '[^']*'/;
if(!bad.test(s)){console.log("NO_LINE")}else{
  s=s.replace(bad, "var DEFAULT_VENDOR_HINT = '%USERPROFILE%\\\\\\.dsh\\\\dsh-web-remote\\\\vendor'");
  fs.writeFileSync(p,s);
  console.log("HINT_ESCAPE_FIXED", bad.test(s));
}
