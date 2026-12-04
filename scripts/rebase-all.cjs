const fs=require("node:fs"), path=require("node:path");
const dir="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/client";
const GW="http://127.0.0.1:41790";
let changed=[];
for(const f of fs.readdirSync(dir).filter(x=>x.endsWith(".js"))){
  const p=path.join(dir,f); let s=fs.readFileSync(p,"utf8"); const b=s;
  s=s.replace(/(['"`])\/api\/access/g, '$1'+GW+'/api/access');
  if(s!==b){fs.writeFileSync(p,s);changed.push(f)}
}
console.log("rebase:", changed.join(",")||"none");
const left=[];
for(const f of fs.readdirSync(dir).filter(x=>x.endsWith(".js"))){
  const s=fs.readFileSync(path.join(dir,f),"utf8");
  const m=s.match(/['"`]\/api\/access[^'"`]*['"`]/g);
  if(m) left.push(f+" → "+m.slice(0,2).join(" "));
}
console.log("still relative:", left.join(" | ")||"none");
