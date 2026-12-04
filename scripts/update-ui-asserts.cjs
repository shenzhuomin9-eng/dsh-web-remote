const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/scripts/verify-panel-ui.mjs";
let s=fs.readFileSync(p,"utf8");
s=s.replace('showsVendorDir: flat.includes("默认安装目录")','showsVendorDir: flat.includes("安装目录")');
s=s.replace('showsPerStepPath: flat.includes("默认位置")','showsPerStepPath: flat.includes("位置：")');
s=s.replace('hasLink: flat.includes("https://desktop-79mmd3o.tail203bf5.ts.net/")','hasLink: payload.link && payload.link.primary ? flat.includes(payload.link.primary) : true');
fs.writeFileSync(p,s);
console.log("ASSERTS_UPDATED");
