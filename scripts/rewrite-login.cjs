const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/bootstrap.js";
let s=fs.readFileSync(p,"utf8");
const start=s.indexOf("  if (name === 'ts-login') {");
const end=s.indexOf("  if (name === 'funnel-on') {");
if(start<0||end<0){console.log("ANCHOR_MISS");process.exit(1)}
const block=[
"  if (name === 'ts-login') {",
"    const st = tailscaleState()",
"    if (!st.installed) return { ok: false, code: 'TS_NOT_INSTALLED', message: '先安装 Tailscale' }",
"    if (st.loggedIn) return { ok: true, action: name, already: true, hostname: st.hostname }",
"    if (isRunning('ts-login')) return { ok: true, action: name, jobId: 'ts-login', running: true }",
"    startJob('ts-login', 'ts-login', function (job) {",
"      return new Promise(function (resolve, reject) {",
"        job.message = '正在获取授权链接…'",
"        let buf = ''",
"        let settled = false",
"        let timer = null",
"        function finish(code) {",
"          if (settled) return",
"          settled = true",
"          if (timer) clearTimeout(timer)",
"          const st2 = tailscaleState()",
"          if (st2.loggedIn) { job.message = '登录成功 ' + (st2.hostname || ''); return resolve({ authUrl: job.authUrl || '', hostname: st2.hostname }) }",
"          resolve({ authUrl: job.authUrl || '', exitCode: code })",
"        }",
"        function onData(chunk) {",
"          buf += String(chunk)",
"          const m = new RegExp('https://login\\.tailscale\\.com/a/[A-Za-z0-9]+').exec(buf)",
"          if (m && !job.authUrl) {",
"            job.authUrl = m[0]",
"            job.message = '已生成登录链接，并已自动打开浏览器'",
"            try { spawn('powershell', ['-NoProfile', '-Command', 'Start-Process \"' + m[0] + '\"'], { windowsHide: true, detached: true, stdio: 'ignore' }).unref() } catch (e) {}",
"          }",
"        }",
"        function launch(args, onFail) {",
"          const child = spawn('tailscale', args, { windowsHide: true })",
"          if (child.stdout) child.stdout.on('data', onData)",
"          if (child.stderr) child.stderr.on('data', onData)",
"          child.on('error', function (e) { if (onFail) return onFail(e); reject(e) })",
"          child.on('exit', function (code) {",
"            if (code !== 0 && !job.authUrl && onFail) return onFail(null, code)",
"            finish(code)",
"          })",
"        }",
"        timer = setTimeout(function () { finish(-1) }, 45000)",
"        launch(['login'], function () { launch(['up', '--accept-routes'], function () { finish(-2) }) })",
"      })",
"    })",
"    return { ok: true, action: name, jobId: 'ts-login', started: true, message: '已开始：链接生成后会显示并可复制，也会自动打开浏览器' }",
"  }",
"",
].join(String.fromCharCode(10));
s = s.slice(0,start) + block + s.slice(end);
fs.writeFileSync(p,s);
console.log("LOGIN_REWRITTEN");
