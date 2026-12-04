const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/README.md";
let s=fs.readFileSync(p,"utf8");
const marker="## 与 dsh-web-mobile 的关系";
const cut=s.indexOf(marker);
if(cut>=0) s=s.slice(0,cut);
const section=[
"## 与 dsh-web-mobile 的关系（融合，不 fork）",
"",
"移动端适配（弹窗浮层、安全区、大 JSON 压缩、平板限宽）由 [dsh-web-mobile](https://github.com/mexiaosqwq/dsh-web-mobile) 提供。",
"本插件**不复制它的代码**，而是在向导里检测并按需一键安装它（\`lib/mobile-bridge.js\`），",
"这样上游发版能直接吃到，也不会因为 fork 掉队。",
"",
"- 已安装：向导里显示「移动端适配：已启用 vX.Y.Z」；",
"- 未安装：显示「安装移动端适配（推荐）」，点一下自动执行 \`dsh plugin add dsh-web-mobile\`。",
"",
].join("\n");
fs.writeFileSync(p, s.replace(/\s*$/,"") + "\n\n" + section);
console.log("README_FIXED");
