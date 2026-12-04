const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/client/index.js";
let lines=fs.readFileSync(p,"utf8").split(String.fromCharCode(10));
// 删除 107..114 的 CF 块（1-based）
const startIdx = lines.findIndex(l=>l.includes("kids.push(h('div', { key: 'cf'"));
if(startIdx>=0){
  let endIdx=startIdx;
  for(let i=startIdx;i<lines.length;i++){ if(lines[i].includes("cf.url } : null))")){ endIdx=i; break } }
  lines.splice(startIdx, endIdx-startIdx+1);
  console.log("CF_REMOVED", startIdx+1, endIdx+1);
} else console.log("CF_NOT_FOUND");
let s=lines.join(String.fromCharCode(10));
s=s.replace("label: function () { return '远程访问' }", "label: function () { return 'web remote' }");
fs.writeFileSync(p,s);
console.log("LABEL", s.includes("'web remote'"));
