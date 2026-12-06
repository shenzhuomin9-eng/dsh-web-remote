# 接手须知（HANDOFF）

> 给下一位接手这个项目的开发者/agent。先读这一页，再读 [REQUIREMENTS.md](REQUIREMENTS.md)。

## 1. 现状一句话

**四张通道卡片已可用、Cloudflare Worker 固定域名已真实部署、M1 三项健壮性（端口让位 / 15s 自愈 / 隧道漂移自动同步 + quick tunnel 掉线自愈）已落地；验收 33 个套件、508 条断言，一个入口 `node scripts/run-all.mjs` 全绿（数字会变，以总表为准）。** GitHub 已发布 [v0.6.3](https://github.com/shenzhuomin9-eng/dsh-web-remote/releases/tag/v0.6.3)；剩余人工项只有 Tailscale 账号登录与真机冒烟（§4）。门槛是 `TOTAL ... fail=0`（见 §2）。

## 2. 一分钟跑起来

先语法检查（9 个入口，`node --check` 全过才能继续）：

```bash
cd "E:/google drive mirror/Project/dsh_web_remote"
node --check lib/index.js
node --check lib/gateway.js
node --check lib/cards.js
node --check lib/tunnel-sync.js
node --check lib/cf-worker.js
node --check lib/install.js
node --check lib/deploy.js
node --check client/index.js
node --check scripts/watchdog.mjs
```

再跑全部套件 —— **一个入口就够**：

```bash
npm test                                  # = node scripts/run-all.mjs
node scripts/run-all.mjs --list           # 只列（首行自报「会跑 33 个套件」）
node scripts/run-all.mjs --only cards     # 只跑名字含 cards 的
node scripts/verify-cards.mjs             # 单跑某一套就直呼它
```

`run-all.mjs` 串行跑 **33 个套件（6 个 `test/*.mjs` + 27 个 `scripts/verify-*.mjs`）**，末尾一张总表（每套 断言/通过/失败/耗时/结果）+ `TOTAL suites=33 pass=33 fail=0`，任一失败整体 exit 1，单套默认 180s 上限（超时记 TIMEOUT 不卡死）。整轮约 **4~5 分钟**。

> **数字一律以总表为准**：这轮计数从 149→341→460→**508** 变过，硬爬一个数字迟早过期。当前实测：**33 套件 / 508 条断言 / 全 PASS / exit 0（约 4~5 分钟，以总表为准）**。

**为什么必须串行**：几套同时跑会互抢私有端口与假 CF，出现「单跑全绿、并发红」的假红。`run-all.mjs` 里刻意写成 for-await，注释里也写了**不要改成 `Promise.all`**。

**跑测前先清场（不清场会看到假红）**：上一次跑挂掉留下的 mock 会让下一次报 `EADDRINUSE`、或让「零 fetch / 去重」类断言读到上一个进程的计数：

```bash
netstat -ano | grep -E ':(41795|41903|41901)\b' | grep LISTENING   # 有输出就是残留
taskkill /PID <pid> /F                                            # MSYS 里加 MSYS_NO_PATHCONV=1
```

还有一条：**`lib/` 正在被改的时候跑测试会红，属预期**，以终验（`TOTAL ... fail=0`）为准，别在重构中途下结论。

### CI 覆盖

`.github/workflows/ci.yml` 的 ubuntu job 用 **glob 循环 `for f in scripts/verify-*.mjs`** 跑全部 27 个 verify 套件（新加的 verify 自动进 CI，不会再出现「写了套件没人守」）；windows job 另跑 M1 那 4 套 + `verify-headers`（真 curl 探测）+ `verify-faults`（`FAULTS_STRICT=1`，发布闸门）。
`test/*.mjs` 目前只在本地 `run-all` 里跑，CI 没接。

**`test/legacy/`（9 个已退役）**：选路页 / `/console` / 手机引导页这些页面形态在 0.6.0 已经不存在。它们**不参与 CI**；`package.json` 的 `files` 只收 `test/*.mjs`，**不含 `test/legacy/`**，所以也不进 npm 包（已用 `npm pack --dry-run` 核实）。详见 [../test/legacy/README.md](../test/legacy/README.md)。

零 npm 依赖，只用 Node 内置模块；脚本全部相对路径，任何目录都能跑。

**e2e 证据不进发布包**：真机 E2E 的会话记录在 `docs/e2e/2026-12-04.md`、截图在 `docs/images/e2e/`——它们是「我们的测试日志」，仓库里留着可追溯，但 `files` 的 `docs/*.md` / `docs/images/*.png` 通配符不匹配子目录，**不进 npm 包**（`npm pack --dry-run` 里 `docs/e2e` 命中 0）。对应的 harness 脚本（`scripts/e2e-cleanroom.mjs` / `e2e-gw.mjs` / `e2e-panel-harness.mjs`）**在包里**——那是给贡献者复现真机流程的工具，取舍见 `docs/release-checklist.md` §3。
`node scripts/make-doc-shots.mjs` 重出 `docs/images/` 的 5 张截图（真实卡片模型渲染，中间 HTML 落在 `C:/tmp/shot-src` 并自动清理）。

## 3. 关键位置

| 东西 | 位置 |
|---|---|
| 本仓库（开发用） | `E:\google drive mirror\Project\dsh_web_remote` |
| 插件安装软链 | `D:\dsh-home\profiles\desktop\node_modules\dsh-web-remote` → 本仓库 |
| 运行期状态（key/token/隧道） | `C:\Users\szm\.dsh\dsh-web-remote`（**不在仓库里**） |
| 网关端口 | 41790 插件内 · 41794 局域网 · 41901 中转 |
| 41790 的**实际**占用者（2026-12-04 13:38 实测） | 不是本仓库：旧拷贝 `…\default-workspace\dsh-web-remote`（v0.5.0、无 `lib/tunnel-sync.js`），PID 16296、`scripts/gw-standalone.mjs`。重启前先按 [troubleshooting.md](troubleshooting.md) 的 ⓪ 清掉，否则新插件只会 `occupied-foreign` 退避重试 |
| 隧道漂移同步（M1） | `lib/tunnel-sync.js`（5s 读 `primary.txt` → 写 Cloudflare KV，去重结果落 `kv-sync.json`） |
| 端口让位 + 自愈（M1） | `lib/gateway.js`（`portPolicy` / `attemptBind` / `planPortRetry` / `healthCheck` / `rebind`） |
| 健康读数 | `GET /api/access/health`（需 `x-dsh-panel: 1`）、`GET /api/access/self`（不需，用于判断占用者是不是自己） |
| 文档 | `docs/device-matrix.md`（真机冒烟）· `docs/troubleshooting.md`（按症状排障）· `docs/images/`（5 张截图） |

改完代码要**重启 DSH**（插件启动时加载）。

## 4. 还差什么

已完成的（M1）：

- [x] **端口冲突让位**：41790 被占用时不抛错、不退出、不强杀占用者，按 `1.2→2→3→5→8→13→20s` 退避、**第 5 档后封顶 20s**（永不放弃；释放后最长约 20s 接管），`portPolicy.state` 区分 `occupied-by-self` / `occupied-foreign`，面板横幅带「约 X 秒后重试」倒计时（`scripts/verify-port-conflict.mjs` 22 条）；
- [x] **15s 健康自愈**：按 `server.listening` / `relayServer.listening` 判活，掉线原地重绑，`health.rebinds` 可查（`scripts/verify-health.mjs` 15 条）；
- [x] **隧道地址漂移自动同步 KV**：5s 读 `primary.txt`，值变了才写，失败保留重试并让卡片常驻黄字提醒（`scripts/verify-tunnel-drift.mjs` 15 条）；
- [x] **健康端点**：`GET /api/access/health`（面板横幅 + 排障同源读数）；
- [x] **面板容错**：网关没起来时显示「网关未就绪，正在重试…」（3s×40 自动重试），不把 `Failed to fetch` 甩给用户；
- [x] **4 个验收脚本**：陌生用户旅程 / 端口冲突 / 隧道漂移 / 重启自愈（§5.2），共 68 条断言；
- [x] **文档**：`docs/device-matrix.md`（真机冒烟清单 + 390 折行取舍）、`docs/troubleshooting.md`（按症状排障 ①–⑨ + 重启后 3 分钟自检 8 条）、README 与本文的跑测清单（清单按实际文件重算，不写死数量）；
- [x] **截图 5 张**：`docs/images/`（由 `scripts/make-doc-shots.mjs` 从真实卡片模型渲染）。

还差的：

1. **真机冒烟留空待填**：`docs/device-matrix.md` §5 的实测表需要有人拿 iPhone / Android / iPad / 桌面真机各走一遍（6 项 × 5 设备），当前全部空着；
2. **生产推送需要 token 权限**：现有 fine-grained token 无新仓库写权限 → 改 Repository access 为 All repositories，或换 classic token（`repo`+`workflow`）（§6.1）；
3. **市场 PR**：`verify-marketplace.mjs` 自检已绿（10 条），提交流程本身还没走；
4. **发版收尾**：版本号三处同步 —— `package.json` 的 `version` / **`lib/index.js` 的 `PLUGIN_VERSION`** / `CHANGELOG` 的标题（`cordis.patch.yml` 里**没有**版本号，别去那儿找）；这一步由 `verify-package` 的「PLUGIN_VERSION 与 package.json 同步」那条守着，跑 `node scripts/verify-package.mjs` 就能验。另加 `private:false`、`npm pack` 产物核验；
5. ~~CI 覆盖不全~~ —— **已补齐**：ubuntu job 现在 glob `scripts/verify-*.mjs`（27 个全跑，新加的 verify 自动进 CI），windows job 加跑 `verify-headers` 与 `verify-faults`（`FAULTS_STRICT=1`）。仍差一项：`test/*.mjs` 只在本地 `run-all` 里跑，CI 没接。

## 5. 禁区（都踩过，别再踩）

- **不要删** `~/.dsh/dsh-web-remote` 下的 `cf-token.txt` / `worker-domain.txt` —— 删了面板会退回"配置 Worker"（真实事故）；
- **不要手动改 `kv-sync.json` 骗过同步** —— 它是去重依据：`value` 相同且 `ok:true` 时插件会认为「已同步」而停止真正写 KV，手改只会让 Worker 永久 502。要重同步就删掉这个文件让它重建，或等下一个 5s 周期；
- 测试必须用 `DSH_WEB_REMOTE_STATE` 指向临时目录，**不许碰真实状态目录**；
- **不要加"自动切线路"** —— 产品主张是四通道并列、用户自己选；
- 不要提交 `.secrets/`、`cf-token.txt`、`worker-domain.txt`、`access-key.txt`、`primary.txt`（`.gitignore` 已覆盖，`git check-ignore` 可验证）。

## 6. 代码地图

| 文件 | 作用 |
|---|---|
| `lib/gateway.js` | 网关主体：路由、HTML 注入、缓存、卡片 API、卡片动作分发 |
| `lib/cards.js` | 四张卡的数据模型 + 中转工具清单（**改文案/顺序改这里**） |
| `lib/worker-deploy.js` | Cloudflare API：验证 token / 账号 / KV / 上传 / 子域 |
| `lib/tunnel-sync.js` | 隧道地址漂移 → KV 同步（5s 轮询、去重、失败重试、`kv-sync.json` 读写） |
| `lib/bootstrap.js` | tailscale、cloudflared 探测与状态快照 |
| `lib/inject.js` | 注入到 DSH 页面的脚本（只注册 SW，**不自动切线路**） |
| `client/index.js` | 设置页面板（模块加载器 + React.createElement） |
| `scripts/verify-*.mjs` | 全部测试；**改行为先改对应断言** |

## 7. 常用调试

```bash
# 面板卡片的真实数据
curl -s -H 'x-dsh-panel: 1' http://127.0.0.1:41790/api/access/cards | head -c 400

# 网关日志
tail -20 ~/.dsh/dsh-web-remote/access.log

# Cloudflare 重同步（token 已存本地时可省略 CF_TOKEN）
CF_TOKEN=... CF_FALLBACK=https://<host>/ node scripts/cf-sync.mjs
```
