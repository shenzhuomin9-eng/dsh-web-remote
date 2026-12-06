# 发版检查表 — dsh-web-remote 0.6.0

> 生成时间：2026-12-04（M1 收尾轮）
> 本文件只记录**本地已经做完并验证过的准备**与**等用户点头才执行的命令**。
> 本轮**未产生任何远端动作**：没有 `git push`、没有 `git tag`、没有 `gh release create`、
> 没有 `npm publish`、没有向 awesome-dsh-plugin 提 PR，也没有调用 GitHub API。

---

## 0. 一句话现状

本地发布物已经齐了：版本号统一到 `0.6.0`、`private: false`、`files` 收成 20 项显式白名单
（e2e 会话报告与证据图、退役 selftest、一次性 `.cjs`/`.ps1`/调试脚本都不进包，tarball **1.0 MB / 102 文件**）、
CHANGELOG 就位、CI 双 job 覆盖全部 27 个 verify 套件（windows 带 `FAULTS_STRICT=1` 发布闸门）、市场 YAML 自检 10/10、
发布闸门本地 46/46 全过。
**唯一挡住「发出去」的是令牌权限**（见 §7），其余全是等确认的命令。

---

## 1. 全套件绿

口径以 [verification.md](verification.md) 为准（t13 重写过的实跑账本，逐套贴 SUMMARY；
本文件不再抄一遍数字 —— 抄一遍就会过期）。

本轮我自己复跑过、且直接决定「能不能发」的三项：

| 命令 | 断言 | 结果 |
|---|---|---|
| `node scripts/verify-package.mjs` | 9 | 9/9（含 `PLUGIN_VERSION` = 0.6.0 断言） |
| `node scripts/verify-marketplace.mjs` | 10 | 10/10 |
| `FAULTS_STRICT=1 node scripts/verify-faults.mjs` | 46 | **46/46，exit 0，XFAIL=0** |

第三条是**发布闸门**：默认模式下已知缺陷记 `XFAIL`、不计退出码；`FAULTS_STRICT=1` 下一条都不许 XFAIL。
CI 的 `robustness-windows` job 就是按这个开关跑的，本地已先验过 46/46，
所以它不是「写着等着红」的门。

历史口径提醒（旧文档里的数字都过时了，别再引用）：「13 套件 / 188 断言」「80 断言」；
`verify-faults.mjs` 现在是 46 条（t12 关掉 D1–D5 后从 36 + 7XFAIL 变成 46/46），
`scripts/verify-client.mjs` 重写后是 36 条。

未纳入套件的事：`docs/device-matrix.md` §5 的**真机冒烟表仍空着**（6 项 × 5 设备），
需要有人拿 iPhone / Android / iPad / 桌面真机各走一遍。这不挡发版，但挡「全平台验证完毕」的说法。

**两个数字别混用（口径对照）**：
- **104** = 密钥闸 `check-no-secrets.mjs` 的断言数（102 个进包文件 + 2 条元检查；e2e 报告出包前是 105）；
  `--tracked` 模式是 **260**（258 个文件 = git 跟踪 + 未跟踪未忽略 + 2 条元检查）。这是**安全闸**，不是测试套件。
- **375** = `scripts/verify-*.mjs` 24 个计数型套件的断言数（§1.1 表）；t31 的 `run-all.mjs`
  把 `test/*.mjs` 也算进来，是 **33 套件 / 460 条断言**。
三者不是一回事，别拿 105 去和 460 对账。

### 1.1 全量实跑（27 个 `scripts/verify-*.mjs`，2026-12-04 13:26–13:31 本机 Windows）

`for f in $(ls scripts/verify-*.mjs); do node "$f"; done`，逐个记 exit code 与它自己的输出：

| # | 脚本 | exit | 断言 / 输出 | 耗时 |
|---|---|---|---|---|
| 1 | `verify-bootstrap.mjs` | 0 | 9/9 通过 | 4s |
| 2 | `verify-cards-click.mjs` | 0 | SUMMARY 6/6 | 0s |
| 3 | `verify-cards-ui.mjs` | 0 | SUMMARY 16/16 | 0s |
| 4 | `verify-cards.mjs` | 0 | SUMMARY 17/17 | 3s |
| 5 | `verify-cf.mjs` | 0 | SUMMARY 8/8 | 3s |
| 6 | `verify-client.mjs` | 0 | SUMMARY 36/36 | 0s |
| 7 | `verify-connect-api.mjs` | 0 | 14/14 通过 | 16s |
| 8 | `verify-contract.mjs` | 0 | SUMMARY 21/21 | 0s |
| 9 | `verify-cred.mjs` | 0 | SUMMARY 5/5 | 0s |
| 10 | `verify-deploy-api.mjs` | 0 | 12/12 通过 | 5s |
| 11 | `verify-e2e-panel.mjs` | 0 | JSON 6 个标志全 true | 2s |
| 12 | `verify-faults.mjs` | 0 | SUMMARY 46/46 | 59s |
| 13 | `verify-go-skip.mjs` | 0 | SUMMARY 3/3 | 1s |
| 14 | `verify-headers.mjs` | 0 | SUMMARY 16/16 | 0s |
| 15 | `verify-health.mjs` | 0 | SUMMARY 15/15 | 5s |
| 16 | `verify-jobs.mjs` | 0 | JSON（jobsBefore=0、cf-install started） | 4s |
| 17 | `verify-json-gzip.mjs` | 0 | SUMMARY 9/9 | 9s |
| 18 | `verify-lan-ip.mjs` | 0 | 10/10 通过 | 2s |
| 19 | `verify-logs-api.mjs` | 0 | 12/12 通过 | 1s |
| 20 | `verify-marketplace.mjs` | 0 | SUMMARY 10/10 | 0s |
| 21 | `verify-package.mjs` | 0 | SUMMARY 9/9 | 0s |
| 22 | `verify-panel-trust.mjs` | 0 | JSON `{panel:200,plain:401,wrongOrigin:401}` | 5s |
| 23 | `verify-panel-ui.mjs` | 0 | SUMMARY 16/16 | 0s |
| 24 | `verify-port-conflict.mjs` | 0 | SUMMARY 23/23 | **107s**（最长） |
| 25 | `verify-routes-toggle.mjs` | 0 | 15/15 通过 | 2s |
| 26 | `verify-tunnel-drift.mjs` | 0 | SUMMARY 16/16 | 32s |
| 27 | `verify-user-journey.mjs` | 0 | SUMMARY 31/31 | 17s |

**27/27 exit 0**；24 个有断言计数的套件合计 **375 条**，另 3 个（e2e-panel / jobs / panel-trust）
是信息型输出（exit code 即结论）。顺序执行总墙钟约 4 分 40 秒，长尾是 port-conflict（107s）与 faults（59s）。

这 27 个现在**全部进 CI**（ubuntu 用 glob 循环覆盖，见 §8），不再有「写了套件没人守」的洞。

---

## 2. 版本三处一致

| 位置 | 值 | 谁负责 |
|---|---|---|
| `package.json` `version` | `0.6.0` | release-eng（本轮已改） |
| `lib/index.js` `PLUGIN_VERSION` | `0.6.0` | core-eng（已同步，`verify-package` 第 6 项 PASS） |
| `CHANGELOG.md` 顶部小节 | `## 0.6.0 — 2026-12-04（M1 健壮性 + 陌生用户验收）` | release-eng（本轮已加） |

补充：`cordis.patch.yml` **没有版本字段**（只有 `id` / `name` / `config`），所以不存在第四处要同步；
早期文档里「package.json / cordis.patch.yml / CHANGELOG 三处同步」的措辞是错的，实际是上面三处。
`PLUGIN_VERSION` 与 `package.json` 的相等关系由 `scripts/verify-package.mjs` 强制断言，
CI 里也会跑，改版本漏了这一行会直接红。

---

## 3. `files` 干净（20 项显式白名单）

> **取舍（2026-12-04 定）**：`scripts/e2e-cleanroom.mjs` / `e2e-gw.mjs` / `e2e-panel-harness.mjs` **保留在包里**——它们是**贡献者可用的工具**（自己起隔离环境、复现真机点击流程），且脱敏后零真值；而 e2e 的**会话报告**（`docs/e2e/2026-12-04.md`）与截图（`docs/images/e2e/`）**不进包**——那是一次性测试日志，带日期会立刻过期，放包里没有意义（`docs/*.md` 与 `docs/images/*.png` 的通配符不匹配子目录，天然排除）。
>
> **本轮回打复核（t39）**：不是靠文档声明，是 `npm pack` 实测 —— `docs/e2e` 命中 **0**、`docs/images/e2e` 命中 **0**、
> `test/legacy` 命中 **0**；同时 `scripts/e2e-*.mjs` 三个 harness 命中 **3**、`docs/images/*.png` 命中 **5**。
> 取舍落地、两边都对。

`package.json` `files` 现在是 **20 项显式白名单**（逐项可审计，不用任何 `!` negation 猜测）：

```json
["lib", "client", "cordis.patch.yml", "docs/*.md", "docs/images/*.png", "assets",
 "scripts/verify-*.mjs", "scripts/e2e-*.mjs", "scripts/mock-cf.mjs", "scripts/watchdog.mjs",
 "scripts/cf-sync.mjs", "scripts/make-doc-shots.mjs", "scripts/make-market-icon.mjs",
 "scripts/rename.mjs", "scripts/crosscheck-qr.mjs", "scripts/client-module.mjs",
 "test/*.mjs", "README.md", "LICENSE", "CHANGELOG.md"]
```

三轮收窄的账（每一轮都是「仓库留证据、包里不带」同一个原则）：

| 轮次 | 改动 | 效果 |
|---|---|---|
| t5 | `files` 补 `assets` | icon-180.png 才进包（市场条目依赖它） |
| t14 | `"docs"`→`docs/*.md`+`docs/images/*.png`；`"scripts"`→`scripts/*.mjs` | 5.1 MB/245 → 1.0 MB/140 |
| **t28** | `"test"`→`test/*.mjs`；`scripts/*.mjs`→**38 条具名/模式白名单** | 1.0 MB/140 → **1.0 MB/103** |
| **t38/t39** | e2e 会话报告移出顶层 → `docs/e2e/2026-12-04.md`（`docs/*.md` 不匹配子目录，天然出局）；harness 脚本留包 | 1.0 MB/103 → **1.0 MB/102** |

- `test/*.mjs`：只收 6 个现役 selftest（host / auth / entries / qr / deploy / live-smoke）。
  `test/legacy/` 的 **10 个文件（9 个退役脚本 + README）不进包** —— 它们头部就写着「已退役、不参与 CI」，
  进包只会让人误以为那是现役测试。命中数 **0**。
- `scripts`：27 个 `verify-*` + 3 个 `e2e-*` + 8 个工具（mock-cf / watchdog / cf-sync /
  make-doc-shots / make-market-icon / rename / crosscheck-qr / client-module）= **38 个进包**；
  其余 **26 个一次性脚本**（`debug-ts` / `probe-primary` / `make-icon*` / `make-preview` /
  `trigger-picker` / `boot-gw*` / `gw-*` / `ws-probe*` / `_dbg` / `sim-boot` / `smoke-panel` /
  `audit-page` / `check-*` / `deploy-cf` 等）不进包。
- 反向校验：**shipped docs 里引用到的 38 个脚本，全部在包内，missing=0**（避免发出去一份带死链的文档）。
- 安全性已核：`lib/` 里没有任何一处引用本地脚本路径（`grep -rn "scripts/" lib/` 只命中
  Cloudflare API 的 `…/workers/scripts/…` URL），收窄不影响运行期。
- `assets` 保留（`icon-180.png`：README 头图与市场条目都指向它）；`test` 保留现役部分（`scripts.test` 直接跑）。
- 依赖仍然 `{}`（零 npm 依赖，`verify-package` 第 3 项守着）。
- 凭据类文件既不进 `files` 也不在仓库里，产物已逐条核实（见 §4）。

---

## 4. `npm pack` 产物核对（已验，产物已删）

命令：`npm pack --pack-destination C:/tmp/dshpack39`（另有 `npm pack --dry-run --json` 与它逐项对齐）

| 项 | 值 |
|---|---|
| 文件名 | `dsh-web-remote-0.6.0.tgz` |
| **打包时刻** | 2026-12-04 **14:44:28 -05:00** |
| 打包时 `docs/images/` mtime | 2026-12-04 12:39:06 -05:00 → **距打包 2 小时 5 分 22 秒无写入**（5 张正式图最后一张写入于 12:38:55） |
| 打包时 `docs/e2e/` mtime | 目录 14:42:22、`2026-12-04.md` 14:42:52 → 距打包 1 分 36 秒（**且整个目录不进包**，只作写入时序证据） |
| 压缩后 | **1.0 MiB**（**1,045,585 B**） |
| 解包后 | 1,971,723 B（`npm` 报 2.0 MB；`du` 2,140 KB） |
| 文件数 | **102** |
| shasum (sha1) | `65f546828dfa46f1a36493ea9823e9469b57722c` |
| integrity | `sha512-7/GYmZuWxHRjkrlyfOinoXSwYP51dAN5gQXJ+jp352qqgJk2Tepz3mWJ43tg/92hwc7ATCvTbNaIwmfKIUbC+g==` |

**必须有的（逐条 `tar -tzf | grep -x` 验证，11/11 OK）**
`lib/tunnel-sync.js`、`client/index.js`、`cordis.patch.yml`、`assets/icon-180.png`、
`lib/index.js`、`lib/cf-worker.js`、`README.md`、`LICENSE`、`CHANGELOG.md`、
`docs/device-matrix.md`、`docs/troubleshooting.md`。
另（本轮逐项点名核过）：

| 项 | 期望 | 实测 |
|---|---|---|
| `docs/` 顶层 md | 24（e2e 报告已移出） | **24** |
| `docs/images/*.png` | 5 张正式截图（01–05） | **5**（01-panel / 02-cf-expand / 03-relay-tools / 04-mobile / 05-channels） |
| `scripts/e2e-*.mjs` | 3 个 harness | **3**（e2e-cleanroom / e2e-gw / e2e-panel-harness） |
| 现役 `test/*.mjs` | 6 | **6**（auth / deploy / entries / host / live-smoke / qr） |
| `scripts/` 合计 | 38（与 §3 白名单逐项对齐） | **38** |
| 必在的 5 份文档 | release-checklist / troubleshooting / device-matrix / verification / marketplace-submission | **5/5 全在** |

**绝不能有的（逐条计数，16/16 全部 0）**
`.secrets/`、`cf-token.txt`、`worker-domain.txt`、`primary.txt`、`access-key.txt`、
`ts-hostname.txt`、`secret.json`、`state.json`、`access.log`、`.git/`、`node_modules`、
任意 `*.tgz`（含仓库根那个历史 `dsh-web-remote-0.3.0.tgz`）、`preview.html`、
`restart-dsh.cmd`，加上 `.cjs` = 0、`.ps1` = 0。

**「该出局的出局、该留的留」五项命中数（本轮定稿）**

| 模式 | 期望 | 实测 |
|---|---|---|
| `docs/e2e` | 0 | **0** |
| `docs/images/e2e` | 0 | **0** |
| `test/legacy` | 0 | **0** |
| `lib/cf-worker.js` | 1 | **1** |
| `lib/tunnel-sync.js` | 1 | **1** |

**密钥闸（必须绿）**：`node scripts/check-no-secrets.mjs`
→ **`SUMMARY total=104 pass=104 fail=0`**（102 个进包文件 + 2 条元检查：文件清单来源、状态目录凭据比对）；
`node scripts/check-no-secrets.mjs --tracked` → **`SUMMARY total=260 pass=260 fail=0`**（258 个 git 发布面文件 + 2）。
（104 是因为 e2e 报告出包后进包文件从 103 变 102，断言数跟着少 1 —— 不是闸被放宽。）
它判五类：`k=<20+ 位钥匙>`、40+ 位十六进制（校验和标签上下文放行）、真实 `<name>.<account>.workers.dev`、
真实 tailnet 节点名、真实 `192.168.x.y` 设备地址，外加「状态目录里 cf-token/access-key/worker-domain/primary
的实际内容是否以子串出现在包里」。三种接法：`npm run verify`（排在 `verify-package` 之前）、CI 两步、本节。

**包自足性实测**：解到干净目录再跑一次自检 —— `cd x/package && node scripts/verify-package.mjs`
→ **9/9 pass**（102 文件 / `du` 2,140 KB），只多一行预期的
`SKIP 开源文档齐备/.gitignore :: 当前不是 git 检出（npm 永远不打包 .gitignore）`。
另核：解包后的 `docs/` 下**没有 `e2e` 目录**、`docs/images/` 正好 5 张 PNG。
即「装到别人机器上」的那份包自己能验证自己。

核验完 `C:/tmp/dshpack39`（含解包出来的 `x/`）与仓库根新产生的 `.tgz` 都已删除；仓库根的历史
`dsh-web-remote-0.3.0.tgz`（291,306 B，Dec 2 那份）保持原样未动。

### 4.1 包体积：已决并落地（仓库留证据、包里不带）

四轮压下来的曲线（每轮都只靠 `files` 白名单，不引入 `!` negation、不加构建步骤）：

| 版本 | 文件数 | 压缩后 | 说明 |
|---|---|---|---|
| t5 之前 | 245 | 5,147,300 B | `docs`/`scripts`/`test` 整目录 + 未收 docs |
| t14 | 140 | 1,039,113 B | e2e 图 + `.cjs`/`.ps1` 出局 |
| **t28** | 103 | 1,031,686 B | + `test/legacy` 10 个退役文件、26 个一次性脚本出局 |
| **t38/t39（最终）** | **102** | **1,045,585 B** | e2e 会话报告移出 `docs/` 顶层（`docs/e2e/`）→ 出包；harness 脚本留包 |

净效果：**245 → 102 个文件（−143）**、**5,147,300 → 1,045,585 B（−79.7%）**，必需项一个没少（11/11 在包内、38 个文档引用脚本零死链）。
**实现**：全部靠 `files` 显式白名单，不使用 `!` negation，也不引入任何构建步骤。

**遗留观察**：`docs/images/e2e/` 现有 20 张、约 6.5 MB，只在仓库里（不进包，不影响发布体积）；
`docs/*.md` 里对它仍是**零引用**，等于只有跑测的人知道它们存在 —— 要不要在文档里引用几张，由 docs-eng 定。

### 4.2 `scripts/` 盘符硬编码审计（t28 要求：排除或改成读环境变量）

审计命令：`grep -rn "dsh-home\|file:///C:\|C:/Users" scripts/*.mjs`

**处理方式：分两类，都不是「放着不管」**

**① 一次性 / 本机开发脚本 —— 排除（不进包）**，共 26 个，含全部 6 个盘符硬编码的：
`debug-ts.mjs`、`make-icon.mjs`、`make-icon2.mjs`、`make-preview.mjs`、`probe-primary.mjs`、
`trigger-picker.mjs`（其余 20 个是 `boot-gw*` / `gw-*` / `ws-probe*` / `_dbg` / `sim-boot` /
`smoke-panel` / `audit-page` / `check-*` / `deploy-cf` 等一次性探针与改写器）。
理由：它们只服务本机开发，公开包里是噪音；排除靠 `files` 白名单（可逆、零构建步骤）。

**② 文档引用的现役脚本 —— 改掉盘符（不排除）**，共 4 处（都在 `scripts/` 下，逐处已跑套件证明无回归）：

| 文件 | 原来 | 现在 | 为什么不能只排除 |
|---|---|---|---|
| `verify-panel-trust.mjs` | `import … from "file:///C:/Users/szm/.dsh/profiles/desktop/node_modules/dsh-web-remote/lib/index.js"` | `import … from "../lib/index.js"` | 它被 `docs/verification.md` 引用；原写法**在别人机器上直接 ENOENT**，包内等于坏件。改后输出不变：`{"panel":200,"plain":401,"wrongOrigin":401}` |
| `verify-user-journey.mjs` | 断言 `D:/dsh-home/cf-relay/worker.js` 存在 | 断言仓库内 `lib/cf-worker.js` 存在 | 原断言**在本机以外必然 FAIL**，会让用户以为套件坏了；改后 23/23 |
| `verify-cf.mjs`（注释） | 「不依赖 D:/dsh-home/cf-relay」 | 「不再依赖本机 cf-relay 目录」 | 同一目录被 4 处引用，不排除 |
| `make-doc-shots.mjs`（注释） | 「D:/dsh-home/dsh-web-remote 里的 …」 | 「真实状态目录里的 …」 | README 引用该生成器 |

回归证据：`verify-panel-trust` exit 0 输出不变、`verify-user-journey` **23/23**、`verify-cf` **8/8**、
`verify-package` **9/9**。

**③ 仍留在包内、但属于「有意的 legacy 兜底」**（不在我的改动范围，记录在案）：

| 位置 | 内容 | 判断 |
|---|---|---|
| `lib/bootstrap.js:247` | `existsQuiet('D:\\dsh-home\\cloudflared\\bin\\cloudflared.exe')` | 运行期探测，`existsSync` 门槛，命中不了就是 false；属 core-eng 的老布局兜底 |
| `lib/worker-deploy.js:151,169` | `path.join('D:/dsh-home/cf-relay','worker.js')` 兜底候选 | 同上，且 `docs/config-schema.md` 把它写成公开支持的兼容行为 |
| `lib/cards.js:95`、`lib/tunnel-sync.js:41`、`lib/worker-deploy.js:136,144` | 注释里的历史说明 | 纯注释，无行为 |

结论：**`scripts/` 下的盘符硬编码已清零**（剩下 `path.join(root,'dsh-home')` 这种是临时目录名，
不是盘符路径）。`lib/` 那 3 处是**有文档背书的兼容兜底**，要彻底清掉得 core-eng 决定
（我的建议：0.7 起改成纯 `DSH_WEB_REMOTE_LEGACY_TUNNEL_DIRS` / `CF_WORKER_DIR` 驱动，去掉默认盘符，
但那是 lib/ 的改动，不属发布打包范围）。

**已删除 5 个一次性脚本（`git rm`，t34）**：`scripts/debug-ts.mjs`、`scripts/make-icon.mjs`、
`scripts/make-icon2.mjs`、`scripts/probe-primary.mjs`、`scripts/trigger-picker.mjs`。
理由：它们只服务本机开发（写死 `D:/dsh-home/...`），不进 CI、不在 test 链、也不进包，
但**仍被 git 跟踪** —— 公开后别人会看到一堆「只在我的机器上能跑」的脚本。
`scripts/make-preview.mjs` **保留**（它是文档预览生成器，有复用价值），但已改成只读夹具（见 §4.3）。
另把 9 个已移进 `test/legacy/` 的退役脚本的**删除落定**（原先工作树删了、索引还留着），
索引与工作树从此一致。

**`.gitignore` 补 `.agent-teams/`**：团队协作运行期状态（`team.json` / `inbox/*.jsonl`）里引用了真实
access key、worker 子域、tailnet 主机名、局域网 IP —— 它不是项目内容，`git add -A` 时绝不能被带回首次提交。
`--tracked` 模式把「未跟踪但没被忽略」的文件也纳入扫描，正是这一步把它抓出来的（38 处命中）。

### 4.3 密钥闸的根因修复（`scripts/make-preview.mjs`）

**事故**：真实 access key 曾出现在仓库根的 `preview.html` 里。根因是 `scripts/make-preview.mjs`
把 `stateDir` 指向真实状态目录、并把真钥匙**写死进源码**，于是生成器每次跑都把真凭据摊进产物。
`preview.html` 当时只是「恰好」被 `.gitignore` 与 `files` 白名单挡在包外 —— 没有任何机制保证它以后也挡得住。

**修法（只读夹具）**：
- `stateDir` 改成 `fs.mkdtempSync(os.tmpdir())` 的空目录，一个字节真实状态都不读；
- `key` 改成 4 位占位 `demo`（故意短于真钥匙的 20+ 位，`{20,}` 规则天然不命中）；
- `lanIp` → `192.168.1.10`（示例网段）、`hostname` → `demo-node.tailnet-example.ts.net`（占位 tailnet）；
- 文件头写明硬规矩：**禁止读真实状态目录，只能读夹具**，并给出自检命令。

**重生成证据**：`cd scripts && node make-preview.mjs` → `preview.html 已生成 4041 bytes`；
`grep -cE "k=[A-Za-z0-9_-]{20,}" preview.html` = **0**；
`grep -cE "<真实 key 的前 5 位>|dsh-home|<真实机器名>|192\.168\.76\." preview.html` = **0**（真钥匙 / 真实状态目录 / 真实 tailnet / 真实网段全部消失）。

**顺带清掉的同类残留**（同一网段的真实设备地址（`192.168.<真实网段>.x`）曾出现在 4 个随包发布的脚本夹具里）：
`verify-lan-ip.mjs`（12 处 → `192.168.1.11`）、`verify-cards.mjs`（2 处）、`verify-cards-ui.mjs`（1 处）、
`verify-cards-click.mjs`（1 处）→ `192.168.1.10`。改完逐个套件复跑，断言数与结论不变（见 §1.1）。
规则本身也放宽到「放行 `192.168.0.x` / `192.168.1.x` 两个教科书示例网段」，真实网段仍然会被抓。

**闸的范围边界（必须知道）**：这道闸只扫「将来会进包的文件」。不在 `files` 白名单里的脚本它管不到 ——
本轮全仓按前缀复查，发现 `scripts/gw-standalone.mjs`（t28 已排除出包的一次性启动器）里**仍写死着同一个真钥匙**，
已改成 `process.env.DSH_ACCESS_KEY || "demo-standalone-fixture"`。复查命令与结果：

```
grep -rl "<真实 key 的前 12 位>" . --exclude-dir=.git --exclude-dir=.agent-teams   # 无输出 = 工作树里没有这份真钥匙
```

若以后要覆盖「整个仓库」而不只是「进包文件」，给本脚本加一个 `--all` 开关（扫 git 跟踪的全部文件）即可，
本次没做是为了不把未打包的一次性脚本也变成发版阻塞。

---

## 5. 等你确认后再执行（一）：打 tag + 建 Release

**§4.1 的打包口径已经定了并落地**（仓库留 e2e 证据、包里不带），所以下面命令可以直接用。
本轮一条都没有执行。

```bash
# 0) 提交本轮改动（发版前必须有一棵干净的树；本轮按硬约束没有 git commit）
cd "E:/google drive mirror/Project/dsh_web_remote"
git status --short          # 应该是干净的
git add -A
git commit -m "release: v0.6.0 — M1 健壮性 + 陌生用户验收"

# 1) 先把 main 推上去（令牌权限修好后）
git push origin main

# 2) 打 tag 并推（annotated tag，Release 直接引用它）
git tag -a v0.6.0 -m "dsh-web-remote v0.6.0 — M1 健壮性 + 陌生用户验收"
git push origin v0.6.0

# 3) 重新打一次包（上面如果动了 docs/images/e2e，包内容会变，必须重打）
npm pack --pack-destination C:/tmp/dshpack

# 4) 建 Release 并把 tarball 挂上去（gh CLI 已登录台）
gh release create v0.6.0 "C:/tmp/dshpack/dsh-web-remote-0.6.0.tgz" \
  --title "v0.6.0 — M1 健壮性 + 陌生用户验收" \
  --notes-file docs/release-notes-0.6.0.md
```

风险（写清楚，不藏着）：

- **Release 一公开就被搜索引擎和镜像索引**，删了也留痕；`--draft` 可以先存草稿，确认后再 `--draft=false`。
- **tag 推上去就撤不回干净状态**：删远端 tag 后，任何已 fetch 过的克隆里还留着。
- `gh release create` 用到的 `docs/release-notes-0.6.0.md` 目前**不存在** —— 要么我按 CHANGELOG 0.6.0 段
  生成一份，要么把上面的 `--notes-file` 换成 `--notes "$(sed -n '/^## 0.6.0/,/^## 未发布/p' CHANGELOG.md)"`。

---

## 6. 等你确认后再执行（二）：`npm publish`

```bash
# 包名 dsh-web-remote，公开包（private 已改 false，access 显式写 public 更保险）
cd "E:/google drive mirror/Project/dsh_web_remote"
npm publish --access public

# 或者直接发已核验的 tarball（cwd 不敏感，最不容易发错东西）
npm publish "C:/tmp/dshpack/dsh-web-remote-0.6.0.tgz" --access public

# 发完自查
npm view dsh-web-remote version dist.tarball
```

风险（写清楚，不藏着）：

- **`npm publish` 不可撤回地消耗 `0.6.0` 这个版本号**：同名同版本不能覆盖重发，错了只能发 `0.6.1`；
  真要 unpublish，24 小时内可删，但**同一版本号 72 小时内不可复用**，且已缓存的下游仍可能装到旧内容。
- 发布内容 = 上面 §4 那份 tarball（**1.0 MB / 102 文件**，e2e 报告与证据图、退役 selftest、`.cjs` 与一次性脚本均不在内）。
  任何一次 `npm publish` 之后这份内容就不能改了 —— 所以**先 `npm pack` 复核一遍 sha1 再发**。
- 发 npm 前建议 `npm whoami` 确认登录的是**你自己的账号**（不是 CI 机器账号）。
- 若仓库根没有 `npmrc`/token，`npm publish` 会走交互式登录，注意别在共享判断里跑。

---

## 7. 当前唯一阻塞：令牌没有这个仓库的写权限

`git push` 实测返回 **403**。原因：现有 **fine-grained token** 对
`shenzhuomin9-eng/dsh-web-remote` 没有 **Contents: Read and write**。

二选一解除（都在 GitHub 网页上点，不涉及任何脚本）：

1. **改现有 fine-grained token**：Settings → Developer settings → Fine-grained tokens →
   该 token → Repository access 改为 **All repositories**（或只勾 `dsh-web-remote`）→
   Permissions → Repository permissions → **Contents: Read and write**（推 workflow 文件还要
   **Workflows: Read and write**）→ Save。
2. **新建 classic token**：勾 **`repo`** + **`workflow`**（classic 没有仓库白名单问题，最省事）。

解除之前，§5 / §6 的所有命令都会在第一步就 403，**不要反复重试**（GitHub 会对连续失败计入限流）。

**发布前请轮换 access key（用户决定，我不动真实状态目录）**：
这把 key 曾经出现在 `preview.html` 与初始提交 `827c32a` 里，而本仓库的 `.git` 已随 Google Drive
同步到云端 —— **它已经离开过本机**，历史清干净也不等于没人见过。
做法：删掉 `~/.dsh/dsh-web-remote/access-key.txt` 后重启 DSH，插件会自动生成新 key
（等价于换一把锁）。代价：所有旧链接（`?k=<旧 key>`）立即失效，手机/平板上的旧书签要重新扫码。
**这条只能你来决定要不要做，我不碰真实状态目录。**

---

## 7.5 首次推送前必须做的历史清理（方案，**不执行**）

**问题**：真实 access key 与真实 tailnet 主机名在初始提交 `827c32a` 里（`git log -S` 证实，本轮只查不打印真值）。
工作树已经清干净，但**提交历史里还在**。GitHub 一旦公开，历史是公开的。
（本仓库位于 Google Drive 同步目录，`.git` 已被同步到云端，所以更不能当它没发生过。）

**为什么现在做代价最低**：`git tag` = **0**、`.git/refs/remotes` **不存在**、**从未 push 过** ——
没有别人克隆过、没有 PR、没有 Release。重写历史是零副作用的。

### A（推荐）：压成一个干净提交 —— 保留工作树内容，丢弃旧历史

```bash
cd "E:/google drive mirror/Project/dsh_web_remote"

# 0) 先备份：出事能整个还原（这一步别省）
git bundle create ../dsh-web-remote-precleanup.bundle --all

# 1) 从当前工作树开一个没有父提交的干净分支
git checkout --orphan clean
git add -A
git commit -m "feat: dsh-web-remote 0.6.0 — 手机/平板访问自己的 DSH（四通道并列）"

# 2) 用它替换 main
git branch -M main

# 3) 验：历史里不该再有真值（用前缀查，别把真值打出来）
git log -S "<真实 key 的前 12 位>" --all --oneline          # 期望：无输出
git log -S "<真实 tailnet 随机段>" --all --oneline           # 期望：无输出
```

代价：**旧提交哈希全变**（`d5252e7` / `827c32a` 等不再存在）。因为从没 push 过，没有任何人的克隆会失效。

### B（保留历史但清洗）：`git filter-repo`

```bash
pip install git-filter-repo            # 需要额外装工具
printf '<真实 key 的前 12 位>==>REDACTED\ndesktop-<真实机器名>==>demo-node\n' > secrets.txt   # 一行一条 旧==>新
git filter-repo --replace-text secrets.txt
```

代价：要装第三方工具、会改所有涉及文件的哈希、且对「从没 push 过」的仓库**没有任何收益**。
除非你以后想保留这段开发历史，否则不用 B。

### 执行后必须复查

```bash
git log -S "<真实 key 的前 12 位>" --all --oneline     # 必须空
git ls-files | wc -l                          # 跟踪文件数（当前 196，重写后应不变）
node scripts/check-no-secrets.mjs --tracked   # 必须 SUMMARY ... fail=0
node scripts/check-no-secrets.mjs             # 必须 SUMMARY ... fail=0
```

> 本轮**没有执行**上面任何一条重写命令（零远端动作 + 不动历史）。等你点头再动。

---

## 8. CI 现状（写入未触发；零远端动作）

`.github/workflows/ci.yml` 现在是 **2 个 job**，覆盖口径 = `ls scripts/verify-*.mjs`（**27 个全进 CI**）。

**① `test`（ubuntu-latest，node 20/22）—— 主要回归面，4 个 step**
1. `actions/checkout@v4`
2. `actions/setup-node@v4`（矩阵 node 20 / 22）
3. **语法检查**：`node --check` × `lib/index.js`、`lib/gateway.js`、`lib/cards.js`、
   `lib/tunnel-sync.js`、`client/index.js`
4. **verify 全量**：一行 `for f in scripts/verify-*.mjs; do node "$f" …` 循环 ——
   逐个 `::group::▶ scripts/xxx.mjs` 打印脚本名、跑它、让它打自己的 SUMMARY；
   任一失败打 `::error file=…::exit=N` 并继续跑完剩下的，最后汇总
   `覆盖 27 个套件，失败 N 个：<清单>` 并以非 0 退出。
   **用 glob 而不是 27 行清单**：以后新加 `scripts/verify-*.mjs` 自动进 CI，不会再漏。
   job 级 `env: VERIFY_NO_KILL: '1'` —— CI 上不许杀别人的进程，真撞端口就红。

**② `robustness-windows`（windows-latest，node 20/22）—— 真用户环境，9 个 step**
1–2. checkout + setup-node
3. `node --check lib/tunnel-sync.js`
4. `verify-port-conflict.mjs`（端口冲突让位）
5. `verify-health.mjs`（15s 健康自愈）
6. `verify-tunnel-drift.mjs`（隧道漂移自动同步 KV）
7. `verify-user-journey.mjs`（陌生用户旅程）
8. **`verify-headers.mjs`**（本轮新增：含真 curl 探测，Windows 路径最接近真实用户机器）
9. **`verify-faults.mjs` 带 `FAULTS_STRICT=1`＝发布闸门**（strict 下一条都不许 XFAIL，必须 46/46）

### 8.1 覆盖对照（逐个打勾）

ubuntu 的 glob 覆盖全部 27 个（`ls scripts/verify-*.mjs | wc -l` = 27，脚本比对 **uncovered=0**）；
windows 额外点名 6 个（含 4 个 M1 套件 + headers + faults）：

| 套件 | ubuntu（glob） | windows |
|---|---|---|
| verify-bootstrap / cards-click / cards-ui / cards / cf / client / connect-api / contract / cred / deploy-api / e2e-panel / go-skip / jobs / json-gzip / lan-ip / logs-api / marketplace / package / panel-trust / panel-ui / routes-toggle | ✓ | — |
| verify-faults | ✓ | **✓（FAULTS_STRICT=1）** |
| verify-headers | ✓ | **✓** |
| verify-health | ✓ | **✓** |
| verify-port-conflict | ✓ | **✓** |
| verify-tunnel-drift | ✓ | **✓** |
| verify-user-journey | ✓ | **✓** |

合计：**ubuntu 27/27、windows 6 个**（4 个 M1 + headers + faults），没有套件落在覆盖之外。

### 8.2 已退役脚本不会进 CI

`grep -c legacy .github/workflows/ci.yml` = **1**，且那一处是注释：
「已退役脚本都在 `test/legacy/` 下，这里只扫 `scripts/`，所以永远不会被跑到。」
另核 `grep -nE "node .*test/legacy" ci.yml` → **无匹配**，`test/legacy/` 那 9 个退役文件不会被任何 job 执行。

### 8.3 自检证据（本轮实跑）

- **yaml 解析**：`python -c "import yaml; yaml.safe_load(open('.github/workflows/ci.yml'))"` → `YAML OK`；
  `job test` steps=**4**、matrix `[20, 22]`、env `{'VERIFY_NO_KILL': '1'}`；
  `job robustness-windows` steps=**9**、faults step env `{'FAULTS_STRICT': '1'}`。
- **循环体 bash 语法**：把 `run` 块抽成文件跑 `bash -n` → `bash syntax OK`。
- **循环体行为**（用 3 个假脚本实跑：2 过 1 挂）→ 逐组打印脚本名与各自 SUMMARY、
  打出 `::error file=scripts/verify-c.mjs::exit=1`、汇总 `覆盖 3 个套件，失败 1 个： scripts/verify-c.mjs`、
  **LOOP EXIT=1**（失败会真的把 step 弄红）。

### 8.4 仍是风险的三点（不藏着）

1. **ubuntu 上的端口预检必须显式 SKIP，不许静默**（队长要求，归 verify-eng、t13 落地，**不归我改脚本**）：
   非 win32 下这 4 个脚本要打印
   `SKIP: 非 Windows，跳过端口预检（netstat/taskkill 不可用）`。
   在那之前它们是 `execFileSync('netstat')` 抛 ENOENT → `catch` 成 `[]` → 当成「端口空闲」，
   等于**静默假阴性**；真正的保障来自 `robustness-windows` job。落地后本节可删。
2. **时长**：本地顺序跑 27 套约 4 分 40 秒（长尾 port-conflict 107s、faults 59s），
   乘 node 20/22 两个矩阵 → ubuntu job 约 5–10 分钟、windows job 约 4–6 分钟。
   要压到 3 分钟内只能拆 job 并行，但那样会引入端口段冲突（41795–41835 / 41903）。
3. **固定端口段**：4 个健壮性脚本 + faults 用 41795–41903。CI 上每 job 独立 runner 没问题；
   **同一台机器请串行**，别 `&` 起来（faults 被占会自动退到 41890–41899 并打印实际端口）。

---

## 9. 本轮「零远端动作」证据

| 检查 | 结果 |
|---|---|
| `git tag -l` | 前后都是 **0 条**（无新增 tag） |
| `.git/refs/remotes` | 前后都**不存在**（本地从未 fetch 成功，无远端追踪分支） |
| `git log origin/main..HEAD` | 前后都报 `fatal: unknown revision`（`origin/main` 不存在）——状态一致，未产生新远端提交 |
| `git rev-parse --short HEAD` | `d5252e7`（未变；本轮改动全部留在工作区） |
| `git push` / `gh release` / `npm publish` | **未执行** |
| GitHub API 调用 | **无** |
| 仓库根 `dsh-web-remote-0.3.0.tgz` | 未动（291,306 B） |
| `C:/tmp/dshpack` | 已清空删除 |

---

## 10. 打勾清单（发版前逐条过）

- [x] 发布闸门称绿：`FAULTS_STRICT=1 node scripts/verify-faults.mjs` = 46/46、XFAIL=0、exit 0
- [x] `verify-package` 9/9（含 `PLUGIN_VERSION` = 0.6.0）、`verify-marketplace` 10/10
- [x] 版本三处一致（package.json / PLUGIN_VERSION / CHANGELOG）
- [x] `private: false`
- [x] `files` 显式白名单（20 项）：e2e 图、`test/legacy` 10 个退役文件、`.cjs`/`.ps1`、26 个一次性脚本都不进包
- [x] `npm pack` 产物核对（**102 文件 / 1,045,585 B / shasum 65f5468… 已记**，打包时刻 + `docs/images` 与 `docs/e2e` mtime 已记）
- [x] 包自足性：解包后独立跑 `verify-package` 仍 9/9
- [x] `scripts/` 盘符硬编码清零（4 处改掉、26 个一次性脚本排除，见 §4.2）
- [x] CHANGELOG 按 Keep a Changelog，0.6.0 段 Added / Changed / Fixed 齐全
- [x] 密钥闸双模式全绿：默认（进包面）**104/104**、`--tracked`（GitHub 发布面）**260/260**，CI 两步都跑
- [x] 5 个一次性脚本已 `git rm`（debug-ts / make-icon / make-icon2 / probe-primary / trigger-picker）
- [ ] **首次推送前压掉旧历史**（`827c32a` 里带真值，方案见 §7.5，等用户点头）
- [ ] **发布前轮换 access key**（用户决定，见 §7）
- [x] 市场 YAML 自检 10/10（[marketplace-submission.md](marketplace-submission.md)）
- [x] CI 双 job 写入（ubuntu glob 覆盖 **27/27** verify 套件 + windows 4 个 M1 + headers + faults 闸门），未触发
- [ ] **§8.1 显式 SKIP 文案**（verify-eng / t13 落地这 4 个脚本后勾掉）
- [ ] **§7 令牌权限**（403，等解除；解除前别反复重试）
- [ ] 真机冒烟表 `docs/device-matrix.md` §5（不挡发版，挡「全平台已验证」）
