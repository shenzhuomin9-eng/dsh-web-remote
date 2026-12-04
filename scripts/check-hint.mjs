import fs from "node:fs";
const src = fs.readFileSync("C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/client/index.js", "utf8");
const m = /var BS = String\.fromCharCode\(92\)\s*\n\s*var DEFAULT_VENDOR_HINT = ([^\n]+)/.exec(src);
if (!m) { console.log(JSON.stringify({ found: false })); process.exit(0) }
const value = new Function("String", "return " + m[1].trim())(String);
console.log(JSON.stringify({ found: true, value, backslashes: (value.match(/\\/g) || []).length, length: value.length }));
