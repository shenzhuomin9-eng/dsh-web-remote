const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/client/index.js";
let s=fs.readFileSync(p,"utf8");
// act 支持回调
s=s.replace("      function act(name, query) {", "      function act(name, query, onDone) {");
s=s.replace("          setTimeout(load, 1200)", "          if (typeof onDone === 'function') onDone(r)\n          setTimeout(load, 1200)");
// 还原 -> 选择
const bad = [
"          h('button', {",
"            style: S.ghost,",
"            onClick: function () { set(function (p) { return Object.assign({}, p, { dir: p.savedDir }) }) },",
"          }, '还原')),",
].join("\n");
const good = [
"          h('button', {",
"            style: S.ghost,",
"            onClick: function () {",
"              act('pick-vendor-dir', null, function (r) {",
"                if (r && r.vendorDir) set(function (p) { return Object.assign({}, p, { dir: r.vendorDir, savedDir: r.vendorDir }) })",
"              })",
"            },",
"          }, s.busy === 'pick-vendor-dir' ? '选择中…' : '选择…')),",
].join("\n");
if(!s.includes(bad)){ console.log("BTN_PATTERN_MISS") } else { s=s.replace(bad, good); console.log("PICK_BUTTON_ADDED") }
fs.writeFileSync(p,s);
