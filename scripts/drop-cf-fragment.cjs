const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/client/index.js";
let lines=fs.readFileSync(p,"utf8").split(String.fromCharCode(10));
const a=lines.findIndex(l=>l.trim()==="var cf = d.cloudflare || {}");
if(a<0){console.log("NO_START")}else{
  let b=a;
  for(let i=a;i<lines.length;i++){ if(lines[i].includes("cf.url } : null))")){ b=i; break } }
  lines.splice(a, b-a+1);
  fs.writeFileSync(p, lines.join(String.fromCharCode(10)));
  console.log("FRAGMENT_REMOVED", a+1, b+1);
}
