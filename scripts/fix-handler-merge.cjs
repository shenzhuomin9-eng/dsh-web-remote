const fs=require("node:fs");
const bases=["C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote","C:/Users/szm/.dsh/profiles/desktop/node_modules/dsh-web-remote"];
const bad = [
  "  function handler(requireKey) {",
  "    return function (req, res) {",
  "      applyCors(req, res)",
  "      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }",
  "      return route(req, res)",
  "    }",
  "  }",
  "  function route(req, res) {",
  "    return function (req, res) {",
  "      const started = Date.now()",
].join("\n");
const good = [
  "  function handler(requireKey) {",
  "    return function (req, res) {",
  "      applyCors(req, res)",
  "      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }",
  "      const started = Date.now()",
].join("\n");
for(const b of bases){
  const p=b+"/lib/gateway.js";
  let s=fs.readFileSync(p,"utf8");
  if(!s.includes(bad)){console.log("NO_PATTERN",b.includes("profiles")?"installed":"source");continue}
  s=s.replace(bad,good);
  fs.writeFileSync(p,s);
  console.log("MERGED",b.includes("profiles")?"installed":"source");
}
