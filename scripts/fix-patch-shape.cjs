const fs = require("node:fs");
const files = [
  "C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/cordis.patch.yml",
  "C:/Users/szm/.dsh/profiles/desktop/node_modules/dsh-web-remote/cordis.patch.yml",
];
const src = fs.readFileSync(files[0], "utf8").split(/\r?\n/);
const start = src.findIndex((l) => /^config:\s*$/.test(l));
if (start < 0) { console.log("NO_CONFIG_BLOCK"); process.exit(1); }
const body = src.slice(start + 1).filter((l) => l.trim().length > 0);
const indented = body.map((l) => "        " + l.replace(/^ {2}/, ""));
const header = [
  "# dsh-web-remote bundle patch — one host+client plugin row.",
  "# The loader requires a top-level YAML array of loader patch operations",
  "# (same shape as dsh-agy-link / dsh-web-mobile). The browser half is declared",
  "# through package.json dsh.client; this row carries the host config.",
  "- insert:",
  "    - id: dsh-web-remote",
  "      name: 'dsh-web-remote'",
  "      config:",
];
const out = header.concat(indented).join("\n") + "\n";
for (const f of files) fs.writeFileSync(f, out);
console.log("rewritten lines=" + out.split("\n").length + " configKeys=" + indented.length);
