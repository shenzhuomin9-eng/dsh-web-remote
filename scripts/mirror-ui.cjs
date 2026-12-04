const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/client/index.js";
let s=fs.readFileSync(p,"utf8");
if(s.includes("下载源")){console.log("ALREADY");process.exit(0)}
const anchor="      ;(d.steps || []).forEach(function (step) {";
const card=[
"      var mirrorOptions = [",
"        { id: 'auto', label: '自动（推荐）' },",
"        { id: 'github', label: 'GitHub 官方' },",
"        { id: 'ghproxy', label: 'ghproxy 加速' },",
"      ]",
"      kids.push(h('div', { key: 'mirror', style: S.card },",
"        h('div', { style: { fontWeight: 600, marginBottom: 6 } }, '下载源'),",
"        h('div', { style: S.row },",
"          mirrorOptions.map(function (opt) {",
"            var active = (d.mirror || 'auto') === opt.id",
"            return h('button', {",
"              key: opt.id,",
"              style: Object.assign({}, active ? S.btn : S.ghost),",
"              onClick: function () { act('set-mirror', 'mirror=' + encodeURIComponent(opt.id)) },",
"            }, opt.label)",
"          })),",
"        h('div', { style: S.hint }, '自动会依次尝试 GitHub 直连 → ghproxy → gh-proxy → ghfast，哪个通就用哪个。')))",
"",
].join("\n");
if(!s.includes(anchor)){console.log("NO_ANCHOR")}else{
  s=s.replace(anchor, card + anchor);
  fs.writeFileSync(p,s);
  console.log("MIRROR_UI_ADDED");
}
