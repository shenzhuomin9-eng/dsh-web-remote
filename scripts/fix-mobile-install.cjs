const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/mobile-bridge.js";
let s=fs.readFileSync(p,"utf8");
if(!s.includes("already")){
  s=s.replace("export function installMobile(cliPath) {", "export function installMobile(cliPath) {\n  const now = mobileState()\n  if (now.ready) return { ok: true, already: true, version: now.version }\n  if (now.installed && !now.inBundles) {\n    return { ok: false, code: 'MOBILE_NOT_IN_BUNDLES', message: '已安装但未加入 bundles，请手动执行 dsh plugin add dsh-web-mobile' }\n  }");
  s=s.replace("execFileSync(cli, ['plugin', '--profile', 'desktop', 'add', 'dsh-web-mobile'], {", "execFileSync(cli, ['plugin', '--profile', 'desktop', 'add', 'dsh-web-mobile'], { shell: true,");
  fs.writeFileSync(p,s);
  console.log("MOBILE_INSTALL_FIXED");
} else console.log("ALREADY");
