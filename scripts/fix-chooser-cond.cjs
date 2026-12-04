try{
  const fs=require("node:fs");
  const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/gateway.js";
  let s=fs.readFileSync(p,"utf8");
  const bad="req.method === 'GET' && (!requireKey || authorized(req)) &&";
  const good="req.method === 'GET' && (!requireKey || authorized(req) || panelTrusted(req)) &&";
  if(!s.includes(bad)){ console.log("PATTERN_MISS") } else { s=s.replace(bad,good); fs.writeFileSync(p,s); console.log("CONDITION_FIXED") }
}catch(e){console.log("ERR",e.message)}
