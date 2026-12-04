// dsh-web-remote / lib/inject.js
// 注入到 DSH 页面里：只注册 Service Worker（离线壳 + 二次打开更快）。
// 明确不做"自动切线路"——选哪条路由用户自己决定。
import os from 'node:os'

export const WR_INJECT = [
  '(function(){try{',
  "if('serviceWorker' in navigator){try{navigator.serviceWorker.register('/sw.js').catch(function(){})}catch(e){}}",
  '}catch(e){}})();',
].join(String.fromCharCode(10))

export function lanBase() {
  try {
    const nets = os.networkInterfaces()
    for (const name of Object.keys(nets)) {
      if (/tailscale|wireguard|utun|tun|tap|vmware|vethernet|vbox|docker|wsl|loopback|br-/i.test(name)) continue
      for (const info of nets[name] || []) {
        if (info.family !== 'IPv4' || info.internal) continue
        if (!/^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(info.address)) continue
        return 'http://' + info.address + ':41794'
      }
    }
  } catch (e) {}
  return ''
}

export function injectHtml(html, req) {
  try {
    const tag = '<script>' + WR_INJECT + '<\/script>'
    if (/<\/body>/i.test(html)) return html.replace(/<\/body>/i, tag + '</body>')
    return html + tag
  } catch (e) { return html }
}
