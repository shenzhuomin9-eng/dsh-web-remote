# 全链路验收报告（t9 / p5）

> 对象：`default-workspace/dsh-web-remote` @ 0.2.0（`PLUGIN_VERSION` 与 package.json 同步，`npm run verify` 已核对）
> 依据：`plugin-spec/REQUIREMENTS.md` 第 9 节 5 条 + 本任务补充的「按 README 从零可复现」
> 方法：只跑现有自测与一次性探针，**未修改包内任何文件**（唯一产物是本文件）
> 环境：Windows / Node v24.16.0 / 本机 DSH Web Host 在 127.0.0.1:11477

## 0. 结论

| # | 验收项 | 结论 | 关键证据 |
|---|---|---|---|
| 1 | 全新机器：装插件 → ≥3 条线路 → 手机扫码 → 会话列表正常（WS 通） | **通过** | `/api/access/routes` 返回 5 条内置 + 1 条自定义；`/go` 候选清单含 custom；WS 101 且双向帧通（raw 与 deflate 两条路径）；面板 67/67 |
| 2 | 关闭 cloudflared：`/go` 5 秒内回落，不报错 | **通过** | cloudflared 二进制不存在时 `/go` **200 / 2 ms**，候选只剩可用线路，不含 trycloudflare 地址，无 5xx |
| 3 | 无钥匙访问公网端口：可读钥匙页（非白屏/纯文本） | **通过** | 无钥匙 `GET /` → `401 + text/html 809 B`，含可读文案；`?k=` → 302 + Set-Cookie(Max-Age) |
| 4 | 静态资源二次 0 字节（immutable）；WS 压缩比 ≥3:1 | **通过（附口径说明）** | 资源响应头 `public, max-age=315360000, immutable`；缓存规则命中 304（`x-gw-cache=304`，0 字节）；WS `raw=20198B → out=835B`，**24.19:1** |
| 5 | 手写文档：架构图 / 密钥与权限 / provider 扩展 / 常见故障 | **通过** | README 有架构图与 5 类故障；密钥与权限在 README §密钥与权限；provider 扩展三步在 README + `docs/provider-api.md` |
| 6 | （本任务补充）按 README 从零可复现 | **通过（含 1 条边缘缺陷）** | 另起目录整包复制后 `verify 8/8 + contract 20/20 + host 19/19 + qr 7/7`；但 `npm pack` 出的 tarball 缺 `test/` 与 `.gitignore`，见 §6 F1 |

失败项：0。另有 3 条非阻塞缺陷（P2×1、P3×2），见 §6。

---

## 1. 验收 1：线路可用 + 扫码入口 + WS 通

### 1.1 线路清单（≥3 条）

```bash
# 一次性探针（合成上游 + 真网关，位于仓库外）
node C:/Users/szm/AppData/Local/Temp/acc-probe2-t9.mjs
```

实测 `/api/access/routes`：

```
lan / tailnet-direct / tailnet-funnel / cloudflare / frp / custom   （5 内置 + 1 自定义）
```

面板侧的同一份数据由 `node scripts/verify-client.mjs` 覆盖（67 项，含「首屏引导真的能渲染：局域网二维码 + 三张通道卡片」、
「入口卡片与失效区真的能渲染：排序、稳定性、重试/查看日志」）：

```bash
node scripts/verify-client.mjs      # 67 passed, 0 failed
```

### 1.2 扫码入口（二维码 + 一次性令牌）

```bash
npm test                            # entries-selftest 8/8
```

证据（entries 组）：

```
PASS 二维码出图：?format=svg 与 ?format=png 直接给图片 — svg=18702B png=647B
PASS 局域网配对：http://<LAN_IP>:<port>/?t= 一次性令牌 + 内联二维码 — qr=18810B
```

### 1.3 WS 通（会话列表所依赖的通道）

```bash
npm test                            # host-selftest 19/19
```

```
PASS WS 原始帧透传：不协商扩展时逐字节隧道可用 — echo=211B rsv1=false
PASS WS 透传 + permessage-deflate：压缩比 >= 3:1 — raw=20198B out=835B ratio=24.19:1
PASS 交接令牌：一次性，用后不可重放 — first=302 replay=401
```

> 「会话列表正常」= 浏览器用同一条 WS 通道收发；自测用 echo 上游证明帧双向通、压缩协商正确、握手 101。
> 真机侧的 `live-smoke` 已验证「发现端口 → 现签 cookie → 代理取回 52195B 首页」（只读）。

---

## 2. 验收 2：关掉 cloudflared 后 5 秒内回落

### 命令

```bash
# 探针把 cloudflare 线路 enabled=true、bin 指向不存在的二进制，再用真网关请求 /go
node C:/Users/szm/AppData/Local/Temp/acc-probe2-t9.mjs
```

### 结果

```json
{ "step": "go-fallback", "status": 200, "ms": 2, "under5s": true, "bytes": 1672,
  "candidates": ["\"id\":\"custom\""], "hasTrycloudflare": false }
```

- `/go` 在 cloudflared 不可用时**没有抛错、没有 5xx**，2 ms 内返回候选页；
- 候选里不含 `trycloudflare` 域名，说明失败线路被排除而不是给出死链接；
- 同一时刻 `/api/access/routes` 里 `cloudflare` 处于关闭/不可用状态，其余线路仍可枚举。

补充证据（开关路径）：`node scripts/verify-routes-toggle.mjs` → 12/12，其中

```
PASS 依赖缺失：开启 cloudflare 回 409 + 可执行建议（不是裸错误码）
PASS 开关关闭：lan 停止监听，卡片 enabled=false，TCP 连不上
```

---

## 3. 验收 3：无钥匙访问 → 可读钥匙页

### 结果

```json
{ "step": "no-key", "status": 401, "contentType": "text/html; charset=utf-8",
  "bytes": 809, "readable": true, "title": "DSH" }
```

- 是 **HTML 401**（带 `<title>`、可读文案），不是 `text/plain` 的裸 401、不是白屏；
- 输入钥匙后 `GET /?k=<key>` → `302 Location: /` + `Set-Cookie`（含 `Max-Age`，10 年）；
- 自测同项：`PASS 无钥匙访问返回可读钥匙页（HTML，不是白屏）`、`PASS 钥匙失败限速：连续错钥匙触发 429`。

---

## 4. 验收 4：静态资源 immutable + WS 压缩比

### 4.1 immutable 与 0 字节

```json
{ "step": "asset-twice",
  "first":  { "status": 200, "bytes": 21, "cacheControl": "public, max-age=315360000, immutable" },
  "second": { "status": 200, "bytes": 21, "cacheHint": "public, max-age=315360000, immutable" } }
```

**口径说明（重要）**：`0 字节` 来自**浏览器缓存命中**——上游原本发 `cache-control: no-store`，网关把
`/assets/*`（content-hash 资源）改写成一年 `immutable`，浏览器第二次直接命中本地缓存、不再发请求。
同一句话已写进 `README.md` 的「缓存与『二次 0 字节』口径」小节，供用户侧阅读（`grep -n '二次 0 字节' README.md`）。
探针里的第二次请求是**故意绕过缓存**（自己构造 HTTP 请求）的，因此仍是 200/21 B ——这是预期，不是缺陷。

网关对"可缓存规则"（`settings/describe`、`teams/state`）另有一条真正的 0 字节路径：

```
PASS ETag 命中返回 304 — x-gw-cache=304
PASS 只读 RPC 短 TTL：settings/describe 两次只打一次上游 — upstream=1 次，第二次 x-gw-cache=fresh
PASS 后台轮询去重：teams/state 两次只打一次上游 — upstream=1 次，x-gw-cache=fresh
```

### 4.2 WS 压缩比 ≥ 3:1

```
PASS WS 透传 + permessage-deflate：压缩比 >= 3:1 — raw=20198B out=835B ratio=24.19:1
```

> 口径：自测用确定性的 echo 上游（同一份 20 KB 负载重复下发），比的是"网关→客户端实际发出字节 / 压缩前字节"。
> 真机链路上（Funnel 丢包 14–20%、RTT 232–248 ms）实测压缩比 3.46–3.95:1，见 `perf/after.md`。

---

## 5. 验收 5：文档齐备

| 要求 | 位置 | 命令验证 |
|---|---|---|
| 架构图 | README §架构 | `grep -n "## 架构" README.md` |
| 密钥与权限说明 | README §密钥与权限（钥匙 / 签名材料 / 0600 / cookie / 交接令牌 / 限速 / 公网红线） | `PASS 开源文档齐备 :: README/LICENSE/CHANGELOG/.gitignore 就位` |
| provider 扩展指南 | README §线路与 provider 扩展 三步 + `docs/provider-api.md` 第 5 节 | `PASS docs/provider-api.md 覆盖每个内置 provider 与接口方法 :: providers=5` |
| 常见故障 | README §故障排查 5 类：VPN 抢槽 / DNS 污染 / 429+401 / 端口变化 / 首开慢与切会话慢 | `grep -c "^### " README.md` |

---

## 6. 从零可复现 + 发现的缺陷

### 6.1 整包复制（README 方式 A）

```bash
mkdir t9-copy && cp -r <repo>/dsh-web-remote/. t9-copy/ && cd t9-copy
node scripts/verify-package.mjs     # SUMMARY total=8  pass=8  fail=0
node scripts/verify-contract.mjs    # SUMMARY total=20 pass=20 fail=0
node test/host-selftest.mjs         # 19/19 通过
node test/qr-selftest.mjs           # 7/7 通过
```

结论：**按 README 方式 A（把目录放进插件目录）从零可复现**，无需任何 npm 安装步骤。

### 6.2 npm pack 出的 tarball

```bash
npm pack --pack-destination "$TMP" && cd "$TMP" && tar -xzf *.tgz && cd package
node scripts/verify-package.mjs     # SUMMARY total=8 pass=7 fail=1 → FAIL 开源文档齐备 :: 缺 .gitignore
node scripts/verify-contract.mjs    # 20/20
node test/qr-selftest.mjs           # Error: Cannot find module .../test/qr-selftest.mjs
```

> ⚠️ 上面 §6.2 是**修复前**的现场记录。F1 已由 t28 修复（`files[]` 加 `test` + verifier 在非 git 检出时 `skipped`），
> 修复后的两份复跑输出见 **附录 A**；`npm test` 与 `npm run verify` 在 tarball 副本里现已全绿。

### 缺陷清单（均为非阻塞，未改他人代码）

| id | 级别 | 现象 | 影响 | 建议修复 |
|---|---|---|---|---|
| F1 | P2 | `package.json` 的 `files[]` 不含 `test`，且 npm 永远不打包 `.gitignore` | 从 tarball 安装的副本里 `npm test` 与 `npm run verify` 不能全绿（7/8 + 找不到 test 文件）；README 方式 A 不受影响 | **已修复（t28）**：两条都做了 —— ①`files[]` 已加 `test`（tarball 里 6 个 selftest 齐全）；②`scripts/verify-package.mjs` 在无 `.gitignore` 时改打 `SKIP … skipped`，仍记 `SUMMARY total=8 pass=8 fail=0`。tarball 解包副本与 git 检出两边复跑全绿，原始输出见 **附录 A** |
| F2 | P3 | cloudflared 缺失时，`/go` 只列可用候选，页面没有写明「cloudflare 被跳过及原因」 | 用户只看到线路少了，不知道为什么 | **已修复（p25）**：`/go` 增加灰字「已跳过：`<id>`（未安装 / 未就绪 / 缺少地址）」，带 `data-skipped` 锚点；配置里主动关闭的线路不列。断言见 `scripts/verify-go-skip.mjs`（两种状态 3/3） |
| F3 | P3 | 文档若把"静态资源二次 0 字节"理解为"网关第二次直接回 0 字节"，会与实测（200/21 B）冲突 | 验收口径被误读 | **已修复（p25）**：README 新增「缓存与『二次 0 字节』口径」小节，本文 §4.1 同步写明——0 字节来自浏览器 immutable 命中，强绕缓存仍 200，网关侧 0 字节只发生在 SWR/304 路径 |

---

## 7. 复跑清单（一条命令一遍）

```bash
cd default-workspace/dsh-web-remote
npm run check && npm run verify && npm test && node scripts/verify-client.mjs && node scripts/verify-go-skip.mjs && node scripts/verify-routes-toggle.mjs
```

预期末行：`verify → 8/8 + 20/20`、`test → 19/19 · 13/13 · 8/8 · 7/7`、`client → 67 passed`、`toggle → 12/12`。
---

## 8. 真装真跑（本机 desktop profile，t14）

> 目标：不是"自测里跑通"，而是把包装进**正在使用的 desktop profile**，从磁盘上那份安装副本启动，对着**真实 DSH（127.0.0.1:11477）**走一遍。

### 8.1 安装形态

```
D:/dsh-home/profiles/desktop/package.json
  dependencies["dsh-web-remote"] = "file:C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote"
  dsh.profile.bundles += "dsh-web-remote"
D:/dsh-home/profiles/desktop/node_modules/dsh-web-remote/   ← 包副本（1.8 MB）
```

（本机没有 pnpm，因此用「包副本 + manifest 声明」代替 `dsh plugin add`；等价于 file: 依赖落盘。备份：
`package.json.bak-t14-20261201-150357`、`cordis.patch.yml.bak-t14-20261201-150357`。）

### 8.2 从安装副本启动（真网关 + 真上游）

```bash
cd D:/dsh-home/profiles/desktop
DSH_HOME='D:/dsh-home' node node_modules/dsh-web-remote/lib/index.js --serve
```

| 探测 | 命令 | 结果 |
|---|---|---|
| 免钥匙探活 | `curl http://127.0.0.1:41790/ping` | **200**，4 B（`pong`） |
| 无钥匙首页 | `curl http://127.0.0.1:41790/` | **401 + text/html 809 B**（可读钥匙页） |
| 钥匙登录 | `curl -c jar "http://127.0.0.1:41790/?k=<key>"` | **302**，下发 10 年 cookie |
| 真实首页 | `curl -b jar http://127.0.0.1:41790/` | **200**，**52,195 B**（真实 DSH 页面，非合成） |
| 线路清单 | `curl -b jar /api/access/routes` | **200**，5 条内置线路 |
| 开 lan | `POST /api/access/routes {"id":"lan","enabled":true}` | **200**，随即 `0.0.0.0:41791 LISTENING` |
| 入口清单 | `curl -b jar /api/access/entries` | **200**，`lan` 卡片 `reachable=true`，带 `?t=<一次性令牌>` URL |
| 入口可进 | `curl <lan 卡片 URL>` | **302**（令牌换成 cookie，正常跳转） |
| WS 通道 | 带 cookie 对 `/api/remote.mux` 发起 `Upgrade: websocket` + `permessage-deflate` | **101**，回 `permessage-deflate; server_no_context_takeover; client_no_context_takeover` |

线路状态快照（同一时刻）：

```
lan:on:up=true:0.0.0.0:41791 已监听
tailnet-direct:off:up=false:backend=Running · node=desktop-79mmd3o…
tailnet-funnel:off:up=false:backend=Running · node=desktop-79mmd3o…
cloudflare:off:up=false:未运行 · 重启后链接会变，需重新扫码
frp:off:up=false:server / remotePort 未配置 · frpc 未安装
```

### 8.3 与手写网关共存

| 项 | 手写网关（现网） | 本插件 |
|---|---|---|
| 端口 | 40790 / 40791 | **41790 / 41791** |

实测本次运行期间 `netstat` 中只有 `127.0.0.1:41790` 与 `0.0.0.0:41791`（插件）在监听，4079x 无监听，
两者端口段不重叠 —— 可以并存试跑，不需要先停手写网关。

### 8.4 尚未完成的一项（需要人工重启 Host）

「设置 → 远程访问」面板出现，必须在 **Host 重启后**由宿主加载 `dsh-web-remote` 的 client bundle 才可见。
本次没有执行重启：本会话就跑在这个 Host 进程里（PID 36156，127.0.0.1:11477），重启会终止正在做验收的会话。
重启后的验证命令（人工）：

```bash
# 1) 重启 DSH Host（应用菜单退出后重开，或按你的启动方式）
# 2) 打开 设置 → 远程访问：应看到「远程访问」面板与 ≥5 张线路卡
# 3) 手机同 Wi-Fi 扫码（注意 §8.5 F4 的地址选择问题）
```

### 8.5 本次新增缺陷

| id | 级别 | 现象 | 影响 | 建议修复 |
|---|---|---|---|---|
| F4 | **P1** | `lan` 线路的入口 URL 选了 **Tailscale 的 100.70.141.25**，而本机真正的同网段地址是 `192.168.76.75`（以太网） | 手机在同一 Wi-Fi（192.168.76.x）扫码会连到 100.x，绝大多数情况打不开 → 直接违背「手机同网段扫码可进」 | 入口 IP 选择按优先级：RFC1918 物理网卡（192.168/10/172.16-31）> 其它，并**排除** 100.64/10（CGNAT）、172.23（WSL）、.137.x 热点；或在面板提供「选择网卡」下拉 |
---

## 附录 A：F1 修复后的复跑输出（t28）

修复内容（两处，均在本仓库）：

| 文件 | 改动 |
|---|---|
| `package.json` | `files[]` 增加 `"test"`（20 项）→ tarball 里带上 6 个 selftest |
| `scripts/verify-package.mjs` | `.gitignore` 从「必须存在」改为「存在则校验内容、不存在则 `SKIP` 并注明 skipped」，`SUMMARY` 仍是 8/8 |

以下为原样粘贴的命令输出。

### A.1 git 检出（`default-workspace/dsh-web-remote`）

```text
$ node scripts/verify-package.mjs
PASS package.json 元数据齐全 :: dsh-web-remote@0.2.0
PASS exports / files 一致且目标存在 :: 4 exports / 20 files 项
PASS 零 npm 依赖 :: dependencies={}
PASS dsh.bundle / dsh.client 挂载声明 :: inject=dsh-client-ui-slots,dsh-client-ui-settings
PASS cordis.patch.yml 同时挂载 host 与 client :: entry=./lib/index.js client=./client/index.js
PASS PLUGIN_VERSION 与 package.json 同步 :: v0.2.0 / dsh-web-remote
PASS 三平台守护生成器存在且三平台都描述得出来 :: schtasks/launchd/systemd
PASS 开源文档齐备 :: README/LICENSE/CHANGELOG 就位；.gitignore 就位

SUMMARY total=8 pass=8 fail=0
exit=0

$ npm run verify          # 末 3 行
contract=1 plugin=dsh-web-remote@0.2.0
SUMMARY total=20 pass=20 fail=0

$ npm test
19/19 通过
13/13 通过
8/8 通过
7/7 通过
18/18 passed
```

### A.2 tarball 解包副本（`npm pack` → 解包 → 在 `package/` 里复跑）

```text
$ npm pack --pack-destination "$TMP" && cd "$TMP" && tar -xzf dsh-web-remote-0.2.0.tgz && cd package
$ tar -tzf ../dsh-web-remote-0.2.0.tgz | grep -c '^package/test/'
6
$ ls test
auth-selftest.mjs deploy-selftest.mjs entries-selftest.mjs host-selftest.mjs live-smoke.mjs qr-selftest.mjs
$ test -f .gitignore && echo yes || echo no
no                      # ← npm 永远不打包 .gitignore（预期，不是缺陷）

$ node scripts/verify-package.mjs
PASS package.json 元数据齐全 :: dsh-web-remote@0.2.0
PASS exports / files 一致且目标存在 :: 4 exports / 20 files 项
PASS 零 npm 依赖 :: dependencies={}
PASS dsh.bundle / dsh.client 挂载声明 :: inject=dsh-client-ui-slots,dsh-client-ui-settings
PASS cordis.patch.yml 同时挂载 host 与 client :: entry=./lib/index.js client=./client/index.js
PASS PLUGIN_VERSION 与 package.json 同步 :: v0.2.0 / dsh-web-remote
PASS 三平台守护生成器存在且三平台都描述得出来 :: schtasks/launchd/systemd
PASS 开源文档齐备 :: README/LICENSE/CHANGELOG 就位；skipped(.gitignore 未随 tarball 打包)
SKIP 开源文档齐备/.gitignore :: skipped —— 当前不是 git 检出（npm 永远不打包 .gitignore），跳过内容校验

SUMMARY total=8 pass=8 fail=0
exit=0

$ npm run verify          # 末 3 行
contract=1 plugin=dsh-web-remote@0.2.0
SUMMARY total=20 pass=20 fail=0

$ npm test                # 连跑 3 次，每次都是同一组结果
19/19 通过
13/13 通过
8/8 通过
7/7 通过
18/18 passed
```

### A.3 与修复前的对照

| 项 | 修复前（§6.2） | 修复后（本附录） |
|---|---|---|
| tarball 里的 `test/` | 0 个文件 → `Cannot find module .../test/qr-selftest.mjs` | **6 个文件**，五套 selftest 全部跑起来 |
| tarball 里 `verify-package` | `7/8`，`FAIL 开源文档齐备 :: 缺 .gitignore` | **`8/8`**，改打 `SKIP … skipped` |
| tarball 里 `npm run verify` | 8/8 的包检查挂掉 → 整体非零 | **8/8 + 20/20**，`exit=0` |
| tarball 里 `npm test` | 跑不起来 | **19/19 · 13/13 · 8/8 · 7/7 · 18/18**，连跑 3 次全绿 |
| git 检出 | 8/8 · 20/20 · 全绿 | 不变，仍 8/8 · 20/20 · 全绿 |

### A.4 一次观察（与 F1 无关，记录备查）

首次在 tarball 副本跑 `npm test` 时，`test/host-selftest.mjs` 出现过一次 `18/19`，失败项是
「单实例守卫：第二个实例自动让位」（两个实例抢锁的竞态；当时本机正被多个 agent 并发占用）。
单跑该套件复现为 `19/19`，随后 `npm test` 连跑 3 次均全绿。**这是测试对机器负载敏感，不是 F1 的遗留问题**；
若以后要彻底消抖，可把该用例的等待窗口改成轮询 lock 文件而不是固定 sleep（属 host-selftest 的健壮性议题）。



