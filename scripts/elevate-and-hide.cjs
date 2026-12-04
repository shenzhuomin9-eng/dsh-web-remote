const fs=require("node:fs");
const b="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/bootstrap.js";
let s=fs.readFileSync(b,"utf8");
const oldInstall=/        const child = spawn\('msiexec', \['\/i', target, '\/qn', '\/norestart'\][\s\S]*?child\.on\('error', reject\)/;
const newInstall=[
"        const psCmd = \"$p = Start-Process msiexec.exe -ArgumentList '/i','\" + target + "\"','/qn','/norestart' -Verb RunAs -Wait -PassThru; exit $p.ExitCode\"",
"        const child = spawn('powershell', ['-NoProfile', '-Command', psCmd], { windowsHide: true })",
"        child.on('exit', function (code) {",
"          if (code === 0) return resolve()",
"          const hint = code === 1603 ? '（1603：需要管理员权限，请在 UAC 弹窗点「是」；或被安全软件拦截）' : ''",
"          reject(new Error('安装失败，退出码 ' + code + hint))",
"        })",
"        child.on('error', reject)",
].join("\n");
if(!oldInstall.test(s)) console.log("INSTALL_PATTERN_MISS"); else { s=s.replace(oldInstall,newInstall); fs.writeFileSync(b,s); console.log("ELEVATED_INSTALL") }

const c="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/client/index.js";
let t=fs.readFileSync(c,"utf8");
if(!t.includes("jobRunning")){
  // 步骤里先算 job，running 时不出按钮
  t=t.replace("        var btn = null\n        if (!step.ready && step.action) {",
"        var stepJob = (s.jobs || []).filter(function (j) { return j.id === step.action })[0]\n        var jobRunning = stepJob && stepJob.state === 'running'\n        var btn = null\n        if (!step.ready && step.action && !jobRunning) {");
  fs.writeFileSync(c,t);
  console.log("BUTTON_HIDDEN_WHILE_RUNNING");
} else console.log("CLIENT_ALREADY");
