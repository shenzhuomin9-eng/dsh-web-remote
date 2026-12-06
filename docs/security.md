# 安全说明

## 这个插件做了什么

它在本机起一个网关（默认 `127.0.0.1:41790`），把 DSH 的 Web 端转发到你指定的通道上。
**启用任何公网通道 = 把你电脑上的 DSH 暴露到互联网上。**

## 三条底线

1. **访问钥匙**：所有对外线路都要求 key；面板可查看与更换。不要把它贴到公开场合。
2. **Cloudflare Token**：只写本机状态目录（`~/.dsh/dsh-web-remote/cf-token.txt`），不进日志、不回传前端。
   最小权限：Workers Scripts:Edit + Workers KV Storage:Edit + Account Settings:Read。
3. **不要用 root/管理员跑 DSH**，网关继承 DSH 的权限。

## 面板 API 的边界

`/api/access/*` 管理接口只给「本机设置页」用，规则是：

1. peer 必须是回环（`127.0.0.1` / `::1`）；
2. 必须带 `x-dsh-panel: 1`；
3. Origin 缺失 / `null`（Electron）或回环 http 源；真跨站（`Sec-Fetch-Site: cross-site`）拒绝；
4. **拒绝代理头**：出现 `cf-connecting-ip` / `cf-ray` / `x-forwarded-for` / `x-forwarded-host` /
   `x-real-ip` / `forwarded` / `tailscale-user-*` 任一，即 401 `PANEL_PROXIED`；
5. **Host 必须是回环名**（`127.0.0.1` / `localhost` / `[::1]`），否则 401 `PANEL_HOST_FORBIDDEN`。

第 4/5 条是 2026-12-06 补的：隧道/反代进来时 peer 恒为 `127.0.0.1`，旧逻辑只靠 Origin，
拿到公网链接的人用 `curl -H 'x-dsh-panel: 1'`（不带 Origin）就能读 `cards`（含完整钥匙）。
**已于 2026-12-06 重启 DSH 并实测生效**（本机面板 200；Worker / quick tunnel / Tailscale 带面板头均 401 `PANEL_PROXIED`）。重启前旧进程会暴露，排障见 `docs/troubleshooting.md`。

## 建议

- 只在自己的受控网络使用；给别人用请用 Cloudflare 固定域名那条，便于随时撤下；
- 定期在面板更换 key；
- 不用时把公网通道关掉（Tailscale funnel off / 停掉 cloudflared）；
- 发现异常访问先看 `~/.dsh/dsh-web-remote/access.log`，再换 key。

## 不做什么

- 不内置任何绕过、破解、第三方认证后门；
- 不采集遥测、不外传任何本机信息（除了你自己配置的通道）。
