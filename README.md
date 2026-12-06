# dsh-web-remote

**把电脑上的 DeepSeek Harness 原样搬到手机、平板、任何设备上。**

不是另做一个手机版，也不是截屏投屏——是**同一个官方 Web 端**，在手机上打开。电脑上能用的，手机上一样能用：会话、模型、插件、文件、终端，全部原样。

MIT · 零 npm 依赖 · 只用 Node 内置模块

---

## 三个核心卖点

### 1. 公网可用，不局限局域网

出门在外、切换 Wi-Fi、用蜂窝网络都能连回自己的电脑。
**四条通道并列摆在你面前，用哪条你自己决定**——每条都带实测延迟，选之前先看数。

### 2. 原生官方 Web 端，和电脑用起来一模一样

转发的就是 DSH 自己的 Web UI——**没有"手机版"需要维护，也不需要为每个功能做适配**。
电脑上装了插件、改了配置、加了模型，手机上刷新就是最新的；反过来也一样。
不存在"这个功能手机端还没适配"这种事：电脑有的，Web 端天生就有。

### 3. 全平台，拿到网址就能用

iOS Safari、iOS 主屏幕（PWA）、Android Chrome、平板、别人的电脑、甚至另一台手机——
**只要是浏览器，拿到链接就能开**。不装 App、不装证书、不改系统设置。

---

## 四条通道（面板里就是这么排的）

| # | 通道 | 适用场景 | 典型延迟 | 需要什么 |
|---|---|---|---|---|
| 1 | **局域网** | 手机和电脑同一个 Wi-Fi | 5–30 ms | 无 |
| 2 | **Tailscale** | 在外面自己用；手机也装 TS 则 P2P 最快 | 30–80 ms（P2P）/ 200–400 ms（中继） | 电脑装 Tailscale，免费 |
| 3 | **Cloudflare 固定域名** | 要把链接发给别人、要求地址永不变 | 200–600 ms | Cloudflare 免费账号（一次性配一次） |
| 4 | **中转代理** | 自己有 VPS 或穿透工具 | 取决于你的线路 | frpee / UU 远程 / cpolar / ngrok 任一 |

面板会给每张卡测一次延迟并标在标题旁（<50ms 绿、<200ms 黄、更慢或超时 红）。
**它只负责把数据和选择摊开，不会替你切线路**——你点哪条就是哪条。

![面板总览：四张通道卡片与实测延迟](docs/images/01-panel.png)

四条通道的走法一图说清（更多截图见 [docs/images/](docs/images/)）：

![四条通道示意](docs/images/05-channels.png)

其余三张（都在 [docs/images/](docs/images/)）：配置 Worker 时点开卡 3 就是下面这样
![Cloudflare 卡展开：引导句、创建页按钮、Token 输入框与「开始部署」](docs/images/02-cf-expand.png)

中转卡点开某个穿透工具标签，会就地展开三步说明
![中转代理卡展开：本机端口 + frpee/UU/cpolar/ngrok 四个标签与步骤](docs/images/03-relay-tools.png)

手机竖屏（390 宽）下的同一页，链接单行省略、按钮与问号不重叠
![手机竖屏 390 宽的同一面板](docs/images/04-mobile.png)

---

## 健壮性：坏掉的时候它会自己修

日常用不到下面这些，但出事时它们决定了你是「重启一下」还是「重装一遍」。

- **端口冲突自动让位**：41790 被旧实例或别的程序占着时，网关**不报错、不退出、不强杀占用者**，按 `1.2s → 2s → 3s → 5s → 8s → 13s → 20s` 退避、**第 5 档之后封顶 20s**（永不放弃；第 5 次起等于每分钟试 3 次，所以释放后最长等约 20s）。面板顶部会显示「网关重试中（第 N 次），约 X 秒后重试」。
- **15 秒健康自检 + 自动重绑**：每 15 秒看一眼主网关和中转端口的真实监听状态，被人为 close 或掉线就在后台原地重绑（`health.rebinds` 可查），不需要你重启 DSH。
- **隧道地址漂移自动同步**：`cloudflared` 重启换地址后，插件每 5 秒读一次当前隧道并写进 Cloudflare KV（同值不重复写）。写失败时卡片会常驻黄字「Worker 指向的隧道已失效，正在重试同步」，而不是让你去猜 502 的原因。

这些都只看得到读数、不会被自动「切线路」：`GET /api/access/health`（带 `x-dsh-panel: 1`）会返回 `gateway.policy` / `health` / `sync` 三段现场状态。

---

## 安装

```bash
dsh plugin add dsh-web-remote
```

或从源码：

```bash
git clone https://github.com/shenzhuomin9-eng/dsh-web-remote
cd dsh-web-remote
dsh plugin add .
```

装完后：**设置 → 远程访问**。

---

## 五分钟上手

1. **局域网已可用**：手机连同一个 Wi-Fi，点「复制」，粘到手机浏览器打开即可。
2. **想在外面也能用**：点 Tailscale 卡的按钮 → 装 Tailscale（免费）→ 登录 → 自动开启 funnel → 卡片变绿。
3. **想把链接发给别人**：点 Cloudflare 卡的「配置 Worker」→ 打开创建页（权限已预选）→ 创建令牌 → 粘回来 → 插件自动部署、自动拿到固定域名。
4. **想更稳更私密**：把面板上的本机端口（默认 `127.0.0.1:41901`）填进你自己的穿透工具，点中转代理卡上的工具标签有分步说明。

配好后把链接「添加到主屏幕」，以后一点直达。

---

## 安全（请务必读一下）

这个插件的作用就是**把你电脑上的 DSH 暴露到网络上**。开之前请确认：

- 默认所有对外线路都需要**访问钥匙**（面板可查、可换）；
- Cloudflare Token 只写本机状态目录，不进日志、不回传；
- 建议只在自己受控的网络上使用；公网暴露的语义见 [docs/security.md](docs/security.md)。

---

## 故障排查

**按症状查的完整排障手册：[docs/troubleshooting.md](docs/troubleshooting.md)** —— 面板一直「网关未就绪」、横幅「网关重试中（第 N 次）」、41790 被占用、Worker 502 / 隧道失效、workers.dev 国内不可达、cloudflared 429、同 Wi-Fi 却打不开局域网卡、钥匙失效，每节都有可复制的命令。

**装好或重启后先跑一次自检**：[重启 DSH 后的 3 分钟自检](docs/troubleshooting.md#重启-dsh-后的-3-分钟自检) —— 9 条命令（第 0 条先确认 41790 是谁在服务），每条带期望值。

常见几条速查：

| 现象 | 原因 / 处理 |
|---|---|
| 手机上白屏 | 大概率是隧道地址变了：看 Cloudflare 卡是否显示「临时可用」并给出新地址 |
| 打开很慢 | 看卡片标题旁的延迟徽标；绿色那条最值得点 |
| 面板显示「网关未就绪，正在重试…」 | 网关还没绑上端口：它会自己重试（3s×40）；连不通就看 [troubleshooting ①](docs/troubleshooting.md) |
| 面板顶部「网关重试中（第 N 次）」 | 端口被占、正在退避重试：`netstat -ano \| findstr :41790` 看占用者，见 [③](docs/troubleshooting.md) |
| 换 Wi-Fi 就连不上 | 局域网只在同一 Wi-Fi 有效，改用 Tailscale 或固定域名那条 |
| iOS 主屏幕还是旧页面 | 删掉图标重加一次（PWA 缓存独立） |

---

## 真机冒烟（发版前必跑）

设备矩阵：[docs/device-matrix.md](docs/device-matrix.md) —— iOS Safari / iOS 主屏幕（PWA）/ Android Chrome / 桌面 Chrome（+ iPad）共 5 行 × 6 项：
首屏 ≤2s、WebSocket 能流式输出、复制按钮可用、加到主屏幕后标题与图标正确、切 Wi-Fi↔蜂窝后刷新可恢复、四张卡片与延迟徽标正常。
每格都是「步骤 → 期望 → 实测（留空待填）」，含判定细则和「怎么手工复现网关重试状态」。

---

## 权限

- 网关与 DSH 同权限运行，**不要用管理员/root 跑**；
- 对外线路一律要求访问钥匙（`~/.dsh/dsh-web-remote/access-key.txt`，面板可查）；
- **管理接口（`/api/access/*`）只认「本机回环 + 面板头 + 回环 Origin」**，缺一条就是 `401 PANEL_UNAUTHORIZED`；`/api/access/self` 与 `/ping` 例外（只回身份/探活）。这是设计，别把它当配置错误，见 [troubleshooting ⑨](docs/troubleshooting.md)；
- **`/api/access/bootstrap` 不回明文钥匙**（只给打码值 `keyMasked` + `keyLength`），`routes` / `entries` / `deploy` / `logs` 的响应体也没有明文钥匙；
- Cloudflare Token 只写本地状态目录，权限最小化即可（Workers Scripts:Edit + KV Storage:Edit + Account Settings:Read）；
- 状态目录含密钥，勿提交到仓库（见 `.gitignore`）。

## provider（自定义线路）

四条内置通道之外，你可以用自己的线路：在配置里加 `routes.<你的id>`，实现三个方法即可被面板收录：

```js
// lib/routes/custom.js
export function createCustomRoute(options) {
  return {
    id: 'custom',
    describe: () => ({ label: '我的线路', url: 'https://example.com/' }), // 面板展示
    probe: async () => true,                                            // 可达性
    start: async () => ({ ok: true }),                                  // 启动
  }
}
```

`routes` 是唯一允许出现未知键的配置分组，其余分组的未知名会被校验拦下（`CFG_UNKNOWN_KEY`）。

## 开发

```bash
npm run check     # 语法检查
npm run verify    # 契约 + 打包
npm test          # 宿主自检
```

### 跑验收：一个入口，`node scripts/run-all.mjs`

```bash
npm test                                  # = node scripts/run-all.mjs（串行跑全部套件）
node scripts/run-all.mjs --list           # 只列不跑（首行自报「会跑 33 个套件」）
node scripts/run-all.mjs --only gzip      # 只跑名字含 gzip 的
node scripts/run-all.mjs --timeout 60000  # 单套件上限（默认 180s，超时记 TIMEOUT 不卡死）
node scripts/verify-cards.mjs             # 只想单跑某一套就直接 node 它
```

串行跑完约 4~5 分钟，末尾一张总表：每套「断言 / 通过 / 失败 / 耗时 / 结果」+ `TOTAL suites=33 pass=33 fail=0`，任一失败整体 exit 1。
**为什么串行**：几套同时跑会互抢私有端口与假 CF，出现「单跑全绿、并发红」的假红；`run-all` 里刻意是 for-await（注释写明不要改成 `Promise.all`）。

> **别在这里记死数字**：套件数与断言总数会随改动变（0.6.3 这轮从 149→341→460→508 变过），**一律以 `node scripts/run-all.mjs` 末尾的总表为准**。当前一轮实测：**33 个套件（6 个 `test/*.mjs` + 27 个 `scripts/verify-*.mjs`）、508 条断言、全 PASS、exit 0**。

客户级真机/浏览器验收（不进 `run-all`，从仓库运行，需要真实浏览器）：

```bash
node scripts/e2e-customer-setup.mjs      # 备份真实状态 + 起隔离网关/假 CF + 准备临时工作区
node scripts/e2e-customer-setup.mjs --cleanup
```

步骤与判定见 [docs/e2e/customer-runbook.md](docs/e2e/customer-runbook.md)，本轮实测见
[docs/e2e/customer-2026-12-06.md](docs/e2e/customer-2026-12-06.md)。

| 套件 | 断言 | 覆盖什么 |
|---|---|---|
| `scripts/verify-contract.mjs` | 21 | 宿主契约（路由、注入、缓存、Guard、三工具防回潮） |
| `scripts/verify-package.mjs` | 9 | 打包产物（files/exports/依赖为零/Worker 源码在仓库内） |
| `scripts/verify-cards.mjs` | 40 | 卡片模型（四卡、链接、描述 ≤60 字、端口单一来源） |
| `scripts/verify-cards-ui.mjs` | 23 | 面板渲染（`verify-panel-ui` 是它的兼容别名） |
| `scripts/verify-cards-click.mjs` | 6 | 点击行为（第一次点只展开表单、不下载） |
| `scripts/verify-cf.mjs` | 8 | Cloudflare 端到端（本地假 API，不联网） |
| `scripts/verify-cred.mjs` | 5 | 凭据优先级（配置 > 文件 > 生成） |
| `scripts/verify-marketplace.mjs` | 10 | 市场自检（清单、图标、描述） |
| `scripts/verify-port-conflict.mjs` | 24 | **端口让位**：被占不退、退避封顶 20s、释放后 ≤22s 接管、old-instance 不强杀 |
| `scripts/verify-health.mjs` | 15 | **15s 自愈**：关掉主/中转 server 后原地重绑、`rebinds` 递增 |
| `scripts/verify-tunnel-drift.mjs` | 21 | **隧道漂移**：5s 同步、同值去重、脏值不写、403 如实报错 |
| `scripts/verify-user-journey.mjs` | 31 | **陌生用户旅程**：全新状态目录 → 四卡 → 配 Worker 全链路 |
| `scripts/verify-faults.mjs` | 46 | 故障注入（`FAULTS_STRICT=1` 是发布闸门：不许有 XFAIL） |
| `scripts/verify-headers.mjs` | 16 | 响应头合法性（`transfer-encoding` 与 `content-length` 不同时出现） |
| `scripts/verify-client.mjs` | 38 | 面板结构与 `node:vm` 真渲染 |
| `scripts/verify-bootstrap.mjs` | 15 | bootstrap 形状 / 无明文钥匙 / 无头 401 / 非回环 Origin 401 |
| `scripts/verify-connect-api.mjs` | 17 | `/api/access/connect` 鉴权与业务 |
| `scripts/verify-deploy-api.mjs` | 12 | `/api/access/deploy` 鉴权与业务 |
| `scripts/verify-logs-api.mjs` | 12 | `/api/access/logs` 鉴权与限速 |
| `scripts/verify-routes-toggle.mjs` | 15 | 路线开关与 `/api/access/routes` 鉴权 |
| `scripts/verify-lan-ip.mjs` | 10 | 局域网地址筛选（RFC1918 白名单 / 排除 100.64·虚拟网卡） |
| `scripts/verify-go-skip.mjs` | 3 | 选路跳过（不自动切线路） |
| `scripts/verify-json-gzip.mjs` | 9 | gzip 转码（9 条真断言，动态端口） |
| `scripts/verify-panel-ui.mjs` | 23 | 面板渲染兼容别名（与 cards-ui 同一组件，独立跑一遍） |
| `scripts/verify-e2e-panel.mjs` / `verify-jobs.mjs` / `verify-panel-trust.mjs` | — | 信息型探针（出 JSON、不计数），但照样计入 33 个套件 |
| `test/auth-selftest.mjs` · `deploy-selftest` · `entries-selftest` · `host-selftest` · `qr-selftest` · `live-smoke` | 13 / 18 / 8 / 21 / 7 / 10 | 宿主与鉴权自检；`live-smoke` 默认离线自包含 |

`test/legacy/` 是已退役的 9 个脚本（选路页/`/console`/手机引导页这些页面形态已不存在），不参与 CI、也不在 npm 包里（`files` 只收了 `test/*.mjs`，不含 `test/legacy/`），详见 [test/legacy/README.md](test/legacy/README.md)。

`scripts/make-doc-shots.mjs` 用来重出 `docs/images/` 的截图。

目录：`lib/`（网关、卡片模型、Guard、路由）、`client/`（面板）、`scripts/`（测试与工具）、`docs/`。

---

## 许可

MIT
