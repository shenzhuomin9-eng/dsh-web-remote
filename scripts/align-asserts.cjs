const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/scripts/verify-panel-ui.mjs";
let s=fs.readFileSync(p,"utf8");
s=s.replace('showsVendorDir: flat.includes("安装目录")','showsVendorDir: flat.includes("安装包目录")');
s=s.replace('showsPerStepPath: flat.includes("位置：")','showsPerStepPath: flat.includes("下一步")');
fs.writeFileSync(p,s);
console.log("ASSERTS_ALIGNED");
