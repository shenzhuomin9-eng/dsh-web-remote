const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/bootstrap.js";
let s=fs.readFileSync(p,"utf8");
if(s.includes("vendorDirOf")){console.log("ALREADY");process.exit(0)}
s=s.replace("export function tailscaleState() {",
`export function vendorDirOf(stateDir) {
  try {
    const t = String(fs.readFileSync(path.join(stateDir, 'vendor-dir.txt'), 'utf8')).trim()
    if (t) return t
  } catch {}
  return path.join(stateDir, 'vendor')
}

export function tailscaleState() {`);
s=s.replace("    vendorDir: path.join(stateDir, 'vendor'),", "    vendorDir: vendorDirOf(stateDir),");
s=s.replace("cloudflared: cf.installed ? (cf.bin || '已安装') : path.join(stateDir, 'vendor', 'cloudflared.exe'),","cloudflared: cf.installed ? (cf.bin || '已安装') : path.join(vendorDirOf(stateDir), 'cloudflared.exe'),");
s=s.replace("    tailscale: ts.installed ? (which('tailscale') || '已安装') : path.join(stateDir, 'vendor', 'tailscale.msi'),","    tailscale: ts.installed ? (which('tailscale') || '已安装') : path.join(vendorDirOf(stateDir), 'tailscale.msi'),");
// 动作：设置安装目录
s=s.replace("  if (name === 'ts-install') {",
`  if (name === 'set-vendor-dir') {
    const dir2 = String((o && o.dir) || '').trim()
    if (!dir2) return { ok: false, code: 'DIR_REQUIRED', message: '需要一个目录' }
    try {
      fs.mkdirSync(dir2, { recursive: true })
      fs.writeFileSync(path.join(stateDir, 'vendor-dir.txt'), dir2)
      return { ok: true, action: name, vendorDir: dir2 }
    } catch (e) { return { ok: false, code: 'DIR_WRITE_FAILED', error: String((e && e.message) || e) } }
  }
  if (name === 'ts-install') {`);
// 下载目标改用可配置目录
s=s.replace("  const dir = path.join(stateDir, 'vendor')", "  const dir = vendorDirOf(stateDir)");
fs.writeFileSync(p,s);
console.log("VENDOR_DIR_SUPPORT", s.includes("vendorDirOf"));
