const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/client/index.js";
let s=fs.readFileSync(p,"utf8");
if(s.includes("placeholder")){console.log("ALREADY");process.exit(0)}
// 1) 输入框给 placeholder + 默认提示
s=s.replace("            style: S.input, value: s.dir, spellCheck: false,",
"            style: S.input, value: s.dir, placeholder: s.savedDir || '', spellCheck: false,");
// 2) 提示行补默认值
s=s.replace("h('div', { style: S.hint }, '下载的 tailscale.msi / cloudflared.exe 会放在这里；保存后立即生效。')",
"h('div', { style: S.hint }, '默认：' + (s.savedDir || '(读取中)') + '　·　下载的 tailscale.msi / cloudflared.exe 会放在这里，保存后立即生效。')");
// 3) 输入为空时不要真的提交空值
s=s.replace("onClick: function () { act('set-vendor-dir', 'dir=' + encodeURIComponent(s.dir)) },",
"onClick: function () {\n              var target = String(s.dir || '').trim() || s.savedDir\n              if (!target) return\n              act('set-vendor-dir', 'dir=' + encodeURIComponent(target))\n            },");
fs.writeFileSync(p,s);
console.log("DEFAULT_DIR_UI", s.includes("placeholder"));
