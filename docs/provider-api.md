# AccessRoute provider 契约（contract v1）

> 对应代码：`lib/index.js` 的 `ROUTE_METHODS` / `PROVIDERS` / `assertRoute()` / `createRouteRegistry()` / `selectFastest()`。
> 对应需求：`../plugin-spec/REQUIREMENTS.md` 第 3 节「线路模型」。
> 本文件是 p2（线路实现）与 p3（面板）唯一的接口依据；三处任一改动，另外两处同步。

---

## 1. 定位

插件只认接口，不认实现。任何一条线路——内置的 5 条、或第三方自带的——都是同一个对象：

- 宿主管**编排**（什么时候 start / stop、把线路交给 `/go` 与面板）；
- provider 管**这条线路自己的事**（绑定端口、拉起 tailscale/cloudflared/frpc、解析地址）。
- 网关本体（端口发现、凭证注入、WS 透传、HTTP 缓存）与线路**解耦**：网关只监听 `gateway.host:gateway.port`，线路把外部流量导到它。

---

## 2. 接口定义

```ts
type RouteStatus = {
  up: boolean            // 外部是否可达（最近一次探测/子进程心跳的结论）
  detail: string         // 人读短语，直接上卡片，如 "100% packet loss" / "child pid 3021"
  lastProbeAt?: number    // epoch ms
  lastLatencyMs?: number  // 最近一次 probe 的毫秒数
  public?: boolean        // 是否公网可达（面板据此加警告色）
}

interface AccessRoute {
  id: string                        // 唯一；内置值见第 4 节，第三方用 "<vendor>:<name>"
  title: string                     // 控制台展示名，中文，≤ 16 字
  enabled(): boolean                // 同步；配置齐全 + 外部依赖存在
  probeUrl(): string | null         // 绝对 http(s) URL，指向网关 /ping；null = 现在无法探测
  entryUrl(): string | null         // 用户实际打开/扫码的地址（可含一次性令牌）
  start(): Promise<void>            // 幂等；resolve = 线路已就绪，reject = 带 code 的错误
  stop(): Promise<void>             // 幂等；重复 stop 立即 resolve
  status(): RouteStatus             // 同步快照，不发起 IO
}
```

### 成员语义（实现时逐条对照）

| 成员 | 同步/异步 | 调用方 | 硬性要求 |
|---|---|---|---|
| `id` | 属性 | 注册表、面板、日志 | 非空字符串，全局唯一，进程内不再变 |
| `title` | 属性 | 面板卡片 | 非空字符串 |
| `enabled()` | 同步 | `/go`、面板、`assertRoute` | 只读判断，禁止 IO、禁止 spawn；配置缺项返回 `false` |
| `probeUrl()` | 同步 | `/go`、面板测速 | 返回绝对 `http(s)` URL 或 `null`；不探测、不发请求 |
| `entryUrl()` | 同步 | 面板「复制链接/二维码」 | 可含一次性令牌；令牌必须每次调用现签，禁止缓存 |
| `start()` | Promise | 插件启动、面板开关 | 幂等；并发调用合并为同一个 Promise；失败必须 `reject` 带 `code` |
| `stop()` | Promise | 插件卸载、面板开关、看门狗 | 幂等；必须在 `dispose` 内 3 s 内完成或放弃。**必须收整棵进程树**：`spawn` 到 `.cmd/.bat`（scoop/npm 便携安装）时命令行会被 `cmd.exe /c` 包一层，真正干活的是**孙进程**，只 kill 直接子进程会留孤儿（实测残留过 `ping -n 6`）——Windows 上先 `taskkill /PID <pid> /T /F` 再走 SIGTERM/SIGKILL 兜底 |
| `status()` | 同步 | 面板、`/api/access/routes` | 只读缓存值，禁止阻塞；`detail` 用人话 |

`assertRoute(route)` 会把上表逐条跑一遍，失败抛 `RouteContractError`（`code = 'ROUTE_CONTRACT'`，`problems` 数组列全部问题）。注册表 `add()` 即调用它，坏线路进不来。

### 错误码（start() / stop() 的 reject 值）

| code | 含义 | 面板处理 |
|---|---|---|
| `ROUTE_DEP_MISSING` | 外部依赖缺失（tailscale/cloudflared/frpc 不在 PATH） | 卡片置灰 + 安装提示 |
| `ROUTE_PORT_BUSY` | 本地监听端口被占 | 提示改端口或杀占用进程 |
| `ROUTE_CHILD_EXIT` | 子进程非 0 退出 | 展示退出码 + 日志尾部 |
| `ROUTE_TIMEOUT` | 启动超时（默认 10 s） | 重试按钮 |
| `ROUTE_UNSUPPORTED` | 当前平台不具备该线路条件 | 面板直接隐藏该卡 |

---

## 3. 内置 5 个 provider

清单与 `lib/index.js` 的 `PROVIDERS` 逐行一致（字段名相同）。

| id | title | kind | 外部依赖 | 公网 | 地址会变 | 需代理 | 默认启用 | 探测超时 |
|---|---|---|---|---|---|---|---|---|
| `lan` | 局域网直连 | `listen` | 无 | 否 | 否 | 否 | 否 | 800 ms |
| `tailnet-direct` | Tailnet 直连（P2P 打洞） | `serve` | `tailscale` | 否 | 否 | 否 | 否 | 1200 ms |
| `tailnet-funnel` | Tailscale Funnel（跨境兜底） | `serve` | `tailscale` + Funnel ACL | **是** | 否 | 否 | 否 | 2000 ms |
| `cloudflare` | Cloudflare Quick Tunnel | `child` | `cloudflared` | **是** | **是** | 否 | 否 | 2000 ms |
| `frp` | FRP / 自建反代 | `static` | `frpc` + 用户 VPS | **是** | 否 | 否 | 否 | 2000 ms |

`kind` 决定 `start()/stop()` 的实现形态：

| kind | 含义 | start() 做什么 | stop() 做什么 |
|---|---|---|---|
| `listen` | 插件自己在本机监听一个对外端口 | 在 `routes.lan.host:port` 起第二张网卡入口，转发到 gateway | 关闭该监听 |
| `serve` | 委托 tailscaled 暴露 | `tailscale serve --bg --https=PORT http://127.0.0.1:GWPORT` | `tailscale serve --https=PORT off` |
| `child` | 拉起一个子进程，地址由子进程输出 | spawn `cloudflared tunnel --url http://127.0.0.1:GWPORT`，从 stderr 抓 `https://*.trycloudflare.com` | SIGTERM → 3 s → SIGKILL，回收 pid |
| `static` | 用户自己配好 host:port，插件只登记与探测 | 校验 `routes.frp.server`，做一次连通性预检 | 无（不清用户的 VPS） |

### 逐条说明

**`lan`**
- `enabled()`: `routes.lan.enabled === true` 且网关已在跑。
- `probeUrl()`: `http://<本机首选私网 IPv4>:routes.lan.port/ping`；网卡无私网地址时返回 `null`。
- `entryUrl()`: `http://<私网 IPv4>:routes.lan.port/?k=<key>`（`access.key` 为 `auto` 时用本机生成的那把）。
- 失败模式：手机连的是路由器另一个网段 / AP 隔离；`status().detail` 要写清「不在同一网段」。

**`tailnet-direct`**
- `enabled()`: `tailscale status` 非空节点 + `routes['tailnet-direct'].enabled`。
- `probeUrl()` / `entryUrl()`: `https://<MagicDNS 名>:routes['tailnet-direct'].servePort/`（serve 已托管 TLS，端口在 URL 里必须显式带）。
- 失败模式：手机侧 tailscale 进程没开 / DERP 中继被墙；`detail` 给出 `tailscale status --json` 的 `BackendState`。

**`tailnet-funnel`**
- `enabled()`: `tailscale serve status` 里 funnel 段可写 + ACL 允许 `funnel` 属性。
- `entryUrl()`: `https://<node>.<tailnet>.ts.net/`（Funnel 固定 443，`funnelPort` 只是本地映射端口）。
- 定位：跨境兜底。链路属性是丢包 × RTT（实测 RTT 232–248 ms、丢包 14–20%、有效吞吐 14.2 KB/s），面板要显示「慢但稳」，不要标成推荐。

**`cloudflare`**
- `start()`: spawn `cloudflared tunnel --protocol quic --url http://127.0.0.1:GWPORT`，从 stderr 正则抓地址，抓到即 resolve；`addressRefreshMs` 内重建的行不触发重启。
- `entryUrl()`: 抓到的 `https://<random>.trycloudflare.com/?k=<key>`。
- 地址会变：`addressDynamic = true`，面板必须显式提示「重启后链接失效，需重新扫码」。
- 已知风险：`*.trycloudflare.com` 在部分地区 DNS 污染、quick tunnel 会 429；`detail` 要把这两条原样带出来。

**`frp`**
- `enabled()`: `routes.frp.server` 非空 + `frpc` 在 PATH。
- `entryUrl()`: `http://<server host>:routes.frp.remotePort/?k=<key>`；`remotePort` 为 0 时该卡置灰并提示补配置。
- `stop()`: 只停本地 frpc（若由插件拉起），不动用户的 VPS 配置。

> `custom` 不是第 6 条内置线路：需要「自建反代 + 自己域名」的用户，复制 `frp` 的形状，把 `id` 写成 `custom`（或 `<vendor>:<name>`）通过配置注册，见第 7 节。

---

## 4. 注册与生命周期

```js
import { createRouteRegistry, selectFastest } from 'dsh-web-remote'

const routes = createRouteRegistry([])   // 每次 add 都会跑 assertRoute
routes.add(createLanRoute(config))       // p2 的 lib/routes/lan.js
routes.add(createTailnetRoute(config, 'tailnet-direct'))
```

状态机（每条线路独立）：

```
idle --start()--> starting --resolve--> ready --stop()--> stopping --> idle
                     |                    |
                     +--reject--> failed <+--看门狗拉起
```

- `start()` 在 `starting` 期间再次调用：返回同一个 Promise（不重建进程、不重复绑端口）。
- `stop()` 在 `idle` 调用：立即 resolve，不报错。
- 看门狗只对 `kind = child` 的线路做自动拉起，间隔 `watchdog.intervalMs`，退避序列 `watchdog.backoffMs`；`maxRestarts = 0` 表示不限次数（受 `crashWindowMs` 窗口约束）。
- 插件卸载（cordis `dispose`）：对注册表内全部线路调用 `stop()`，单条失败不影响其余。

---

## 5. 选路：`/go` 与面板测速共用同一份逻辑

`selectFastest(routes, { probe, timeoutMs })`（`lib/index.js`）：

1. 过滤：`enabled() !== true` 的进 `skipped`（`reason = 'disabled'`）；`probeUrl()` 为空的进 `skipped`（`reason = 'no-probe-url'`）。
2. 并行探测全部候选，单条超时按 provider 的 `probeTimeoutMs`，整体窗口 `timeoutMs` 默认 2000 ms。
3. 排序：成功优先，其次 `ms` 升序；并列时保持注册顺序（稳定排序）。
4. 返回 `{ winner, timings: [{ id, ok, ms, error? }], skipped, tookMs }`。探测失败只进 `timings`，不会抛。
5. `winner` 为空（全挂）：`/go` 回落到面板首页并显示钥匙页，绝不白屏。

`probe(route, url, timeoutMs)` 由 p2 注入，约定：`GET <url>` 读 16 字节即断开，成功即 resolve `ms`；非 2xx / 超时 / DNS 失败 reject。

`/go` 与面板「测速并选路」调用**同一个函数、同一份路由表**，唯一区别是 `/go` 拿到结果后立即 302 到 `entryUrl()`。

---

## 6. 跨 origin 交接令牌

线路之间 origin 不同（`http://192.168.x.x:41791` / `https://node.ts.net` / `https://xxx.trycloudflare.com`），浏览器 cookie 各存一份。跳转时用一次性令牌把登录态带过去：

- 生成：`HMAC-SHA256(secret, id + '|' + purpose + '|' + exp + '|' + nonce)`，`exp = now + access.handoff.ttlMs`（默认 90 s）。
- 校验：常量时间比较签名 + `exp` 未过期 + `nonce` 未用过（内存 LRU，重启即清，最多容忍 90 s 重放窗口）。
- `purpose` 绑定线路 id，`lan` 签的令牌在 `cloudflare` 上无效。
- 令牌只出现在 `entryUrl()` 的查询串里，用后即 302 到无参地址，避免进历史记录与 Referer。
- 密钥来自 `$DSH_HOME/dsh-web-remote/secret.json` 的 `handoffSecret`，与访问钥匙（`access.key`）分开存放。

---

## 7. 第三方扩展指南（开源可复现）

新增一条线路 = 实现一个对象 + 注册。要求：

1. **零依赖**：只用 Node 内置模块（`node:http`/`node:net`/`node:child_process`/`node:crypto`）。npm 依赖会让「零外部依赖」这条底线失守。
2. **配置走 `routes.<id>`**：默认值写在你的 provider 模块里，键名加进 `docs/config-schema.md` 的线路表；插件启动时按 `enabled()` 决定是否实例化。
3. **必须通过 `assertRoute`**：把对象丢进单元测试里跑一遍，坏实现当场暴露。
4. **不碰别人的端口**：只允许监听自己的 `routes.<id>.port`，冲突返回 `ROUTE_PORT_BUSY`。
5. **不进日志**：钥匙、令牌、token 一律打码（`k=***`）。

最小实现（可直接复制）：

```js
const route = {
  id: 'custom', title: '自建反代', public: true, addressDynamic: false,
  enabled() { return Boolean(this.cfg.server) },
  probeUrl() { return this.enabled() ? 'http://' + this.cfg.server + '/ping' : null },
  entryUrl() { return this.enabled() ? 'http://' + this.cfg.server + '/?k=' + this.key() : null },
  async start() { /* 预检一次 TCP 连通性；失败 reject({ code: 'ROUTE_TIMEOUT' }) */ },
  async stop() {},
  status() { return { up: this.up === true, detail: this.up ? 'reachable' : 'unreachable', public: true } },
}
```

---

## 8. 阶段分工（谁在哪个文件落地）

| 阶段 | 负责人 | 交付 | 验收 |
|---|---|---|---|
| p1 | plugin-architect | 本契约 + `lib/index.js` 骨架 + `package.json`/`cordis.patch.yml` | `node --check` 通过；`assertRoute` 对 5 条线路的假实现全通过 |
| p2 | gateway-engineer | `lib/routes/{lan,tailnet,cloudflare,frp}.js` + 网关本体 | 每条线路 `start/stop` 可重入；断网/杀进程后 `status().up` 在 1 个探测周期内变 false |
| p3 | panel-engineer | `client/index.js` 面板 | 窄屏走 sheet；卡片字段与 `buildPanelModel` 一致；`/go` 5 s 内完成选路 |

自检命令（在 `dsh-web-remote/` 下）：

```bash
node --check lib/index.js && node --check client/index.js
node scripts/verify-contract.mjs   # 20 项断言，全绿退出码 0
```

第三方新增线路后，把实现丢进 `scripts/verify-contract.mjs` 的第 4 组假实现列表跑一遍即可确认契约通过。

