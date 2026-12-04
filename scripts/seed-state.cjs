const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/scripts/verify-e2e-panel.mjs";
let s=fs.readFileSync(p,"utf8");
s=s.replace("  useState: (init) => [init, () => {}],",
  "  useState: (init) => { const seeded = init && typeof init === 'object' && 'data' in init ? Object.assign({}, init, { data: payload }) : init; return [seeded, () => {}] },");
fs.writeFileSync(p,s);
console.log("SEEDED");
