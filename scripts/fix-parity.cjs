const fs = require("node:fs");
const root = "C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote";
const p = root + "/scripts/verify-contract.mjs";
let s = fs.readFileSync(p, "utf8");
const start = s.indexOf("check('cordis.patch.yml 与 DEFAULT_CONFIG 逐键一致'");
if (start < 0) { console.log("NO_ANCHOR"); process.exit(1); }
const end = s.indexOf("\n})\n", start);
if (end < 0) { console.log("NO_END"); process.exit(1); }
const block = [
  "check('cordis.patch.yml 与 DEFAULT_CONFIG 逐键一致', () => {",
  "  const raw = readFileSync(ymlPath, 'utf8')",
  "  // 1) 形状：loader 要求顶层是 patch 操作数组",
  "  assert(/^-\\s*insert:/m.test(raw), '顶层必须是 - insert: 数组')",
  "  assert(/^\\s{4}-\\s*id:\\s*'?dsh-web-remote'?/m.test(raw), 'row id')",
  "  assert(/^\\s{6}name:\\s*'?dsh-web-remote'?/m.test(raw), 'row name')",
  "  // 2) 键路径：按缩进收集 config 块里的键路径，与 DEFAULT_CONFIG 的扁平路径比较。",
  "  //    不解析标量值——这里只验证「结构没有漂移」，值由 normalizeConfig 的 20 项断言负责。",
  "  const lines = raw.split(/\\r?\\n/)",
  "  const ci = lines.findIndex((l) => /^\\s*config:\\s*$/.test(l))",
  "  assert(ci >= 0, 'config 块缺失')",
  "  const baseIndent = (lines[ci].match(/^\\s*/) || [''])[0].length",
  "  const stack = []",
  "  const paths = []",
  "  for (let j = ci + 1; j < lines.length; j++) {",
  "    const line = lines[j]",
  "    if (!line.trim() || line.trim().startsWith('#')) continue",
  "    const indent = (line.match(/^\\s*/) || [''])[0].length",
  "    if (indent <= baseIndent) break",
  "    const content = line.trim()",
  "    while (stack.length && indent <= stack[stack.length - 1].indent) stack.pop()",
  "    const m = /^([A-Za-z0-9_.-]+):(.*)$/.exec(content)",
  "    if (!m) { stack.push({ indent, key: '*' }); continue }",
  "    const key = m[1]",
  "    const prefix = stack.filter((x) => x.key !== '*').map((x) => x.key)",
  "    const rest = m[2].trim()",
  "    if (rest === '' || rest === '|' || rest === '>') {",
  "      stack.push({ indent, key })",
  "    } else {",
  "      paths.push(prefix.concat(key).join('.'))",
  "    }",
  "  }",
  "  const expected = flat(DEFAULT_CONFIG).map(([k]) => k)",
  "  const have = new Set(paths)",
  "  const missing = expected.filter((k) => !have.has(k))",
  "  assert(missing.length === 0, 'patch 缺少 ' + missing.slice(0, 5).join(', ') + (missing.length > 5 ? ' …共' + missing.length : ''))",
  "  return 'keys=' + expected.length",
  "})",
].join("\n");
s = s.slice(0, start) + block + s.slice(end);
fs.writeFileSync(p, s);
console.log("PARITY_REPLACED");
// flat() helper may not exist at that point; make sure one is defined near the top.
if (!/function flat\(/.test(s)) {
  s = s.replace("const ymlPath", "function flat(o, p = '') {\n  return Object.entries(o).flatMap(([k, v]) => {\n    const path = p ? p + '.' + k : k\n    return v && typeof v === 'object' && !Array.isArray(v) ? flat(v, path) : [[path, v]]\n  })\n}\nconst ymlPath");
  fs.writeFileSync(p, s);
  console.log("FLAT_ADDED");
}
