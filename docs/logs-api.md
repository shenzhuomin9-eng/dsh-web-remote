# 快照字段与日志尾巴接口（p19 / GET /api/access/logs）

> 契约来源：`docs/panel.md` §10.1（首屏局域网地址）、§10.4（失效卡「查看日志」）。
> 实现：`lib/gateway.js` 的 `accessApi()`（snapshot 字段）与 `logsApi()`、`lib/logs.js`（数据源 + 脱敏 + 限速）。
> 自检：`scripts/verify-logs-api.mjs`（9 条）。

---

## 1. GET /api/access/routes 新增的 snapshot

面板首屏要区分「网关自己的端口」和「DSH 的端口」，还要拿局域网 IP 出二维码，所以补两块：

```json
{
  "target":   { "port": 11477, "authority": "127.0.0.1:11477", "error": null },
  "snapshot": {
    "gateway": { "host": "127.0.0.1", "port": 41790 },
    "lan":     { "ip": "192.168.1.9" },
    "target":  { "port": 11477, "authority": "127.0.0.1:11477" }
  }
}
```

- `snapshot.gateway` = 网关实际监听（`gateway.host/port`），**不是** DSH 端口；
- `snapshot.lan` = 首个非环回 IPv4（`firstLanIPv4()`，与 `lan` 线路用的是同一个探测）；
  **探测不到时整个字段省略（null）**，面板已按「缺 IP → 红字提示」处理；
- 顶层 `target` 原样保留（老面板兼容），两处含义一致。

---

## 2. GET /api/access/logs

`http
GET /api/access/logs?route=<id>&limit=<n>
→ 200 text/plain; charset=utf-8
   x-logs-source: gateway-ring | auth-children | child-stderr | route-note
   x-logs-lines: <n>
   # route=lan source=route-note limit=200 lines=1
   # 2026-12-01T19:00:00.000Z 已脱敏：授权 URL / k= t= token 参数 / dsh-auth cookie / PEM / 长串一律打码
   （正文，最后 n 行）
`

| 参数 | 默认 | 约束 |
|---|---|---|
| `route` | `gateway` | 线路 id / `gateway` / `auth` / `tailscale` |
| `limit` | 200 | 1..1000，超出按边界夹取（`limit=99999` → 1000） |

错误一律是 **text/plain** 正文（面板直接 `<pre>` 显示）：

| 情况 | HTTP | 正文 |
|---|---|---|
| 未知线路 | 404 | `LOGS_UNSUPPORTED` + 换行 + 「没有这条线路的日志：x」+ 可用列表 |
| 非法方法 | 405 | `METHOD_NOT_ALLOWED`（`Allow: GET, HEAD`） |
| 触发限速 | 429 | `LOGS_RATE_LIMITED` + 剩余秒数（响应头 `Retry-After`） |
| 服务未装配 | 503 | `LOGS_UNAVAILABLE` |

---

## 3. 数据源（只有两份，绝不读日志文件）

| route | 来源 | 说明 |
|---|---|---|
| `gateway` | 网关 logger 的 ring buffer | 内存最近 **2000** 行（`createLogger({ ringSize: 2000 })`），访问日志/STATS/WS close 都在里面 |
| `auth` / `tailscale` / `tailnet-direct` / `tailnet-funnel` | `auth.childTails().tailscale` | `tailscale up` 子进程 stdout+stderr 尾巴（最近 4000 字） |
| `cloudflare` | 路线程 `tailText()` + `auth.childTails().cloudflare` | quick tunnel 的 stderr + named tunnel 的尾巴 |
| `lan` / `frp` / 其它已注册线路 | `route.status().detail` | 没有常驻子进程，给一句状态而不是空白（`source=route-note`） |

- **不读文件**：`access.log` 只在磁盘上轮转，接口永远走内存 ring；也不做全文检索（面板只要「最后几行」）。
- 子进程尾巴是 `trackChild()` / `spawnTunnel()` 里已有的 `tail`（每个最多 2000/4000 字），零额外内存压力。

---

## 4. 脱敏（出门前统一做，顺序有讲究）

`lib/logs.js` 的 `redactLine()` 依次替换：

1. PEM 块 `-----BEGIN…-----END…` → `[cert]`
2. 查询参数 `[?&](k|t|token|key|secret|auth|callback)=…` → `$1=[redacted]`
3. `dsh-auth-<hash>=…` → `dsh-auth-[redacted]`
4. `dsh_access=… / dsh-gw=… / dsh-gw-target=…` → `$1=[redacted]`
5. `Bearer …` → `Bearer [redacted]`
6. 兜底：任何 `[A-Za-z0-9_-]{40,}` → `[redacted]`

自检里专门制造了 `?k=<访问钥匙>` 与 `?t=<交接令牌>` 两条访问记录，断言正文里既没有明文钥匙、也没有令牌前缀、也没有 40+ 长串。

> 顺序原因：先整体吃掉 PEM（里面全是长串），再处理查询参数（否则被第 6 条先把值抹成 `[redacted]`，看不出是哪个参数）；
> 最后才是长串兜底。

---

## 5. 限速

- 同一来源 IP，**每分钟 30 次**（滑动窗口，从该 IP 第一次请求起算 60s）；
- 第 31 次起回 `429 LOGS_RATE_LIMITED`，带 `Retry-After`（秒）；
- 记录 `Map` 超过 500 个 IP 时顺手清过期项，不会无限增长；
- `instance.logs.reset()` 只给自检用（生产不暴露到 HTTP）。

面板侧对应行为：连续失败时退避，不会把 429 当「没有日志」渲染。

---

## 6. 自检（`scripts/verify-logs-api.mjs`，9/9）

```
$ cd dsh-web-remote && node scripts/verify-logs-api.mjs
PASS GET /api/access/routes：snapshot.gateway 是网关自己，不是 DSH 端口 — gateway=127.0.0.1:63406 lan=100.70.141.25 dsh=63405
PASS route=gateway：text/plain 尾巴，带 header 与 ring 状态 — lines=5 source=gateway-ring
PASS limit：默认 200、limit=5 截 5 行、limit=99999 夹到 1000 — limit=5 → 5 行
PASS 脱敏：访问日志里的 k=/t= 与长 token 一律打码 — k=/t= 已打码，无 40+ 长串
PASS route=lan：没有常驻子进程时给线路说明而不是空白 — route-note：（线路 lan 没有常驻子进程输出；状态：未启动）
PASS route=cloudflare：走子进程 stderr 通道（未运行时说明清楚） — child-stderr + 1 行
PASS 未知线路：404 + 正文 LOGS_UNSUPPORTED（面板据此提示） — 404 + LOGS_UNSUPPORTED + 可用列表
PASS POST /api/access/logs → 405 + Allow — 405 allow=GET, HEAD
PASS 限速：同一 IP 每分钟 30 次，第 31 次 429 + Retry-After — 第 31 次 429，retry-after=60s

9/9 通过
```

---

## 7. 边界

1. **不提供「搜索/高亮」**：面板只是「看一眼最后几行」，全文检索会把内存 ring 变成半个日志系统，超出插件定位。
2. **ring 是进程内存**：网关重启就清空；要翻历史请直接看 `$DSH_HOME/dsh-web-remote/access.log`（本插件不代劳）。
3. **子进程尾巴只保留最近一小段**（2000/4000 字）：足够判断「起来了没、退出的原因是什么」，不适合当完整日志。
4. **限速按 IP**：NAT 后面同一出口的多台设备共享 30 次/分钟；面板正常节奏（只在用户点开日志时拉一次）远低于这个值。
5. **snapshot.lan 只是「本机首选私网 IPv4」**：多网卡机器可能不是手机所在网段，真多网卡场景留给面板做选择（契约里 `lan` 只有一个 ip 字段）。

