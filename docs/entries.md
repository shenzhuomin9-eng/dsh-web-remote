# 入口卡片与零依赖配对（p8 / lib/entries.js + lib/qr.js）

> 对应需求：`plugin-spec/REQUIREMENTS.md` 第 11 节（11.1–11.4）。
> 代码：`lib/entries.js`（卡片 / 可达性缓存 / 配对 / 修复建议）、`lib/qr.js`（零依赖二维码）、
> `lib/gateway.js`（HTTP 面）、`lib/index.js`（装配与生命周期）。
> 自测：`test/entries-selftest.mjs`（8 条）、`test/qr-selftest.mjs`（7 条，含与第三方实现逐格比对）。

---

## 1. HTTP 接口

| 方法 | 路径 | 查询参数 | 说明 |
|---|---|---|---|
| GET | `/api/access/entries` | `probe=1/refresh=1` 强制重探；`qr=1` 卡片里附带二维码；`format=json` | 全部线路的入口卡片 + localhost + 配对 + 汇总 |
| GET | `/api/access/entries` | `format=svg` / `format=png` + `id=<线路>` | 直接返回图片（`image/svg+xml` / `image/png`），给 `<img src>` 用 |
| GET | `/api/access/pair` | —— | 局域网配对卡（地址 + 一次性令牌 + 内联二维码） |

所有路径都在钥匙门禁之后；未装配入口服务时回 `503 { error: "ENTRIES_UNAVAILABLE" }`。

### 响应骨架

```json
{
  "generatedAt": 1796153000000,
  "cacheMs": 30000,
  "failThreshold": 3,
  "localhost": { "id": "localhost", "url": "http://127.0.0.1:41790/", "reachable": true, ... },
  "pairing": { "available": true, "ip": "192.168.1.9", "port": 41791,
               "token": "...", "url": "http://192.168.1.9:41791/?t=...",
               "qr": { "svg": "<svg ...>", "pngDataUrl": "data:image/png;base64,..." } },
  "entries": [ { "id": "lan", "title": "局域网直连", "url": "...", "reachable": true,
                 "latencyMs": 4, "misses": 0, "reasonCode": "ok", "reasonText": "可达",
                 "depends": [], "addressDynamic": false, "public": false, "needsProxy": false,
                 "lastProbeAt": 1796152999000, "probeUrl": "http://192.168.1.9:41791/ping",
                 "statusDetail": "0.0.0.0:41791 已监听", "enabled": true } ],
  "counts": { "enabled": 3, "reachable": 2, "down": 1 },
  "allDown": false,
  "repair": [],
  "note": ""
}
```

### 卡片字段

| 字段 | 含义 |
|---|---|
| `id` / `title` | 线路 id 与展示名（与 `PROVIDERS` / `docs/provider-api.md` 一致） |
| `url` | 用户可直接打开/扫码的地址（`entryUrl()`，跨 origin 自带一次性 `t=` 令牌） |
| `enabled` | 线路配置是否打开且依赖就绪（`enabled()`） |
| `reachable` | 最近一次探测是否通 **且** `misses < 3` |
| `latencyMs` / `lastProbeAt` | 最近一次成功探测的毫秒数与时间戳（失败为 `null`） |
| `misses` | 连续失败计数（成功即清零） |
| `reasonCode` / `reasonText` | 原因码 + 人话（见第 3 节） |
| `depends` | 该线路的外部依赖（`[]` / `["tailscale"]` / `["cloudflared"]` / `["frpc","server"]`） |
| `addressDynamic` / `public` / `needsProxy` | 地址会不会变 / 是否公网可达 / 是否需要代理 |
| `probeUrl` / `statusDetail` | 探测目标与线路自己的状态短语（排查用） |
| `qr` | 仅 `?qr=1` 或 `format=svg|png` 时出现 |

---

## 2. 可达性与缓存

```
        ┌────────────┐  探测成功          ┌──────────┐
        │ 未探测      │ ────────────────► │ 可达      │
        │ ok=null    │                    │ ok=true   │
        └─────┬──────┘                    └────┬─────┘
              │ 探测失败                       │ 第一次失败
              ▼                                ▼
        ┌────────────┐  misses 1..2       ┌──────────┐
        │ 失败但未标灰│ ◄────────────────► │ reachable│  ← 仍显示为可达（避免抖一下就把卡片打灰）
        └─────┬──────┘                    │ = false  │
              │ misses >= 3                └──────────┘
              ▼
        ┌────────────┐  探测成功
        │ 标灰（down）│ ────────────────► 回到「可达」
        └────────────┘
```

- **缓存节奏**：默认 30s（`DEFAULT_REACHABILITY_MS`）。可配方式：环境变量 `DSH_ACCESS_CONSOLE_REACHABILITY_MS`（毫秒）
  或 `createEntryService({ reachabilityMs })`；响应里的 `cacheMs` 就是实际值，面板按它决定刷新间隔。
  *为什么不进 config*：t5 的配置契约（57 键 + `cordis.patch.yml` 逐键一致）已冻结，新增键要同步三处，属跨阶段改动。
- **后台探测**：`start()` 起一个 `setInterval`（`unref`），首帧立刻探一次；`ensure(force)` 是面板侧入口，
  未过期直接回缓存、过期则复用同一个 in-flight Promise（并发请求不会打出一串探测）。
- **超时**：按线路类型给不同超时（`lan 800ms` / `tailnet-direct 1200ms` / 公网线路 2000ms`），与 `PROVIDERS.probeTimeoutMs` 一致。
- **失败阈值 3**：需求 11.3 明确「连续失败 3 次 → 标灰」。`misses` 在响应里可见，面板可以自己画进度。

---

## 3. 原因码 → 下一步（12.2 要求「给可执行的下一步」）

| reasonCode | 触发条件 | 面板文案（`reasonText`） |
|---|---|---|
| `ok` | 探测成功 | 可达 |
| `not-installed` | 依赖缺失（`auth` 报 `not-installed`，或没有 `probeUrl`） | 未安装依赖（bin）：先按面板给的官方链接安装 |
| `not-logged-in` | `auth` 处于 `needs-login`/`authorizing`，或探测回 401/403、证书链异常 | 需要登录：点「一键连接」完成授权 |
| `process-exited` | `ECONNREFUSED/ECONNRESET/EHOSTUNREACH`、HTTP 5xx | 线路进程已退出：看门狗会自动重启，或点「重新部署」 |
| `address-unknown` | 有依赖但地址还没回填（quick tunnel 刚起） | 地址还没回填：稍等 5 秒刷新 |
| `dns-pollution` | `ENOTFOUND/EAI_AGAIN` | DNS 解析失败：`*.trycloudflare.com / *.ts.net` 可能被污染，挂 Clash 或改用局域网入口 |
| `rate-limited` | 探测回 `HTTP 429` | Cloudflare 限流（429）：等 1–2 分钟会自动重试 |
| `timeout` | 超时 | 探测超时：检查是否同网络 / VPN 抢槽 |
| `unreachable` | 其它网络错误 | 连不上：确认对端没关机、防火墙没拦 |
| `not-probed` | 还没探过 | 尚未探测 |

---

## 4. localhost 永远可达（11.3 第 3 条）

`snapshot().localhost` 恒定返回 `{ id: "localhost", url: "http://127.0.0.1:<网关端口>/", reachable: true, latencyMs: 0 }`。

- 它不走探测、不受外部线路影响：本机进程只要活着，控制台就能打开；
- `allDown=true` 时响应同时给 `repair[]`（按原因码去重，每条都是「做什么」而不是错误码）与 `note` 提醒；
- 自测里专门把「局域网线路也关掉」造出真·全挂场景，断言 `allDown=true`、`repair` 非空、`localhost.reachable` 仍为 `true`。

---

## 5. 局域网配对（11.2 第 1、2 条）

`GET /api/access/pair` → `{ pairing: { available, ip, port, token, url, qr: { svg, pngDataUrl }, hint } }`

- 地址：`http://<首选私网 IPv4>:<routes.lan.port>/?t=<一次性令牌>`；
- 令牌：`handoff.sign('lan')`，90 秒过期、绑线路、用后进 nonce 黑名单（重放会 401）——自测断言「验一次 true、再验 false」；
- 二维码：`qrSvg`（内联）与 `qrPngDataUrl`（data URL）同时给，面板用 `<img>` 或内联都行；
- 失败分支：
  - 没有私网 IPv4（没连网线/Wi-Fi）→ `available:false, reasonCode:"unreachable"` + hint；
  - 局域网线路没启用 → `available:false, reasonCode:"not-installed"`，但会给 `fallbackUrl: http://<ip>:<网关端口>/`，
    提示打开 `routes.lan.enabled`（**注意**：网关默认只监听 127.0.0.1，手机直连必须走 lan 那张 0.0.0.0 的监听）。

---

## 6. 二维码实现（零依赖，`lib/qr.js`）

| 项 | 实现 |
|---|---|
| 模式 | byte（UTF-8），URL 都是 ASCII，不需要多段/汉字模式 |
| 纠错等级 | L / M（默认 M，兼顾容错与尺寸） |
| 版本 | 1–10 自动（v10-M 上限 213 字节，URL 足够） |
| 输出 | 内联 `qrSvg()`（单 `<path>`，`shape-rendering=crispEdges`）、`qrPng()`（1bit 灰度 PNG，自己写 IHDR/IDAT/IEND + CRC32）、`qrPngDataUrl()`、调试用 `qrAscii()` |
| 依赖 | 只用 `node:zlib` 压 IDAT；没有 npm 包、没有网络出图 |
| 掩码 | 按规范的 4 条罚分规则挑最优；`qrMatrix(text, { mask })` 可强制指定（交叉验证用） |

### 验证方式（`test/qr-selftest.mjs`，7/7）

1. **规范向量**：`bchFormat(0,'M') === 0x5412`、`bchFormat(0,'L') === 0x77C4`（标准表值）;
2. **独立解码**：另写一份解码器（读格式信息 → 去掩码 → 逆 zigzag → 反交织 → 解析 byte mode），5 个样本（含 IPv6、长 token）全部解回原文；
3. **RS 真在工作**：合法码字伴随式全 0（16 个 0），翻转一个数据字节后 16 个伴随式全非 0；
4. **与第三方实现逐格一致**：拉 `qrcode-generator@1.4.4` 在 vm 里跑，按参考实现自己选的 mask 强制生成我方矩阵，逐格比对
   **29/25/29/41/29 格全部 0 差异**（离线时打 SKIP，主断言仍由 1–3 覆盖）；
5. **PNG 结构**：签名、IHDR 宽高/位深、每个 chunk 的 CRC、IDAT 能 inflate 回扫描线长度。

> 踩坑记录：格式信息的第一副本在列 8 上（bit0..bit7 = (0..7,8)），第二副本在行 8 上；我第一版把两处写反了一格，
> 自解码仍然「通过」（编解码同错），是**与参考实现逐格比对**才暴露出来的——这也是这条交叉验证值得留着的原因。

---

## 7. 与需求的逐条对应

| 需求 | 落地 |
|---|---|
| 11.1 每条 enabled 线路一张卡片（地址/依赖/可达/延迟/地址会变） | `snapshot().entries`，字段见第 1 节表 |
| 11.2 首次引导二维码（不依赖任何外部服务） | `/api/access/pair`：局域网地址 + 一次性令牌 + 内联 SVG/PNG；不需要 Tailscale / cloudflared |
| 11.3 可达性 30s 缓存、连续 3 次失败标灰给原因 | 第 2、3 节；`cacheMs` 可配、`misses` 可见、`reasonCode` 10 种 |
| 11.3 全部不可用时 localhost 仍可用 + 修复建议 | 第 4 节；`allDown` + `repair[]` + `note` |
| 11.4 三条验收 | 自测覆盖「有局域网卡且扫码可用」「可达/不可达分类与 1.5s 翻回」「IPv6 与长 token 的二维码」 |

---

## 8. 已知边界

1. **卡片排序**：需求 11.2 第 4 条要求「可用的那条顶到最前」，排序交给面板（`buildPanelModel` 已有 winner 概念），
   宿主只保证字段齐全；如果面板要宿主排序，加一个 `sort=reachable` 参数即可，不破坏契约。
2. **可达性阈值与间隔不进 config**（见第 2 节），要进配置需 t5 同步 `cordis.patch.yml` + `docs/config-schema.md` + `DEFAULT_CONFIG` 三处。
3. **named tunnel 的入口地址**来自 `auth`（`cloudflare.entryUrl`），卡片里仍以线路的 `entryUrl()` 为准；
   两者不一致时以卡片为准（卡片是用户真正点开的地址）。
4. **二维码容量**：当前支持到 v10-M（213 字节）。URL 超过会抛 `QR_TOO_LONG`，不会静默截断。
5. **PNG 是 1bit 灰度**：体积小、扫描器识别没问题；需要彩色/带 logo 由面板自己合成，宿主不背这个包袱。

---

## 9. 局域网地址选择（F4 修复，`lib/lan-ip.js`）

真机验收被卡住的根因：`pairing()` 原来取的是「第一个非环回 IPv4」，在本机正好是 **Tailscale 的 100.70.141.25**。
手机连的是 192.168.76.x 内网，扫 100.x 的二维码必然打不开。选地址规则现在只有一份、且可单测：

| 规则 | 实现 |
|---|---|
| 只接受 RFC1918 | `10/8`、`172.16/12`、`192.168/16`；`isRfc1918()` |
| **显式排除 100.64/10** | Tailscale / 运营商 CGNAT，`isCgnat()`，rejected 里记 `reason:'cgnat'` |
| 排除虚拟网卡 | 接口名匹配 `tailscale / wireguard / utun / tun / tap / vmware / hyper-v / vethernet / virtualbox / vbox / wsl / loopback / docker / br-` → `reason:'virtual'` |
| 排序 | ① 有默认路由的接口优先（`route print -4` / `ip route show default` / `route -n get default`，30s 缓存）② Ethernet > Wi-Fi > 其它 ③ 名称字典序（稳定） |
| 覆盖 | `DSH_ACCESS_CONSOLE_LAN_IP=<ip>` 优先级最高（用户说了算；非法值直接给 hint，不静默回退） |
| 只有 100.x | **不假装可用**：`ip=null`、`onlyCgnat=true`、hint 明说「只找到 Tailscale 地址，请连内网或用 env 指定」 |

调用点全部改成同一函数：

- `lib/routes/lan.js` 的 `firstLanIPv4()` 现在转发到 `selectLanAddress()`（老调用点不用改）；
- `lib/entries.js` 的 `pairing()`：选不到地址时返回 `available:false` + `reasonCode:'cgnat-only' | 'unreachable'` + `hint` + `rejected[]`；
- `lib/gateway.js` 的 `snapshot.lan`：`{ ip, iface, source }`，选不到时整块为 `null` 并附 `snapshot.lanHint`；
- `lib/index.js` 启动时先 `refreshDefaultRoutes()` 再记一行日志：`lan 入口地址=192.168.76.75 via 以太网 2 source=auto`（真机排障一眼可见）。

### 自检（`scripts/verify-lan-ip.mjs`，10/10）

```
PASS RFC1918 / CGNAT 边界判定 — 9+5 条边界全对
PASS 同时有 100.x 与 192.168.76.75 → 必须选后者（F4 核心用例） — ip=192.168.76.75 via 以太网 2，100.x 记 cgnat
PASS 虚拟网卡全部排除（VMware / WSL / utun / Loopback） — accepted 只剩 192.168.76.75
PASS 只有 100.x → available:false 的语义：ip=null + onlyCgnat + 人话 hint
PASS env 覆盖优先（DSH_ACCESS_CONSOLE_LAN_IP） — env 生效 + 非法值给 hint
PASS 排序：默认路由优先 → Ethernet > Wi-Fi → 名称稳定 — 无默认路由→Ethernet 3(ethernet，稳定)；默认路由在 Wi-Fi→Wi-Fi
PASS 默认路由解析：win32 / linux / darwin 三种输出 — win32=以太网 2 / linux=eth0 / darwin=en0
PASS 真机：选出的地址不是 100.64/10，也不是虚拟网卡 — 192.168.76.75 via 以太网 2 (ethernet)
PASS HTTP：pair 与 snapshot.lan 用同一个（非 100.x）地址 — pair=192.168.76.75 snapshot=192.168.76.75
PASS HTTP：env 覆盖后 pair 地址与二维码同步变化 — ip=192.168.99.99，二维码已变

10/10 通过
```

### 真机现状（本机）

```
selectLanAddressLive() → 192.168.76.75 via 以太网 2 (ethernet), source=auto
rejected: 100.70.141.25 (Tailscale, cgnat) / 127.0.0.1 (internal) / 172.23.16.1 (vEthernet WSL, virtual)
```

### 注意

- 多网卡且都有默认路由时，选中的是「默认路由表里靠前」那条；要固定成另一条用 `DSH_ACCESS_CONSOLE_LAN_IP` 覆盖。
- `lan` 线路监听 `0.0.0.0`，所以选哪个内网 IP 都通；选错的只是**二维码里的地址**——这正是 F4 的症状。
- env 覆盖同样作用于 `snapshot.lan` 与二维码：改完刷新页面就换（自检断言了二维码内容随之变化）。
