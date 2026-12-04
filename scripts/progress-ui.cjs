const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/client/index.js";
let s=fs.readFileSync(p,"utf8");
if(s.includes("jobs")){console.log("ALREADY");process.exit(0)}
// 1) state 增加 jobs
s=s.replace("var st = React.useState({ data: null, busy: '', err: '', authUrl: '', copied: false, dir: '', savedDir: '' })",
"var st = React.useState({ data: null, busy: '', err: '', authUrl: '', copied: false, dir: '', savedDir: '', jobs: [] })");
// 2) load 时一起拉 jobs
s=s.replace("      function load() {",
"      function loadJobs() {\n        call('/api/access/jobs').then(function (j) {\n          set(function (p) { return Object.assign({}, p, { jobs: (j && j.jobs) || [] }) })\n        }).catch(function () {})\n      }\n\n      function load() {");
s=s.replace("        var t = setInterval(load, 5000)","        loadJobs()\n        var t = setInterval(function () { load(); loadJobs() }, 1500)");
// 3) 步骤里显示进度条
s=s.replace("          step.installPath ? h('div', { style: S.hint }, '位置：' + step.installPath) : null,",
"          step.installPath ? h('div', { style: S.hint }, '位置：' + step.installPath) : null,\n          (function () {\n            var job = (s.jobs || []).filter(function (j) { return j.id === step.action || (step.action === 'cf-install' && j.id === 'cf-install') || (step.action === 'ts-install' && j.id === 'ts-install') })[0]\n            if (!job) return null\n            return h('div', { style: { marginTop: 8 } },\n              h('div', { style: { height: 6, background: '#26262c', borderRadius: 99, overflow: 'hidden' } },\n                h('div', { style: { height: 6, width: (job.percent || 0) + '%', background: job.state === 'failed' ? '#f87171' : '#3b82f6' } })),\n              h('div', { style: S.hint }, (job.state === 'running' ? (job.message || '处理中…') + ' ' + (job.percent || 0) + '%' : (job.state === 'done' ? '完成' : '失败：' + (job.error || '未知')))))\n          })(),");
fs.writeFileSync(p,s);
console.log("PROGRESS_UI", s.includes("loadJobs"));
