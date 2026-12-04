import fs from "node:fs";
import { buildCards, RELAY_PORT } from "file:///C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/cards.js";

const cards = buildCards({ stateDir: "D:/dsh-home/dsh-web-remote", lanIp: () => "192.168.76.75", lanPort: 41794,
  key: "E7_NLvpZwVJnzFsCqAna2Te6nRsyklYH", lanListening: true,
  tailscale: { loggedIn: true, hostname: "desktop-79mmd3o.tail203bf5.ts.net", funnelOn: true },
  worker: {}, relay: { port: RELAY_PORT, listening: true } });

const css = `
body{margin:0;padding:24px;font:13px/20px -apple-system,'Segoe UI',system-ui;background:#fff;color:#1b1b1f}
.dark body{background:#151517;color:#e8e8ea}
h3{margin:0 0 2px;font-size:15px}
.sub{opacity:.55;font-size:12px;margin-bottom:14px}
.card{border:1px solid rgba(127,127,127,.35);border-radius:12px;padding:12px 14px;margin-bottom:10px}
.head{display:flex;align-items:center;gap:8px;margin-bottom:8px}
.num{width:20px;height:20px;border-radius:6px;border:1px solid rgba(127,127,127,.45);display:inline-flex;align-items:center;justify-content:center;font-size:11px;opacity:.85}
.name{font-weight:600;font-size:13.5px}
.btn{margin-left:auto;background:#3b82f6;color:#fff;border:0;border-radius:8px;padding:4px 10px;font-size:12px;cursor:pointer}
.done{margin-left:auto;background:rgba(47,158,99,.14);color:#1a9c5b;border:1px solid #2f9e63;border-radius:8px;padding:4px 10px;font-size:12px}
.q{margin-left:6px;border:1px solid #4b5563;border-radius:999px;width:16px;height:16px;display:inline-flex;align-items:center;justify-content:center;font-size:11px;opacity:.7;cursor:help;position:relative}
.q>span{display:none;position:absolute;right:-8px;top:22px;width:260px;padding:10px 12px;background:#1b1b20;color:#e5e7eb;border:1px solid #3a3a42;border-radius:10px;font-size:12px;line-height:1.55;z-index:9;text-align:left;font-weight:400}
.q:hover>span{display:block}
.row{display:flex;align-items:center;gap:8px;margin-bottom:8px}
.mono{flex:1;font-family:ui-monospace,Menlo,monospace;font-size:12px;padding:7px 9px;border:1px solid rgba(127,127,127,.4);border-radius:8px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ghost{background:transparent;border:1px solid rgba(127,127,127,.45);border-radius:8px;padding:5px 10px;font-size:12px;cursor:pointer;color:inherit;opacity:.85}
.field{display:flex;align-items:center;gap:8px;margin-bottom:6px}
.label{width:96px;opacity:.7;font-size:12px}
input{flex:1;background:transparent;color:inherit;border:1px solid rgba(127,127,127,.4);border-radius:7px;padding:5px 8px;font-size:12px}
.note{opacity:.55;font-size:11.5px;margin-top:6px}
pre{white-space:pre-wrap;margin:0 0 8px;font-family:ui-monospace,Menlo,monospace;font-size:12px;border:1px solid rgba(127,127,127,.4);border-radius:8px;padding:7px 9px}
`;

const body = cards.map((c) => {
  const done = c.action.terminal;
  const btn = done
    ? '<span class="done">' + c.action.label + '</span>'
    : '<button class="btn">' + c.action.label + '</button>';
  const fields = (c.fields || []).map((f) => '<div class="field"><span class="label">' + f.label + '</span><input placeholder="' + (f.placeholder || '') + '"' + (f.secret ? ' type="password"' : '') + '></div>').join('');
  const snippet = c.snippet ? '<pre>' + c.snippet.replace(/</g, '&lt;') + '</pre>' : '';
  return `<div class="card"><div class="head"><span class="num">${c.order}</span><span class="name">${c.title}</span>${btn}<span class="q">?<span>${c.desc}</span></span></div>
<div class="row"><div class="mono">${c.link || '— ' + (c.reason || '')}</div><button class="ghost">复制</button></div>${snippet}${fields}${c.note ? '<div class="note">' + c.note + '</div>' : ''}</div>`;
}).join("\n");

const html = `<!doctype html><meta charset="utf-8"><title>web remote 面板预览</title><style>${css}</style>
<div style="max-width:720px;margin:0 auto"><h3>web remote</h3>
<div class="sub">手机打开任意一条可用链接即可进入 DSH。每张卡只有一个按钮：没配置就点它配置，配好会变成「可用」。</div>
${body}</div>`;
fs.writeFileSync("C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/preview.html", html);
console.log("preview.html 已生成", html.length, "bytes");
