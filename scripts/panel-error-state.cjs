const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/client/index.js";
let s=fs.readFileSync(p,"utf8");
if(s.includes("d.error")){console.log("ALREADY");process.exit(0)}
const anchor="      var kids = [";
const ins=[
"      if (d && d.ok === false) {",
"        return h('div', { style: S.wrap },",
"          h('div', { style: S.title }, 'web remote'),",
"          h('div', { style: { color: '#f87171', marginTop: 8 } }, '后端返回错误：' + (d.error || d.code || '未知错误')),",
"          h('div', { style: S.hint }, '宿主插件进程里的代码比磁盘旧，重启一次 DSH 就会恢复正常。'))",
"      }",
"",
].join("\n");
if(!s.includes(anchor)){console.log("NO_ANCHOR")}else{
  s=s.replace(anchor, ins + anchor);
  fs.writeFileSync(p,s);
  console.log("ERROR_STATE_ADDED");
}
