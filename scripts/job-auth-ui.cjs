const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/client/index.js";
let s=fs.readFileSync(p,"utf8");
if(s.includes("jobAuth")){console.log("ALREADY");process.exit(0)}
// 在步骤卡片里，如果该步骤的 job 带 authUrl，就显示可点链接 + 复制
const anchor="          (function () {\n            var job = (s.jobs || [])";
if(!s.includes(anchor)){console.log("NO_ANCHOR");process.exit(0)}
s=s.replace("            if (!job) return null",
"            if (!job) return null\n            var jobAuth = job.authUrl || job.result && job.result.authUrl || ''");
s=s.replace("              h('div', { style: S.hint }, (job.state === 'running'",
"              jobAuth ? h('div', { style: { marginTop: 6 } },\n                h('a', { href: jobAuth, target: '_blank', rel: 'noopener', style: { color: '#60a5fa', fontSize: 12, wordBreak: 'break-all' } }, jobAuth),\n                h('button', { style: Object.assign({}, S.ghost, { marginLeft: 8 }), onClick: function () { try { navigator.clipboard.writeText(jobAuth) } catch (e) {} } }, '复制登录链接')) : null,\n              h('div', { style: S.hint }, (job.state === 'running'");
fs.writeFileSync(p,s);
console.log("JOB_AUTH_UI");
