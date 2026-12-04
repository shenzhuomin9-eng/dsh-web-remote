const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/bootstrap.js";
let s=fs.readFileSync(p,"utf8");
if(s.includes("pick-vendor-dir")){console.log("ALREADY");process.exit(0)}
const block=[
"  if (name === 'pick-vendor-dir') {",
"    try {",
"      const psPath = path.join(stateDir, 'pick-dir.ps1')",
"      const outPath = path.join(stateDir, 'pick-dir.out')",
"      const ps = [",
"        'Add-Type -AssemblyName System.Windows.Forms',",
"        '\\$f = New-Object System.Windows.Forms.FolderBrowserDialog',",
"        '\\$f.Description = \"选择 web remote 的安装目录（下载的安装包放这里）\"',",
"        '\\$f.ShowNewFolderButton = \\$true',",
"        'if (\\$f.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Set-Content -Path \"' + outPath.replace(/\\\\/g, '\\\\\\\\') + '\" -Value \\$f.SelectedPath -Encoding UTF8 }',",
"      ].join([char]10)",
"      fs.writeFileSync(psPath, ps)",
"      try { fs.unlinkSync(outPath) } catch {}",
"      run('powershell', ['-STA', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psPath], 180000)",
"      const picked = String(fs.readFileSync(outPath, 'utf8')).trim()",
"      if (!picked) return { ok: false, code: 'PICK_CANCELLED', message: '没有选择目录' }",
"      fs.mkdirSync(picked, { recursive: true })",
"      fs.writeFileSync(path.join(stateDir, 'vendor-dir.txt'), picked)",
"      return { ok: true, action: name, vendorDir: picked }",
"    } catch (e) { return { ok: false, code: 'PICK_FAILED', error: String((e && e.message) || e) } }",
"  }",
].join("\n");
s=s.replace("  if (name === 'set-vendor-dir') {", block + "\n  if (name === 'set-vendor-dir') {");
fs.writeFileSync(p,s);
console.log("PICK_ACTION", s.includes("pick-vendor-dir"));
