# 一键部署接口（p20 / GET·POST /api/access/deploy）

> 契约来源：`docs/panel.md` §11（面板已按它实现，405 时降级 `DEPLOY_UNSUPPORTED`）。
> 实现：`lib/deploy.js` 的流水线（t15）+ p20 新增的 `status()` 视图与 `failureCodeOf()` 枚举；
> HTTP 面在 `lib/gateway.js` 的 `deployApi()`。自检：`scripts/verify-deploy-api.mjs`（9 条）。

---

## 1. 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/access/deploy?route=<id>` | **单条线路**的部署状态（p20 契约形状） |
| GET | `/api/access/deploy`（不带 route） | 老面板兼容：`{ jobs, last, deployable, stages, binDir, homeScreen }` |
| POST | `/api/access/deploy` `{ route, action: 'start' \| 'cancel' }` | 返回同一个状态形状 |
| POST | `{ route, action:'plan' }` / `dryRun:true` | 预检（不发请求、不下载） |

GET 带 route 的响应：

```json
{
  "route": "cloudflare",
  "stage": "ready",
  "detail": "已就绪：https://xxx.trycloudflare.com/?t=…",
  "failureCode": "",
  "url": "https://xxx.trycloudflare.com/?t=…",
  "qr": { "svg": "<svg …>", "pngDataUrl": "data:image/png;base64,…" },
  "dependency": { "name": "cloudflared", "kind": "binary", "installed": true, "path": "…", "version": "…", "origin": "portable" },
  "stable": false,
  "nextStep": "iOS：分享 → 添加到主屏幕；Android：⋮ → 添加到主屏幕",
  "cancelable": false,
  "jobs": { }, "last": { }
}
```

- `stage` ∈ `idle | downloading | awaiting-auth | starting | probing | ready | failed`；
- `qr` 是宿主生成的内联 SVG + PNG data URL（`lib/qr.js`，零依赖）；
- `stable` 为 `false` 时面板要显示「地址会变，插件自动维护」；
- 未知线路 → **404** + `{ error:'UNKNOWN_ROUTE', stage:'failed', failureCode:'UNKNOWN', detail, deployable }`。

---

## 2. failureCode 固定枚举（面板只认这六个）

`FAILURE_CODES = RATE_LIMITED | NEEDS_AUTH | NOT_INSTALLED | PORT_CONFLICT | PERMISSION | UNKNOWN`

内部错误码不直接外泄，由 `failureCodeOf()` 折算：

| 内部码（示例） | failureCode |
|---|---|
| `RATE_LIMITED` / `TOO_MANY_REQUESTS` / 输出里出现 429 | `RATE_LIMITED` |
| `AUTH_REQUIRED` / `CERT_MISSING` / AUTH_* / LOGIN_* | `NEEDS_AUTH` |
| `INSTALL_UNSUPPORTED` / `DOWNLOAD_TOO_LARGE` / `ROUTE_DEP_MISSING` / DEPENDENCY_* | `NOT_INSTALLED` |
| `ROUTE_PORT_BUSY` / `EADDRINUSE` | `PORT_CONFLICT` |
| `EACCES` / `EPERM` / PERMISSION_* | `PERMISSION` |
| 其它（含 `DNS_POLLUTION` / `PROBE_TIMEOUT` / `DEPLOY_FAILED`） | `UNKNOWN` |
| `DEPLOY_CANCELLED` | 空串 —— 取消不是失败 |

面板拿到 `RATE_LIMITED` 显示「Cloudflare 限流，1–2 分钟后自动重试」，拿到 `NEEDS_AUTH` 显示「去授权」，
拿到 `NOT_INSTALLED` 显示安装引导；原始 `detail` 只放「详情」。

---

## 3. 生命周期与幂等

```
idle ──start──► downloading ──► awaiting-auth ──► starting ──► probing ──► ready
  ▲                 │                │              │            │
  └────cancel───────┴────────────────┴──────────────┴────────────┘（杀进程 + route.stop）
                                    │
                                    └── 失败 ──► failed(failureCode)
```

- **幂等**：同一 route 的 `start` 按 route 记 in-flight Promise；重复点击直接回当前状态并带 `alreadyRunning:true`，
  不会再起第二个隧道进程（自检用并发两次 start 验证：进程增量 = 1）。
- **cancel**：置取消标记（流水线在每个 await 点检查）→ `jobs.delete` → `route.stop()` → 状态回 **idle**（不是 failed），
  自检验证 7 个 pid 全部回收。
- **一键部署即启用线路**：流水线开始就把 `config.routes[id].enabled` 置 true。否则 `route.enabled()` 会把
  `entryUrl()/probeUrl()` 置空 —— 隧道明明起来了却报「线路还没有可探测地址」。这是本任务实测踩到的坑。

---

## 4. 路由 payload 的 deploy / failureCode

`GET /api/access/routes` 的每张卡片追加：

- `deploy: { stage, detail, cancelable, startedAt }`（有在飞任务时才有）；
- `failureCode: "RATE_LIMITED" \| ""` 等（最近一次失败折算后的枚举）。

面板据此在卡片上直接画进度条 / 红字，不用再单独拉 deploy 接口。

---

## 5. 自检（`scripts/verify-deploy-api.mjs`，9/9）

```
$ cd dsh-web-remote && node scripts/verify-deploy-api.mjs
PASS failureCode 只有六个值，内部码按表折算 — 10 条映射全部落在 RATE_LIMITED/NEEDS_AUTH/NOT_INSTALLED/PORT_CONFLICT/PERMISSION/UNKNOWN
PASS GET ?route=cloudflare：初始 idle + nextStep，形状符合契约 — stage=idle nextStep=点「一键部署」开始
PASS GET ?route=nope：404 + failureCode=UNKNOWN + 可部署列表 — 404 + UNKNOWN + deployable=cloudflare/tailnet-direct/tailnet-funnel
PASS POST start：跑到 ready，给 url/qr/stable/nextStep — ready https://deploy-fake.trycloudflare.com/?t=Y2x… stable=false
PASS GET 反映 ready（状态粘住，不因一次查询丢） — stage=ready
PASS 线路 payload 带 deploy/failureCode 字段 — cloudflare.failureCode=""
PASS 幂等：并发两次 start 只起一个隧道进程 — 进程增量 1，alreadyRunning 标记 1 个
PASS cancel：立即中断并回 idle，子进程被清掉 — stage=idle，7 个 pid 全部回收
PASS 错误面：PUT 405 + Allow；POST 缺 route 400；非 JSON 400 — 405 + 400 + 400

9/9 通过
```

测试用假 `cloudflared` 桩（`.cmd` / shell shim + `DSH_ACCESS_CONSOLE_CLOUDFLARED_BIN` 注入），
只有**探测**这一步打桩（`DSH_ACCESS_CONSOLE_PROBE_STUB=ok`）—— 离线机器解析不了 `*.trycloudflare.com`，
其余（依赖探测、起进程、抓 URL、拼交付卡片、二维码、取消回收）全部走真代码。

---

## 6. 踩坑（本任务实测）

1. **桩进程 throw 导致 exit 1**：为了让假 CLI「常驻」我写了 `setInterval(...); throw new Error('never')`，
   throw 会立刻执行 → 进程退出 1 → 线路 `state.url` 被清空 → 流水线报 `ADDRESS_UNKNOWN`。
   正确写法是 `await new Promise(() => {})`（顶层 await 永挂，不退出）。
2. **看门狗把死线路又拉起来**：上一条的副作用。`cfg.enabled` 已被部署置 true，watchdog 发现 `kind='child'` 线路没起，
   5s 后重启 → 表面上「一次部署起了两个进程」。线路真的活着时不会出现；但它提醒我们：判断「重复部署」要看 in-flight 集合，
   不能看进程数。
3. **enabled() 把地址藏了**：见第 3 节，一键部署必须同时启用线路。

---

## 7. 边界

1. **下载仍走 t15 的白名单 + 大小校验**（官方 releases / ≤200MiB / content-length 偏差 ≤4KiB）——p20 没有放松任何一条；
2. **不给面板传内部错误码**：`failureCode` 只有六个值，原始码只留在 `last[route].code` 与 `detail` 里（排障用）；
3. **cancel 不回滚 enabled**：部署即启用，取消只是停进程；要彻底关掉用 `POST /api/access/routes { enabled:false }`；
4. **`alreadyRunning` 不是错误**：面板按「进行中」渲染即可，HTTP 仍是 200。

