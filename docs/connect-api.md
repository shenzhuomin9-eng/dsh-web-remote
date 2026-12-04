# 一键连接状态机接口（p17 / GET·POST /api/access/connect）

> 契约来源：`docs/panel.md` §9（面板已按它实现，宿主补上即生效）。
> 实现：`lib/gateway.js` 的 `connectApi()`（形状适配 + 按 kind 串行化）、`lib/auth.js`（状态机本体，t10 那份）。
> 自检：`scripts/verify-connect-api.mjs`（11 条，假 tailscale / cloudflared 桩走完整链路）。

---

## 1. 接口

| 方法 | 路径 | body | 返回 |
|---|---|---|---|
| GET | `/api/access/connect` | —— | `{ providers: { tailscale: State, cloudflare: State } }` |
| POST | `/api/access/connect` | `{ kind: 'tailscale' \| 'cloudflare', action: 'login' \| 'cancel' \| 'logout' \| 'refresh' }` | 同形状（动作执行完的最新状态） |

`State` = `{ state, detail, authUrl, authExpiresAt, installUrl, version }`，

`state ∈ unknown \| not-installed \| needs-login \| authorizing \| ready \| error`（REQUIREMENTS §10.1）。

字段语义：

| 字段 | 含义 | 何时为 null |
|---|---|---|
| `state` | 六态 | 永不 |
| `detail` | 一句人话（出错时优先用 `error.message`，不是裸错误码） | 永不 |
| `authUrl` | 浏览器里要打开的授权地址 | 非 `authorizing` 时 |
| `authExpiresAt` | epoch ms，面板用它做倒计时 | 非 `authorizing` 时（面板按 TTL 兜底：ts 5min / cf 10min） |
| `installUrl` | 官方下载页（cloudflared 走官方 releases） | 已安装时 |
| `version` | 探测到的 CLI 版本 | 未安装时 |

所有路径都在钥匙门禁之后；未装配授权编排时回 `503 { error: 'CONNECT_UNAVAILABLE' }`（面板保持只读）。

---

## 2. 状态机与「谁负责推进」

```
  GET（惰性刷新>5s）           POST login               轮询 2s（宿主内部）
  ─────────────────►  unknown ──────────► authorizing ──────────────► ready
                          │                    │  ▲
              探测到二进制缺失│                    │  └─ GET 一直读到最新（面板不用问）
                          ▼                    │
                    not-installed         POST cancel
                    (installUrl)               │
                          │                    ▼
                          └──► needs-login ◄───┘（回退且清子进程）
                                  │
                     POST logout  │
                                  ▼
                              needs-login（清凭据）
```

- **状态机只有一份**：全部推进逻辑在 `lib/auth.js`（t10 交付），`connectApi()` 只做「取快照 → 映射成 6 个字段」，没有第二套状态。
- **轮询在宿主侧**：`login` 之后 2s 一次（ts 查 `BackendState` / cf 查 `cert.pem`），面板只需 2s 轮询 GET，不做任何 CLI 调用。
- **惰性刷新**：GET 发现上次 refresh 超过 5s 就先探一次再回 —— 进程刚起来时不会返回 `unknown`（自检里第一条就是这个用例）。
- **authorizing 不可被打回**：`detect()` 在授权进行中（有活着的 login 子进程）直接返回当前状态，
  所以 `refresh` / 并发 `login` 都不会把状态或 `authExpiresAt` 重置。

---

## 3. 四个动作

| action | 落到 auth.js | 语义 |
|---|---|---|
| `login` | `manager.begin(kind)` | 已在 authorizing 且子进程还活着 → 直接返回当前快照（不重复起进程）；否则探测 → spawn `tailscale up` / `cloudflared tunnel login` → 抓授权 URL → 进入 authorizing |
| `cancel` | `manager.cancel(kind)` | 停轮询 + SIGTERM→3s→SIGKILL 子进程 + 重新 `detect()`，状态回到 needs-login（不留半启动进程/监听） |
| `logout` | `manager.logout(kind, { confirm: true })` | 接口**直接执行**：Tailscale 走 `tailscale logout`，Cloudflare 删 `cert.pem`。**二次确认在客户端**（docs/panel.md §9.5） |
| `refresh` | `manager.refresh()` | 只读重探（安装/登录状态），不 spawn 登录进程 |

**串行化**：`connectChains` 按 kind 排队（`login`/`cancel`/`logout`/`refresh` 共用一条链），
加上 `begin()` 内部的 `pending` 合并与 authorizing 短路，并发两次 `login` 只会起**一个** `up` 进程（自检第 5 条）。

---

## 4. 失败与人话

| 触发 | HTTP | `error` | `detail`（面向用户） |
|---|---|---|---|
| kind 不是 tailscale/cloudflare | 400 | `UNKNOWN_KIND` | kind 只支持 tailscale / cloudflare（收到 …） |
| action 不在四选一 | 400 | `UNKNOWN_ACTION` | action 只支持 login / cancel / logout / refresh（收到 …） |
| 请求体不是 JSON | 400 | `BAD_REQUEST` | 请求体不是合法 JSON：… |
| 非 GET/POST | 405 | `METHOD_NOT_ALLOWED` | 只有 GET（读状态）和 POST（login/cancel/logout/refresh），带 `Allow` |
| 依赖缺失 | 400 | `AUTH_DEP_MISSING` | 「这台机器还没装 X：先点安装链接去下载（要装在这台跑 DSH 的机器上，不是手机）」 |
| 登录超时 | 400 | `AUTH_TIMEOUT` | 「等了太久还没完成登录：点重试，或确认浏览器没有被拦、登录页已经走完」 |
| 登录子进程提前退出 | 400 | `AUTH_LOGIN_FAILED` | 「登录进程提前退出了：看详情（常见是没选 zone，或浏览器回调没回到本机）」 |
| 未装配 | 503 | `CONNECT_UNAVAILABLE` | 宿主还没装配授权编排，面板请保持只读 |

**未安装不是错误**：`login` / `refresh` 在依赖缺失时不抛 4xx，而是回 200 + `state='not-installed'` + `installUrl`
（面板据此显示安装引导卡，见 docs/panel.md §11.1）。失败响应同时回 `providers`，面板不会因为一次失败丢掉其它状态。

---

## 5. 自检（`scripts/verify-connect-api.mjs`，11/11）

```
$ cd dsh-web-remote && node scripts/verify-connect-api.mjs
PASS GET：两个 provider 的 State 形状（6 个字段）+ 初始 needs-login — ts=needs-login v1.78.0 cf=needs-login
PASS POST login(tailscale)：authorizing + authUrl + authExpiresAt — authorizing + https://login.tailscale.com/a/connect412… expires in 300s
PASS GET 反映最新状态（authorizing），不阻塞 — authorizing 持续可见
PASS 后台 2s 轮询：桩翻 Running 后 GET 变 ready — ready（轮询推进，无需再点）
PASS 串行化：两个并发 login 只起一个 up 进程 — 并发两次 login → up 启动 1 次
PASS POST cancel：回到 needs-login，且不残留子进程 — needs-login + 0 残留
PASS POST login(cloudflare)：dash 授权 URL → 写 cert.pem 后 GET 变 ready — ready + cert.pem 已就绪，准备起线路
PASS POST logout(cloudflare)：接口直接执行（确认在客户端），删 cert.pem 回 needs-login — needs-login + cert.pem 已删
PASS 未安装分支：state=not-installed + installUrl（人话，不是裸错误码） — not-installed + https://github.com/cloudflare/cloudflared/releases/latest
PASS 错误面：未知 kind / 未知 action / 非 JSON / 405 全部人话 — 400×3 + 405, detail 都是人话
PASS 退出后无残留（dispose 清掉 up / login 子进程） — stop 后 0 残留（共检查 35 个 pid）

11/11 通过
```

桩的做法与 `test/auth-selftest.mjs` 一致：临时目录里写 `fake-cli.mjs` + `tailscale.cmd`/`cloudflared.cmd`，
用 `DSH_ACCESS_CONSOLE_TAILSCALE_BIN` / `_CLOUDFLARED_BIN` / `_CLOUDFLARED_HOME` 注入，
桩把每次调用（含 pid）追加进 `calls.log`，测试用 `process.kill(pid, 0)` 断言「取消/退出后 0 残留」。

---

## 6. 踩坑（本任务真实修的两个）

1. **GET 先到、状态还没探**：`console.start()` 里的 `auth.refresh()` 是 fire-and-forget，面板第一次 GET 可能读不到状态 → 返回 `unknown`。
   现在 GET 自带惰性刷新（>5s 先探再回），实测首帧就是 `needs-login`。
2. **并发 login 起了两个 `up`**：光在 API 层串行化不够 —— 第一次 `begin()` 返回后子进程还活着，
   第二次 `begin()` 会重新 `detect()`（把状态打回 needs-login）再 spawn 一个。
   修法：`begin()` 里「authorizing 且 login 子进程存活」直接返回当前快照；`detect()` 在同样条件下不降级状态。
   顺带修掉「refresh 会把 authorizing 打回 needs-login」这个更隐蔽的 bug（面板会看到状态闪回未登录）。

---

## 7. 边界

1. **不改客户端**：形状严格按 docs/panel.md §9，多一个字段都没有；404/405 的降级路径保持兼容（本接口在 200 分支实现）。
2. **不新增配置键**：轮询间隔（2s）与超时（ts 5min / cf 10min）仍是 `lib/auth.js` 的 `AUTH_DEFAULTS`，不进 config（t5 的 57 键契约已冻结）。
3. **logout 不做服务端二次确认**：契约写明确认在客户端；服务端只执行，避免多一套状态。
4. **多实例**：`begin/cancel` 的状态在进程内；两个宿主进程同时操作同一条线路不在支持范围（单实例守卫已经挡住）。

