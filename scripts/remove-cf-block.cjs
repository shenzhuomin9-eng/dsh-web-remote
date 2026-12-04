const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/client/index.js";
let lines=fs.readFileSync(p,"utf8").split(String.fromCharCode(10));
const start=lines.findIndex(l=>l.includes("状态行补充：Cloudflare 是可选线路"));
if(start<0){console.log("NO_BLOCK");process.exit(0)}
let end=start;
// 找到该块结束（右括号收尾的两行）
for(let i=start;i<Math.min(start+30,lines.length);i++){
  if(lines[i].trim()==="))" && lines[i+1] && lines[i+1].trim()===""){ end=i; break }
}
lines.splice(start, end-start+1);
fs.writeFileSync(p, lines.join(String.fromCharCode(10)));
console.log("CF_BLOCK_REMOVED", start, end);
