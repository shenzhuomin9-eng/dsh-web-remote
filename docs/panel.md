# 设置 → 远程访问 面板（p3）

对象：`client/index.js`，装载方式与 `dsh-live-speed` / `dsh-plugin-weixin` 的客户端入口一致。
验证：`node scripts/verify-client.mjs`（67 项）。客户端已按 p15 拆成入口 + 三个 chunk，见 §12。、`node scripts/crosscheck-qr.mjs`（二维码交叉验证，离线自动跳过）。

---

## 1. 外壳契约（照实机插件抄的，不是猜的）

```js
window.__ModuleLoader__.load({
  id: 'dsh-web-remote',
  factory(require) {
    const React = require('react')
    // ... 组件与纯函数 ...
    return { name: 'dsh-web-remote', inject: ['slots'], apply }
  },
})
```

`apply(ctx)` 只做一件事：

```js
ctx.slots.inject('settings.section', () => ctx.slots.register({
  name: 'settings.section',
  id: 'dsh-web-remote-settings',
  order: 23,                 // 排在 dsh-im(21) / dsh-plugin-weixin(22) 之后
  label: () => '远程访问',    // thunk：切语言不需要重载
}, RemoteAccessSection))
```

对齐依据（本机已安装的两个插件）：`D:/dsh-home/local-plugins/dsh-live-speed/client.js`（slots.register + order/label 写法）、
`D:/dsh-home/local-plugins/dsh-plugin-weixin-src/src/client.js:1414`（settings.section 座位）。

> **清单字段仍有分歧（需要 p1 拍板）**：npm 上的 `dsh-plugin-weixin@1.5.15` 与 `dsh-live-speed` 用的是
> `dsh.client = { platform: 'web', inject: ['@deepseek-ai/dsh-client-ui-settings', ...] }`，入口走 `exports["./client"]`；
> 本包的 `package.json` 写的是 `dsh.client.inject = "client/index.js"`（p1 契约 + `cordis.patch.yml` 的 `client: ./client/index.js` 也是路径形态），
> `scripts/verify-contract.mjs:150` 还把路径形态写成了断言。两套不能同时成立；本面板按路径形态交付，代码对两种数据形态都兼容，最终清单形态由 p1 决定。

## 2. 只走宿主暴露的 /api

| 方法 | 路径 | 用途 | 失败语义 |
|---|---|---|---|
| GET | `/api/access/routes` | 快照 `{ target, key, stats, routes[] }` | 404 / 非 JSON → 提示"当前页面不在网关入口下" |
| GET | `/api/access/routes?probe=1` | 快照 + `selection`（与 `/go` 同一个 `selectFastest`） | 探针失败只标红，不阻塞列表 |
| POST | `/api/access/routes` | 开关线路，body `{ id, enabled }` | 404/405/501 → `TOGGLE_UNSUPPORTED`，开关自动降级为只读 |

- 请求一律带 `cache: no-store`、`credentials: same-origin` 与 `AbortController` 超时（2.5 s，探测 4 s）。
- 面板**不新增全局状态**：快照、探测结果、busy、toast、打开的详情全在组件 `useState/useRef` 里；模块作用域只有常量与纯函数。
- 轮询：仅面板挂载期间，15 s 一次，`document.hidden` 时跳过（与网关 `cache.pollTtlMs = 3000` 的去重窗口对齐，不制造额外请求）。

`POST` 目前**网关侧还没有实现**（`lib/gateway.js` 只挂了 `pathname === /api/access/routes` 的 GET 分支）。
面板为此做了三件事：先按契约尝试、见到 404/405 立刻置只读、把原因写在错误条上。**p2 补上 POST 后开关自动生效，面板不用改。**

## 3. 卡片字段（与 p1 `CARD_FIELDS` 对齐）

`id / title / kind / up / detail / enabled / latencyMs / probeError / public / addressDynamic / needsProxy / requires / entryUrl / probeUrl / selected`

- `public`、`addressDynamic`、`requires` 取自客户端的 `ROUTE_META` 表（网关的 `/api` 只回 id/title/enabled/probe/entry/status），
  该表与 `lib/index.js` 的 `PROVIDERS` 逐行对应；第三方线路回落"自定义线路"。
- 兼容两种数据源：网关的短字段 `probe/entry` 与 `AccessRoute` 的方法 `probeUrl()/entryUrl()`（见 `urlField()`）。
- `publicCount` 统计所有公网线路（p1 契约）；`publicEnabledCount` 只算开着的，供风险横幅使用。

## 4. 一键测速并选路

与 `/go` 同逻辑、同函数：面板打 `?probe=1`，服务端跑 `selectFastest()`（先成功优先、再按延迟升序）。
宿主若只回 `routes[].latencyMs`（旧版本），客户端用 `pickFastest()` 兜底算出同一个结论。
结果条给出"最快：<线路>（<延迟>）"与"打开最快线路"。

## 5. 公网红线

- 任一公网线路开着 → 顶部红条"有 N 条线路正在对公网开放"，带"一键关闭"（逐条 `POST enabled: false`）。
- 每条公网卡片内红字：外网任何人都能访问，只靠访问钥匙拦截。
- 公网线路 + 未配置钥匙：`riskOf().needsKey` 为真（与 p1 的 `CFG_PUBLIC_NEEDS_KEY` 校验同义）。
- 开关接口不可用时按钮置灰并说明原因，不会假装关闭。

## 6. 窄屏（< 1024px 触屏）

`layoutFor(width, coarse)`：`width < 1024 && matchMedia("(pointer: coarse)")` → `sheet`，否则 `panel`。同一个详情组件换容器：

| | sheet（窄屏触控） | panel（桌面） |
|---|---|---|
| 容器 | `position: fixed; bottom: 0`，圆角 `16px 16px 0 0`，`max-height: 88vh` | 居中对话框 `min(460px, 100vw - 48px)` |
| 动效 | `translateY(100%) → 0`，`cubic-bezier(.22,.61,.36,1)` | 轻微 scale + fade |
| 手势位 | 顶部 36×4 拖动条（视觉锚点） | 无 |
| 安全区 | `padding-bottom: calc(16px + env(safe-area-inset-bottom))` | 普通内边距 |
| 关闭 | 遮罩点击 / Esc / 关闭按钮 | 同左 |

不重写会话界面，也不做第二套布局：卡片列表始终一列，只有内边距与详情容器不同。

（`dsh-web-mobile` 未安装在本机 profile：`profiles/desktop/package.json` 声明了 `dsh-web-mobile@^3.3.6`，但 node_modules 里没有实体，
所以这里按项目里既有的移动适配约定——底部 sheet + safe-area + 触控判定——实现，没有可对比的源码。）

## 7. 二维码（零依赖）

`qrMatrix(text)`：byte 模式、EC 等级 M、版本 1–10 自动、8 个 mask 按规范罚分择优，输出 SVG path（`qrSvgPath`），静区 2 模块由渲染层补齐。

正确性证据（两级）：

1. `verify-client.mjs`：RS 纠错对齐 QR 规范样例（HELLO WORLD / 1-M → `[196,35,39,119,235,215,231,226,93,23]`）、综合式自校验、
   格式信息 BCH（M + mask0 = `0x5412`）、版本信息 BCH（v7 = `0x07c94`）、矩阵尺寸/定位符/时序/格式位读回。
2. `crosscheck-qr.mjs`：拉 `qrcode-generator@1.4.4` 在 vm 里跑，按参考实现选中的 mask 重新生成我方矩阵，
   5 条样例（v2/v3）逐格 diff = 0 —— 位流、纠错块、交织、功能图案、数据落点与独立实现完全一致。

## 8. 未做 / 已知边界

- 开关要等 p2 的 `POST /api/access/routes`；现在只读 + 明确提示。
- `dsh-web-mobile` 未安装，sheet 细节按项目约定实现（见第 6 节末段）。
- 未做"打开页面时自动跑一次探测"：首屏优先出列表，测速由用户点（省一次全线路 RTT）。
## 9. 一键连接（p7：Tailscale / Cloudflare）

面板在测速条与线路卡片之间多两个区块：**Tailscale 一键连接**、**Cloudflare 一键连接**。

### 9.1 宿主契约（p2/p5 待实现）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/access/connect` | `{ providers: { tailscale: State, cloudflare: State } }` |
| POST | `/api/access/connect` | body `{ kind, action }`，`action ∈ login \| cancel \| logout \| refresh`，返回同一形状 |

`State = { state, detail, authUrl, authExpiresAt, installUrl, version }`，
`state ∈ unknown | not-installed | needs-login | authorizing | ready | error`（REQUIREMENTS §10.1 的状态机）。

- 面板**只读这份状态**：装没装、登没登、授权链接、超时时间都由宿主给，客户端不跑任何 CLI。
- 404/405 时置只读并写明「宿主还没有提供一键连接接口」，与开关接口的降级方式一致。
- 授权中：**1 s 倒计时重渲染 + 2 s 轮询状态**（`10.2/`10.3 的轮询节奏），授权超时按 `authExpiresAt` 显示，缺这个字段时用 TTL 兜底（Tailscale 5 min / Cloudflare 10 min）。

### 9.2 状态 → 界面

| state | 色调 | 状态徽标 | 主按钮 |
|---|---|---|---|
| unknown | 灰 | 未检测 | 检测状态 |
| not-installed | 灰（安装页可用） | 未安装 | 未安装，先去下载（打开安装页） |
| needs-login | 亮（主色描边 + 主按钮） | 未登录 | 打开浏览器登录 X（会弹出浏览器） |
| authorizing | 主色 | 授权中 | 我已登录，刷新状态 +「取消授权」（二次确认） |
| ready | 绿点 | 已连接 | 退出登录（二次确认）+ 延迟 xx ms |
| error | 红字 | 出错 | 重试（错误原因直接显示在下面一行） |

### 9.3 授权链接：复制 + 二维码 + 直接点

- `authUrl` 渲染成真链接（`target=_blank rel=noopener`），手机上点一下就能继续登录；
- 「复制授权链接」走 `navigator.clipboard`（降级 textarea + execCommand），复制成功弹 toast；
- 「二维码」把授权链接画成 QR（复用 `7` 的编码器，电脑上显示、手机扫），窄屏时 QR 更大（200px）；
- 只有宿主给的 `http(s)` 链接会被接受，`javascript:` 之类一律丢弃（单测覆盖）。

### 9.4 自动刷新与提示

授权从 `authorizing` 变成 `ready` 时（`connectTransition` 判定），面板立刻：

1. 重新拉线路表；
2. 跑一次探测（与 /go 同一逻辑）；
3. 弹提示「已切换到 <线路标题>（<xx> ms）」——延迟取自刚探测出来的那张卡片。

同时 `error` 与 `needs-login` 也各有独立迁移（`failed` / `cancelled`），不会把「取消授权」误报成成功。

### 9.5 二次确认与文案约束

- `needsConfirm(action)`：只有 `logout` 与 `cancel` 为真；点击后不直接发请求，先在区块内展开红色确认条（「确认退出登录？退出后手机将无法再经这条线路进入。」/「确认取消授权？已启动的临时监听/进程会被一起清掉。」），点「确认」才真正 `POST`，点「算了」清除。
- 所有会打开浏览器的按钮文案都写明「（会弹出浏览器）」；插件自己绝不弹浏览器（`10.4` 第 1、4 条）。
- 授权全程可取消；取消后宿主负责清掉半启动的进程/监听（面板只发 `cancel`）。

### 9.6 窄屏

两个区块和线路卡片同处一列，不另起布局；授权二维码在窄屏放大到 200px，确认条与按钮全部换行堆叠，
`env(safe-area-inset-bottom)` 由面板容器的 padding 统一兜住（见第 6 节）。

### 9.7 验证（scripts/verify-client.mjs 里的一键连接用例）

- 状态归一化：缺接口/垃圾数据 → `unknown`；非 `http(s)` 的 `authUrl` 丢弃；`authorizing` 缺 `authExpiresAt` 时按 TTL 兜底。
- 五个状态的色调/徽标/主按钮/文案；`needsConfirm` 只对 logout / cancel 为真；倒计时 `5:00` / `1:05` / `0:00`。
- `connectTransition`：授权中 → 已连接 / 出错 / 回到未登录，四种迁移都有断言。
- `/api` 契约：GET 与 POST body、405 → `CONNECT_UNSUPPORTED`、缺 `providers` → `BAD_PAYLOAD`。
- 真渲染两个分支：授权中（授权链接 anchor + 二维码 svg + `剩余 2:00`）与已连接（`延迟 42ms` + 退出登录二次确认 + CLI 版本）。

## 10. 首次引导与入口卡片（p9）

### 10.1 首屏：局域网二维码

面板最上面永远是「现在就能用：局域网」卡片：二维码 + 地址 + 复制 + 二维码浮层 + 打开，并写明**手机在同一 Wi-Fi 扫码即用**。

地址来源按优先级：

1. `lan` 线路自己给的入口（`entryUrl()`，带一次性交接令牌）→ 徽标「局域网已启用」；
2. 宿主在 `/api/access/routes` 里带的 `snapshot.lan.ip` + `snapshot.gateway.port` → 徽标「同 Wi-Fi」；
3. 都没有时退回 `http://127.0.0.1:<port>/`（缺省端口 41790）→ 徽标「仅本机」，并红字提示「还没读到局域网 IP」。

`snapshot.gateway = { host, port }` 与 `snapshot.lan = { ip }` 是给 p2 的**新增字段**：现在 `/api` 只回 `target.port`（那是 DSH 的端口，不是网关自己的），没有局域网 IPv4。

### 10.2 三个通道卡片（未启用任何通道时）

`entryPlan(...).showGuide === true`（没有任何非 lan 的可用入口）时，在首屏下面出现三张卡片：

| 通道 | 一键连接 | 安装页 | 备注 |
|---|---|---|---|
| Tailscale | 复用 §9 的状态机按钮（未装 / 未登录 / 授权中 / 已连接 / 出错） | tailscale.com/download | 地址固定 |
| Cloudflare | 同上 | cloudflare 官方下载页 | 地址每次启动会变 |
| VPS / 自建反代 | 没有一键（要填 `routes.frp.server/token`），点了给配置指引 | frp releases | 需要自己的固定 IP |

### 10.3 入口卡片（已启用线路）

`entryPlan(...).entries`：只收「已启用 + 在线 + 有地址」的非 lan 线路，`sortEntries` 排序规则 —— **能用的在前 → 延迟升序 → 没有延迟的垫底 → 同延迟按 id**（可复现）。

每张卡片给：地址（可复制 / 二维码 / 打开）、延迟、稳定性徽标、依赖说明：

- `地址会变`（`addressDynamic`，红）：Cloudflare Quick Tunnel；
- `公网固定`：公网 + 地址不变；
- `需开代理`（`needsProxy`）：Tailnet 直连 —— 不是公网，但要装客户端/VPN；
- `内网`：其余；
- 依赖 `requires` 列出 `tailscale` / `cloudflared` / `frpc` 等。

### 10.4 失效线路

`entryPlan(...).dead`：已启用但没在线或没地址的线路，虚线灰卡 + 原因（`probeError` 优先，其次 `status().detail`）+ 两个动作：**重试**（重跑选路探测）、**查看日志**。

日志走新契约 `GET /api/access/logs?route=<id>&limit=<n>`（`text/plain` 尾巴），浮层里显示、可复制、可重读；
接口还没有时（404/405）显示 `LOGS_UNSUPPORTED` 并注明「p2 待实现」，不会假装有日志。

### 10.5 窄屏

首屏二维码在 sheet 下放大到 168px；入口二维码与日志都复用同一个 `Overlay`（窄屏 = 底部 sheet，桌面 = 居中弹层），
通道卡片与入口卡片均为单列堆叠，与 §6 的布局约定一致。

### 10.6 验证

`scripts/verify-client.mjs` 里 p9 的 11 项：`lanEntryOf` 三条地址来源、`entryPlan` 排序与失效区、`sortEntries` 全序、`entryAnnotation` 四种稳定性、
`channelChoices` 三卡与 VPS 配置态、`logUrlFor`、`createLogApi`（GET + 404 归一）、以及两个真渲染分支（首屏二维码 + 三卡；入口 + 失效区 + 排序顺序断言）。
## 11. 安装引导与交付网址（p12）

### 11.1 安装引导卡（未安装时）

通道处于 `not-installed`（或主按钮动作是 `install`）时，那张卡片换成安装引导，**不再显示部署按钮**：

- provider 名 + 一句话「这台机器上还没装 X」；
- **官方下载页**按钮（`installUrl`）；
- **看安装命令**：展开后列出 Windows / macOS / Linux 三条命令（当前系统排最前，每条带「复制」）；
- **装好后回来点我**：同时刷新线路表与连接状态，装好后状态自动变亮；
- 底部固定说明「装在这台跑 DSH 的机器上，不是手机上」。

命令表（`INSTALL_COMMANDS`）：

| 通道 | Windows | macOS | Linux |
|---|---|---|---|
| Tailscale | `winget install --id Tailscale.Tailscale -e` | `brew install --cask tailscale` | `curl -fsSL https://tailscale.com/install.sh \| sh` |
| Cloudflare | `winget install --id Cloudflare.cloudflared -e` | `brew install cloudflared` | 官方 release 二进制 + chmod |
| VPS / frp | `scoop install frp` | `brew install frpc` | 官方 release tarball |

平台识别：优先用浏览器 UA（`detectOs`）；手机浏览器只是用来复制命令，装还是在宿主机器上。

### 11.2 交付网址卡（已连上之后）

入口卡片按交付规格重做：

- **大号等宽网址**（`code`，桌面 15px / 窄屏 14px，`break-all`），整块浅底；
- 四个动作：**复制网址 / 二维码 / 打开 / 加到主屏**；
- 依赖提示（`DEP_HINTS`）：Tailnet「手机需要装 Tailscale 并登录同一账号」、Cloudflare「不用账号但地址每次启动会变」、frp「走你自己的 VPS，最稳」；
- 代理提示：域名命中 `trycloudflare.com` 时追加红字「国内直连可能被 DNS 污染，建议开代理」；
- 稳定性：`固定` / `会自动更新`（`addressDynamic`）；
- **加到主屏**步骤按设备给：iOS「分享 → 添加到主屏幕」、Android「⋮ → 添加到主屏幕」、桌面给通用两条；
- 二维码宽度：sheet 240px、桌面 200px（手机上一屏内可见）。

### 11.3 部署中：进度 + 取消

宿主在路由 payload 里带 `deploy: { stage, detail, cancelable }` 时，卡片显示四阶段进度：

| stage | 文案 |
|---|---|
| `downloading` | 下载中… |
| `awaiting-auth` | 等待授权（detail） |
| `starting` | 启动中… |
| `probing` | 探测中… |

`cancelable !== false` 时给「取消部署」→ `POST /api/access/deploy { route, action: 'cancel' }`；
404/405 → `DEPLOY_UNSUPPORTED`，按钮提示原因而不是静默失败。

### 11.4 失败：一句人话 + 详情

`failureLine()` 把错误码翻成人话，原文只放在「详情」里：

| 输入 | 一句人话 |
|---|---|
| `RATE_LIMITED` / 429 / too many requests | Cloudflare 限流，1–2 分钟后自动重试 |
| `ROUTE_DEP_MISSING` | 这台机器还没装好依赖，先按上面的安装指引装一下 |
| `ROUTE_CHILD_EXIT` | 进程起来后立刻退出了，点「详情」看最后几行 |
| `ROUTE_TIMEOUT` | 等了 30 秒还没拿到地址，点重试 |
| DNS / ENOTFOUND | DNS 解析不到，国内可能被污染；开代理或改用 Tailscale |
| ECONNREFUSED / timeout | 连不上，可能是线路没起或网络抖动，点重试 |
| 其他 | 这次没起来：点重试；连续失败就看详情 |

失效卡与入口卡都遵循「一句人话 + 详情按钮（等宽 `<pre>`）」这一种呈现，不再直接糊原始报错。

### 11.5 新增宿主契约（p2 待补）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/access/deploy` | `{ jobs: { [routeId]: { stage, detail, cancelable, startedAt } } }` |
| POST | `/api/access/deploy` | `{ route, action: 'cancel' }` |

路由 payload 可带：`deploy: { stage, detail, cancelable }`、`failureCode: string`（如 `RATE_LIMITED` / `ROUTE_DEP_MISSING`）。缺失时面板按 unknown 处理，不报错。

### 11.6 验证

`scripts/verify-client.mjs` 里 p12 的 9 项：`detectOs`/`hostPlatform`、`installGuideFor`（三平台顺序与文案）、`deployProgress` 四阶段、
`failureLine` 五类文案、`deliveryCard`（host/稳定性/代理提示/加到主屏/qrWidth）、`entryPlan` 带 deploy+failure+delivery、
`createDeployApi`（POST body + 405 归一），以及两个真渲染分支：未安装通道的安装引导（且不出现部署按钮）、交付网址卡 + 失效一句人话。
## 12. 客户端拆分（p15，已被 §13 覆盖）

### 12.1 结论先行

宿主 loader **支持** `client.<name>.js` 子模块，所以按 loader 约定拆成 4 个文件：

| 文件 | 行数 | 内容 | 加载方式 |
|---|---|---|---|
| `client/index.js` | 136 | 入口：注册 shell 插件、懒加载三个 chunk、装配面板、挂 `settings.section` | 包入口 `exports['./client']` |
| `client.panel.js` | 2192 | 面板主体：纯函数 + React 组件，`createPanel({ React, styles, qr })` | `require.async('./client.panel.js')` |
| `client.qr.js` | 416 | 零依赖二维码编码器（纯数学） | `require.async('./client.qr.js')` |
| `client.styles.js` | 33 | 设计令牌与版式常量 | `require.async('./client.styles.js')` |

三个 chunk 都放在**包根目录**并匹配 `client.<name>.js`，`package.json` 的 `files` 已显式列上（否则发包会漏掉，面板会显示「子模块没加载上」）。

### 12.2 实测依据（本机跑着的那份 DSH）

```
$ curl -s -o /dev/null -w '%{http_code} %{size_download}' \
    http://127.0.0.1:11477/plugins/dsh-plugin-weixin/client.card.js
200 224912
```

1. `dsh-plugin-weixin` 的 chunk 源码在包里是 `src/client.card.js`，loader 却把它发布在 **`/plugins/<包名>/client.card.js`**（根映射），返回 200 且内容是 loader 记录格式 —— 「包内 chunk → `/plugins/<id>/client.<name>.js`」这条路径成立，文件名必须匹配 `client.<name>.js`。
2. 同一个插件的入口在运行时**直接调用** `require.async('./client.card.js')`（该文件在生产环境就是这么跑的），说明 loader 注入的 `require` 带 `.async`，不需要构建期改写。
3. 面板所需的 React 由入口 `require('react')` 传入；chunk 之间**不互相 require**（避开 weixin 注释里提到的 materialization cycle）。
4. 反例留存：`/plugins/dsh-plugin-weixin/client.js` 与 `/plugins/dsh-live-speed/client.js` 都是 404 —— 入口 URL 不是这个形状，所以本包入口仍在 `client/index.js`（`dsh.client.inject` 与 `cordis.patch.yml` 的 `client` 字段保持不变）。

### 12.3 装配方式

```js
Promise.all([require.async('./client.styles.js'), require.async('./client.qr.js')])
  .then(() => require.async('./client.panel.js'))
  .then((panel) => panel.createPanel({ React, styles, qr }))
```

- `SectionShell` 是挂到 `settings.section` 的外壳：chunk 到齐前显示「正在加载远程访问面板…」，失败时把原因与**缺哪个文件**写进一行红字（不白屏）。
- 宿主没有 `require.async` 时错误码 `CHUNK_LOADER_MISSING`，同样是那行红字，不会静默空白。
- 面板依赖全部走 `deps`（`React` / `styles.C` / `qr.qrMatrix` / `qr.qrSvgPath`），与 `dsh-plugin-weixin` 的 `createCardModule(deps)` 同一套做法。

### 12.4 验证

- `scripts/client-module.mjs` 升级成 **loader 模拟器**：`require.async` 从磁盘取 chunk、在同一 vm 沙盒里执行、用 `chunk` 字段核对注册名、返回 `module.exports`；`loadBundle()` 把入口 + 三个 chunk 合成一份命名空间给测试用。
- `scripts/verify-client.mjs` **67 项全绿**（6 个真渲染分支改成 async 后仍逐项断言）。
- `scripts/crosscheck-qr.mjs` 5/5、**逐格 diff = 0**：二维码搬进独立 chunk 后与 `qrcode-generator@1.4.4` 仍逐格一致。
- `scripts/verify-contract.mjs` **20/20**（改用同一套 loader 模拟器装载整包）。

### 12.5 已知边界

- 本机没有装一份「用本包自己的 chunk」的实例，`require.async` 的真实网络行为只能以 weixin 的实机 200 + 运行期调用为证据；若某个版本 loader 不再暴露 `.async`，面板显示 `CHUNK_LOADER_MISSING` 而不是崩溃。
- chunk 不参与 ESM 静态导入：`import('./client.qr.js')` 在本包不可用（文件是 loader 记录格式），测试与宿主都走 `require.async`。
- `client.panel.js` 2192 行仍偏大；继续拆（例如 `client.entries.js` / `client.connect.js`）用同一套机制即可，机制已验证可用。
## 14. 渲染层再拆（p21，落地 §13.5 的下一步）

`client.panel.js` 从 t22 的 1362 行降到 **1043 行**：四个职责块迁出成独立 chunk，每块都是「读 ctx 的纯渲染函数」，chunk 之间零 require。

| 文件 | 行数 | 职责 |
|---|---|---|
| `client.panel.cards.js` | 205 | 入口卡 / 失效卡 / 线路卡三块渲染 |
| `client.panel.connect.js` | 196 | 一键连接行与区块（六态徽标、授权链接、倒计时、确认条） |
| `client.panel.onboard.js` | 172 | 首屏局域网二维码 + 三张通道引导卡（含安装命令） |
| `client.panel.deploy.js` | 70 | 部署进度行、失败一句人话行、详情 pre |
| `client.panel.js` | 1043 | 纯函数 + 组件状态/事件 + 装配 |

装配单向：entry → styles/qr/sheet → connect/cards(视图模型) → panel.deploy → panel.cards(deploy) → panel.onboard → panel.connect → panel。

### 14.1 ctx 约定

面板渲染时构造 `makeCtx()`，把 h / C / UI 原语 / 数据（plan、model、connect）/ 回调（copyText、actConnect、cancelDeploy）/ 只读标量（busy、detailOpen、nowMs）一次性交给渲染块；每块 prelude 只声明自己用到的键。渲染块看不到面板闭包、也不持有状态；deploy chunk 由 cards chunk 通过 deps 注入（`createCardsRender({ deploy })`），仍然没有跨 chunk require。

### 14.2 ≤500 行没达成的说明（诚实记录）

任务基线是「2192 → ≤500」，但 t22 已迁出视图模型/状态机，本轮开工时 panel 是 1362 行。拆完渲染层后剩 1043 行，构成：纯函数约 305 行、RemoteAccessSection 状态与事件处理约 350 行、makeCtx 65 行、渲染装配 120 行、导出 70 行。任务要求「panel 保留纯函数与装配」，这三块正是留下的，所以 ≤500 需要再拆一层把状态/事件抽成 `client.panel.state.js`（hooks 工厂）——不在任务列出的四个文件里，本轮未做。
## 15. 面板再瘦身（p22）

`client.panel.js` **1362 → 783 行**（目标 ≤800 ✔）。这一轮没有继续搬 JSX（t25 已搬完），而是把面板里剩下的两块「非渲染职责」按归属迁走：

| 迁出内容 | 去处 | 理由 |
|---|---|---|
| `buildPanelModel` / `riskOf` / `selectionFrom` / `pickFastest` / `selectionSummary` / `copyTargetFor` / `describeError` / `metaOf` / `callMaybe` / `describeRouteKind` / `urlField` + `CARD_FIELDS` / `ROUTE_META` | `client.cards.js` | 它们是线路卡片的视图模型，和 `entryPlan` / `deliveryCard` 同一层 |
| `createApi` / `defaultFetch` / `writeClipboard` | `client.api.js`（新 chunk，139 行） | 宿主 `/api` 客户端层，和渲染无关 |

面板只剩：id 常量、deps 绑定、`RemoteAccessSection` 的状态与事件、`makeCtx`、渲染装配、导出。

### 15.1 关于「给测试加浅渲染展开」

没有加，也不需要：t25 定的渲染块是「读 ctx 的纯函数」（`guideBlock(ctx)`），面板直接调用并把 JSX 收进变量，测试仍然读同一棵元素树。这一轮同样保持 67 项断言零改动。

### 15.2 现状（13 个客户端文件，gzip 45.3 KB）

| 文件 | 行数 | 职责 |
|---|---|---|
| `client/index.js` | 176 | loader 入口：10 个 chunk 的装配顺序 + `SectionShell` + `apply` |
| `client.styles.js` | 33 | 设计令牌 |
| `client.api.js` | 139 | 宿主 /api 客户端层 |
| `client.qr.js` | 416 | 零依赖二维码 |
| `client.sheet.js` | 230 | sheet 容器 + UI 原语 + 视口 |
| `client.connect.js` | 300 | 授权状态机 |
| `client.cards.js` | 669 | 视图模型（含 `buildPanelModel`）+ 入口/交付/安装引导 |
| `client.panel.deploy.js` | 70 | 部署进度 / 失败人话 / 详情 |
| `client.panel.cards.js` | 205 | 入口卡 / 失效卡 / 线路卡渲染 |
| `client.panel.onboard.js` | 172 | 首屏二维码 + 三张通道卡 |
| `client.panel.connect.js` | 196 | 一键连接行与区块渲染 |
| `client.panel.js` | 783 | 面板状态/事件 + 装配 |

全量 gzip（含入口）：**45.3 KB**（目标 ≤60 KB）。

### 15.3 验证

| 命令 | 结果 |
|---|---|
| `node --check` ×12 | 全 OK |
| `node scripts/verify-client.mjs` | **67 passed / 0 failed** |
| `node scripts/crosscheck-qr.mjs` | 5/5，逐格 diff = 0 |
| `node scripts/verify-contract.mjs` | **20/20** |

### 14.3 验证

| 命令 | 结果 |
|---|---|
| `node --check` ×11 | 全 OK |
| `node scripts/verify-client.mjs` | **67 passed / 0 failed** |
| `node scripts/crosscheck-qr.mjs` | 5/5，逐格 diff = 0 |
| `node scripts/verify-contract.mjs` | **20/20** |
## 13. 客户端多文件拆分（p18，覆盖 §12）

### 13.0 loader 能力结论（先验后拆）

- **结论：支持多份子模块。** 已装插件 `dsh-plugin-weixin` 的 chunk 源码在包内 `src/client.card.js`，运行中的 DSH 以 `200 224912 B` 返回 `/plugins/dsh-plugin-weixin/client.card.js` —— 说明 loader 按 `client.<name>.js` 把包内任意 chunk 发布到包根 URL，并逐个 materialize。
- **相对加载：支持，但只认 `require.async('./client.<name>.js')`。** 同一插件入口在运行期就是这么调的（生产文件原文如此），所以不需要构建期改写；入口自己 `require('react')`，chunk 拿到的是同一个模块实例。
- **普通 `import()`：不作为本包的加载方式。** chunk 是 loader 记录格式（`window.__ModuleLoader__.load({ id, chunk, factory })`），不是 ESM 模块，`import()` 拿不到导出。测试里的 `loadBundle()` 因此实现了 `require.async` 的磁盘版模拟。
- **入口 URL 形状**：`/plugins/<id>/client.js` 是 404，所以入口仍放 `client/index.js`（`dsh.client.inject` 与 `cordis.patch.yml` 的 `client` 字段未动）。

### 13.1 文件与体积（实测 `gzip -9`）

| 文件 | 行数 | gzip | 职责 |
|---|---|---|---|
| `client/index.js` | 145 | 2.6 KB | loader 入口：6 个 chunk 的装载顺序、`SectionShell`、`apply`/`mount` |
| `client.styles.js` | 33 | 0.7 KB | 设计令牌与版式常量 |
| `client.qr.js` | 416 | 4.4 KB | 零依赖二维码编码器 + SVG path |
| `client.sheet.js` | 230 | 3.2 KB | 窄屏 sheet 容器（`Overlay`）与 UI 原语、视口钩子、`layoutFor`/`formatLatency` |
| `client.connect.js` | 300 | 4.5 KB | Tailscale/Cloudflare 授权：状态机、倒计时、二次确认、连接 API |
| `client.cards.js` | 475 | 7.0 KB | 线路/入口/交付/失效卡片的视图模型与安装引导、日志与部署 API |
| `client.panel.js` | 1362 | 15.4 KB | 面板编排：状态、事件处理、组合渲染、对外导出 |
| **合计** | **2961** | **37.8 KB** | 目标 ≤60 KB gzip ✔ |

入口 145 行（目标 ≤300 ✔）；最重的 `client.panel.js` 从 2192 降到 1362 行。

### 13.2 依赖方向（单向，无环）

```
client.styles.js ─┐
client.qr.js ─────┼→ client.sheet.js → client.connect.js → client.cards.js → client.panel.js → client/index.js
                  └───────────────────────────────────────────────────────┘
```

- 每个 chunk 导出 `createX(deps)`，依赖**从 deps 流入**，chunk 之间零 `require`（避开 weixin 注释里提到的 materialization cycle）。
- 装配顺序即上图：入口一次性按序 `require.async`，再 `createUi → createConnect → createCards → createPanel` 逐层装配。
- 上下层契约（`deps`）：`styles.C`、`qr.qrMatrix/qrSvgPath`、`ui.{Dot/Pill/Btn/Toggle/Overlay/QrCode/layoutFor/formatLatency}`、`connect.{状态机 + 连接 API}`、`cards.{入口/交付/安装引导/日志/部署}`。

### 13.3 失败可见

- 宿主无 `require.async` → `CHUNK_LOADER_MISSING`；某个 chunk 404 → 一行红字说明缺哪个文件；均不白屏。
- `SectionShell` 在 chunk 到齐前显示「正在加载远程访问面板…」。

### 13.4 验证

| 命令 | 结果 |
|---|---|
| `node --check` ×7 | 全 OK |
| `node scripts/verify-client.mjs` | **67 passed / 0 failed**（含 6 个真渲染分支） |
| `node scripts/crosscheck-qr.mjs` | 5/5，**逐格 diff = 0** |
| `node scripts/verify-contract.mjs` | **20/20** |

### 13.5 还可以继续拆

`client.panel.js` 1362 行里约 900 行是 `RemoteAccessSection` 的内联 JSX（首屏引导、通道卡、入口卡、失效区、一键连接块、日志浮层）。下一步可把这些渲染块抽成 `client.render.js`（props 驱动组件），面板本体就会降到 ~400 行；机制已验证，只是需要同时给测试加一层「浅渲染展开函数组件」的能力（现在的断言会直接读组件树里的字符串）。