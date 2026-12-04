const fs=require("node:fs");
// 1) jobs：把 result.authUrl 暴露出来
const j="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/jobs.js";
let js=fs.readFileSync(j,"utf8");
if(!js.includes("authUrl: (job.result")){
  js=js.replace("      message: job.message, error: job.error,",
"      message: job.message, error: job.error,\n      authUrl: (job.result && job.result.authUrl) || ''");
  fs.writeFileSync(j,js);
  console.log("JOBS_AUTHURL");
}
// 2) bootstrap：ts-login 改成 job + 自动开浏览器
const b="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/bootstrap.js";
let s=fs.readFileSync(b,"utf8");
const oldLogin=/  if \(name === 'ts-login'\) \{[\s\S]*?\n  \}\n/;
const newLogin=[
"  if (name === 'ts-login') {",
"    const st = tailscaleState()",
"    if (!st.installed) return { ok: false, code: 'TS_NOT_INSTALLED', message: '先安装 Tailscale' }",
"    if (st.loggedIn) return { ok: true, action: name, already: true, hostname: st.hostname }",
"    if (isRunning('ts-login')) return { ok: true, action: name, jobId: 'ts-login', running: true }",
"    startJob('ts-login', 'ts-login', function (job) {",
"      return new Promise(function (resolve, reject) {",
"        job.message = '正在拉起登录…'",
"        const child = spawn('tailscale', ['up', '--accept-routes'], { windowsHide: true })",
"        let buf = ''",
"        const timer = setTimeout(function () {",
"          // 一分钟还没拿到就放弃等待，但进程继续（用户可能已在浏览器完成）",
"          resolve({ authUrl: job.authUrl || '' })",
"        }, 60000)",
"        const onData = function (chunk) {",
"          buf += String(chunk)",
"          const m = /https:\/\/login\.tailscale\.com\/a\/[A-Za-z0-9]+/.exec(buf)",
"          if (m && !job.authUrl) {",
"            job.authUrl = m[0]",
"            job.message = '已生成登录链接，正在打开浏览器'",
"            try { spawn('powershell', ['-NoProfile', '-Command', 'Start-Process \"' + m[0] + '\"'], { windowsHide: true, detached: true, stdio: 'ignore' }).unref() } catch (e) {}",
"          } else if (!job.authUrl) {",
"            job.message = '等待授权链接…'",
"          }",
"        }",
"        if (child.stdout) child.stdout.on('data', onData)",
"        if (child.stderr) child.stderr.on('data', onData)",
"        child.on('exit', function (code) {",
"          clearTimeout(timer)",
"          const st2 = tailscaleState()",
"          if (st2.loggedIn) { job.message = '登录成功 ' + (st2.hostname || ''); return resolve({ authUrl: job.authUrl || '', hostname: st2.hostname }) }",
"          resolve({ authUrl: job.authUrl || '', exitCode: code })",
"        })",
"        child.on('error', function (e) { clearTimeout(timer); reject(e) })",
"      })",
"    })",
"    return { ok: true, action: name, jobId: 'ts-login', started: true, message: '已开始登录：稍等会出现授权链接（也会自动打开浏览器）' }",
"  }",
"",
].join("\n");
if(!oldLogin.test(s)){console.log("LOGIN_PATTERN_MISS")}else{s=s.replace(oldLogin,newLogin);fs.writeFileSync(b,s);console.log("LOGIN_JOB")}
