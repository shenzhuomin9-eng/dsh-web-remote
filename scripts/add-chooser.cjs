const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/gateway.js";
let s=fs.readFileSync(p,"utf8");
if(s.includes("serveChooser")){console.log("ALREADY");process.exit(0)}
// 1) helpers（插到 handler 定义之前）
const helpers = [
"  // 客户端选路：按用户指定优先级在【手机侧】逐个探活，谁先通用谁。",
"  // 优先级：局域网 > Tailscale 打洞 > Cloudflare > Tailscale funnel > frp",
"  const ROUTE_PRIORITY = { lan: 0, 'tailnet-direct': 1, cloudflare: 2, 'tailnet-funnel': 3, frp: 4 }",
"  function priorityCandidates(timings, currentHost) {",
"    const list = (timings || []).filter(function (t) { return t && t.ok && t.url })",
"    list.sort(function (a, b) {",
"      const ra = ROUTE_PRIORITY[a.id] ?? 9, rb = ROUTE_PRIORITY[b.id] ?? 9",
"      if (ra !== rb) return ra - rb",
"      return (a.ms || 9999) - (b.ms || 9999)",
"    })",
"    return list.filter(function (t) {",
"      try { return new URL(t.url).host.toLowerCase() !== String(currentHost || '').toLowerCase() } catch { return false }",
"    })",
"  }",
"  function serveChooser(res, cands, keyValue) {",
"    const payload = JSON.stringify(cands.map(function (c) {",
"      let url = c.url",
"      if (keyValue && url.indexOf('k=') === -1) url += (url.indexOf('?') === -1 ? '?' : '&') + 'k=' + encodeURIComponent(keyValue)",
"      return { id: c.id, url: url }",
"    }))",
"    const html = '<!doctype html><meta charset=utf-8><meta name=viewport content=\"width=device-width,initial-scale=1\">' +",
"      '<title>正在选择最快线路</title>' +",
"      '<body style=\"font:15px/1.6 system-ui;background:#151517;color:#e6e6e6;padding:24px\">' +",
"      '<div id=st>正在选择最快线路…</div>' +",
"      '<div id=log style=\"opacity:.6;font-size:12px;margin-top:12px;white-space:pre-wrap\"></div>' +",
"      '<p style=\"margin-top:16px\"><a href=\"?stay=1\" style=\"color:#60a5fa\">不选路，直接使用当前线路</a></p>' +",
"      '<script>(async function(){var c=' + payload + ',log=document.getElementById(\"log\"),st=document.getElementById(\"st\");' +",
"      'for(var i=0;i<c.length;i++){var it=c[i];st.textContent=\"正在试 \"+it.id+\" …\";' +",
"      'try{var ctl=new AbortController();var t=setTimeout(function(){ctl.abort()},1500);' +",
"      'await fetch(it.url+(it.url.indexOf(\"?\")>=0?\"&\":\"?\")+\"_probe=1\",{mode:\"no-cors\",cache:\"no-store\",signal:ctl.signal});clearTimeout(t);' +",
"      'location.replace(it.url);return;}catch(e){log.textContent+=\"✗ \"+it.id+\"\\n\";}}' +",
"      'st.textContent=\"所有线路都没通，用当前线路继续\";setTimeout(function(){location.replace(\"?stay=1\")},800);})();<\/script></body>'",
"    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })",
"    res.end(html)",
"  }",
"",
].join("\n");
s=s.replace("  function handler(gateEnabled) {", helpers + "\n  function handler(gateEnabled) {");
// 2) 在旧 302 之前插入 chooser 分支
const anchor = "            if (!rootPick.at || Date.now() - rootPick.at > 15000) refreshRootPick()";
const branch = [
anchor,
"            const cands = priorityCandidates(rootPick.timings, hostHeader)",
"            if (cands.length) { serveChooser(res, cands, keys.value); return }",
].join("\n");
if(!s.includes(anchor)){console.log("NO_ANCHOR");process.exit(1)}
s=s.replace(anchor, branch);
fs.writeFileSync(p,s);
console.log("CHOOSER_ADDED");
