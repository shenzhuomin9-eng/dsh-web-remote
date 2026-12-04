const fs = require("node:fs");
const root = "C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote";

// 1) verify-client.mjs: chunks moved into client/
const vcPath = root + "/scripts/verify-client.mjs";
let vc = fs.readFileSync(vcPath, "utf8");
if (!vc.includes("chunkPath")) {
  const start = vc.indexOf("const modulePaths = [");
  const end = vc.indexOf("]", start) + 1;
  if (start < 0 || end <= 0) { console.log("VC_ANCHOR_MISS"); } else {
    const replacement = [
      "function chunkPath(name) {",
      "  const moved = path.join(root, 'client', name)",
      "  try { readFileSync(moved); return moved } catch { return path.join(root, name) }",
      "}",
      "const modulePaths = [",
      "  entryPath,",
      "  'client.panel.js', 'client.sheet.js', 'client.cards.js', 'client.connect.js',",
      "  'client.qr.js', 'client.styles.js', 'client.api.js', 'client.panel.cards.js',",
      "  'client.panel.connect.js', 'client.panel.onboard.js', 'client.panel.deploy.js',",
      "].map(chunkPath)",
    ].join("\n");
    vc = vc.slice(0, start) + replacement + vc.slice(end);
    fs.writeFileSync(vcPath, vc);
    console.log("VC_PATCHED");
  }
}

// 2) verify-contract.mjs: the body join used a literal backslash-n
const vkPath = root + "/scripts/verify-contract.mjs";
let vk = fs.readFileSync(vkPath, "utf8");
const before = vk;
vk = vk.replace(/parseYaml\(body\.join\([^)]*\)\)/, "parseYaml(body.join(String.fromCharCode(10)))");
if (vk !== before) { fs.writeFileSync(vkPath, vk); console.log("VK_PATCHED"); } else { console.log("VK_NOCHANGE"); }
