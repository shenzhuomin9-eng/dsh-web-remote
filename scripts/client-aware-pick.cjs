const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/gateway.js";
let s=fs.readFileSync(p,"utf8");
if(s.includes("isPrivateHost")){console.log("ALREADY");process.exit(0)}
// 1) helper
s=s.replace("  function refreshRootPick() {",
`  // 客户端视角可达性：公网来的请求不能用局域网/tailnet 直连地址（手机在 4G 上打不开 192.168.x）。
  function isPrivateHost(hostHeader) {
    const host = String(hostHeader || '').split(':')[0].toLowerCase()
    if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1') return true
    return /^(10\\.|192\\.168\\.|172\\.(1[6-9]|2[0-9]|3[01])\\.)/.test(host)
  }
  function pickForClient(timings, hostHeader) {
    const priv = isPrivateHost(hostHeader)
    const ok = (timings || []).filter(function (t) {
      if (!t || !t.ok || !t.url) return false
      if (priv) return true
      return t.id !== 'lan' && t.id !== 'tailnet-direct'
    })
    ok.sort(function (a, b) { return a.ms - b.ms })
    return ok[0] || null
  }

  function refreshRootPick() {`);
// 2) use it at the redirect site
s=s.replace("            const target = rootPick.entry ? parseEntry(rootPick.entry) : null",
            "            const chosen = pickForClient(rootPick.timings, hostHeader)\n            const target = chosen && chosen.url ? parseEntry(chosen.url) : null");
fs.writeFileSync(p,s);
console.log("CLIENT_AWARE_PICK_ADDED");
