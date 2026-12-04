const fs=require("node:fs");
const b="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/bootstrap.js";
let s=fs.readFileSync(b,"utf8");
if(s.includes("installPath")){console.log("ALREADY");process.exit(0)}
// 1) cloudflared 搜索路径加上既有的 D:\dsh-home 位置
s=s.replace("  let bin = which('cloudflared')",
"  const extra=[path.join(dir,'cloudflared.exe'),'D:/dsh-home/cloudflared/bin/cloudflared.exe']\n  let bin = which('cloudflared')\n  if(!bin) for(const cand of extra){ try{ fs.accessSync(cand); bin=cand; break }catch{} }");
// 2) state 增加 paths
s=s.replace("  return {\n    ok: true,\n    ready:",
"  const paths = {\n    vendorDir: path.join(stateDir, 'vendor'),\n    tailscale: ts.installed ? (which('tailscale') || '已安装') : path.join(stateDir, 'vendor', 'tailscale.msi'),\n    cloudflared: cf.installed ? (cf.bin || '已安装') : path.join(stateDir, 'vendor', 'cloudflared.exe'),\n  }\n  return {\n    ok: true,\n    paths: paths,\n    ready:");
// 3) steps 增加 installPath + cloudflare 一条
s=s.replace("    { id: 'mobile',", "    { id: 'cloudflare', title: 'Cloudflare（可选备用）', installed: cf.installed, ready: Boolean(cf.running),\n      detail: cf.installed ? (cf.running ? '运行中' + (cf.url ? ' ' + cf.url : '') : '已安装未运行') : '未安装',\n      action: cf.installed ? (cf.running ? '' : 'cf-start') : 'cf-install',\n      label: cf.installed ? '启动隧道' : '下载 cloudflared',\n      installPath: paths.cloudflared },\n    { id: 'mobile',");
s=s.replace("      action: ts.installed ? (ts.loggedIn ? '' : 'ts-login') : 'ts-install',","      installPath: paths.tailscale,\n      action: ts.installed ? (ts.loggedIn ? '' : 'ts-login') : 'ts-install',");
fs.writeFileSync(b,s);
console.log("PATHS_AND_CF_STEP", s.includes("installPath"));
