const fs=require("node:fs");
const R="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/";
// --- 1) jobs: 标记无法确定进度 ---
const j=R+"lib/jobs.js";
let js=fs.readFileSync(j,"utf8");
if(!js.includes("indeterminate")){
  js=js.replace("      percent: job.total ? Math.min(100, Math.round((job.received / job.total) * 100)) : (job.state === 'done' ? 100 : 0),",
"      percent: job.total ? Math.min(100, Math.round((job.received / job.total) * 100)) : (job.state === 'done' ? 100 : 0),\n      indeterminate: !job.total && job.state === 'running',");
  fs.writeFileSync(j,js);
  console.log("JOBS_INDETERMINATE");
}
// --- 2) bootstrap: 用 tailscale login 先拿链接（快），失败再 up ---
const b=R+"lib/bootstrap.js";
let s=fs.readFileSync(b,"utf8");
const oldSpawn="        const child = spawn('tailscale', ['up', '--accept-routes'], { windowsHide: true })";
if(s.includes(oldSpawn)){
  const repl=[
"        // 先试 tailscale login：它只打印授权链接就退出，比 up 快得多；没有该子命令则退回 up",
"        let child = spawn('tailscale', ['login'], { windowsHide: true })",
"        child.on('exit', function (code) {",
"          if (code !== 0 && !job.authUrl) {",
"            child = spawn('tailscale', ['up', '--accept-routes'], { windowsHide: true })",
"            if (child.stdout) child.stdout.on('data', onData)",
"            if (child.stderr) child.stderr.on('data', onData)",
"            child.on('exit', done)",
"            child.on('error', function (e) { clearTimeout(timer); reject(e) })",
"          } else if (code === 0) { done(0) }",
"        })",
  ].join("\n");
  s=s.replace(oldSpawn, repl);
  // 把一次性 onData 提取成具名函数，供两条路径复用
  s=s.replace("        const onData = function (chunk) {", "        function done(code) {\n          clearTimeout(timer)\n          const st2 = tailscaleState()\n          if (st2.loggedIn) { job.message = '登录成功 ' + (st2.hostname || ''); return resolve({ authUrl: job.authUrl || '', hostname: st2.hostname }) }\n          resolve({ authUrl: job.authUrl || '', exitCode: code })\n        }\n        function onData(chunk) {");
  fs.writeFileSync(b,s);
  console.log("LOGIN_FAST_PATH");
}
