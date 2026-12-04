const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/scripts/verify-contract.mjs";
let s=fs.readFileSync(p,"utf8");
const bad = `    if (rest === '' || rest === '|' || rest === '>') {
      stack.push({ indent, key })
    } else {
      paths.push(prefix.concat(key).join('.'))
    }`;
const good = `    paths.push(prefix.concat(key).join('.'))
    if (rest === '' || rest === '|' || rest === '>') stack.push({ indent, key })`;
if (s.includes(bad)) { s = s.replace(bad, good); fs.writeFileSync(p, s); console.log("WALKER_FIXED"); } else { console.log("PATTERN_MISS"); }
