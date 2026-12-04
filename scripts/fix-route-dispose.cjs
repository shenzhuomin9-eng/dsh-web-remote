const fs=require("node:fs");
const bases=["C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote","C:/Users/szm/.dsh/profiles/desktop/node_modules/dsh-web-remote"];
for(const b of bases){
  const p=b+"/lib/index.js";
  let s=fs.readFileSync(p,"utf8");
  if(s.includes("hostRouteDisposers")){console.log("ALREADY",b);continue}
  const anchor="  const ACCESS_PATHS = ";
  if(!s.includes(anchor)){console.log("NO_ANCHOR",b);continue}
  s=s.replace(anchor,"  const hostRouteDisposers = []\n"+anchor);
  s=s.replace(
    "server.register({ kind: 'exact', path: path, handler: function (req, res) { return instance.handleAccess(req, res) } })",
    "hostRouteDisposers.push(server.register({ kind: 'exact', path: path, handler: function (req, res) { return instance.handleAccess(req, res) } }))"
  );
  // dispose 时先摘掉宿主路由，避免插件重载后旧路由残留（撞名会让新注册抛错）
  const disposeAnchor="  const dispose = function () { return instance.stop().catch(function () {}) }";
  if(s.includes(disposeAnchor)){
    s=s.replace(disposeAnchor, "  const dispose = function () {\n    for (const d of hostRouteDisposers) { try { if (typeof d === 'function') d() } catch {} }\n    hostRouteDisposers.length = 0\n    return instance.stop().catch(function () {})\n  }");
  }
  fs.writeFileSync(p,s);
  console.log("PATCHED",b.includes("profiles")?"installed":"source");
}
