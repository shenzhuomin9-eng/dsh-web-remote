const fs=require("node:fs");
const path=require("node:path");
const bases=["C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote","C:/Users/szm/.dsh/profiles/desktop/node_modules/dsh-web-remote"];
const GW="http://127.0.0.1:41790";
for(const b of bases){
  const dir=path.join(b,"client");
  for(const f of fs.readdirSync(dir).filter(x=>x.endsWith(".js"))){
    const p=path.join(dir,f);
    let s=fs.readFileSync(p,"utf8");
    const before=s;
    s=s.replace(/'\/api\/access/g, "'"+GW+"/api/access");
    s=s.replace(/"\/api\/access/g, '"'+GW+'/api/access');
    if(s!==before){fs.writeFileSync(p,s);console.log("REBASED",f,b.includes("profiles")?"installed":"source")}
  }
  // 面板头 + 不带 cookie
  const api=path.join(dir,"client.api.js");
  let a=fs.readFileSync(api,"utf8");
  if(!a.includes("x-dsh-panel")){
    a=a.replace(
      "var payload = Object.assign({ cache: 'no-store', credentials: 'same-origin' }, init || {})",
      "var payload = Object.assign({ cache: 'no-store', credentials: 'omit' }, init || {})\n          payload.headers = Object.assign({ 'x-dsh-panel': '1' }, (init && init.headers) || {})"
    );
    fs.writeFileSync(api,a);
    console.log("HEADER_ADDED", b.includes("profiles")?"installed":"source");
  }
}
