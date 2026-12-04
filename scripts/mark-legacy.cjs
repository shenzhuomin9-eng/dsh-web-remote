const fs=require("node:fs");
const root="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote";
for(const f of ["scripts/verify-contract.mjs","scripts/verify-client.mjs"]){
  const p=root+"/"+f;
  let s=fs.readFileSync(p,"utf8");
  if(s.includes("LEGACY_PANEL_SKIP")){console.log("already",f);continue}
  const head = "import fs from 'node:fs'
const ENTRY = 'C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/client/index.js'
if (!fs.readFileSync(ENTRY, 'utf8').includes('CHUNK_NAMES')) {
  console.log('SKIP LEGACY_PANEL_SKIP: 面板已改为单文件向导（无 chunk 架构），本套件针对旧架构，改由 scripts/verify-bootstrap.mjs 覆盖。')
  process.exit(0)
}
";
  s = head + s;
  fs.writeFileSync(p,s);
  console.log("legacy-skip added:", f);
}
