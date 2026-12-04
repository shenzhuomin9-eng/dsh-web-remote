const fs=require("node:fs");
const bases=["C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote","C:/Users/szm/.dsh/profiles/desktop/node_modules/dsh-web-remote"];
for(const b of bases){
  const p=b+"/lib/index.js";
  let s=fs.readFileSync(p,"utf8");
  const bad="server.register({ path: path, handler: function (req, res) { return instance.handleAccess(req, res) } })";
  const good="server.register({ kind: 'exact', path: path, handler: function (req, res) { return instance.handleAccess(req, res) } })";
  if(s.includes(bad)){s=s.replace(bad,good);fs.writeFileSync(p,s);console.log("KIND_ADDED",b.includes("profiles")?"installed":"source")}
  else console.log("NOCHANGE",b.includes("profiles")?"installed":"source");
}
