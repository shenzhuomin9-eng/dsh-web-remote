const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/client/index.js";
let s=fs.readFileSync(p,"utf8");
if(s.includes("mobile-install")){console.log("ALREADY");process.exit(0)}
const anchor="          step.id === 'cloudflare' && !step.installed";
const ins=[
"          step.id === 'mobile' && !step.ready",
"            ? h('div', { style: { marginTop: 8 } }, h('button', { style: S.btnGhost, onClick: function () { act('mobile-install') } }, s.busy === 'mobile-install' ? '安装中…' : '安装移动端适配（推荐）'))",
"            : null,",
].join("\n");
if(!s.includes(anchor)){console.log("NO_ANCHOR");process.exit(1)}
s=s.replace(anchor, ins+"\n"+anchor);
fs.writeFileSync(p,s);
console.log("MOBILE_STEP_ADDED");
