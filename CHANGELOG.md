# CHANGELOG

本文件记录 dsh-web-remote 的可见变更。版本号与 package.json / PLUGIN_VERSION 同步。

## 0.6.4 — 2026-12-06（隧道子进程竞态与测试隔离）

### 修复
- **旧子进程的迟到 exit 清掉新子进程状态**：route 的 exit 处理现在只在
  `state.child === child` 时清空地址，避免看门狗误判掉线再起一个，留下孤儿 cloudflared。
- **外部 taskkill 后僵尸引用不触发重连**：`status()` 与 `start()` 增加 PID 存活检查
  （`process.kill(pid, 0)`），进程已死但 exit 事件未到时先清引用再重启。
- **测试进程误用真实状态目录**：`verify-jobs`、`verify-e2e-panel`、`verify-panel-trust`
  现在把 `DSH_HOME` / `DSH_WEB_REMOTE_STATE` 指到临时目录。此前它们会读到真实安装的
  `cf-quick.json`，自动拉起隧道并覆盖 `primary.txt`，导致全量测试跑完后线上固定域名 502。

### 测试
- `node scripts/run-all.mjs`：33 套件 / 508 条断言，全绿。
- 全量跑之前/之后比对 `~/.dsh/dsh-web-remote/primary.txt` 不变（隔离验证）。

## 0.6.3 — 2026-12-06（固定域名隧道掉线自愈）

### 修复
- **DSH 重启后 Cloudflare 固定域名 502**：`primary.txt` 仍指向旧的 quick tunnel，
  `cloudflared` 已随进程退出，而 `routes.cloudflare.enabled` 仍为 false，看门狗不托管。
  现在「已部署 Worker + primary 是 `*.trycloudflare.com`」视为需要隧道在线：
  启动时自动拉起，退出后由看门狗按退避重连；路由抓到新地址后自己写 `primary.txt`，
  `tunnel-sync` 随即把新地址写进 Worker KV。
- **掉线期间卡片仍显示「可用」**：新增 `cloudflare.running` 探测；进程不在时按钮变
  「重新启动隧道」、徽标「重连中」、说明自动重连窗口，不再让用户对着 502 猜。
- **掉线时点按钮会误走部署分支**：现在先重新启动隧道（`TUNNEL_STARTING`），
  不再拿旧地址重新写 KV。

### 测试
- `verify-cards` 新增 t50：掉线/在线两种卡片文案（42 条断言）。

## 0.6.2 — 2026-12-06（Tailscale / Cloudflare 卡片可用性）

### 修复
- **Tailscale 未安装时文案/动作错误**：之前卡片写「登录 Tailscale」，点击还会打开一个泛泛的
  `login.tailscale.com/start`。现在未安装 → 按钮「安装 Tailscale」+ winget 命令；
  动作返回 `NEED_CONFIG` 安装指引，不会去跑不存在的 `tailscale up`。
- **Tailscale 登录链接丢失**：`tailscale up` 等待登录时把 AuthURL 写到 stderr 并以非零退出，
  旧代码 catch 成空串，只剩通用登录页；现在同时捕获 stdout/stderr，并回退读
  `tailscale status --json` 的 `AuthURL`。`tailscaleState()` 也返回解析到的二进制路径。
- **Cloudflare 新装无隧道时直接部署 Worker**：会得到一个永远 502 的固定域名。现在无隧道时
  按钮是「启动 Cloudflare 隧道」：后台启动 quick tunnel（5–30s，返回 `TUNNEL_STARTING`），
  成功后写 `primary.txt`，卡片变「临时可用」+「配置 Worker」；第二步才校验 token 并部署 Worker。
- **Cloudflare 二进制路径**：路由启动时先查 `cloudflareState()` 的 vendor / `$DSH_HOME/bin`，
  再退回 PATH；以前只查 PATH，面板自己下载到 vendor 的 cloudflared 找不到。
- **CF Token 末尾空白**：`auth()` 对 token `.trim()`，避免把换行带进 HTTP header 触发
  `CF 400 Invalid request headers`。
- **stale CF 校验提示**：没有 `cf-token.txt` 时不再显示「上次校验失败…凭据已保留」，
  清理/换机后不会被旧 `cf-verify.json` 误导。

### 测试
- `verify-cards` 新增 t49：Tailscale 未安装文案、CF 无隧道「启动」、有隧道「配置 Worker」。
- `verify-user-journey` 更新为新两步流程；`verify-faults`/`verify-port-conflict` 的夹具与
  计时容差同步修正。
- `node scripts/run-all.mjs`：33 套件 / **506** 条断言（两轮全绿）。

## 0.6.1 — 2026-12-06（客户级 E2E 收口）

### 新增
- `test/fixtures/customer/`：客户级 E2E 的“单纯素材”（hello.txt / faq.md / numbers.csv /
  questions.md / tiny.png），只用于真实浏览器验收，不进 npm 包。
- `scripts/e2e-customer-setup.mjs`：备份真实状态 → 假 CF → 独立网关（41820/41819）→
  临时工作区；支持 `--status` / `--cleanup` / `--purge`，只杀 manifest 里记录的 pid。
- `docs/e2e/customer-runbook.md` + `docs/e2e/customer-2026-12-06.md`：客户级验收步骤与实测报告。
- `scripts/verify-cards.mjs` 增补 t45：公网隧道/反代的面板 API 边界（`cf-connecting-ip` /
  `cf-ray` / `x-forwarded-for` / 非回环 `Host` → 401 `PANEL_PROXIED` / `PANEL_HOST_FORBIDDEN`）。
- `scripts/verify-client.mjs` 增补 t46：同源基址优先、401 不再渲染成 0 张卡。

### 修复
- **面板 API 公网暴露（P0）**：隧道/反代进来时 peer 恒为 127.0.0.1，旧逻辑只靠 Origin；
  拿到公网链接的人用 `curl -H 'x-dsh-panel: 1'`（不带 Origin）就能读 `cards`（含完整 access key）
  并触发管理动作。`lib/gateway.js` 的 `panelDenial()` 增加代理头与非回环 Host 两道闸。
  隔离新实例与真实 41790 均已验证（2026-12-06 重启，PID 52328）：Worker / quick tunnel / Tailscale 带面板头均 401 `PANEL_PROXIED`。
- **localhost 面板空白（P1）**：DSH 页面在 `localhost:41790` 时，面板先请求 `127.0.0.1:41790`，
  被浏览器判为 cross-site → 401；旧 client 把 401 当业务数据，渲染成 0 张卡。
  `client/index.js` 改为同源优先，并把 `PANEL_UNAUTHORIZED` 明确显示成红色错误。
- **真实 DSH 桌面面板一直「网关未就绪」（P0）**：新版 Electron 页面源是 `dsh-app://app`，
  旧闸把它当跨站 Origin 拒绝，且预检 OPTIONS 没回 CORS / Private-Network-Access 头，浏览器
  连 GET 都不发。`panelDenial()` 接受 `dsh-app:` / `dsh-web:` / `file:` 作为本地面板源；
  `applyCors()` 回显该源并补 `Access-Control-Allow-Private-Network: true`。
  `verify-cards` 新增 t48 三条断言（GET、OPTIONS、PNA），浏览器面板需重启 DSH 后加载。
- **取消授权残留（P1）**：`lib/auth.js` 的 `entry.stop()` 以前 fire-and-forget 地调
  `taskkill /T /F`，cancel 接口先回 200，调用方立刻查 pid 会看到 1~2 个未收掉的进程；
  现在 await taskkill 完成后再返回，`verify-connect-api` 连跑 5 次 17/17。
- **deploy/plan 慢/超时（P1）**：`planInstallFor()` 不再为了一个可选的文件大小去 HEAD
  github.com；`verify-json-gzip` 用 `DSH_ACCESS_CONSOLE_DEP_STUB=missing` 固定“未装依赖”的
  大 JSON 形态，单跑/全量跑都稳定 9/9。
- **代理长连接泄漏（P0）**：客户端刷新/关标签时，`proxy()` 没有销毁上游请求，SSE/长连接会在
  上游留下僵尸 socket；`agent.maxSockets=64` 被占满后，根 HTML 也会排队等死（实测 412 条
  ESTABLISHED、根页面 30s 不返回）。现在 `res.on('close')` / `req.on('aborted')` 都会
  `up.destroy()`；`test/host-selftest.mjs` 新增 t47（客户端断开后上游 socket 必须关闭）。
- `restart-dsh.cmd` 改为 **ASCII + CRLF**：原文件是 UTF-8/LF，Git Bash 里 `cmd //c` 会把
  中文行拆成非法命令。内容不变（taskkill + 3s + start）。

### 测试
- `node scripts/run-all.mjs`：33 套件 / **506** 条断言（最终两轮全绿）。
- 客户级实测：固定域名打开、消息流式、FAQ 读文件、写 `answer.txt`/`ticket-001.md`、
  刷新恢复、390 宽、并发标签页、端口冲突横幅与 22s 内接管、面板 401 明示、真实状态 sha256 复原。

## 0.6.0 — 2026-12-04（M1 健壮性 + 陌生用户验收）

### 新增
- `GET /api/access/health`：一次拿到 `gateway`（host/port/listening/portPolicy）、`target`、`tunnel`、
  `worker`、`health`、`sync`、`stats`；缺 `x-dsh-panel` 头返回 401，面板与排障脚本共用同一个事实来源。
- `GET /api/access/self`：实例自述 `{plugin,instanceId,pid,startedAt,version,listening}`，不需要面板头，
  用来判断「占着这个端口的是不是我自己」。
- `lib/tunnel-sync.js`：隧道地址漂移自动同步 KV。5 s 一轮读 `primary.txt`，值变了且形如 `http(s)://`
  才 PUT；同值不重复写（去重以 `kv-sync.json` 的 value+ok 为准，失败保留重试）；cf 三件套
  （`cf-token.txt` / `cf-account.txt` / `cf-kv.txt`）缺一即视为「未配置」，一个请求都不发；
  成功/失败都落 `kv-sync.json`，失败时 cf-fixed 卡片 note 追加「Worker 指向的隧道已失效，正在重试同步」。
- 4 个离线验收脚本（共 68 条断言，全部自建临时状态目录、零外连、跑完不留进程/端口）：
  `scripts/verify-port-conflict.mjs`（17）、`scripts/verify-health.mjs`（15）、
  `scripts/verify-tunnel-drift.mjs`（15）、`scripts/verify-user-journey.mjs`（21）。
- `docs/device-matrix.md`：iOS Safari / iOS 主屏幕（PWA）/ Android Chrome / iPad / 桌面浏览器的设备矩阵与已知差异。
- `docs/troubleshooting.md`：按「现象 → 原因 → 命令」排查端口冲突、网关未就绪、隧道漂移、Worker 502、429、cert.pem。
- `docs/images/`：5 张面板截图（`01-panel` / `02-cf-expand` / `03-relay-tools` / `04-mobile` / `05-channels`）。

### 变更
- 端口冲突从「报错退出」改成「让位 + 退避」：绑端口前先探 `/api/access/self`，区分
  `occupied-by-self` / `occupied-foreign`（自己人不强杀、不强占）；退避
  `[1.2,2,3,5,8,13,20,30,45,60]s` 等比放长（前 9 次累计 127.2 s ≥ 120 s 窗口，之后按 60 s 继续，永不放弃）。
  `start()` 立即返回、重试在后台跑；`/api/access/health` 的 `gateway.portPolicy` 如实暴露
  `state/attempts/nextRetryAt/occupant/windowMs`。
- 15 s 健康自检自愈：判据一律用 `server.listening` / `relayServer.listening`（优雅 `close()` 不触发 error
  事件，只看错误事件会漏），主端口与中转端口掉线走同一条单飞 `rebind()`；`stop()` 会清干净三个新定时器。
- 面板：全基址失败不再把 `Failed to fetch` 摊给用户，统一改「网关未就绪，正在重试…」+ 3 s 自动重试
  （最多 40 次），超限显示「网关未就绪，请重启 DSH」；`portPolicy.state !== 'ok'` 时标题之前显示
  「网关重试中（第 N 次）」；隧道失效提示在终态也一直可见。
- 新增配置键：`gateway.portPolicy`、`gateway.healthMs`、`routes.worker.syncMs`
  （对应 `DSH_WEB_REMOTE_PORT_RETRY_BASE_MS` / `DSH_WEB_REMOTE_HEALTH_MS` / `DSH_WEB_REMOTE_SYNC_MS`）。
- `package.json`：version 0.5.0 → 0.6.0；`private` 改 `false`（准备发布）；`files` 补 `assets`
  （`assets/icon-180.png` 必须进包，市场条目与 README 都指向它）；description 改成 README 的四通道口径。
- `files` 收成显式白名单：`docs/*.md` + `docs/images/*.png`（e2e 跑测留档 `docs/images/e2e/`
  只留在仓库，不进包）、`scripts/*.mjs`（开发期一次性 `.cjs`/`.ps1` 改写器不进包）。
  `test/legacy/` 的退役 selftest 与 26 个一次性调试脚本同样不进包；
  tarball 从 5.1 MB / 245 文件降到 **1.0 MB / 103 文件**，包内必需项不变。

### 修复
- Windows 上端口被占（`EADDRINUSE`）导致整个插件启动失败：现在不抛错，退避重试期间面板照常可用。
- 隧道地址漂移后 Worker 回 502，以前得手跑 `scripts/cf-sync.mjs`：现在自动同步，失败也会在卡片上明说。

> 注：0.5.0 的 p11 内容（`lib/install.js` 安装引导 / `lib/deploy.js` 一键部署）此前未发版，仍在下方
> 「未发布」段，随 0.6.0 一起首发。

## 未发布（p11：安装引导 + 一键部署 → 交付网址）

### 新增
- `lib/install.js`：cloudflared 便携安装。官方白名单（`github.com/cloudflare/cloudflared` + GitHub 资产 CDN，
  每一跳重定向复检、最多 5 跳）、路径前缀校验、大小上下限（4 MiB–200 MiB）、`content-length` 比对、
  落地后执行 `--version` 验证、失败自动删文件；macOS 的 `.tgz` 用内置 ustar 读取器解，零 npm 依赖。
  安装目录 `$DSH_HOME/bin`（`DSH_ACCESS_CONSOLE_BIN_DIR` 可覆盖），不写系统目录、不提权。
- `lib/deploy.js`：一键部署管线 `依赖 → 授权 → 起线路 → 探测可达 → 交付`，四个 stage 与
  `client.cards.js` 的 `DEPLOY_STAGES` 对齐；quick tunnel 不需要登录，named tunnel/tailscale 才走授权；
  失败一律经 `FAILURE_TABLE` 翻译成「可执行的下一步」+ 可点动作（429 / cert.pem / 权限不足 / 超时各有专属文案）。
- `/api/access/deploy`：`GET`（jobs/last/plan 概览）、`GET /plan?route=`、`POST {route|routeId, confirmDownload?, hostname?, action?}`；
  成功返回 `{url, qr:{svg,pngDataUrl}, dependency, stable, nextStep}`（含平台无关的「加到主屏」文案）。
  `/api/access/routes` 与 `/api/access/entries` 的线路 payload 追加 `deploy` 与 `failureCode`，正好是面板写下的宿主契约。
- `docs/deploy-flow.md`：白名单域名表、下载校验方式、失败文案表、状态机、安全边界、12.3 验收对照。
- `test/deploy-selftest.mjs`：18 项（白名单/确认/大小/可执行/管线/失败文案/HTTP API）。

### 变更
- `lib/index.js`：装配 `createDeployService`，并把 `installDir()` 同时传给 auth 与 deploy（同一个 bin 目录，装完立刻能探测到）。
- `package.json`：`test` 增加 deploy-selftest，`check` 覆盖两个新模块。

## 0.2.0 — 2026-12-01（p4：打包、平台守护、开源文档）

### 新增
- `scripts/watchdog.mjs`：三平台守护脚本生成器（Windows `schtasks` / macOS `launchd` / Linux `systemd --user`），
  只生成命令与文件，不安装；`--mode=serve|supervise`、`--task-name`、`--node`、`--entry`、`--json`、`--write`。
- `scripts/verify-package.mjs`：打包自检 8 项（元数据、exports/files 一致、零依赖、dsh 挂载声明、
  patch 同时挂载 host 与 client、PLUGIN_VERSION 同步、开源文档齐备、守护生成器存在）。
- `README.md` 重写：架构图、安装、密钥与权限、provider 扩展、平台守护、故障排查（VPN 抢槽 / DNS 污染 / 429 / 端口变化）。
- `LICENSE`（MIT）、`.gitignore`、本 `CHANGELOG.md`。
- `package.json` 增加 `files`（含 LICENSE/CHANGELOG）、`scripts.verify|test|watchdog|serve|supervise|status`。

### 修复
- `package.json` 的 `name` 由 `dsh-web-remote` 改回 `dsh-web-remote`，与目录名、`PLUGIN_ID`、
  `cordis.patch.yml` 的 `plugin` 字段、面板 id `dsh-web-remote-settings` 一致（此前导致契约自检 18/20）。
- `watchdogDescriptor` 支持 `mode`（`serve` / `supervise`），launchd plist 的 `ProgramArguments` 不再写死 `--serve`；
  Windows 的 `ONLOGON` 任务不再只靠登录拉起——`supervise` 会带退避重启子进程。

### 变更
- 版本号 0.1.0 → 0.2.0（`lib/index.js` 的 `PLUGIN_VERSION` 与 `package.json` 同步）。
- `scripts/verify-package.mjs` 的包名断言改为「dsh-* 形式 + 必须等于 PLUGIN_ID」，不再写死字面量，
  以免与 `docs/rename.md`（draft：dsh-web-remote → dsh-web-remote）撞车；命名如要整体迁移，
  必须 package.name / PLUGIN_ID / cordis.patch.yml 的 plugin 字段 / 状态目录 / systemd unit 名 一次性同步。
- `cordis.patch.yml` 补充挂载说明注释（host = `entry`，client = `client`），配置键与 `DEFAULT_CONFIG` 保持逐键一致。

## 0.1.2 — 2026-12-01（p3：设置页「远程访问」面板）
- 设置页卡片：名称/状态/kind/公网徽标/延迟/探测错误/复制链接/二维码/打开/一键测速选路。
- 公网红线提示条 + 一键关闭；窄屏 sheet 布局；零依赖二维码编码器（EC-M，v1-10，与 qrcode-generator@1.4.4 逐格 diff=0）。

## 0.1.1 — 2026-12-01（p2：宿主侧网关）
- `lib/gateway.js` 端口发现、凭证注入、三级缓存、WS 双路径（压缩隧道 / 原始隧道）、门禁、`/go` 选路、面板 API。
- `lib/support.js` 钥匙、`v1` cookie 签名、90 s 交接令牌、单实例锁、守护描述、HTTP 探测。
- `lib/routes/{lan,tailnet,cloudflare,frp}.js` 四个 provider（tailnet 下分 direct / funnel 两条线路）。
- `lib/index.js` 装配 + CLI（`--serve` / `--supervise` / `--status` / `--print-watchdog` / `--install-watchdog`）。

## 0.1.0 — 2026-12-01（p1：接口与骨架定稿，contract v1）
- `docs/provider-api.md`：`AccessRoute` 六成员语义、错误码、5 个内置 provider 字段表、生命周期状态机、扩展指南。
- `docs/config-schema.md`：配置键、默认值、范围、JSON Schema 2020-12、9 个校验错误码。
- `lib/index.js` 默认配置 / provider 清单 / 契约校验 / 选路骨架；`scripts/verify-contract.mjs` 20 项断言。