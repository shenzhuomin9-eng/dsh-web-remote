# 安装引导与一键部署 → 交付网址（p11）

> 对应 REQUIREMENTS **第 12 节**（v0.4）。实现：`lib/install.js`（便携安装）+ `lib/deploy.js`（部署管线）+ `lib/gateway.js` 的 `/api/access/deploy*`。
> 自测：`node test/deploy-selftest.mjs`（18 项）。零 npm 依赖。

---

## 0. 一句话

用户想要的不是"配置成功"，是**一个能加到主屏的网址**。所以每条外部线路统一走：

```
未安装 ─(能免安装就免安装)─→ 授权(需要才做) ─→ 起线路 ─→ 探测可达 ─→ 交付 {url, qr, dependency, stable, nextStep}
```

一次 `POST /api/access/deploy {"routeId":"cloudflare"}` 就把这五步跑完；跑不动的那一步会返回**可执行的下一步**，不是错误码。

---

## 1. 安装环节的边界（12.1）

| provider | 能否免安装 | 插件做法 | 会不会提权 |
|---|---|---|---|
| **cloudflared** | ✅ 单文件二进制 | 从官方 release 下到 `$DSH_HOME/bin`，校验后直接用 | 不会（ 号见下） |
| **Tailscale** | ❌ 需要安装器 + 系统服务 | 只给官方下载页 + 平台安装命令，装好后接管 `up/serve/funnel` | **绝不** |
| **frp / VPS** | 视用户 | 不下载任何第三方二进制，只给配置片段与启动命令 | 不会 |

`+` cloudflared 的便携安装同样不写系统目录、不注册服务、不请求管理员：

- 目标目录：`$DSH_HOME/bin`（`DSH_HOME` 默认 `~/.dsh`），可用 `DSH_ACCESS_CONSOLE_BIN_DIR` 覆盖；
- 只写两个文件：`<bin>.part`（落地中）与最终二进制（`chmod 0755`）；
- 失败清理：写不进目录 → 删 `.part` 并回 `INSTALL_PERMISSION_DENIED`；跑不起来 → 删掉最终文件并回 `INSTALL_NOT_EXECUTABLE`；
- 与 `lib/auth.js` 的探测目录是同一个（`lib/index.js` 里 `installDir()` 同时传给 auth 与 deploy），所以装完立刻能被认出来。

---

## 2. 下载白名单（12.1 最后一段）

### 2.1 域名表

| 域名 | 角色 | 是否可作为下载入口 |
|---|---|---|
| `github.com` | release 页面与 `/releases/latest/download/…` 跳板 | ✅ **仅限** `/cloudflare/cloudflared/releases/` 前缀 |
| `objects.githubusercontent.com` | GitHub 302 之后的资产 CDN | 仅作为**重定向目标** |
| `release-assets.githubusercontent.com` | 新版资产 CDN | 仅作为**重定向目标** |
| `pkgs.tailscale.com` | Tailscale 官方包 | 白名单内（只用于引导链接，不做自动下载） |
| `tailscale.com` | 官方下载页/安装脚本 | 白名单内（引导用） |

校验实现：`install.js#assertOfficialUrl()`

1. 协议必须是 `https:`（生产路径永远只生成 https）；
2. 主机必须在白名单里，否则 `INSTALL_HOST_DENIED`；
3. `github.com` 的路径必须以 `/cloudflare/cloudflared/releases/` 开头，否则 `INSTALL_PATH_DENIED`；
4. **每一跳重定向都重新过一遍 1–3**，最多 5 跳（`INSTALL_TOO_MANY_REDIRECTS`）；
5. 资产 URL 由宿主按 `platform/arch` **自己拼**（`assetFor()`），请求体里的任何 URL 字段都不采纳——这是防 SSRF 的关键：面板无法让网关去下任意地址。

### 2.2 资产表

| 平台 | 资产 | 形态 |
|---|---|---|
| win32 x64 / arm64 | `cloudflared-windows-amd64.exe` | 直接可执行 |
| win32 ia32 | `cloudflared-windows-386.exe` | 直接可执行 |
| linux x64 / arm64 / arm / ia32 | `cloudflared-linux-<arch>` | 直接可执行 |
| darwin x64 / arm64 | `cloudflared-darwin-<arch>.tgz` | 最小 ustar 读取器解开单个 `cloudflared`（`extractFromTarGz()`，纯 `zlib`，不引依赖） |

> 表里没有的平台（例如 riscv、freebsd）→ `INSTALL_UNSUPPORTED` + 官方安装命令，不猜。

### 2.3 下载前必须确认（12.1「显示目标 URL 与大小，用户确认后才下载」）

`planInstall()` 先做一次 HEAD：

```json
{
  "provider": "cloudflare", "supported": true, "method": "portable",
  "url": "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe",
  "asset": "cloudflared-windows-amd64.exe", "binary": "cloudflared.exe",
  "dir": "C:\\Users\\me\\.dsh\\bin", "target": "C:\\Users\\me\\.dsh\\bin\\cloudflared.exe",
  "sizeBytes": 20345678, "minBytes": 4194304, "maxBytes": 209715200,
  "whitelist": ["github.com", "objects.githubusercontent.com", "..."],
  "note": "下载到 …\\bin，不写系统目录、不提权；可用 DSH_ACCESS_CONSOLE_BIN_DIR 换位置。"
}
```

面板展示 `url` + `sizeBytes`；只有 `confirmDownload: true`（或 `confirm: true`）才会真的下载，否则返回 `INSTALL_CONFIRM_REQUIRED`（**download 调用 0 次**，有测试断言）。

### 2.4 下载后校验（三道）

| 校验 | 判据 | 失败码 |
|---|---|---|
| 大小 | 实际字节与 `content-length` 差 > 4 KiB，或 < `minBytes`（默认 4 MiB） | `INSTALL_SIZE_INVALID` |
| 可执行 | 跑 `<bin> --version` 能拿到版本串 | `INSTALL_NOT_EXECUTABLE`（并删文件） |
| 上限 | 单次下载 ≤ `maxBytes`（200 MiB），超出即中止 | `INSTALL_TOO_LARGE` |

> 官方没有给这两个资产发布稳定校验和，所以**不假装有 checksum**：这里用「大小 + 真实执行」两道实证校验，并把风险写进本文件。

---

## 3. 一键部署管线（12.2）

### 3.1 阶段（面板只认这四个 stage）

| stage | 面板文案 | 这一步在做什么 |
|---|---|---|
| `downloading` | 下载中 / 安装中 | 探测依赖；缺 cloudflared 且已确认 → 下载 + 校验 |
| `awaiting-auth` | 等待授权 | 只有 tailscale 与 named tunnel 会进这一步（quick tunnel 不需要登录） |
| `starting` | 启动中 | `route.start()`（quick tunnel 起 cloudflared；tailnet 执行 `serve`/`funnel`） |
| `probing` | 探测中 | 打 `route.probeUrl()`，最多 6 次 × 1.5 s（quick tunnel 的 DNS 会滞后） |

取消：`POST /api/access/deploy {"route":"cloudflare","action":"cancel"}` → 置取消标记 + `route.stop()` + 清 job，返回 `DEPLOY_CANCELLED`。

### 3.2 请求与响应

```
GET  /api/access/deploy                      → { jobs:{[routeId]:{stage,detail,cancelable,startedAt}}, last:{…}, binDir, stages, deployable, homeScreen }
GET  /api/access/deploy/plan?route=<id>      → { plan:{ deployable, dependency:{name,installed,portable,installCommands…}, install:{url,sizeBytes…}, needsConfirm, nextStep } }
POST /api/access/deploy {routeId|route, confirmDownload?, hostname?, tunnelName?, action?}
     action ∈ deploy(默认) | plan | cancel
```

成功响应（12.2 要求交付的就是这五个字段，其余是附加信息）：

```json
{
  "ok": true,
  "url": "https://xxx.trycloudflare.com/?t=<90s 一次性令牌>",
  "qr": { "svg": "<svg …/>", "pngDataUrl": "data:image/png;base64,…" },
  "dependency": { "name": "cloudflared", "kind": "binary", "installed": true, "version": "cloudflared version 2024.12.0", "portable": true, "note": "插件已放到 …\\bin（不写系统目录、不提权）" },
  "stable": false,
  "stability": { "stable": false, "level": "dynamic", "text": "地址会变：由插件自动维护，重启后自动更新，无需你手动改" },
  "nextStep": "iPhone/iPad：Safari 打开 → 分享 → 添加到主屏幕；Android：Chrome → ⋮ → 添加到主屏幕；鸿蒙：华为浏览器 → 菜单 → 添加到桌面。",
  "mode": "quick", "probeMs": 412, "tookMs": 18420, "steps": [ … ],
  "jobs": { }, "last": { }
}
```

失败响应也是同一形状：`ok:false` + `code` + `reasonCode` + **`nextStep`（人话）** + `actions`，必要时附 `install`（含 url/大小）或 `auth:{provider,url}`。

线路 payload 注解（`GET /api/access/routes` 与 `/api/access/entries`）：每条线路会带

- `deploy: {stage, detail, cancelable, startedAt}`（部署进行中才有）
- `failureCode: "<code>"`（上一次部署失败码，成功时是 `""`）

—— 正好是 `client.cards.js` 第 372–378 行写下的宿主契约。

---

## 4. 失败文案表（12.2 第四条：给下一步，不给裸错误码）

| code | reasonCode | 面板上的「下一步」 | 可点动作 |
|---|---|---|---|
| `INSTALL_CONFIRM_REQUIRED` | install-confirm | 确认后我会把 cloudflared 下载到本机（不写系统目录、不提权）。点「确认下载」继续。 | confirm-install / cancel |
| `INSTALL_UNSUPPORTED` | install-guide | 这个平台没有官方便携包：按官方命令装一次（装在本机、不是手机），回来点「重新部署」。 | install-guide / retry |
| `INSTALL_HOST_DENIED` | install-blocked | 下载地址不在官方白名单，插件不会去下它；改装官方 cloudflared 或用环境变量指定已有二进制。 | install-guide |
| `INSTALL_DOWNLOAD_FAILED` | download-failed | 下载没完成：检查网络/代理后重试；也可按官方命令手动装。 | retry / install-guide |
| `INSTALL_SIZE_INVALID` | download-corrupt | 下到的不是真二进制（多半是代理错误页）：关掉代理重试。 | retry / install-guide |
| `INSTALL_PERMISSION_DENIED` | permission-denied | 写不了安装目录：**不需要管理员**，把 `DSH_ACCESS_CONSOLE_BIN_DIR` 指到可写目录（如 `~/bin`）。 | retry |
| `INSTALL_NOT_EXECUTABLE` | not-executable | 文件跑不起来（杀软/沙箱/平台不对）：手动安装或用环境变量指定路径。 | retry / install-guide |
| `INSTALL_GUIDE` | needs-install | 先装 Tailscale（官方安装器，需要系统服务；插件不代装、不提权），装好登录后再回来部署。 | install-guide |
| `AUTH_REQUIRED` | needs-auth | 还差一步授权：打开授权链接完成登录，回来点「继续部署」。 | auth / retry |
| `CERT_MISSING` | needs-auth | 缺 `cert.pem`（named tunnel 必需）：先点「授权 Cloudflare」，再部署。 | auth |
| `RATE_LIMITED` | rate-limited | Cloudflare 限流（429）：等 1–2 分钟会自动重试，或先用局域网入口。 | retry |
| `ROUTE_DEP_MISSING` | needs-install | 依赖没装好：按安装指引装一次，回来点「重新部署」。 | install-guide / retry |
| `ROUTE_TIMEOUT` | start-timeout | cloudflared 30 s 没拿到域名：多半是代理拦了 QUIC——把 `routes.cloudflare.protocol` 改成 `http2`。 | retry |
| `ROUTE_CHILD_EXIT` | process-exited | 进程起来又退了：看「详情」最后几行；多半是 429 或端口被占。 | retry |
| `ADDRESS_UNKNOWN` | address-unknown | 线路起来了但地址还没回填：等 5 秒点「继续部署」。 | retry |
| `PROBE_TIMEOUT` | timeout | 地址已生成但探测超时：等 10 秒再试，手机也别限制后台网络。 | retry |
| `DNS_POLLUTION` | dns-pollution | 域名解析不了（`*.trycloudflare.com`/`*.ts.net` 被污染）：挂代理或改用局域网入口。 | retry |
| `DEPLOY_UNSUPPORTED` | unsupported | 这条线路不走一键部署：在卡片里直接启用；frp/VPS 需要你自己的 server 与 token。 | open-console |
| `DEPLOY_IN_PROGRESS` | in-progress | 已经在部署了：等它跑完，或先「取消部署」。 | cancel |
| `DEPLOY_CANCELLED` | cancelled | 已取消（线路已停、无残留进程）：点「重新部署」再来。 | retry |
| `UNKNOWN_ROUTE` | unknown-route | 没有这条线路：刷新面板或检查配置里的 id。 | retry |
| `DEPLOY_FAILED` | failed | 这次没成功：看「详情」最后一行原因，再点「重新部署」。 | retry |

规则：`failureOf(code, {detail})` 先按 code 查表；查不到时按输出内容兜底（`429`→RATE_LIMITED、`ENOTFOUND`→DNS_POLLUTION、`EACCES`→PERMISSION_DENIED、`timeout`→PROBE_TIMEOUT）。**任何分支都有 nextStep**（测试里对未知码也断言了这一点）。

---

## 5. 交付物：网址 + 二维码 + 加到主屏

| 组成 | 实现 | 备注 |
|---|---|---|
| 大号等宽网址 + 复制/打开 | 面板渲染 `result.url` | 地址带 90 s 一次性交接令牌，跨 origin 免二次登录 |
| 二维码 | `qrSvg(url,{scale:5})`（内联 SVG，零依赖，lib/qr.js） | 同时给 `pngDataUrl`，面板可直接 `<img>` |
| 依赖说明 | `result.dependency` + `result.note` | quick tunnel 会提示 `*.trycloudflare.com` 可能被污染、建议挂代理 |
| 稳定性 | `stable` / `stability` | quick tunnel = `false`（地址会变，插件自动维护）；ts.net / lan / frp = `true` |
| 加到主屏 | `homeScreenGuide()`（平台无关一句话） | iOS：Safari→分享→添加到主屏幕；Android：Chrome→⋮→添加到主屏幕；鸿蒙：华为浏览器→菜单→添加到桌面 |

---

## 6. 状态机

```
idle ──deploy──> [downloading] ──缺依赖且不能免安装──> failed(INSTALL_GUIDE)
                     │
                     ├─缺依赖且可免安装、未确认──> failed(INSTALL_CONFIRM_REQUIRED) ──confirm──┐
                     │                                                                        │
                     └────────────── 下载/校验通过 ←───────────────────────────────────────────┘
                                     │
                     [awaiting-auth] ──需要授权──> failed(AUTH_REQUIRED / CERT_MISSING)
                                     │ 授权就绪 / 不需要
                     [starting] ──起不来──> failed(ROUTE_TIMEOUT / ROUTE_CHILD_EXIT)
                                     │
                     [probing] ──探测失败──> failed(RATE_LIMITED / PROBE_TIMEOUT / DNS_POLLUTION)
                                     │
                                  delivered {url, qr, …}

任意时刻 ──cancel──> failed(DEPLOY_CANCELLED)（线路已停、job 已清）
```

---

## 7. 安全与边界

1. **不提权**：全程以当前用户身份运行；不 `sudo`、不写 `Program Files`/`/usr/local`、不注册系统服务。
2. **不代装系统服务**：Tailscale 只给链接与命令；用户自己装。
3. **下载可控**：白名单 + 路径前缀 + 每跳重定向复检 + 大小上下限 + 实际执行校验；URL 由宿主按平台生成，请求体不能指定。
4. **必须确认**：`confirmDownload !== true` 时下载函数一次都不会被调用。
5. **不猜平台**：没有官方资产的平台直接回 `INSTALL_UNSUPPORTED` + 官方命令。
6. **可回退**：失败时删 `.part`/坏文件；`cancel` 会停线路；部署结束一定清 job。

---

## 8. 配置与环境变量

不改 **docs/config-schema.md** 的 57 个配置键（避免动 p1 的契约），部署只认环境变量：

| 变量 | 默认 | 作用 |
|---|---|---|
| `DSH_HOME` | `~/.dsh` | 插件状态目录的根；便携安装落到 `$DSH_HOME/bin` |
| `DSH_ACCESS_CONSOLE_BIN_DIR` | `$DSH_HOME/bin` | 覆盖便携安装目录（也是 auth 的探测目录） |
| `DSH_ACCESS_CONSOLE_CLOUDFLARED_BIN` | — | 直接指定 cloudflared 路径（优先级最高，跳过安装） |
| `DSH_ACCESS_CONSOLE_TAILSCALE_BIN` | — | 直接指定 tailscale 路径（Docker/自定义安装） |

---

## 9. 验收对照（12.3）

| 需求 | 实现 | 证据 |
|---|---|---|
| 1. 只装插件 → Cloudflare 一键部署 → 60 s 拿到 trycloudflare 地址（面板显示二维码） | quick tunnel 不需要登录；确认后下载（约 20 MB）+ 起隧道 + 探测，随后返回 `url`/`qr` | `deploy-selftest` 的「一键部署成功」用例（stub 下 200 ms 内交付；真实网络耗时取决于下载） |
| 2. 已登录 Tailscale → 10 s 拿到 `https://<machine>.ts.net:8443` | auth 状态 `ready` 直接进入 starting → `serve/funnel` → 探测 → 交付 | 「部署管线」用例；`tailnet.js` 的 `warm()` 复用 |
| 3. 未装 Tailscale → 按钮显示"需要先安装（打开官方下载页）"，不假装可部署 | `INSTALL_GUIDE` + `install.url/commands`，`ok:false` | 「Tailscale 未安装 → 只给官方引导」用例 |
| 4. 每个网址都能复制/二维码/打开，并标注依赖与稳定性 | `url` + `qr.svg`/`qr.pngDataUrl` + `dependency` + `stable`/`stability` | 「一键部署成功」用例逐项断言 |

---

## 10. 自测

```bash
node test/deploy-selftest.mjs      # 18 项：白名单 / 确认 / 大小 / 可执行 / 管线 / 失败文案 / HTTP API
npm test                           # host 19 + auth 13 + entries 8 + qr 7 + deploy 18
npm run verify                     # 包结构与契约（含配置键文档覆盖）
```

用例覆盖的关键断言：

- 未确认时 `download` 调用 **0 次**；白名单对 `evil.example.com`、`github.com/fatedier/...`、`http://`、`file://` 分别报不同错误码；
- 体积过小 / 不可执行都会清理文件；确认 + 校验通过才落到 `$DSH_HOME/bin`；
- 429 → `RATE_LIMITED`、启动超时 → `ROUTE_TIMEOUT`（带 `http2` 建议）、缺 cert → `CERT_MISSING`、取消 → `DEPLOY_CANCELLED`；
- HTTP 层：`GET /api/access/deploy` 回 jobs、`POST` 回 200 交付、`lan` 回 `DEPLOY_UNSUPPORTED`、瞎写的 id 回 404 `UNKNOWN_ROUTE`、`/api/access/routes` 的 payload 带 `failureCode`。
