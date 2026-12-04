const fs=require("node:fs");
const g="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/gateway.js";
let s=fs.readFileSync(g,"utf8");
// 恢复：面板免钥匙必须带 x-dsh-panel 头（否则无钥匙 GET / 也会 200，门禁失效）
const bad="    const origin = String(req.headers.origin || '')\n    // 没有 Origin 的请求只可能是本机非浏览器客户端；浏览器跨域一定带 Origin。\n    if (!origin) return true";
const good="    if (String(req.headers['x-dsh-panel'] || '') !== '1') return false\n    const origin = String(req.headers.origin || '')\n    if (!origin) return true";
if(s.includes(bad)){ s=s.replace(bad,good); fs.writeFileSync(g,s); console.log("PANEL_TRUST_TIGHTENED") } else console.log("TRUST_PATTERN_MISS");
// PLUGIN_VERSION
const i="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/index.js";
let t=fs.readFileSync(i,"utf8");
const m=/PLUGIN_VERSION\s*=\s*'([^']+)'/.exec(t);
if(m && m[1]!=='0.5.0'){
  t=t.replace(/PLUGIN_VERSION\s*=\s*'[^']+'/,"PLUGIN_VERSION = '0.5.0'");
  try { fs.writeFileSync(i,t); console.log("VERSION_BUMPED") } catch(e){ console.log("VERSION_WRITE_FAILED", e.code) }
} else console.log("VERSION_OK", m && m[1]);
