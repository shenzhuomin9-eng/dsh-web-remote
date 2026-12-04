const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/bootstrap.js";
let s=fs.readFileSync(p,"utf8");
if(s.includes("MIRROR_SOURCES")){console.log("ALREADY");process.exit(0)}
// 1) 镜像定义 + 配置读取
s=s.replace("const TS_MSI = ", `// 下载源：auto 会按顺序自动重试，任何一个通了就用
export const MIRROR_SOURCES = {
  auto: 'auto',
  github: 'github',
  ghproxy: 'ghproxy',
  custom: 'custom',
}
const TS_MSI = `);
s=s.replace("const CF_EXE =", "const TS_MSI_CN = 'https://pkgs.tailscale.com/stable/tailscale-setup-latest-amd64.msi'\nconst CF_EXE =");
// 2) 读/写镜像配置
s=s.replace("export function vendorDirOf(stateDir) {", `export function mirrorOf(stateDir) {
  try {
    const t = String(fs.readFileSync(path.join(stateDir, 'mirror.txt'), 'utf8')).trim()
    if (t) return t
  } catch {}
  return 'auto'
}

export function candidateUrls(kind, mirror) {
  const gh = kind === 'cloudflared' ? 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe' : 'https://github.com/tailscale/tailscale/releases/latest/download/tailscale-setup-latest-amd64.msi'
  const proxies = ['https://ghproxy.net/', 'https://gh-proxy.com/', 'https://ghfast.top/']
  const official = kind === 'cloudflared' ? CF_EXE : TS_MSI
  if (mirror && mirror !== 'auto' && mirror !== 'github' && mirror !== 'ghproxy') return [mirror]
  if (mirror === 'github') return [official]
  if (mirror === 'ghproxy') return proxies.map(function (x) { return x + official }) 
  return [official].concat(proxies.map(function (x) { return x + official }))
}

export function vendorDirOf(stateDir) {`);
fs.writeFileSync(p,s);
console.log("MIRROR_CORE", s.includes("candidateUrls"));
