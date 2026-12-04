const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/gateway.js";
let s=fs.readFileSync(p,"utf8");
if(s.includes("ROUTE_SELECT")){console.log("ALREADY");process.exit(0)}
const anchor="        if (rawPath === '/api/access/bootstrap' && req.method === 'GET') {";
const ins = [
"        // ROUTE_SELECT: 固定入口打开后先选最快线路（?stay=1 可跳过）",
"        if ((rawPath === '/' || rawPath === '') && req.method === 'GET' && !/[?&]stay=1/.test(String(req.url || '')) && !/[?&]k=/.test(String(req.url || ''))) {",
"          let best = null",
"          try { best = pickFastest(routeList()) } catch (e) { best = null }",
"          if (best && best.url) { res.writeHead(302, { location: best.url, 'cache-control': 'no-store' }); res.end(); return }",
"        }",
].join("\n");
s = s.replace(anchor, ins + "\n" + anchor);
s = s.replace("import { bootstrapState, bootstrapAction } from './bootstrap.js'", "import { bootstrapState, bootstrapAction, pickFastest } from './bootstrap.js'");
fs.writeFileSync(p,s);
console.log("ROUTE_SELECT_ADDED");
