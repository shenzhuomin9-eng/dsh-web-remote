# 一键授权编排（p6 / lib/auth.js）

> 对应需求：`plugin-spec/REQUIREMENTS.md` 第 10 节（10.1–10.5）。
> 代码：`lib/auth.js`（状态机 + 命令编排）、`lib/gateway.js`（HTTP 面）、`lib/index.js`（装配与 onReady 选路）。
> 自测：`test/auth-selftest.mjs`（假 tailscale / cloudflared 桩，12 条断言）。

---

## 1. 对外接口（面板只跟这五个打交道）

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/api/access/auth-state` | 两个 provider 的完整状态（含 installUrl / authUrl / deadline / entryUrl / routes） |
| POST | `/api/access/auth/start` | `{ provider: "tailscale" \| "cloudflare", hostname?, tunnelName? }`，开始授权，返回最新快照 |
| POST | `/api/access/auth/cancel` | `{ provider }`，取消并回收子进程 |
| POST | `/api/access/auth/logout` | `{ provider, confirm: true }`，退出登录（Tailscale `logout` / Cloudflare 删 `cert.pem`，必须二次确认） |
| POST | `/api/access/auth/refresh` | 只读重探（面板定时调用也行，但 GET state 已足够） |

所有路径都在钥匙门禁之后（不在 `PUBLIC_PREFIXES` 里）；错误统一 `{ error: CODE, detail }`，HTTP 400/405/503。

> 时间参数**不进 config**（t5 的配置契约已冻结）：`AUTH_DEFAULTS` 里写死 `pollMs=2000`、`tailscaleTimeoutMs=300000`、`cloudflareTimeoutMs=600000`、`killGraceMs=3000`，并在 `snapshot()` 里回给面板，面板按这个节奏轮询即可，不用猜。

---

## 2. 状态机

```
                    ┌────────────────────────────────────────────┐
                    │                                            │
  启动 / refresh     ▼                                            │
  ────────────► unknown ──探测到二进制缺失──► not-installed      │
                    │                              │  (带 installUrl / installCommands)
                    │ 二进制在                     │
                    ▼                              │
              ┌──────────────┐                     │
              │  鉴权判定    │                     │
              │ ts: BackendState                     │
              │ cf: cert.pem  │                     │
              └───┬──────┬───┘                     │
     已登录/已授权 │      │ 未登录/无 cert          │
                   ▼      ▼                        │
                 ready  needs-login ──点击 begin──► authorizing(authUrl, deadline)
                          ▲                              │
                          │                              ├─ 轮询命中 Running / cert.pem 出现 ─► ready
                          │                              │      └─ 立即托管线路 + 全线路探测
                          │                              ├─ 超过 deadline（5min / 10min）──────► error(AUTH_TIMEOUT)
                          │                              └─ cancel() ──────────────────────────► 回到 needs-login
                          └──────────────────────────────────────────────────────────────────┘
                                          error 也可由 cancel 后的重新探测回到 needs-login
```

状态值固定为 `AUTH_STATES`：`unknown` / `not-installed` / `needs-login` / `authorizing` / `ready` / `error`。

- `ready` 的语义是**可用的就绪**：Tailscale 的 where 在 serve/funnel 执行**之后**才置 ready（避免「面板说 ready，8443 其实还没起」）；Cloudflare 在 deploy（quick/named tunnel 拉起）之后置 ready。
- `authorizing` 期间重复点击 `start` 不会开第二个进程（各 provider 内部 `pending` 合并同一个 Promise）。
- `unknown` 只在「命令跑不通且状态解析不出来」时出现，正常机器上一眼就跳到 not-installed / needs-login / ready。

---

## 3. Tailscale

| 步骤 | 命令 | 判定 |
|---|---|---|
| 找二进制 | 环境变量 `DSH_ACCESS_CONSOLE_TAILSCALE_BIN` → `$DSH_HOME/dsh-web-remote/bin/tailscale(.exe)` → PATH（`where`/`which`）→ 平台常见路径 | `tailscale version` 能跑 |
| 常见路径 | Win: `C:\Program Files\Tailscale\tailscale.exe`；mac: `/Applications/Tailscale.app/Contents/MacOS/Tailscale`、`/opt/homebrew/bin/tailscale`；Linux: `/usr/bin`、`/usr/local/bin`、`/snap/bin` | 覆盖「装了但不在 PATH」 |
| 是否登录 | `tailscale status --json` | `BackendState`：`Running` → ready；`NeedsLogin`/`Stopped`/`NoState` → needs-login |
| 取授权链接 | `tailscale up`（子进程常驻） | stdout/stderr 抓 `https://login\.tailscale\.com/a/...`；抓不到则回退读 `status --json` 的 `AuthURL` |
| 轮询 | 内部每 2s 再跑 `status --json` | `Running` → ready；超过 5 分钟 → `error: AUTH_TIMEOUT` |
| 启用线路 | `tailscale serve --bg --https=8443 http://127.0.0.1:<网关端口>`；配了 funnel 则 `tailscale funnel --bg --https=10000 ...` | 结果写进 `routes[]`，失败只降级不阻断 ready |
| 授权后 | 自动 `warm()` 全部线路 + `selectFastest()` | 结果写进 `snapshot().selection` |
| 退出 | `tailscale logout` | 面板必须二次确认；退出后状态回到 needs-login |

### Tailscale 失败分支

| 现象 | 归类 | 处理 |
|---|---|---|
| `tailscale version` 跑不起来 | `not-installed` | 面板显示安装链接 + 平台安装命令，其它线路不受影响（10.5 第 4 条） |
| `tailscale up` 直接非 0 退出（Windows 常见：服务没起 / 需要管理员） | `error AUTH_UP_FAILED` | detail 里给脱敏后的 stderr 尾部；提示「以管理员启动一次 Tailscale 服务」而不是插件去提权 |
| `up` 起来了但 3 秒内没 URL | `authorizing` 继续 | 靠 `status --json` 的 `AuthURL` 兜底；两个来源都没有就只显示「等待浏览器」 |
| 5 分钟没 `Running` | `error AUTH_TIMEOUT` | 面板给「重试」；`cancel()` 后可重来 |
| `Running` 但 `serve` 失败（端口被占 / ACL 禁 funnel） | ready + `routes[].ok=false` | 不把整条线路判死：detail 原样带回 `tailscale serve` 的错误尾巴 |
| `serve/funnel` 需要 root | —— | 插件**不** sudo；提示用户自己执行一次带 `sudo` 的命令（多数平台 `tailscale serve` 普通用户即可） |

---

## 4. Cloudflare

| 步骤 | 命令 | 判定 |
|---|---|---|
| 找二进制 | 环境变量 `DSH_ACCESS_CONSOLE_CLOUDFLARED_BIN` → `$DSH_HOME/dsh-web-remote/bin/cloudflared` → PATH → 常见路径 | `cloudflared --version` 能跑 |
| 是否已授权 | 文件 `$DSH_ACCESS_CONSOLE_CLOUDFLARED_HOME/cert.pem`（默认 `~/.cloudflared/cert.pem`），要求 size > 0 | 存在 → ready |
| 取授权链接 | `cloudflared tunnel login`（子进程常驻） | 抓 `https://dash\.cloudflare\.com/argotunnel\?callback=...`，同时回给面板（手机也能点） |
| 轮询 | 内部每 2s `stat(cert.pem)` | 出现 → ready；超过 10 分钟 → `error AUTH_TIMEOUT` |
| 起线路（无域名） | 交给 `lib/routes/cloudflare.js` 的 `start()`：`cloudflared tunnel --no-autoupdate --protocol quic --url http://127.0.0.1:<网关端口>` | 从输出抓 `https://<random>.trycloudflare.com`；地址变化由线路自身 + 看门狗回填 |
| 起线路（有域名） | `tunnel create <name>` → `tunnel route dns <name> <hostname>` → `tunnel run <name>` | `entryUrl = https://<hostname>/`；`hostname` 由面板在 `start` 时传（配置契约不新增键） |
| 授权后 | 自动 `selectFastest()` | 面板直接拿到「已切换到 Cloudflare，xx ms」 |
| 退出 | 删 `cert.pem`（必须 `confirm: true`） | 面板明示影响：所有 named/quick tunnel 都需要重新授权 |

### Cloudflare 失败分支

| 现象 | 归类 | 处理 |
|---|---|---|
| 二进制缺失 | `not-installed` | 给官方 releases 链接（不自动下载：供应链风险，见需求 12.1） |
| `tunnel login` 非 0 退出 | `error AUTH_LOGIN_FAILED` | detail = 脱敏 stderr；常见原因：浏览器没能回调（远程机器）、账号没选 zone |
| 10 分钟没 cert.pem | `error AUTH_TIMEOUT` | 提示「在浏览器里完成授权后回到面板点刷新」 |
| quick tunnel 429 / DNS 污染 | ready 但 `routes[0].ok=false` | detail 原样带 `429` / `trycloudflare` 字样，面板加红字 |
| named tunnel 的 `route dns` 失败 | `routes[0].ok=false` | 常见：域名不在该账号 / 已有同名记录；提示手动清理 DNS |
| 用户删了 cert.pem 但插件以为 ready | 下次 refresh 自动纠正 | `detect()` 每次 refresh 都重新 stat |

---

## 5. 取消与进程回收（10.4 第 3、4 条）

|| 挂着的进程 | cancel() | dispose()（插件卸载/网关停止） |
|---|---|---|
| `tailscale up` | SIGTERM → 3s → SIGKILL，并清 `poll` 定时器 | 同左 |
| `cloudflared tunnel login` | 同上 | 同上 |
| `cloudflared tunnel run <name>`（named） | 同上 | 同上 |
| quick tunnel（属于 `routes.cloudflare`） | 调 `route.stop()`，由线路回收自己的子进程 | 同左 |

- cancel 之后立刻重跑 `detect()`，所以面板看到的是真实状态（needs-login / ready），不是乐观猜测；
- 自测里用「假 CLI 记录 pid → cancel/stop 后逐个 `process.kill(pid, 0)` 必须 ESRCH」来证明**无残留**，两条断言（取消后、退出后）都过。

---

## 6. 脱敏与不提权

- `sanitize()`：授权 URL 整体替换成 `[auth-url]`；`token/secret/password/authkey/api_key/callback` 的值打码；>=40 字符的 base64/base64url 串一律 `[redacted]`；最后压成一行、最多 400 字。
- 进日志的只有 `info/auth:*`（开始、完成、失败摘要）与 `warn`（脱敏后的 stderr 尾部）；**原始输出永不落盘**。
- 所有命令用当前用户身份执行：`spawn`/`execFile` 不带 `shell:true`、不拼字符串、不调用 `sudo`、不写系统目录。
- Windows 上 `.cmd`/`.bat` 形态的二进制（scoop shim、便携安装、测试桩）走 `commandSpec()` → `cmd.exe /d /s /c`，不靠 `shell:true` 展开注入面。

---

## 7. 时序（面板视角）

```
面板                     网关                        tailscale / cloudflared
 │  GET auth-state（2s 轮询）│                               │
 │─────────────────────────►│  读内存状态（不发命令）        │
 │◄─────────────────────────│                               │
 │  POST auth/start         │                               │
 │─────────────────────────►│ spawn up / tunnel login ─────►│
 │                          │ ◄── authUrl（抓输出）          │
 │◄── 200 authorizing+authUrl                               │
 │  （用户点链接登录）       │ 每 2s: status --json / stat    │
 │                          │──────────────────────────────►│
 │                          │ ◄── Running / cert.pem 出现    │
 │                          │ serve/funnel + 全线路探测      │
 │  GET auth-state          │                               │
 │─────────────────────────►│                               │
 │◄── 200 ready + selection + entryUrl                       │
```

面板不需要自己轮询登录结果——它只轮询 `auth-state`，状态推进全在宿主侧完成。

---

## 8. 与需求的逐条对应

| 需求 | 落地 |
|---|---|
| 10.1 统一状态机、只能点击触发 | `AUTH_STATES`；`apply()/start()` 只做 `refresh()`（只读），不 spawn 任何登录进程 |
| 10.2 Tailscale 五步（安装/登录/URL/轮询/serve+funnel/退出） | §3 表格逐行实现；`servePort=8443`、`funnelPort=10000` 取自 config |
| 10.3 Cloudflare 五步（安装/cert/URL/轮询/起线路/退出） | §4 表格；quick 走既有 route，named 走 `tunnel create/route dns/run` |
| 10.4 不提权 / 脱敏 / 可取消 / 按钮文案 / 授权后自动选路 | §6、§5；按钮文案由面板提供，网关在 `installNote` 里带上「这会打开浏览器登录 X」提示语料 |
| 10.5 追加验收四条 | 未安装→`not-installed` + 安装链接（不报错）；已登录→`ready`；取消→0 残留；授权后→`selection` 自动回填 |

---

## 9. 已知边界

1. **named tunnel 的凭据**：`tunnel create/route dns` 用的是用户 `cert.pem` 的默认账户，插件不解析、不保存任何 token；
2. **Tailscale ACL 限制**：`funnel` 需要 tailnet 打开 funnel 属性，插件只能把 `tailscale funnel` 的错误原样带回，不能替用户改 ACL；
3. **远程无浏览器环境**：`up/login` 的 URL 一定是「另一台有浏览器的设备」打开，插件不内置本地回调服务器；
4. **不自动下载 cloudflared**：需求 12.1 允许下载，但那是独立任务，本任务只给官方链接；
5. **取消后的 tailscale up 半状态**：子进程被 SIGTERM 后 tailscaled 里可能残留一次未完成的登录请求，重新 `start` 会再走一遍 `up`，不会重复计费也不会产生新账号。

