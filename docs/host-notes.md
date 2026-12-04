# 宿主侧实现笔记（p2 / lib/index.js 及同族模块）

> 对应任务：t6「p2 宿主侧网关实现（发现/注入/透传/缓存/门禁/选路）」。
> 契约来源：`docs/provider-api.md`（v1）+ `plugin-spec/REQUIREMENTS.md` 第 4 节。
> 本文件只记**决策与踩坑**，逐条给证据（实测命令输出或上游代码对照），不给无关背景。

---

## 0. 交付物与文件分工

| 文件 | 行数 | 职责 |
|---|---|---|
| `lib/index.js` | ~706 | 契约层（t5 定稿部分原样保留）+ 装配与生命周期：`createAccessConsole` / `apply` / `describeWatchdog` / `installWatchdog` / `supervise` / CLI |
| `lib/gateway.js` | ~900 | 网关本体：端口发现、凭证注入、HTTP 代理与三级缓存、WS 透传与 permessage-deflate、门禁、`/go`、面板 API、单监听器生命周期 |
| `lib/support.js` | ~415 | 公用件：日志、钥匙、`secret.json`、凭证解析、v1 cookie 签名、交接令牌、单实例锁、守护描述、HTTP 探测 |
| `lib/routes/{lan,tailnet,cloudflare,frp}.js` | 101 / 121 / 139 / 105 | 四个线路 provider，严格按 `docs/provider-api.md` 第 2、3 节 |
| `test/host-selftest.mjs` | ~380 | 假 DSH 上游 + 真网关，19 条端到端断言 |
| `test/live-smoke.mjs` | ~85 | 对本机真实 DSH 的只读冒烟（发现 → 注入 → 代理 → 门禁） |

**关于行数上限（REQUIREMENTS 第 8 节，t18 修订为「单文件 ≤ 500 行；二维码等独立模块可拆分」）**：
原「单文件宿主 ≤ 700 行」逼着把网关塞回一个文件（内联后约 1500 行），与「轻量可读」相反；新规则改成按文件收口 +
允许独立能力单独成文（理由：零依赖二维码编码器约 330 行，属自成一体的算法模块）。
当前拆成 `index(契约+装配) / gateway(传输) / support(公用) / routes(线路)`，其中 `gateway.js`(~900) 与
`index.js`(~706) 仍超过 500 行，收口方式是继续按职责拆（如 `gateway-cache.js` / `gateway-ws.js`），
不把已经独立的模块再合回去。

---

## 1. 关键决策

### 1.1 单监听器 + 线路转发（不每线一张网卡）

网关只在 `gateway.host:gateway.port`（默认 `127.0.0.1:41790`）监听一次，其余线路把流量导进来：

- `lan`：`net.createServer` 裸 TCP 转发到网关（HTTP/WS 全透明，零协议处理）；
- `tailnet-direct` / `tailnet-funnel`：`tailscale serve|funnel --bg --https=<port> http://127.0.0.1:41790`；
- `cloudflare`：`cloudflared tunnel --url http://127.0.0.1:41790`；
- `frp`：用户自己的 VPS 反代指向本机网关端口。

好处：缓存、压缩、门禁、连接计数只有一份实现，线路增删不影响语义；
代价：所有外部流量共用一张 TCP 监听（`maxSockets=64` 的连接池 + keep-alive 20s），
在手机场景（1 条 WS + 若干轮询）远没到瓶颈。这条与既有 `mobile-web-gateway/gateway.mjs` 的
「一个端口一张 listener、各自 handler」不同，是刻意的简化。

### 1.2 端口发现：进程镜像排名 + 现签 cookie 探活

```
tasklist → 按镜像名分 rank（DeepSeek Harness.exe / dsh-desktop = 0，node.exe = 2）
        ↓ pid 集合
netstat -ano → 只取 127.0.0.1 / 0.0.0.0 / [::1] / [::] 的 LISTENING，替换掉自己的端口
        ↓ 按 rank 升序的候选端口
对每个候选：GET / 带 dsh-auth-<sha256(authority)>=v1.<body>.<hmac>，只有 200 才算命中
```

- **为什么排名**：本机同时跑着 DSH(11477, Electron) 和旧 `mobile-web-gateway`(40790, node.exe)。
  两者对 `/` 都回 200（旧网关自己不校验就注入 cookie），纯「先到先得」会串到旧网关，
  实测 `target = 127.0.0.1:40790`，链路多一跳且吃旧网关的缓存语义。
  按镜像名排名后稳定命中 `127.0.0.1:11477`。
- **为什么还要环境变量排除**：排名是启发式。`DSH_ACCESS_CONSOLE_EXCLUDE_PORTS=40790,40791,40792,40793`
  用于显式拉黑已知代理端口；配置里不加键，避免破坏 t5 的 `validateConfig`（未知键即 `CFG_UNKNOWN_KEY`）。
- **失效重探**：`dsh.refreshMs`（默认 30s）定时重探；上游 `ECONNREFUSED` 时立刻 `refreshTarget()` 并回 502
  一行人话；并发重探合并成同一个 Promise（`state.discovery`）。
- **同步 → 异步**：旧实现用 `execFileSync`（tasklist + netstat 各几十毫秒，阻塞事件循环）。
  这里改成 `execFile` Promise 化，发现过程不再卡住正在服务的 WS 帧。

### 1.3 凭证注入：v1 cookie 的 HMAC 钥匙是**解码后的字节**

```
name  = 'dsh-auth-' + base64url(sha256(authority))
value = 'v1.' + base64url(JSON{version:1,authority,issuedAt,expiresAt}) + '.' + base64url(HMAC-SHA256(key=base64url_decode(secret), body))
```

`authority` 必须是 `127.0.0.1:<dsh 端口>`，每请求现签（同 authority 缓存 5s，避免同毫秒重复算 HMAC）。

> **踩坑（最贵的一个）**：把 `secret` 当字符串传给 `createHmac` 会签出另一套签名，
> DSH 一律回 `401 dsh web authentication required; reopen the URL printed by dsh web.`，
> 而且不报「签名错」——从症状看像端口发现失败，会误诊到 1.2。
> 证据：同一 secret、同一 authority，只有 HMAC key 用法不同：
> `legacy cookie -> {"status":200,...}` / `our cookie -> {"status":401,...}`，修好后 `target = 127.0.0.1:11477`。

转发时还要做三件事：剥离客户端自带的 `dsh-auth-*` 与网关 cookie（防伪造/防串 authority）、
剥离 `origin`/`referer`/`sec-fetch-*`/`tailscale-user-*`（DSH 对 origin 敏感，tailnet 头会泄漏身份）、
上游返回的 `set-cookie` 里剔除 `dsh-auth-*`（否则浏览器把 DSH 的轮换 cookie 存到网关 origin 上）。

### 1.4 WebSocket：在网关终止压缩，上游保持明文

浏览器侧协商 `permessage-deflate; server_no_context_takeover; client_no_context_takeover`，
网关自己解/压（`zlib.deflateRawSync` + `Z_SYNC_FLUSH` 去掉 4 字节尾标记），上游仍用明文 WS。

- **阈值 64B**：mux 上大量是小 JSON 控制帧，deflate 在 200B 以下也常常赚；但压不动就发 raw（避免负收益 + 白付 rsv1）。
- **熔断**：连续 3 次异常帧/异常关闭 → 关压缩 60s，随后自动恢复；任何失败都可回退**逐字节隧道**（`tunnelRaw`）。
- **实测压缩比**：合成 20198B 的会话 JSON（240 条消息）→ 835B，**24.19:1**；
  既有 `mobile-web-gateway` 的实测值 3.56:1 是真实流量（含大量已压缩的小帧与文本碎片），两者不矛盾：
  真实流量的下界才是验收线（≥3:1），合成值只证明实现正确。
- **统计口径**：下行字节在**每帧发送时**累加（`stats.wsDown/wsRawDown`），不再等连接关闭。
  否则面板和自测在流还开着时永远读到 0（第一版就是这样：日志里 `ratio=24.19`，`stats.wsRawDown` 却是 0）。

### 1.5 HTTP 缓存：一套规则表，三种语义

| 类别 | 判定 | fresh | stale→SWR | 说明 |
|---|---|---|---|---|
| `immutable` | 路径前缀 `/assets/`、`/plugins/` | 1 年 | — | 无论上游 `cache-control: no-store` 都改写成 `public, max-age=315360000, immutable`（内容 hash 命名） |
| `heavy` | `cache.rules`：`POST /api/settings/describe`(30s/120s)、`GET /plugins/dsh-agent-teams/state`(15s/60s) | 配置 | 是 | 命中 `if-none-match` 直接 304；stale 先回旧体再后台重取 |
| `poll` | `POLL_RPC`（rewind / update-notifications / teams state / agy / workbuddy） | 3s | 否 | 客户端约 1.1s 一轮，3s 窗口吞掉近一半 |
| `read` | `READ_ONLY_RPC`（session/list、modelCatalog、commands/list…） | 6s | 否 | 切会话时客户端重复打，短 TTL 直接省往返 |

实现上只有一个 `Map` + `ruleFor(method, pathname)`，取 `x-gw-cache: fresh|swr|poll|304` 标记，
访问日志的 `cache=` 字段直接可用于验收（REQUIREMENTS 9.4「静态资源二次 0 字节」）。

- 写请求会按前缀失效对应 `heavy` 条目（`/api/settings/*` 除 `describe`、`/plugins/dsh-agent-teams/*` 除 `state`）。
- 单条目上限 `maxEntryBytes=2MiB`、总条目 `maxEntries=40`、POST 体超过 `skipBodyOver=512KiB` 不缓存（直接流式转发）。
- 所有缓存条目**不带 `Vary: Cookie`**：网关自己的注入 cookie 每请求都变，带上等于永不命中。

> **踩坑**：缓存分支曾经忘了把已读空的 `body` 传给 `proxy()`，`proxy` 于是走 `req.pipe(up)`——
> 流已 end，上游永远等不到请求体，客户端挂到超时（表现为「POST 卡死、GET 正常」）。
> 现在 `dispatch` → `proxy` 显式传 `body`，并在 `proxy` 里打 `debug proxy <method> <url> body=<n>` 便于定位。

### 1.6 门禁与交接

- `?k=<key>` 命中 → `302` 回原路径（去掉 `k`）+ `Set-Cookie: dsh_access=<key>; Max-Age=315360000; Path=/; HttpOnly; SameSite=Lax[; Secure]`。
  `Secure` 按 `access.secureCookie='auto'`：只有当请求带 `x-forwarded-proto: https` 或 TLS socket 时加，
  否则局域网 http 上加了 Secure 浏览器直接丢 cookie（这是「输完钥匙又跳钥匙页」的经典原因）。
- 失败限速：`failLimit=10` / `failWindowMs=60s`，超限回 `429`（**注意**：这是按来源 IP 计数，
  手机在 NAT 后面时同网段其他人也会被连坐，够用但不适合公网多租户）。
- 无钥匙 → `401` + 可读钥匙页（HTML，`<input name=k>`），不是白屏也不是纯文本 401（REQUIREMENTS 9.3）。
- 交接令牌：`base64url(routeId|handoff|exp|nonce)` + `HMAC-SHA256(handoffSecret, payload)`，
  `ttl=90s`，`nonce` 进内存 LRU，校验通过后立刻写进已用集合 → 重放得 401。交接密钥与访问钥匙分开存
  （`$DSH_HOME/dsh-web-remote/secret.json` 的 `handoffSecret` vs `access-key.txt`），泄露一把不影响另一把。

### 1.7 `/go`：浏览器侧并行探测，面板复用同一份排序

`/go` 页面把 `enabled && probeUrl && entryUrl` 的候选（含 `custom`/第三方）序列化进 HTML，
浏览器用 `fetch(probe, {mode:'no-cors'})` + `AbortController(2500ms)` **并行**探测，
按「成功优先、ms 升序、并列保持注册顺序」选最快；同 origin 就提示「已在最快线路」，
跨 origin 才 `location.replace(entryUrl)`（entryUrl 已带一次性 `t=`）。

选「浏览器探」而不是「服务器探」的原因：`/go` 要回答的是**手机到各线路**的延迟，
服务器侧测的是 `本机 → 线路`，在 funnel/cloudflare 上是完全不同的路径。
面板的「测速并选路」走 `/api/access/routes?probe=1`，用同一份 `selectFastest()`（t5 契约函数）
+ 注入的 `probeHttp`，因此「面板与 /go 同逻辑」这条写在契约里也成立。

### 1.8 单实例守卫

用「占位 socket」而非 pid 文件：Windows 命名管道 `\\.\pipe\dsh-web-remote`，
POSIX `$DSH_HOME/dsh-web-remote/dsh-web-remote.sock`。

- 启动先 `connect` 一试：连得上说明已有实例（管道/socket 活着），本进程标记 `duplicate=true` 并让位；
- 连不上就 `LISTEN`，拿到即持有；进程退出内核自动回收，不会留下假死锁。

> **踩坑**：占位 server 的握手 socket 没挂 `error` handler，抢锁方连上就 `destroy()` 会触发 `EPIPE`，
> 未捕获异常直接把**持有锁的那个进程**崩掉（表现为「跑着跑着整个网关消失」）。已加 `socket.on('error', noop)`。

### 1.9 平台守护：只描述，不擅自安装

`describeWatchdog()` 生成三平台描述，`installWatchdog()` / CLI `--install-watchdog` 才真正执行：

| 平台 | 形态 | 拉起命令 | 崩溃重启 |
|---|---|---|---|
| Windows | `schtasks /Create /SC ONLOGON /RL LIMITED /TR "<node> lib/index.js --serve"` | 登录时 | 进程内 `--supervise` |
| macOS | `~/Library/LaunchAgents/com.dsh.access-console.plist`（`RunAtLoad` + `KeepAlive`） | `launchctl load -w` | launchd 自己 |
| Linux | `~/.config/systemd/user/dsh-web-remote.service`（`Restart=always`, `RestartSec=5`） | `systemctl --user enable --now` | systemd 自己 |

`--supervise` 是同一份退避逻辑的进程内版本（`[5s,10s,30s,60s]`，存活 >60s 后重置），
给没有服务管理器的场景兜底；`watchdog` 配置段里的 `backoffMs` / `intervalMs` 同时供它和
`kind='child'` 线路（cloudflare）的重启用。**故意不在 `apply()` 里自动安装计划任务**：
插件装上一个自启动项属于用户主权范围，必须显式 `--install-watchdog`。

---

## 2. 踩坑清单（现象 → 根因 → 修法）

| # | 现象 | 根因 | 修法 |
|---|---|---|---|
| 1 | 带 cookie 访问真实 DSH 永远 401，看起来像「端口没找到」 | v1 cookie 的 HMAC key 用了 secret **字符串**，应为 base64url 解码字节 | `createCookieSigner` 内解码；自测的假上游也改成解码后校验 |
| 2 | `POST /api/settings/describe` 挂死，GET 全部正常 | 缓存分支调 `proxy()` 漏传已读空的 `body`，回落到 `req.pipe(up)` | 显式传 `body`；`proxy` 加 debug 行 `body=<n>` |
| 3 | 网关跑一阵后进程消失，无堆栈 | 单实例守卫的握手 socket 无 `error` handler，客户端秒断触发未捕获 `EPIPE` | `socket.on('error', noop)` |
| 4 | 自动发现命中 `127.0.0.1:40790`（旧 mobile-web-gateway） | 旧网关对 `/` 也回 200，且它也是 `node.exe`；纯 netstat 顺序会先撞上 | 按进程镜像名 rank（Electron 先、node 后）+ 排除端口环境变量 |
| 5 | 日志里 `ratio=24.19`，面板/自测读 `stats.wsRawDown` 却是 0 | 下行字节只在 WS close 时一次性累加 | 改为每帧发送即累加 `wsDown/wsRawDown` |
| 6 | 局域网 http 下输完钥匙又跳钥匙页 | 无条件给 cookie 加 `Secure`，浏览器丢弃 | `secureCookie='auto'`：仅 https 前端 / TLS socket 时加 |
| 7 | 上游 `writeHead(status, obj)` 时缓存标记丢失 | `writeHead` 不写 `setHeader` 存储 | 标记挂在 `res.__gwCacheMark` 上，访问日志直读 |
| 8 | 关停时 WS 连接把 `server.close()` 卡住 | Node 的 `close()` 等连接自然结束 | `stop()` 里 `closeAllConnections()` + 线路并行 `stop()`（3s 上限） |
| 9 | 测试在真机上偶发串线 | 本机 11477/40790 都回 200，测试断言写死「应该发现假上游」 | 测试用排除端口环境变量隔离；live-smoke 单独验证真机行为 |
| 10 | tailnet 线路 `enabled()` 永远 false | `enabled()` 依赖 `tailscale status --json` 的 `BackendState`，而 `status()` 禁止 IO | 加 `warm()`（异步、可合并），`startRoutes()` 先 warm 再决定托管谁 |

---

## 3. 验证

```bash
cd dsh-web-remote

# 语法（每个文件都过）
node --check lib/index.js && node --check lib/gateway.js && node --check lib/support.js
for f in lib/routes/*.js; do node --check "$f"; done

# 契约自检（provider-api.md 第 8 节给的那条）
node --input-type=module -e "import('./lib/index.js').then(m => console.log(m.PROVIDER_IDS, Object.keys(m.DEFAULT_CONFIG)))"

# 端到端（假 DSH 上游 + 真网关，19 条）
node test/host-selftest.mjs

# 真机只读冒烟（需要本机 DSH 在跑）
node test/live-smoke.mjs
```

实测结果（2026-12-01）：

- `test/host-selftest.mjs`：**19/19 通过**（node 退出码 0）。关键数字：
  静态资源 `cache-control=public, max-age=315360000, immutable`；
  `settings/describe` 两次只打一次上游（第二次 `x-gw-cache: fresh`），ETag 命中 `304`；
  WS 压缩 `raw=20198B out=835B ratio=24.19:1`；
  WS 原始隧道（客户端不请求扩展）`echo=211B rsv1=false`——两条 WS 路径都有断言。
- `test/live-smoke.mjs`：`target = 127.0.0.1:11477`，无钥匙 `401` 钥匙页 → `?k=` `302` →
  注入后 `/` 返回 `52195B text/html`，`/api/access/routes` 正常列出 5 条线路。
- `--print-watchdog` 走通（`schtasks` / `launchd` / `systemd` 三套描述由自测断言）。

---

## 4. 已知未覆盖 / 留给 p3、p4 的事

1. **tailnet 线路未在本机起真**：`tailscale` 存在但 `serve/funnel` 未启用，`start()` 只做了命令拼装 +
   错误码映射（`ROUTE_DEP_MISSING` / `ROUTE_CHILD_EXIT`），真实托管需要在 p5 验收机上跑。
2. **cloudflared 未安装**：`spawn` + stderr 抓 `https://*.trycloudflare.com` 的逻辑只做了静态检查，
   未跑过真实 quick tunnel（429/地址漂移的表现要靠 p5 验收机记录）。
3. **真实 WS（`/api/remote.mux`）压缩比**：合成帧 24.19:1；真实流量下界仍按 ≥3:1 验收，
   需要 p5 在真机切两次会话后用 `grep "WS close compr"` 取数。
4. **交接令牌的 routeId 强绑定**：令牌里写了 `routeId`，但网关在入口处不知道请求从哪条线进来
   （`Host` 与 `entryUrl` 的 origin 不一定等价，例如 funnel 的 `<node>.ts.net` 与 LAN IP），
   当前只做「签名 + 时效 + 一次性」。严格按 origin 绑定需要 p3 面板在 `entryUrl` 上带线路参数，
   或网关记录「各线路最近一次探测的 Host」，二者都要面板配合，故留到 p3。
5. **`config` 未新增键**：排除端口走环境变量、凭证路径固定 `$DSH_HOME/.credentials.yaml`，
   都是为了不动 t5 的 `validateConfig`（未知键即报错）。若要进配置，需要 t5 同步
   `docs/config-schema.md` + `cordis.patch.yml` + `DEFAULT_CONFIG` 三处。
6. **门禁限速按 IP**：NAT 后的局域网用户会连坐（见 1.6），公网线路建议配合 p3 面板的「一键关闭」。
7. **`/api/access/*` 面板 API 尚未与 p3 的 `buildPanelModel` 对齐字段**：当前返回
   `{plugin, contract, target, key, routes[], stats, selection?}`，字段名已尽量贴近契约第 5 节，
   面板实现时若需增字段，直接在 `accessApi()` 里加，不动契约。

---

## 5. 跨阶段待同步（跑 `scripts/verify-contract.mjs` 时暴露的两条）

p2 落地后 `node scripts/verify-contract.mjs` 是 `18/20`，两条失败都不是 p2 代码问题，而是别的阶段的文件需要跟上，已按归属列出：

| 失败断言 | 现状 | 归属 / 建议 |
|---|---|---|
| `package.json 可解析且零依赖 :: name` | `package.json` 已被改成 `name = "dsh-web-remote"`，而校验脚本断言 `name === '<旧包名>'` | t5/t8/t20：两者取其一改到一致（插件名在 `PLUGIN_ID`、`cordis.patch.yml`、`stateDir` 路径里都被用到，改名要三处一起改） |
| `apply() 返回实例、线路表为空 :: p1 线路表必须为空（p2 才装配）` | p2 按契约第 8 节装配了 5 条线路，`apply()` 后 `routes.list().length === 5` | t5：该断言是 p1 的临时前置条件，p2 交付后应改成「线路表 == PROVIDER_IDS」。另外 `apply(null, {})` 现在会真的启动网关（占端口），纯接口校验建议改用 `createAccessConsole()` + `status()`，或断言后立刻 `stop()` |

---

## 6. p13 线路开关 API（`POST /api/access/routes`）

客户端（p3）早就按契约写好了开关，宿主侧原先只有 GET，导致它只能降级成只读。这一段补上写路径：

```http
POST /api/access/routes
{ "id": "lan", "enabled": true }
→ 200 { ok: true, route: <最新卡片>, toggled: { id, enabled, tookMs, configToggled }, entries: { counts, allDown, cacheMs, localhost } }
→ 400 / 404 / 409 + { error, reason, route }
```

### 六个实现决定

1. **写配置而不是改闭包**：线路的 `enabled()` 读的就是归一化后的 `config.routes[id].enabled`，所以开关 = 改那个对象 + 调 `start()/stop()`。
   第三方线路若 `enabled()` 不读配置，写回后 `enabled()` 不变 → 回 `409 ROUTE_NOT_TOGGLEABLE` 并说清「请改它自己的配置」。
2. **开启时无条件调 `start()`，不先问 `enabled()`**。这是跑自检时踩出来的：cloudflare 的 `enabled()` 要求
   `state.binary !== null`，而二进制只有在 `start()` 里才解析 —— 先问 `enabled()` 会把「cloudflared 没装」
   误报成「不可开关」。`start()` 按 provider 契约幂等，直接调更准确。
3. **按 id 串行化**：同一 id 的并发请求，目标一致 → 合并成同一个 Promise（只 start 一次）；
   目标相反 → 排队执行，不会 `start()`/`stop()` 交叉把监听打结。其它 id 之间仍然并行。
4. **人话而不是裸错误码**：`ROUTE_DEP_MISSING` → 「依赖还没装…面板一键连接里有官方安装链接」；
   `ROUTE_PORT_BUSY` → 「端口被别的程序占着…关掉占用者或换端口」；`ROUTE_TIMEOUT` / `ROUTE_CHILD_EXIT` / `ROUTE_UNSUPPORTED` 同理。
   响应里同时带 `route` 卡片，面板失败时也能立刻看到真实状态。
5. **开关后立刻重探**：`entries.ensure(true)` 刷一遍可达性缓存，返回的卡片就是新的 `reachable/latencyMs`；
   失败路径也顺手重探（异步、不阻塞响应）。
6. **GET 原样保留**：`405` 时带 `Allow: GET, HEAD, POST`；客户端的只读降级路径完全不受影响。

### 自检（`scripts/verify-routes-toggle.mjs`，12/12）

```
$ cd dsh-web-remote && node scripts/verify-routes-toggle.mjs
PASS 400：缺 id —— 人话里列出可用 id — 请求体缺少 id。可用的 id：lan / tailnet-direct / tailnet-funnel / clou
PASS 400：enabled 不是布尔 / 请求体不是 JSON — 两个 400 都给了解释
PASS 404：未知 id —— reason 里带已注册列表 — 没有这条线路：nope。已注册：lan / tailnet-direct / tailnet-funnel / clou
PASS 405：PUT 被拒且带 Allow — allow=GET, HEAD, POST
PASS 开关开启：lan 真的监听，卡片带 url/status，TCP 可连 — url=http://100.70.141.25:7413/?t=*** reachable=true
PASS 幂等：重复开启仍 200，不报错 — took=39ms
PASS 开关关闭：lan 停止监听，卡片 enabled=false，TCP 连不上 — closed, entries.counts={"enabled":0,"reachable":0,"down":0}
PASS 并发合并：同一 id 两个相同请求只 start 一次 — start=1（合并成功）
PASS 相反目标串行：先 enable 再 disable，最终关闭且没有交叉执行 — start=1 stop=1 最终=关闭
PASS 依赖缺失：开启 cloudflare 回 409 + 可执行建议（不是裸错误码） — 这条线路的依赖还没装：cloudflared 不在 PATH 里（未安装 cloudflared）。面板「一键连接」里有官方安装链接，装完再
PASS GET 仍然可用（客户端降级路径不受影响） — routes=6
PASS 开关后触发探测：开启 custom 后卡片 reachable=true 且带延迟 — reachable + 1ms

12/12 通过
```

回归（同一轮跑）：`host-selftest 19/19`、`auth-selftest 13/13`、`entries-selftest 8/8`、`qr-selftest 7/7`、
`live-smoke OK`（真实 DSH 11477）、`scripts/verify-contract.mjs 20/20`。

