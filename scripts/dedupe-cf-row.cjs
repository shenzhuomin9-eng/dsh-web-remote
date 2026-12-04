const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/client/index.js";
let s=fs.readFileSync(p,"utf8");
const start=s.indexOf("      // Cloudflare");
if(start>=0){
  // 删掉客户端自己加的那一行 Cloudflare 徽标（服务端 steps 已经有 cloudflare）
  const end=s.indexOf("\n\n", start);
  s = s.slice(0, start) + s.slice(end+1);
  fs.writeFileSync(p,s);
  console.log("CF_ROW_DEDUPED");
} else console.log("NO_CF_ROW");
