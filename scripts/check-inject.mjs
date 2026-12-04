import fs from "node:fs";
const html = fs.readFileSync("C:/tmp/k1.html", "utf8");
const start = html.indexOf("<script>window.__WR=");
if (start < 0) { console.log("NO_INJECT"); process.exit(0); }
const end = html.indexOf("</script>", start);
const code = html.slice(start + 8, end);
fs.writeFileSync("C:/tmp/inj.js", code);
console.log("len=" + code.length);
