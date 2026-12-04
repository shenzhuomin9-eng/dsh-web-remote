const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/bootstrap.js";
let s=fs.readFileSync(p,"utf8");
if(s.includes("startJob")){console.log("ALREADY");process.exit(0)}
// import
s=s.replace("import { installMobile, mobileState } from './mobile-bridge.js'",
"import { installMobile, mobileState } from './mobile-bridge.js'\nimport { startJob, isRunning, downloadWithProgress } from './jobs.js'");
// ts-install -> job
const tsOld=/  if \(name === 'ts-install'\) \{[\s\S]*?\n  \}\n/;
const tsNew = [
"  if (name === 'ts-install') {",
"    if (which('tailscale')) return { ok: true, action: name, already: true }",
"    if (isRunning('ts-install')) return { ok: true, action: name, jobId: 'ts-install', running: true }",
"    startJob('ts-install', 'ts-install', async function (job) {",
"      const target = path.join(dir, 'tailscale.msi')",
"      job.message = '正在下载 Tailscale 安装包'",
"      await downloadWithProgress(TS_MSI, target, job)",
"      job.message = '正在安装（会弹系统权限确认，请点「是」）'",
"      await new Promise(function (resolve, reject) {",
"        const child = spawn('msiexec', ['/i', target, '/qn', '/norestart'], { stdio: 'ignore', windowsHide: false })",
"        child.on('exit', function (code) { code === 0 ? resolve() : reject(new Error('msiexec 退出码 ' + code)) })",
"        child.on('error', reject)",
"      })",
"      job.message = '安装完成'",
"      return { installed: true }",
"    })",
"    return { ok: true, action: name, jobId: 'ts-install', started: true }",
"  }",
"",
].join("\n");
if(!tsOld.test(s)){console.log("TS_PATTERN_MISS")}else{s=s.replace(tsOld,tsNew);console.log("TS_JOB")}
// cf-install -> job
const cfOld=/  if \(name === 'cf-install'\) \{[\s\S]*?\n  \}\n/;
const cfNew = [
"  if (name === 'cf-install') {",
"    if (which('cloudflared')) return { ok: true, action: name, already: true }",
"    if (isRunning('cf-install')) return { ok: true, action: name, jobId: 'cf-install', running: true }",
"    startJob('cf-install', 'cf-install', async function (job) {",
"      const target = path.join(dir, 'cloudflared.exe')",
"      job.message = '正在下载 cloudflared'",
"      await downloadWithProgress(CF_EXE, target, job)",
"      job.message = '已下载到 ' + target",
"      return { path: target }",
"    })",
"    return { ok: true, action: name, jobId: 'cf-install', started: true }",
"  }",
"",
].join("\n");
if(!cfOld.test(s)){console.log("CF_PATTERN_MISS")}else{s=s.replace(cfOld,cfNew);console.log("CF_JOB")}
fs.writeFileSync(p,s);
