const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/scripts/smoke-panel.mjs";
let s=fs.readFileSync(p,"utf8");
s=s.replace('fs.readFileSync("/tmp/boot.json", "utf8")','fs.readFileSync(new URL("./.tmp-boot.json", import.meta.url), "utf8")');
fs.writeFileSync(p,s);
console.log("PATH_FIXED");
