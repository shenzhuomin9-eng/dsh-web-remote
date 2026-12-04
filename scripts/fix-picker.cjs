const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/bootstrap.js";
let s=fs.readFileSync(p,"utf8");
const start=s.indexOf("  if (name === 'pick-vendor-dir') {");
const end=s.indexOf("  if (name === 'set-vendor-dir') {");
if(start<0||end<0){console.log("ANCHOR_MISS");process.exit(1)}
const clean = [
"  if (name === 'pick-vendor-dir') {",
"    try {",
"      const psPath = path.join(stateDir, 'pick-dir.ps1')",
"      const outPath = path.join(stateDir, 'pick-dir.out')",
"      const psLines = [",
"        'Add-Type -AssemblyName System.Windows.Forms',",
"        '$f = New-Object System.Windows.Forms.FolderBrowserDialog',",
"        '$f.Description = \"选择 web remote 的安装目录（下载的安装包放这里）\"',",
"        '$f.ShowNewFolderButton = $true',",
"        'if ($f.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Set-Content -LiteralPath ' + JSON.stringify(outPath) + ' -Value $f.SelectedPath -Encoding UTF8 }',",
"      ]",
"      fs.writeFileSync(psPath, psLines.join(String.fromCharCode(10)))",
"      try { fs.unlinkSync(outPath) } catch (e) {}",
"      run('powershell', ['-STA', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psPath], 240000)",
"      const picked = String(fs.readFileSync(outPath, 'utf8')).trim()",
"      if (!picked) return { ok: false, code: 'PICK_CANCELLED', message: '没有选择目录' }",
"      fs.mkdirSync(picked, { recursive: true })",
"      fs.writeFileSync(path.join(stateDir, 'vendor-dir.txt'), picked)",
"      return { ok: true, action: name, vendorDir: picked }",
"    } catch (e) { return { ok: false, code: 'PICK_FAILED', error: String((e && e.message) || e) } }",
"  }",
"",
].join(String.fromCharCode(10));
s = s.slice(0,start) + clean + s.slice(end);
fs.writeFileSync(p,s);
console.log("PICKER_REWRITTEN");
