# 改名方案：dsh-access-console → dsh-web-remote（t20 / p16）

> 状态：**draft，未执行**。本文件只是清单与方案；真正的改动在 captain 给出独占窗口（"window ok"）之后由
> `scripts/rename.mjs --apply --window-ok` 一次性完成。
> 快照时间：2026-12-01T19:26Z。快照口径：`default-workspace/dsh-access-console/` 下全文匹配 `dsh-access-console`。

## 0. 为什么要改

已发布消息里 package.json 的 `name` 是 `dsh-web-remote`，而 `PLUGIN_ID`、`cordis.patch.yml` 的 `plugin:`、
状态目录、命名管道 / socket、systemd unit、测试夹具前缀全都还是 `dsh-access-console`。两套名字并存的直接代价：

- 宿主若按包名匹配 patch，`plugin: dsh-access-console` 找不到对应包；
- 状态目录与单实例锁按旧名派生，同机出现"包名新、状态旧"的错位；
- 第三方照文档实现 provider 时，import 的包名（`docs/provider-api.md` 示例）与实际包对不上。

尚未发布、没有用户状态，一次改干净的成本最低。

## 1. 快照：95 处 / 37 个文件

最初评估 57 处 → 本次快照 95 处（37 个文件），增量来自 client 拆 chunk（`client.*.js` 11 个）、
新增 `lib/auth.js` `lib/entries.js` `lib/qr.js` 与三个 selftest。

**这是移动靶**：host-dev / client-dev 仍在往该目录写（观测到的最近写入间隔 ≤ 30 s），脚本此刻实时输出已是
**101 处 / 40 文件**（含 `package.json`、`scripts/watchdog.mjs`、`scripts/verify-package.mjs` 等新增文件）。
下表按类别给口径，处数以 `node scripts/rename.mjs --json` 的实时结果为准。

| 类别 | 处数 | 代表位置 | 说明 |
|---|---|---|---|
| 文件头注释 | 32 | `lib/gateway.js:1` `// dsh-access-console / lib/gateway.js` | 纯注释，机械替换 |
| 插件标识常量 / loader id | 20 | `lib/index.js` `PLUGIN_ID`、`client/index.js` `id:`、`scripts/verify-client.mjs` 的 `eq(record.id, …)` | **语义核心**，面板与宿主都按它认插件 |
| 设置页 section id | 4 | `client/index.js` `SECTION_ID = 'dsh-access-console-settings'` | 与插件 id 同源派生，必须同改 |
| 状态目录 / 状态文件名（文档） | 9 | `$DSH_HOME/dsh-access-console/{secret.json,state.json,access.log}` | 目录名由 `PLUGIN_ID` 派生（`stateDirFor()`），改常量即改目录 |
| systemd / launchd 名称与日志路径 | 7 | `dsh-access-console.service`、`Library/Logs/dsh-access-console.log` | 守护按 id 命名，改名要重装守护 |
| 日志前缀 / 面板 warn | 7 | `'dsh-access-console: 端口发现失败'`、`plugin: 'dsh-access-console'` | 排障按前缀 grep，改名后旧日志不再命中 |
| 用户代理探针 | 2 | `'dsh-access-console-probe'` | 上游日志里能区分是谁在探端口 |
| 命名管道 / unix socket | 2 | `\\.\pipe\dsh-access-console`、`dsh-access-console.sock` | **单实例锁的钥匙**，见第 4 节 |
| JSON Schema `$id` | 1 | `https://dsh.dev/schemas/dsh-access-console.config.v1.json` | 配置 schema 版本标识 |
| 测试临时目录前缀 | 1 | `mkdtempSync(join(os.tmpdir(), 'dsh-access-console-'))` | 便于在临时目录里认出是谁建的 |
| 包自引用 import | 1 | `docs/provider-api.md` `from 'dsh-access-console'` | 随包名改 |
| 目录路径 / 静态资源路径 / 隧道名 / binDir | 14 | `/plugins/dsh-access-console/`、`tunnelName`、`$DSH_HOME/dsh-access-console/bin`、文档里的 `cd dsh-access-console` | 逐条确认后替换 |

`scripts/rename.mjs` 用一个映射 `dsh-access-console → dsh-web-remote` 覆盖全部 95 处（`-settings`、`-probe`、
`.sock`、`.service`、`/plugins/<id>/` 都随基础 token 一起走），唯一下列例外：

| 例外 | 处理 |
|---|---|
| `docs/host-notes.md` 里 t18 的历史失败记录 `校验脚本断言 \`name === 'dsh-access-console'\`` | 定向改写成 `name === '<旧包名>'` 并标注断言已废弃（`LINE_REWRITES`）：保留"当初断言过什么"的事实，又不留旧字面量 |
| `scripts/rename.mjs` 自身的 `OLD` 常量与注释 | **不改**（`SKIP_FILES`）：它是搜索 token，改了就做不到幂等 |
| `docs/rename.md`（本文件） | **不改**（`SKIP_FILES`）：改名历史本身必须保留旧字面量 |

`--check` 的口径同步排除这两个文件：窗口前残留在其它 40 个文件里（预期 exit 1），执行完后应为 exit 0。

## 2. 目录改名

```
default-workspace/dsh-access-console/  →  default-workspace/dsh-web-remote/
```

- 目录里所有相对引用都是"相对自身"的（`new URL('../lib/index.js', import.meta.url)`、`import '../lib/index.js'`、
  `node --check lib/index.js`），**移动后不需要改路径**；这一点由 `npm run verify` 与 `test/*.mjs` 在移动后复验。
- 唯一需要跟着看的是文档里写死的 `default-workspace/dsh-access-console/`（`docs/config-schema.md`、
  `docs/provider-api.md`、`docs/host-notes.md` 的 `cd …`），随第 1 节映射一起替换。
- 执行顺序：**先替换文本 → 再 mv 目录 → 再跑校验**。反过来做，脚本里的 `--root` 需指向新路径，容易漏。

## 3. `/api/access/*` 保持不动

```
GET  /api/access/routes         POST /api/access/routes        # 线路快照 / 开关
GET  /api/access/entries                                       # 入口卡片（地址 / 二维码）
GET  /api/access/pair                                          # 配对口令
GET  /api/access/auth-state                                    # 授权六态快照
POST /api/access/auth/start | cancel | logout | refresh        # 授权动作（t10）
```

（以上清单以 `lib/gateway.js` 的路由表与 `lib/auth.js` 的文档注释为准；改名不触碰其中任何一条。）

理由：这是**功能命名**，不是包身份。

1. 它是 HTTP 契约的一部分，客户端 chunk、外部脚本、用户自己的反代规则都可能已经按它写；
2. 包名是 npm/宿主层的标识，两者生命周期不同：包可能再改名，接口不该跟着抖；
3. `/api/access/*` 与 DSH 自身的 `/api/*` 同级，语义是"接入控制台"，读起来与 `dsh-web-remote` 仍然一致。

同理保留：面板 slot `settings.section`、配置键前缀（`gateway.` / `access.` / `routes.` / `cache.` …）、
`secret.json` 的 `{ accessKey, handoffSecret, version }` 结构。这些都不是包名。

## 4. 状态目录迁移

| 项 | 旧 | 新 |
|---|---|---|
| 状态目录 | `$DSH_HOME/dsh-access-console/` | `$DSH_HOME/dsh-web-remote/` |
| 里面的文件 | `secret.json` / `state.json` / `access.log` / `bin/` | 同名，新目录首次启动自动创建 |

- 目录由 `stateDirFor(config) = path.join(resolveHome(), PLUGIN_ID)` 派生 → 改 `PLUGIN_ID` 即换目录，
  `ensureDir()` 首次启动自动建，权限沿用 `0600`。
- **默认不迁移**：新目录是干净的，首次启动生成新的 `accessKey` 与 `handoffSecret`。已扫过的二维码 / 收藏的
  `?k=` 链接会失效——这正是"改名即换身份"的预期行为，也让新旧实例不会共用同一把钥匙。
- **想保留同一把钥匙**（例如手机主屏已经存了链接）：在首次启动**之前**手工复制
  `$DSH_HOME/dsh-access-console/secret.json` → `$DSH_HOME/dsh-web-remote/secret.json`，保留 `0600`。
  只复制这一个文件即可；`state.json`（线路地址、子进程 pid）与旧 `access.log` **不要**带过来，否则会读到旧 pid。
- 旧目录确认新实例跑通后再删：`rm -rf "$DSH_HOME/dsh-access-console"`（Windows: `Remove-Item -Recurse`）。

## 5. 怎么避免与已安装实例冲突

改名等于换了一套"身份 + 锁 + 端口使用者"，同机旧实例仍可能活着，冲突点只有三个：

| 冲突点 | 旧实例 | 新实例 | 处理 |
|---|---|---|---|
| 单实例锁 | 命名管道 `\\.\pipe\dsh-access-console` / `dsh-access-console.sock` | 换成 `…dsh-web-remote` | 二者**互不可见**，会各起一份 → 必须先停旧的 |
| 网关端口 | `127.0.0.1:41790` | 同端口 | 新实例 `bind` 失败 → `duplicate = true`，`/api/access/status` 返回 `duplicate: true`，面板显示"已有实例占用"而不是静默假死 |
| 守护任务 | 计划任务 / launchd / systemd unit 用旧名 | 用新名 | 旧守护会**继续拉起旧实例**，必须卸载旧的再装新的 |

上线顺序（改名窗口里一次做完）：

1. 停旧实例：`Stop-Process`（Windows）/ `systemctl --user stop …`（Linux）/ `launchctl bootout`（macOS）；
2. 卸载旧守护：`schtasks /delete /tn DSH-AccessConsole` / `systemctl --user disable --now dsh-access-console.service`；
3. 跑 `scripts/rename.mjs --apply --window-ok` + `mv` 目录；
4. `node --check` 全绿、`npm run verify` 20/20；
5. 装新守护（名称变成 `dsh-web-remote.service` / `DSH-WebRemote`）；
6. 手机重新扫码（或在首次启动前按第 4 节复制 `secret.json` 保留旧链接）。

自检命令（确认没有第二个实例在跑）：

```bash
# 端口占用者
netstat -ano | findstr :41790          # Windows
ss -ltnp  'sport = :41790'             # Linux
# 锁文件 / 管道残留（POSIX）
ls -l "$DSH_HOME"/dsh-web-remote/*.sock 2>/dev/null
```

## 6. 回滚

| 层 | 回滚动作 |
|---|---|
| 文本 | `rename.mjs --apply` 会先把每个将被改写的文件备份到 `.rename-backup/<UTC 时间戳>/<相对路径>`；回滚 = 原样拷回 |
| 目录 | 反向 `mv dsh-web-remote dsh-access-console`；两者都在 `default-workspace/` 同一卷上，是原子 rename |
| 状态 | 新目录可直接删；旧目录没被读取过，回滚后照旧可用 |
| 守护 | 卸载新 unit，重装旧名字的 unit |

没有任何一步会删除用户数据：备份目录保留到人工确认后再清。

## 7. 执行入口（现在只允许 dry-run）

```bash
node scripts/rename.mjs                 # 默认 dry-run：打印逐行 diff + 汇总，不写文件
node scripts/rename.mjs --check         # 清零断言：还有非例外残留 → exit 1（窗口前预期就是 1）
node scripts/rename.mjs --plan-dir      # 打印目录移动计划与"移动安全"论证
node scripts/rename.mjs --json          # 机器可读汇总（供 CI / captain 对账）

# captain 发 "window ok" 之后才允许（脚本强制要求两个开关同时在）：
node scripts/rename.mjs --apply --window-ok
```

脚本性质：零依赖、幂等（替换后再跑 = 0 处变更）、默认只读、`--apply` 需 `--window-ok` 且写前自动备份到
`.rename-backup/<UTC 时间戳>/<相对路径>`；例外文件（`scripts/rename.mjs`、`docs/rename.md`）不参与替换与 `--check` 口径。

## 8. 验收（窗口里执行完立刻验）

```bash
node scripts/rename.mjs --check     # 必须 exit 0（只剩 .agent-teams 状态与 perf 历史报告里的引用）
node --check lib/index.js && node --check client/index.js
npm run verify                      # 目标 20/20
npm run verify:client               # 若存在：面板 67 项
```
