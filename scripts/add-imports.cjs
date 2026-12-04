const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/gateway.js";
let s=fs.readFileSync(p,"utf8");
if(!s.includes("from './bootstrap.js'")){
  s = "import { bootstrapState, bootstrapAction } from './bootstrap.js'\nimport os from 'node:os'\nimport path from 'node:path'\n" + s;
  fs.writeFileSync(p,s);
  console.log("IMPORTS_ADDED");
} else console.log("ALREADY");
