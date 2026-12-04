const fs = require("node:fs");
const p = "C:/Users/szm/Documents/deepseek-harness/dsh-web-remote/lib/bootstrap.js";
const src = fs.readFileSync(p, "utf8");
const lines = src.split(String.fromCharCode(10));
const declRe = /^export (async )?function ([A-Za-z0-9_$]+)\s*\(/;
const seen = new Set();
const drop = new Set();
for (let i = 0; i < lines.length; i++) {
  const m = declRe.exec(lines[i]);
  if (!m) continue;
  const name = m[2];
  let depth = 0, started = false, end = i;
  for (let j = i; j < lines.length; j++) {
    for (const ch of lines[j]) {
      if (ch === "{") { depth++; started = true; }
      else if (ch === "}") { depth--; }
    }
    if (started && depth === 0) { end = j; break; }
  }
  if (seen.has(name)) { for (let k = i; k <= end; k++) drop.add(k); }
  else seen.add(name);
  i = end;
}
const out = lines.filter((_, idx) => !drop.has(idx));
fs.writeFileSync(p, out.join(String.fromCharCode(10)));
console.log("dropped", drop.size, "lines; kept", seen.size, "exports");
