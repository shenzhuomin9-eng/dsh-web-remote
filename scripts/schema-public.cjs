const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/index.js";
let s=fs.readFileSync(p,"utf8");
if(s.includes("public:")){console.log("ALREADY")}else{
  const m=/access:\s*\{/.exec(s);
  if(!m){console.log("NO_ACCESS_BLOCK")}else{
    const at=m.index+m[0].length;
    s=s.slice(0,at)+"\n      public: true,"+s.slice(at);
    fs.writeFileSync(p,s);
    console.log("SCHEMA_ADDED");
  }
}
