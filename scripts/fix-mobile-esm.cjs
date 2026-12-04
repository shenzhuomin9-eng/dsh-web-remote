const fs=require("node:fs");
const b="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/bootstrap.js";
let s=fs.readFileSync(b,"utf8");
s=s.replace("import path from 'node:path'", "import path from 'node:path'\nimport { mobileState, installMobile } from './mobile-bridge.js'");
s=s.replace(/export function mobileInfo() \{[\s\S]*?\n\}\n/, "export function mobileInfo() {\n  try { return mobileState() } catch { return { installed: false, version: '', inBundles: false, ready: false } }\n}\n");
s=s.replace(/      const \{ installMobile \} = require\('\.\/mobile-bridge\.js'\)\n      return installMobile\(\)/, "      return installMobile()");
fs.writeFileSync(b,s);
console.log("ESM_IMPORTS_FIXED");
