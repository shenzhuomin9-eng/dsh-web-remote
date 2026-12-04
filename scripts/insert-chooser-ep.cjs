try {
  const fs=require("node:fs");
  const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/gateway.js";
  let s=fs.readFileSync(p,"utf8");
  if(s.includes("chooser.json")){ console.log("ALREADY"); process.exit(0) }
  const anchor="        const rawPath = String(req.url || '').split('?')[0]";
  if(!s.includes(anchor)){ console.log("NO_ANCHOR"); process.exit(1) }
  const block=[
anchor,
"        if (rawPath === '/api/access/chooser.json') {",
"          const chHost = String(req.headers.host || '').toLowerCase()",
"          Promise.resolve()",
"            .then(function () { return (rootPick.at && Date.now() - rootPick.at < 15000) ? null : refreshRootPick() })",
"            .then(function () {",
"              const cands = priorityCandidates(rootPick.timings, chHost).map(function (c) {",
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
  ].join(String.fromCharCode(10));
  s=s.replace(anchor, block);
  fs.writeFileSync(p, s);
  console.log("ENDPOINT_INSERTED", s.includes("chooser.json"));
} catch (e) { console.log("ERR", e.message) }
