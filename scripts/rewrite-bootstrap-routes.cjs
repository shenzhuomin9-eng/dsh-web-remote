const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/gateway.js";
let s=fs.readFileSync(p,"utf8");
const start = s.indexOf("      // ---- 一屏向导：状态 / 动作 / 唯一入口 ----");
const end = s.indexOf("      // 面板 iframe 用：插件网关自带的只读控制台");
if(start<0||end<0){console.log("ANCHOR_MISS");process.exit(1)}
const block = [
"      // ---- 一屏向导：状态 / 动作 / 唯一入口 ----",
"      {",
"        const rawPath = String(req.url || '').split('?')[0]",
"        const stateDir = cfg.__stateDir || path.join(os.homedir(), '.dsh', 'dsh-web-remote')",
"        const gwPort = cfg.gateway.port",
"        if (rawPath === '/api/access/bootstrap' && req.method === 'GET') {",
"          Promise.resolve()",
"            .then(function () { return bootstrapState({ stateDir: stateDir, port: gwPort }) })",
"            .then(function (body) { res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)) })",
"            .catch(function (e) { res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: String((e && e.message) || e) })) })",
"          return",
"        }",
"        if (rawPath.indexOf('/api/access/bootstrap/') === 0 && req.method === 'POST') {",
"          const act = rawPath.slice('/api/access/bootstrap/'.length)",
"          Promise.resolve()",
"            .then(function () { return bootstrapAction(act, { stateDir: stateDir, port: gwPort }) })",
"            .then(function (out) { res.writeHead(out.ok ? 200 : 400, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(out)) })",
"            .catch(function (e) { res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: String((e && e.message) || e) })) })",
"          return",
"        }",
"      }",
"",
].join("\n");
s = s.slice(0,start) + block + s.slice(end);
fs.writeFileSync(p,s);
console.log("ROUTES_REWRITTEN");
