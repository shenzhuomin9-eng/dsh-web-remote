import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const dirs = [path.join(os.homedir(), ".dsh", "dsh-web-remote"), "D:/dsh-home/dsh-web-remote"];
const report = [];
for (const d of dirs) {
  const p = path.join(d, "primary.txt");
  try {
    const t = String(fs.readFileSync(p, "utf8")).trim();
    report.push({ dir: d, exists: true, value: t.slice(0, 60), isUrl: /^https?:\/\//.test(t) });
  } catch (e) {
    report.push({ dir: d, exists: false, error: e.code });
  }
}
console.log(JSON.stringify(report, null, 1));
