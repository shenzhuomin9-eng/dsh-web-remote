const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/bootstrap.js";
let s=fs.readFileSync(p,"utf8");
if(s.includes("downloadWithMirrors")){console.log("ALREADY");process.exit(0)}
// 1) helper
s=s.replace("export function tailscaleState() {", `async function downloadWithMirrors(kind, target, job, stateDir) {
  const urls = candidateUrls(kind, mirrorOf(stateDir))
  let lastErr = null
  for (const url of urls) {
    let host = url
    try { host = new URL(url).host } catch (e) {}
    try {
      job.message = '正在从 ' + host + ' 下载'
      return await downloadWithProgress(url, target, job)
    } catch (e) {
      lastErr = e
      job.message = host + ' 失败，换下一个源'
    }
  }
  throw lastErr || new Error('所有下载源都失败')
}

export function tailscaleState() {`);
// 2) 两个下载点改用镜像链路
s=s.replace("      await downloadWithProgress(TS_MSI, target, job)", "      await downloadWithMirrors('tailscale', target, job, stateDir)");
s=s.replace("      await downloadWithProgress(CF_EXE, target, job)", "      await downloadWithMirrors('cloudflared', target, job, stateDir)");
// 3) payload 增加 mirror
s=s.replace("    paths: paths,", "    paths: paths,\n    mirror: mirrorOf(stateDir),");
// 4) 动作 set-mirror
s=s.replace("  if (name === 'set-vendor-dir') {", `  if (name === 'set-mirror') {
    const m = String((o && o.mirror) || '').trim() || 'auto'
    try {
      fs.writeFileSync(path.join(stateDir, 'mirror.txt'), m)
      return { ok: true, action: name, mirror: m }
    } catch (e) { return { ok: false, code: 'MIRROR_WRITE_FAILED', error: String((e && e.message) || e) } }
  }
  if (name === 'set-vendor-dir') {`);
fs.writeFileSync(p,s);
console.log("MIRROR_WIRED", s.includes("downloadWithMirrors"));
