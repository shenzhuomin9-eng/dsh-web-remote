const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/gateway.js";
let s=fs.readFileSync(p,"utf8");
if(s.includes("chooser.json")){console.log("ALREADY");process.exit(0)}
// 1) 端点：返回按优先级排序的候选（必要时先探测一次）
const ep = [
"        if (rawPath === '/api/access/chooser.json') {",
"          const hostHeader = String(req.headers.host || '').toLowerCase()",
"          Promise.resolve()",
"            .then(function () { return (rootPick.at && Date.now() - rootPick.at < 15000) ? null : refreshRootPick() })",
"            .then(function () {",
"              const cands = priorityCandidates(rootPick.timings, hostHeader).map(function (c) {",
"                let url = c.url",
"                if (url.indexOf('k=') === -1) url += (url.indexOf('?') === -1 ? '?' : '&') + 'k=' + encodeURIComponent(keys.value)",
"                return { id: c.id, url: url }",
"              })",
"              res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })",
"              res.end(JSON.stringify({ candidates: cands }))",
"            })",
"            .catch(function (e) { res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: String((e && e.message) || e) })) })",
"          return",
"        }",
].join("\n");
s = s.replace("      // ---- 一屏向导：状态 / 动作 / 唯一入口 ----", "      // ---- 一屏向导：状态 / 动作 / 唯一入口 ----\n" + ep);
// 2) 页面改成运行时拉候选
s = s.replace("'<script>(async function(){var c=' + payload + ", "'<script>(async function(){var c=(await (await fetch(\"/api/access/chooser.json\",{cache:\"no-store\"})).json()).candidates||[];var ');
fs.writeFileSync(p,s);
console.log("CHOOSER_ENDPOINT_ADDED");
