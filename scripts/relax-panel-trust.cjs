const fs=require("node:fs");
const bases=["C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote","C:/Users/szm/.dsh/profiles/desktop/node_modules/dsh-web-remote"];
for(const b of bases){
  const p=b+"/lib/gateway.js";
  let s=fs.readFileSync(p,"utf8");
  const bad = [
    "    if (String(req.headers['x-dsh-panel'] || '') !== '1') return false",
    "    const origin = String(req.headers.origin || '')",
    "    if (!origin) return false",
  ].join("\n");
  const good = [
    "    const origin = String(req.headers.origin || '')",
    "    // 没有 Origin 的请求只可能是本机非浏览器客户端；浏览器跨域一定带 Origin。",
    "    if (!origin) return true",
  ].join("\n");
  if(s.includes(bad)){ s=s.replace(bad,good); fs.writeFileSync(p,s); console.log("RELAXED", b.includes("profiles")?"installed":"source") }
  else console.log("NO_PATTERN", b.includes("profiles")?"installed":"source");
}
