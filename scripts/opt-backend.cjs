const fs=require("node:fs");
const R="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/";
// --- 1) 镜像固定 auto（不再读配置） ---
let b=fs.readFileSync(R+"lib/bootstrap.js","utf8");
b=b.replace("  const urls = candidateUrls(kind, mirrorOf(stateDir))", "  const urls = candidateUrls(kind, 'auto')");
// 2) cf-start 改成 job 并回传错误
const cfStart=/  if \(name === 'cf-start'\) \{[\s\S]*?\n  \}\n/;
const cfNew=[
"  if (name === 'cf-start') {",
"    const cf = cloudflareState(stateDir)",
"    if (!cf.installed) return { ok: false, code: 'CF_NOT_INSTALLED', message: '先点「下载 cloudflared」' }",
"    if (cf.running) return { ok: true, action: name, already: true, url: cf.url }",
"    if (isRunning('cf-start')) return { ok: true, action: name, jobId: 'cf-start', running: true }",
"    startJob('cf-start', 'cf-start', function (job) {",
"      return new Promise(function (resolve, reject) {",
"        job.message = '正在启动 cloudflared 隧道…'",
"        const child = spawn(cf.bin, ['tunnel', '--url', 'http://127.0.0.1:' + (o.gatewayPort || 41790), '--no-autoupdate'], { windowsHide: true, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })",
"        let buf = ''",
"        const onData = function (chunk) {",
"          buf += String(chunk)",
"          const m = new RegExp('https://[a-z0-9-]+\\.trycloudflare\\.com').exec(buf)",
"          if (m) { job.message = '隧道已就绪：' + m[0]; job.result = { url: m[0] }; resolve({ url: m[0] }) }",
"        }",
"        if (child.stdout) child.stdout.on('data', onData)",
"        if (child.stderr) child.stderr.on('data', onData)",
"        child.on('error', function (e) { reject(e) })",
"        setTimeout(function () { resolve({ url: '' }) }, 25000)",
"      })",
"    })",
"    return { ok: true, action: name, jobId: 'cf-start', started: true, message: '正在启动隧道，几秒后给出地址' }",
"  }",
"",
].join(String.fromCharCode(10));
if(!cfStart.test(b)) { console.log("CF_START_MISS") } else { b=b.replace(cfStart, cfNew); console.log("CF_START_JOB") }
// 3) hostname 缓存（避免每次 status 很慢）
b=b.replace("export function tailscaleState() {", "let tsCache = { at: 0, value: null }\nexport function tailscaleState() {\n  if (tsCache.value && Date.now() - tsCache.at < 20000) return tsCache.value\n  const v = tailscaleStateUncached()\n  tsCache = { at: Date.now(), value: v }\n  return v\n}\nexport function tailscaleStateUncached() {");
fs.writeFileSync(R+"lib/bootstrap.js", b);
console.log("BOOTSTRAP_DONE");
