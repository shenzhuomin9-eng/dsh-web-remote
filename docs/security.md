# 安全说明

## 这个插件做了什么

它在本机起一个网关（默认 `127.0.0.1:41790`），把 DSH 的 Web 端转发到你指定的通道上。
**启用任何公网通道 = 把你电脑上的 DSH 暴露到互联网上。**

## 三条底线

1. **访问钥匙**：所有对外线路都要求 key；面板可查看与更换。不要把它贴到公开场合。
2. **Cloudflare Token**：只写本机状态目录（`~/.dsh/dsh-web-remote/cf-token.txt`），不进日志、不回传前端。
   最小权限：Workers Scripts:Edit + Workers KV Storage:Edit + Account Settings:Read。
3. **不要用 root/管理员跑 DSH**，网关继承 DSH 的权限。

## 建议

- 只在自己的受控网络使用；给别人用请用 Cloudflare 固定域名那条，便于随时撤下；
- 定期在面板更换 key；
- 不用时把公网通道关掉（Tailscale funnel off / 停掉 cloudflared）；
- 发现异常访问先看 `~/.dsh/dsh-web-remote/access.log`，再换 key。

## 不做什么

- 不内置任何绕过、破解、第三方认证后门；
- 不采集遥测、不外传任何本机信息（除了你自己配置的通道）。
