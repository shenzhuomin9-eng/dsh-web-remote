const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/client/index.js";
let s=fs.readFileSync(p,"utf8");
let changed=0;
// 1) 不确定进度的动画条
if(!s.includes("wrpulse")){
  s=s.replace("      var kids = [", "      var kids = [\n        h('style', { key: 'css' }, '@keyframes wrpulse{0%{opacity:.25}50%{opacity:.9}100%{opacity:.25}}'),");
  changed++;
}
// 2) 进度条宽度：不确定时满宽+动画
s=s.replace("h('div', { style: { height: 6, width: (job.percent || 0) + '%', background: job.state === 'failed' ? '#f87171' : '#3b82f6' } })),",
"h('div', { style: job.indeterminate\n                  ? { height: 6, width: '100%', background: '#3b82f6', animation: 'wrpulse 1.2s ease-in-out infinite' }\n                  : { height: 6, width: (job.percent || 0) + '%', background: job.state === 'failed' ? '#f87171' : '#3b82f6' } })),");
// 3) 文案：没有 total 时显示已下载 MB
s=s.replace("(job.state === 'running' ? (job.message || '处理中…') + ' ' + (job.percent || 0) + '%' :",
"(job.state === 'running' ? (job.message || '处理中…') + (job.total ? ' ' + (job.percent || 0) + '%' : ' (已接收 ' + ((job.received || 0) / 1048576).toFixed(1) + 'MB)') :");
// 4) funnel 按钮：未登录时禁用并说明
s=s.replace("        if (!step.ready && step.action && !jobRunning) {",
"        var tsReady = Boolean(d.tailscale && d.tailscale.loggedIn)\n        var blocked = step.id === 'funnel' && !tsReady\n        if (!step.ready && step.action && !jobRunning && !blocked) {");
s=s.replace("          step.installPath ? h('div', { style: S.hint }, '位置：' + step.installPath) : null,",
"          step.installPath ? h('div', { style: S.hint }, '位置：' + step.installPath) : null,\n          blocked ? h('div', { style: S.hint }, '先完成上面的「登录 Tailscale」，公网入口依赖它才能开。') : null,");
fs.writeFileSync(p,s);
console.log("PANEL_PROGRESS_AND_GUARD", changed);
