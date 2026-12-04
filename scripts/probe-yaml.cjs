const fs = require("node:fs");
const root = "C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote";
const vcPath = root + "/scripts/verify-client.mjs";
let vc = fs.readFileSync(vcPath, "utf8");
if (!vc.includes("path.isAbsolute(name)")) {
  vc = vc.replace(
    "function chunkPath(name) {",
    "function chunkPath(name) {\n  if (path.isAbsolute(name)) return name"
  );
  fs.writeFileSync(vcPath, vc);
  console.log("VC_PATHFIX");
}
// probe: extract the parser from verify-contract and run it on the patch body
const vk = fs.readFileSync(root + "/scripts/verify-contract.mjs", "utf8");
const fnStart = vk.indexOf("function parseYaml");
const fnEnd = vk.indexOf("\n}\n", fnStart) + 2;
const parseYaml = new Function(vk.slice(fnStart, fnEnd) + "; return parseYaml;")();
const raw = fs.readFileSync(root + "/cordis.patch.yml", "utf8");
const lines = raw.split(String.fromCharCode(10));
const ci = lines.findIndex((l) => /^\s*config:\s*$/.test(l));
const base = (lines[ci].match(/^\s*/) || [""])[0].length;
const body = [];
for (let j = ci + 1; j < lines.length; j++) {
  const l = lines[j];
  if (!l.trim()) continue;
  const ind = (l.match(/^\s*/) || [""])[0].length;
  if (ind <= base) break;
  body.push("  " + l.slice(ind));
}
const parsed = parseYaml(body.join(String.fromCharCode(10)));
console.log("body=" + body.length, "keys=" + Object.keys(parsed || {}).join(","));
