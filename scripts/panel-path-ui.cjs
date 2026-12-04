const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/client/index.js";
let s=fs.readFileSync(p,"utf8");
if(s.includes("默认位置")){console.log("ALREADY");process.exit(0)}
// 步骤里显示安装位置
s=s.replace("          btn))",
"          step.installPath ? h('div', { style: S.hint }, '默认位置：' + step.installPath) : null,\n          btn))");
// 顶部显示总安装目录
s=s.replace("'按顺序点按钮；全部就绪后只复制一个链接，手机打开它会自动选最快线路。'",
"'按顺序点按钮（下载/登录由你点，其余自动完成）；全部就绪后只复制一个链接。'");
s=s.replace("      ;(d.steps || []).forEach(function (step) {",
"      if (d.paths && d.paths.vendorDir) {\n        kids.push(h('div', { key: 'vdir', style: S.hint }, '默认安装目录：' + d.paths.vendorDir))\n      }\n      ;(d.steps || []).forEach(function (step) {");
fs.writeFileSync(p,s);
console.log("PANEL_PATH_UI", s.includes("默认位置"));
