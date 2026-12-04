const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/scripts/verify-contract.mjs";
let s=fs.readFileSync(p,"utf8");
const bad = "  return 'keys=' + expected.length\n})\n})\n";
const good = "  return 'keys=' + expected.length\n})\n";
if (s.includes(bad)) { s = s.replace(bad, good); fs.writeFileSync(p, s); console.log("DEDUP_OK"); } else { console.log("PATTERN_MISS"); }
