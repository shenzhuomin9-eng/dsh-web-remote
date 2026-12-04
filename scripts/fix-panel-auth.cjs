const fs=require("node:fs");
const bases=["C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote","C:/Users/szm/.dsh/profiles/desktop/node_modules/dsh-web-remote"];
for(const b of bases){
  const p=b+"/lib/gateway.js";
  let s=fs.readFileSync(p,"utf8");
  if(s.includes("panelTrusted")){console.log("ALREADY",b.includes("profiles")?"installed":"source");continue}
  // 1) helper
  const anchor="  function deny(res, status, body) {";
  const helper=[
    "  // 本机面板（设置页）直连网关时免钥匙：同机回环 + 回环 Origin + 面板自定义头。",
    "  // 公网入口（cloudflared/funnel 反代）的请求 Origin 是外部域名，不满足条件，仍要钥匙。",
    "  function panelTrusted(req) {",
    "    const peer = String((req.socket && req.socket.remoteAddress) || '')",
    "    const isLoop = peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1'",
    "    if (!isLoop) return false",
    "    if (String(req.headers['x-dsh-panel'] || '') !== '1') return false",
    "    const origin = String(req.headers.origin || '')",
    "    if (!origin) return false",
    "    try {",
    "      const u = new URL(origin)",
    "      return u.hostname === '127.0.0.1' || u.hostname === 'localhost'",
    "    } catch { return false }",
    "  }",
    "  function applyCors(req, res) {",
    "    const origin = String(req.headers.origin || '')",
    "    if (!origin) return",
    "    res.setHeader('access-control-allow-origin', origin)",
    "    res.setHeader('access-control-allow-credentials', 'true')",
    "    res.setHeader('access-control-allow-headers', 'content-type, x-dsh-panel')",
    "    res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS')",
    "    res.setHeader('vary', 'Origin')",
    "  }",
    "",
  ].join("\n");
  if(!s.includes(anchor)){console.log("NO_ANCHOR_HELPER",b);continue}
  s=s.replace(anchor, helper+anchor);
  // 2) auth check
  s=s.replace("    if (!authorized(req)) {", "    if (!authorized(req) && !panelTrusted(req)) {");
  // 3) CORS + preflight at handler start
  const hAnchor="  function handler(requireKey) {";
  if(s.includes(hAnchor)){
    s=s.replace(hAnchor, hAnchor+"\n    return function (req, res) {\n      applyCors(req, res)\n      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }\n      return route(req, res)\n    }\n  }\n  function route(req, res) {");
  }
  fs.writeFileSync(p,s);
  console.log("PATCHED", b.includes("profiles")?"installed":"source");
}
