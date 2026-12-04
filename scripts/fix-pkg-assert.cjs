const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/scripts/verify-package.mjs";
let s=fs.readFileSync(p,"utf8");
const start=s.indexOf("await check('cordis.patch.yml 同时挂载 host 与 client'");
if(start<0){console.log("NO_ANCHOR");process.exit(1)}
const end=s.indexOf("\n})\n", start);
if(end<0){console.log("NO_END");process.exit(1)}
const block=[
"await check('cordis.patch.yml 同时挂载 host 与 client', function () {",
"  // loader 要求顶层是 patch 操作数组；row 通过包名挂载，入口文件由 exports/main 指向。",
"  assert(/^- insert:/m.test(patchText), '顶层必须是 - insert: 数组')",
"  assert(/^\\s{4}- id: '?dsh-web-remote'?/m.test(patchText), 'row id 必须是 dsh-web-remote')",
"  assert(/^\\s{6}name: '?dsh-web-remote'?/m.test(patchText), 'row name 必须是 dsh-web-remote')",
"  assert(exists('lib/index.js'), 'host 入口不存在: lib/index.js')",
"  assert(exists('client/index.js'), 'client 入口不存在: client/index.js')",
"  return 'insert-row + host/client entries'",
"})",
].join("\n");
s=s.slice(0,start)+block+s.slice(end);
fs.writeFileSync(p,s);
console.log("PKG_ASSERT_REWRITTEN");
