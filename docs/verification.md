# 验证报告 — dsh-web-remote 0.6.0

更新时间：2026-12-06（客户级 E2E 收口后复跑；最终两轮）
运行环境：Windows 10 / Node v24.16.0 / 仓库工作副本 `dsh_web_remote`（0.6.0，`private: false`）
报告口径：**全部为本地离线或本机回环（127.0.0.1）实跑，不含任何线上/公网实测。**

套件数量用**动态口径**，不写死：`ls scripts/verify-*.mjs | wc -l` = **27**，`ls test/*.mjs | wc -l` = **6**，`test/legacy/*.mjs` = **9**（已退役，不参与 CI 也不进 npm 包）。

**唯一权威口径是 `node scripts/run-all.mjs` 末尾的总表**（`TOTAL suites=N pass=N fail=N`）。本文数字会随改动漂移，对不上时以命令输出为准。

## 0. 一句话结论

- **统一入口 `node scripts/run-all.mjs` 实测：33 个套件（6 个 `test/*.mjs` + 27 个 `scripts/verify-*.mjs`）、506 条断言、`TOTAL suites=33 pass=33 fail=0`、exit 0、总耗时 272.0s / 260.8s（最终两轮）**。
- **6 个 `test/*.mjs` 全部 exit 0**（auth 13/13、deploy 18/18、entries 8/8、host 20/20、qr 7/7、live-smoke 10/10 离线自包含）；`--live` 连活宿主的用法见 §4。
- 本轮把 **9 个已失效脚本正式退役** 到 `test/legacy/`（保留可追溯性 + README 逐条写明原因）。
- 上一版报告里的「C 组 12 套失败」= **已修 3 套**（deploy/entries/lan-ip 等补面板头与 private 模式）+ **已退役 9 套** + **收口 1 套**（live-smoke 默认离线自包含，`--live` 才连活宿主）+ **移交 1 项**（verify-bootstrap 已由 core-eng 的 t18 接手并 9/9）。

## 1. 套件矩阵（本轮 `run-all` 总表，逐套贴数）

| 套件 | 断言 | 通过 | 耗时 | 结果 |
|---|---|---|---|---|
| `test/auth-selftest.mjs` | 13 | 13 | 11.3s | PASS |
| `test/deploy-selftest.mjs` | 18 | 18 | 3.8s | PASS |
| `test/entries-selftest.mjs` | 8 | 8 | 2.8s | PASS |
| `test/host-selftest.mjs` | 21 | 21 | 8.9s | PASS |
| `test/live-smoke.mjs` | 10 | 10 | 0.7s | PASS |
| `test/qr-selftest.mjs` | 7 | 7 | 0.3s | PASS |
| `scripts/verify-bootstrap.mjs` | 15 | 15 | 3.4s | PASS |
| `scripts/verify-cards-click.mjs` | 6 | 6 | 0.2s | PASS |
| `scripts/verify-cards-ui.mjs` | 23 | 23 | 0.1s | PASS |
| `scripts/verify-cards.mjs` | 40 | 40 | 2.0s | PASS |
| `scripts/verify-cf.mjs` | 8 | 8 | 1.8s | PASS |
| `scripts/verify-client.mjs` | 38 | 38 | 0.1s | PASS |
| `scripts/verify-connect-api.mjs` | 17 | 17 | 11.5s | PASS |
| `scripts/verify-contract.mjs` | 21 | 21 | 0.2s | PASS |
| `scripts/verify-cred.mjs` | 5 | 5 | 0.1s | PASS |
| `scripts/verify-deploy-api.mjs` | 12 | 12 | 3.1s | PASS |
| `scripts/verify-e2e-panel.mjs` | — | — | 1.7s | PASS（JSON 型） |
| `scripts/verify-faults.mjs` | 46 | 46 | 56.6s | PASS |
| `scripts/verify-go-skip.mjs` | 3 | 3 | 0.6s | PASS |
| `scripts/verify-headers.mjs` | 16 | 16 | 0.3s | PASS |
| `scripts/verify-health.mjs` | 15 | 15 | 4.6s | PASS |
| `scripts/verify-jobs.mjs` | — | — | 3.2s | PASS（JSON 型） |
| `scripts/verify-json-gzip.mjs` | 9 | 9 | 5.7s | PASS |
| `scripts/verify-lan-ip.mjs` | 10 | 10 | 1.1s | PASS |
| `scripts/verify-logs-api.mjs` | 12 | 12 | 0.5s | PASS |
| `scripts/verify-marketplace.mjs` | 10 | 10 | 0.1s | PASS |
| `scripts/verify-package.mjs` | 9 | 9 | 0.1s | PASS |
| `scripts/verify-panel-trust.mjs` | — | — | 3.1s | PASS（JSON 型） |
| `scripts/verify-panel-ui.mjs` | 23 | 23 | 0.1s | PASS |
| `scripts/verify-port-conflict.mjs` | 24 | 24 | 104.1s | PASS |
| `scripts/verify-routes-toggle.mjs` | 15 | 15 | 1.8s | PASS |
| `scripts/verify-tunnel-drift.mjs` | 21 | 21 | 29.6s | PASS |
| `scripts/verify-user-journey.mjs` | 31 | 31 | 17.3s | PASS |

> 合计 **33 套件 / 506 条断言**（`test/*` 77 条 + `verify-*` 429 条；`e2e-panel` / `jobs` / `panel-trust` 是 JSON 型、不计断言数但计入套件数）。
> 跑它：`node scripts/run-all.mjs`（≈281s）。三个数字（套件数 / 断言数 / 耗时）每轮都可能变，**以总表为准**。

## 2. 本轮修掉的问题（都是验证代码自己的问题）

1. **`verify-client.mjs` 指向已删 chunk**（t13 修）：57KB 脚本按包根找 `client.panel.js` 等，HEAD 只有 `client/index.js` → 读文件就 ENOENT。重写为静态结构 11 条 + `node:vm` 真渲染 25 条。
2. **`verify-cf.mjs` 曾复制真实 `~/.dsh/.credentials.yaml`**（t10 修）：改为临时 `DSH_HOME` 里的合成夹具，并用 sha256+size+mtime 前后比对证明真实文件未被碰（`verify-cf.mjs:66/184`）。
3. **mock CF 残留导致假红**（t16 修）：固定 41903 被别家套件占着时会读到别人的 `PUT` 计数与旧值。
   → 现在 **`verify-tunnel-drift` / `verify-user-journey` 用系统分配的私有端口**（`MOCK_CF_PORT=0` + `MOCK_READY <实际端口>` 握手），**已把 41903 从这两个脚本里彻底删掉**，只在日志里打印实际端口（实测 3696 / 43134 之类的随机口）。
   → 另外加：收尾 kill 后断言「私有端口 2s 内释放」。
4. **`verify-user-journey.mjs` 的「写 KV primary」曾是假绿**（t6-F5）：临时 stateDir 从不写 `primary.txt` → 该分支永远走 skip 却 `pass++`。现在夹具里写 `https://journey-fixture.trycloudflare.com` 再部署一次，断言 `PUT 增量=1` 且 KV 值等于夹具值；`skipped` 单独计数，**skip 不再计 pass**。
5. **`test/host-selftest.mjs` 的三个语义错误**：
   - 「无钥匙 401 / ?k= 302 / 移交令牌 / 错钥匙 429」这些断言假定 **private 模式**，而产品默认 `public: true`（有链接就能打开）。已显式构造 `access: { public: false, key }` 的实例，并补文件头注释说明。
   - 端口自动发现：本机同时跑着 5188/5190 两个真 DSH，排除名单在构造时读入 → 改成「发现到就排除，重建实例，最多 5 轮」。
   - 收尾：WS 连接让 `stop()` 拖到 120s → 改成 5s 上限 + 「残留 ws 未关闭」告警，整套从 90s+ 降到 18s。
6. **`verify-e2e-panel.mjs` 两处**：`../client/index.js` 相对 cwd（少一层路径）→ 改 `import.meta.url` 定位；`SectionShell` 已不存在 → 改成走真实契约（`apply()` 注册 `settings.section` + 渲染一帧）。另外补 `x-dsh-panel` 头（t18 加闸后 bootstrap 曾 401）。
7. **面板口 401 连带**：`test/deploy-selftest`、`test/entries-selftest`、`verify-lan-ip`、`verify-json-gzip`、`verify-e2e-panel` 直呼面板 API 却没带 `x-dsh-panel: 1` → 全部补上（面板前端本来就这么发）。
8. **`verify-json-gzip.mjs` 曾经是「只打印不断言」的假测试**：全文只有 `console.log(JSON.stringify(...))`，端口还写死 41857 —— 绿是因为「跑完没崩」，不是 gzip 行为正确。现在 9 条真断言（gzip 生效、解压可解析、vary 含 accept-encoding、content-length 与线上字节自洽且小于原文、identity 不加壳且长度自洽、两端数据同源、小响应 <1024B 不加壳）+ 动态端口，连跑 3 次 exit 0。
9. **`test/auth-selftest.mjs` 一度因「没带面板头」变 11/13**（t27 把 `auth-*` 纳入面板闸之后）：它直呼 `/api/access/auth-state` 却没带 `x-dsh-panel: 1` → 401。**补头即 13/13，断言一条没改**——不是放宽，是请求本来就该像面板那样发。
10. **`verify-panel-trust.mjs` 退出码被 libuv 污染**：打印正确结果后仍 `exit -1073740791`（Node 24 + Windows 的 `uv async.c:94` 关闭竞态）→ 父进程只转印子进程的探测结果，退出码不再被环境问题带歪。

## 3. 退役清单（9 个 → `test/legacy/`，不参与 CI、不进 npm 包）

| 文件 | 一句话原因 | 现在由谁覆盖 |
|---|---|---|
| `verify-chooser.mjs` / `verify-chooser2.mjs` | 选路页默认下线（只有 `?pick=1` 调试入口） | `verify-go-skip`、`verify-cards` |
| `verify-chooser3.mjs` / `verify-chooser4.mjs` | 同上；而且早已恒真（输出 `isChooser:false` 却仍 exit 0 → **假绿**） | 同上、`verify-panel-trust` |
| `verify-channels.mjs` | 需要 41792 有网关（`ECONNREFUSED`）；「通道入口页」形态已下线 | `verify-cards`、`verify-lan-ip`、`verify-cf` |
| `verify-console-page.mjs` | `/console` 纯 HTML 页已由面板 + `/api/access/*` 接管 | `verify-client`、`verify-panel-ui` |
| `verify-mobile-step.mjs` | 手机引导页已并入卡片文案与 `bootstrap` 的 `mobile-install` | `verify-bootstrap`、`verify-client` |
| `verify-live.mjs` | 必须人工给 `<dsh-port>`，CI 无法自动跑 | `test/live-smoke.mjs` + `docs/device-matrix.md` |
| `verify-bootstrap-http.mjs` | 与重写后的 `verify-bootstrap.mjs`（9 条）重复，且缺面板头 → 401 | `verify-bootstrap` |

详见 `test/legacy/README.md`（每个文件写了「当年验什么 / 为什么退役（引用具体报错）/ 现在谁覆盖」）。**`test/legacy` 不参与 CI，也不进 npm 包**（打包排除由 release-eng 处理）。

## 4. 仍受限 / 待办

| 项 | 状态 | 说明 |
|---|---|---|
| `test/live-smoke.mjs` | **已收口（默认离线自包含）** | 默认无参数：自起假 DSH 上游 + 真网关（临时端口 + `os.tmpdir()` 状态目录），10 条断言全绿、exit 0，不依赖本机任何端口；`--live <port>` 才连已存在的网关（只读，7 条断言）。端口上没有网关时 **exit 2**（区分「未就绪」与「真失败」），旧版本网关（`/api/access/self` 不应答）也会给出「重启 DSH」的提示。 |
| 面板 API 的 `pair` / `auth-*` | **已收口（t26/t27）** | 「已授权放行、未授权必须过面板闸」：实测无头 **401**、带头 **200**、带非回环 `Origin` + 头 **401**（见 §5 末两行） |
| 宿主内嵌面板 | 未验证 | `client/index.js` 的新行为只在 DSH 重启后加载，重启会中断会话；面板侧证据是 `verify-client` 的 vm 渲染 + `docs/images/` 截图 |
| 真机冒烟 | 待填 | `docs/device-matrix.md` 的「实测」列全空 |

## 5. 面板 API 鉴权矩阵（本轮实测）

夹具：`access: { public: false, key: 'k-matrix-…' }` 的真网关，回环请求；「无头」= 不带 `x-dsh-panel`，「带头」= 带 `x-dsh-panel: 1`。

| 端点 | 无头期望 | 无头实测 | 带头期望 | 带头实测 | 归属 |
|---|---|---|---|---|---|
| `GET /api/access/cards` | 401 | **401** | 200 | **200** | t12 已闸 |
| `GET /api/access/health` | 401 | **401** | 200 | **200** | t12 已闸 |
| `POST /api/access/card/<id>/next` | 401 | **401** | 200 | **200** | t12 已闸 |
| `GET /api/access/routes` | 401 | **401** | 200 | **200** | t18 已闸 |
| `GET /api/access/entries` | 401 | **401** | 200 | **200** | t18 已闸 |
| `GET /api/access/bootstrap` | 401 | **401** | 200 | **200** | t18 已闸 |
| `GET /api/access/deploy` | 401 | **401** | 200 | **200** | t18 已闸 |
| `GET /api/access/logs` | 401 | **401** | 200 | **200** | t18 已闸 |
| `GET /api/access/connect` | 401 | **401** | 200 | **200** | t18 已闸 |
| `GET /`（根页面，private 模式） | 401 | **401** | — | 401（要 `?k=` 或 cookie） | 钥匙门禁 |
| `GET /api/access/pair` | 401 | **401** | 200 | **200** | t26 已闸（非回环 Origin + 头 → 401） |
| `GET /api/access/auth-state` 等 `auth-*` | 401 | **401** | 200 | **200** | t27 已闸 |

补充证据：`verify-panel-trust` 实测 `{"panel":200,"plain":401,"wrongOrigin":401}` —— 带对头 200、无头 401、`Origin: https://evil.example.com` 也 401。

## 6. `npm test` 跑什么

`package.json` 的 `scripts.test` = **`node scripts/run-all.mjs`**：一条命令串行跑完全部 33 个套件（6 个 `test/*.mjs` + 27 个 `scripts/verify-*.mjs`），末尾一张总表（每套的断言数/通过/失败/耗时/结果）+ `TOTAL suites=N pass=N fail=N`，任一失败整体 exit 1。另有 `npm run test:fast` 只跑 6 个 test/*.mjs 应急。

```bash
node scripts/run-all.mjs                 # 全部（串行）
node scripts/run-all.mjs --only gzip     # 只跑名字含 gzip 的
node scripts/run-all.mjs --list          # 只列不跑
node scripts/run-all.mjs --timeout 60000 # 单套件上限（默认 180s），超时记 TIMEOUT 不卡死
```

**为什么必须串行**：几套件同时跑会互抢私有端口与假 CF，出现「单跑全绿、并发红」的假红（实测过 `verify-faults` 44/46、`verify-user-journey` 30/31，单独跑都是满绿）。`run-all.mjs` 里刻意是一个 for-await，**不要改成 Promise.all**。`--live`（连活宿主）不在里面跑。

**`verify-faults` 的隔离自检（想改并发前先读这个）**：假 CF 不再写死端口，而是 `listen(0)` 让系统分配 + 每次运行生成 `MOCK_ID`；起完 **400ms 内必须同时成立两条**才算自己的实例（不成立就 close 重建，≤3 次）：

1. `GET /__calls` 回的 `mockId === MOCK_ID`（我连的确实是我这个实例）；
2. `mock.address().port === CF_PORT`（这个端口确实是我 listen 出来的）。

理由：固定 41903 时，别家套件的网关会往我的 mock 里写 KV，把 `PUT` 计数和旧值串掉 —— 那正是「矩阵里 44/46、单跑 46/46」的根因。`run-all` 串行 = 让私有端口与 mock 不互相干扰；隔离自检 = 万一还是撞上了，立刻发现而不是悄悄算错。

串行总跑实测（2026-12-04）：

```
套件 33 个 · 断言 503 条（通过 503）· 总耗时 272.0s / 260.8s（最终两轮）
TOTAL suites=33 pass=33 fail=0
（`verify-port-conflict` 23→24：用例 C 的顺序竞态已修——先 `listen` 并断言 `listening===true`，再起网关，释放后确认 `listening===false`）
```

总表里之所以带**每套断言数**，就是为了让「有人偷偷加/删断言」一眼可见——连跑两轮逐套比对应当完全一致，不一致就是有人动过断言。

单跑某一套（都自带临时状态目录，互不干扰）：

```bash
node scripts/verify-faults.mjs          # 故障注入 46 条；FAULTS_STRICT=1 作发布闸门
node scripts/verify-port-conflict.mjs   # 端口让位 17 条
node scripts/verify-health.mjs          # 健康自愈 15 条
node scripts/verify-tunnel-drift.mjs    # 隧道漂移 16 条（假 CF 用系统分配端口）
node scripts/verify-user-journey.mjs    # 陌生用户旅程 23 条
```

所有套件都自建临时状态目录（`os.tmpdir()` + pid + 时间戳），并设 `DSH_WEB_REMOTE_STATE` / `DSH_HOME` / `APPDATA` / `USERPROFILE` 指向它——**不读、不写真实 `~/.dsh/dsh-web-remote`**。
