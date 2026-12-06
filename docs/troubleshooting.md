# 排障手册（按症状查）

> 用法：先看「症状」找到你那一节，再看「原因」，照着「处置」里的命令一条条跑。
> 所有命令都是可复制的；路径用 `~` 表示家目录，Windows 上等价于 `%USERPROFILE%`。
> 状态目录默认 `~/.dsh/dsh-web-remote`，可用 `DSH_WEB_REMOTE_STATE` 覆盖（下文的 `$STATE` 就是这个目录）。
> 地址示例一律占位：`https://dsh-relay.<account>.workers.dev/`、`http://192.168.1.10:41794/?k=<key>`。

## 重启 DSH 后的 3 分钟自检

**状态：待最终复跑**——`t20` / `t21` / `t24` / `t26` / `t27` 落地后要整跑一遍再定稿。

> **什么时候跑**：重启 DSH、升级插件、或改过 `~/.dsh/dsh-web-remote` 里任何文件之后。9 条全绿（⓪ + ①–⑧），说明这次重启没把东西弄坏。
> **本文数字的来历**：全部是用真实 `curl` 打真实网关实测的（不是推的）。`实测于 HEAD d5252e7 + 工作树 lib/gateway.js sha256 e36bf360… / 2026-12-04 13:05–13:08 EST（t18 仍在迭代，数字可能再变）`。
> 实测环境：临时状态目录 + 临时 `DSH_HOME` + 独立端口（41860）上起同一份 `lib/` 代码，再用下面这批命令原样打过去——与在 41790 上跑等价，且全程没碰真实状态目录。
> **注意**：这些数字**不是** 41790 上现在那个进程给的。41790 此刻由**另一份旧拷贝**在服务：
> `C:\Users\szm\Documents\deepseek-harness\default-workspace\dsh-web-remote`（`package.json` 里 **version 0.5.0**，`lib/` 下**没有 `tunnel-sync.js`**），
> 进程 PID **16296**、命令行 `node …\default-workspace\dsh-web-remote\scripts\gw-standalone.mjs`（09:49 起）。它**不是本仓库**。
> 所以你在它身上量到的一切「旧行为」（双框架头 count=2、bootstrap 200 且回明文 `k=`、cards 无头 200）都是 **0.5.0 旧拷贝**的表现，**不是 0.6.0 的缺陷**，别拿它给新版本定罪。
> 自检的意义就是：重启之后 41790 换成本仓库这份代码，下表才成立。
> **判定口径**：逐条对照。任一条不符 → **先看 `~/.dsh/dsh-web-remote/access.log` 末尾 20 行，再动配置**。

### ⓪ 重启后第一件事：确认 41790 是谁在服务

**这一条现在最重要**——如果 41790 被一份「不是本插件」的旧拷贝占着，新插件根本接管不上来，面板会一直显示「网关重试中（第 N 次）」，而你会以为是新版本坏了。

```bash
# 1) 谁在 LISTENING 41790
netstat -ano | findstr :41790

# 2) 拿上面的 PID 看它到底是什么程序（Windows PowerShell）
powershell "Get-CimInstance Win32_Process -Filter \"ProcessId=<PID>\" | Select-Object CommandLine"

# 3) 如果命令行里是 …\default-workspace\dsh-web-remote\scripts\gw-standalone.mjs
#    （或那份拷贝的 package.json 版本 < 0.6.0），它是另一份旧拷贝 —— 结束它：
taskkill /F /PID <PID>
# 4) 然后什么都别做，等 ≤20s：面板应自己从「网关重试中」变回四卡正常
```

**判据**（背下来这一句就够）：
**「网关重试中」持续超过 30s，且 `netstat` 显示 41790 有 LISTENING → 先查占用者，别怀疑产品。**

为什么会在「重试」而不是「直接接管」：新插件绑端口前会探 `GET /api/access/self`，只有「返回 `{plugin:'dsh-web-remote', instanceId:…}`」才算自己人。实测那份 0.5.0 旧拷贝对这个路径回 **400**（它没有这个端点），于是被判为 `occupied-foreign` → 进入 `1.2→2→3→5→8→13→20s` 之后**固定 20s** 的退避重试，永不放弃，也**绝不强杀**占用者（这是 M1 的纪律，防止误杀别人的进程）。

这正是 **M1「端口冲突让位」的真实使用场景**：产品不会替你杀进程，它只会老老实实地退避重试，等端口空出来（实测释放后最多约 20s 接管）。所以「面板一直在重试」有时不是 bug，是**还有一个人占着椅子**——而让你自己确认椅子上是谁，比插件冒险 `taskkill` 别人安全得多。

（实测时间 2026-12-04 13:38 EST，PID 16296；旧拷贝 `version 0.5.0`、无 `lib/tunnel-sync.js`、`/api/access/self` 回 400、双框架头 count=2、bootstrap 无头 200 且回明文 `k=…`、cards 无头 200。）

> 别图省事用 `taskkill /IM node.exe /F` —— 那会把 DSH 自己（也是 node）一起杀掉。只杀 `netstat` 指给你的那一个 PID。

> **下面 ①–⑧ 全部以「⓪ 已处理、41790 已经是本仓库这份代码」为前提。** 在那之前，你打 `127.0.0.1:41790` 得到的都是旧拷贝的答案（① 必然返 2、② 必返 200），那不是新版本的错。

### ① 根路径只有一种长度声明（双头 bug 的判据）

```bash
curl -s -D - -o /dev/null http://127.0.0.1:41790/ | grep -ci 'transfer-encoding\|content-length'
```

期望 **1**。实测 **1**〔实测 d5252e7@2026-12-04 13:08〕。
只该有 `content-length: N`；同时出现 `transfer-encoding` 与 `content-length` 违反 RFC 7230 §3.3.2，客户端会挂或截断——返回 **2** 就是回归了。
想看原文：`curl -s -D - -o /dev/null http://127.0.0.1:41790/`。

### ② 面板 API 不再裸奔

```bash
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:41790/api/access/cards
```

期望 **401**。实测 **401**〔实测 d5252e7@2026-12-04 13:08〕。
带上 `-H 'x-dsh-panel: 1'` 才是 200——401 说明「本机回环 + 面板头 + 回环 Origin」这套闸生效了。

### ③ 健康读数三段齐全

```bash
curl -s -H 'x-dsh-panel: 1' http://127.0.0.1:41790/api/access/health | head -c 300
```

期望 200，且能看到 `gateway.policy`、`health`、`tunnel` 三段（另有 `stateDir`）。实测 200〔实测 d5252e7@2026-12-04 13:08〕：
`{"ok":true,"gateway":{"host":"127.0.0.1","port":41790,"listening":true,"policy":{"state":"ok","attempts":0,…}}…`
五个键都在（`gateway` / `policy` / `health` / `tunnel` / `stateDir`）。

### ④ bootstrap 也要鉴权；即便带头也不能吐出钥匙

```bash
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:41790/api/access/bootstrap        # 期望 401
```

```bash
# 判据：不得出现 20 位以上的明文钥匙；打码值（如 "keyMasked":"k-pr…ef（长度 34）"）允许存在
curl -s -H 'x-dsh-panel: 1' http://127.0.0.1:41790/api/access/bootstrap | grep -oE 'k-[A-Za-z0-9_-]{20,}'
```

期望：**没有任何输出**（空）。
实测：无头 **401**；带头 200，`grep -oE 'k-[A-Za-z0-9_-]{20,}'` 在 public / private 两种模式下都是 **0 行**〔实测 d5252e7@2026-12-04 13:08〕。

> **别用 `grep -c 'k-'` 当判据**：private 模式下 bootstrap 会回打码值 `"keyMasked":"k-pr…ef（长度 34）"`，`grep -c 'k-'` 会算成 1 —— 那是正常的，不是泄露。要判的就是「有没有长到能直接用的明文钥匙」。

**严重性要说准**：加鉴权之前这条返回 200，未鉴权时泄露的是 **tailnet 域名 + 本机绝对路径**（比如 `C:\Program Files\Tailscale\tailscale.exe`、vendor 目录），**不是钥匙本体**。所以看到这个别慌着重置钥匙。路径收敛（vendor / `tailscale.exe` / `cloudflared.exe` 只给相对名）在后续卡里做。

**注意别误判**：带头时你**会**看到自己的 `*.ts.net` 域名和本机路径——那是 bootstrap 真的去跑了一次 `tailscale status`，正常。判据是「**不含** `cf-token` / `access-key` / `k=` 明文」，**不是**「不含任何地址」。

### ⑤ 钥匙以可复制形式出现，且与当前模式一致

```bash
curl -s -H 'x-dsh-panel: 1' http://127.0.0.1:41790/api/access/cards | grep -c 'k='
curl -s -H 'x-dsh-panel: 1' http://127.0.0.1:41790/api/access/cards | grep -o '"privateMode":[a-z]*'
```

| 模式 | `grep -c 'k='` | `privateMode` | 说明 |
|---|---|---|---|
| public（默认 `access.public: true`） | **1**（实测 1） | `false`（实测 `false`） | 链接里带 `?k=` 是设计，可以直接复制发给别人 |
| private（`access.public: false`） | **0**（实测 0） | `true`（实测 `true`） | 钥匙打码，形如 `"keyMasked":"k-pr…ef（长度 34）"` |

以上两行〔实测 d5252e7@2026-12-04 13:08〕。

判据不是「永远没有 `k=`」，而是「**钥匙是否以可复制形式出现，与当前模式一致**」。哪天真出现「private 模式还给 `k=`」，那才是漏洞。

### ⑥ 面板本身：四卡在、Cloudflare 没退回「配置 Worker」

打开 `设置 → 远程访问`：

- 四张卡顺序固定：**1 局域网 / 2 Tailscale（带「推荐」）/ 3 Cloudflare 固定域名 / 4 中转代理**；
- Cloudflare 卡必须是 **「可用」**（绿色），地址是 `https://dsh-relay.<account>.workers.dev/`；
- 一旦变回 **「配置 Worker」** → `cf-token.txt` 或 `worker-domain.txt` 丢了，先查 `access.log`，**别急着重配**（重配会换域名）。

curl 侧的等效判据（面板打不开时用）：

```bash
curl -s -H 'x-dsh-panel: 1' http://127.0.0.1:41790/api/access/cards | grep -o '"id":"cf-fixed"[^}]*"label":"[^"]*"'
```

期望看到 `"label":"可用"`（实测如此〔实测 d5252e7@2026-12-04 13:08〕；未配置时是 `"label":"配置 Worker"`）。

### ⑦ 钥匙只在「回环 + 面板头」时才给

```bash
curl -s -o /dev/null -w '%{http_code}\n' -H 'x-dsh-panel: 1' http://127.0.0.1:41790/api/access/key   # 期望 200
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:41790/api/access/key                          # 期望 401
```

实测：带头 **200**（返回完整钥匙——面板上「复制」按钮就走这条）；不带头 **401**〔实测 d5252e7@2026-12-04 13:08〕。
这条比 ⑤ 更能说明边界：钥匙只在「本机回环 + 面板头」同时成立时才出得来。

### ⑧ 设备配对接口也要过闸

```bash
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:41790/api/access/pair
```

期望 **401**。当前实测（t26 未落地）：private 模式 **401** ✓、public 模式 **200** ✗。
差异来自钥匙门禁——public 模式不要求访问钥匙，所以这个设备侧接口在公网模式下会直接回可用的交接令牌；t26 会给它加面板闸，两种模式都该是 401。
**这条是安全判据**：返回 200 且 body 里有 `"pairing"` 就说明任何本机进程都能顺走一个交接令牌。

### 总原则（贴墙）

上面**任何一条**不符，**先看 `~/.dsh/dsh-web-remote/access.log` 末尾 20 行，再动配置**。

- 不要为了变绿去删状态目录里的 `cf-token.txt` / `worker-domain.txt` —— 会让 Cloudflare 卡退回「配置 Worker」，已经部署好的固定域名就白丢了；
- 不要手改 `kv-sync.json` 去骗过同步 —— 它是去重依据，手改会让真正的 KV 写入停下。

### t26 落地后要额外确认的两条（届时并入上面）

1. bootstrap 不再吐盘符路径：`curl -s -H 'x-dsh-panel: 1' http://127.0.0.1:41790/api/access/bootstrap | grep -cE ':[\\/]|[A-Za-z]:/'` → 期望 **0**（现在实测是 **5**，都是 `C:\…` 这类绝对路径）；
2. `⑧ pair` 在 **public 与 private 两种模式下都 401**（现在 public 还是 200）。

## 0. 先跑这三条（90% 的问题到这就清楚了）

```bash
# ① 网关活着吗？端口策略是什么？
curl -s -H "x-dsh-panel: 1" http://127.0.0.1:41790/api/access/health
#   看 gateway.listening / gateway.policy.state / health.state / sync.ok

# ② 谁在监听 41790（Windows）
netstat -ano | findstr :41790
#   macOS / Linux
lsof -nP -iTCP:41790 -sTCP:LISTEN

# ③ 最近发生了什么
tail -30 ~/.dsh/dsh-web-remote/access.log
```

`/api/access/health` 的读法（只挑现场要用的字段）：

| 字段 | 含义 |
|---|---|
| `gateway.listening` | 主网关是否真的在监听（自愈的判据就是这个） |
| `gateway.policy.state` | `ok` / `occupied-by-self`（旧实例还占着）/ `occupied-foreign`（别的程序占了） |
| `gateway.policy.attempts` / `nextRetryAt` | 已经退避重试第几次、下一次什么时候再抢 |
| `health.state` | `ok` / `rebinding`（正在重绑）/ `blocked`（端口被占，等对方让位） |
| `health.rebinds` | 自愈重绑成功过几次（长期不涨才正常） |
| `tunnel.value` | 当前隧道地址（来自 `primary.txt`） |
| `sync.ok` / `sync.error` | 最近一次把隧道地址写进 Cloudflare KV 的结果 |
| `worker.domain` | 已部署的固定域名 |

---

## ① 面板一直「网关未就绪，正在重试…」

**症状**：设置页只有这一行浅色提示（每 3 秒重试一次，约 2 分钟后变成「网关未就绪，请重启 DSH」），四张卡一直不出现；**不出现** `Failed to fetch` 这类原始报错（这是设计）。

**原因**（按概率排序）

1. DSH 没启动，或刚启动时网关还没绑上端口；
2. 网关端口被别的程序占着（见 ③）；
3. 浏览器扩展/代理把 `127.0.0.1` 拦了，或页面是 `https://` 而你手动请求了 `http://`（混合内容被拦）；
4. 你在另一台设备上打开了旧链接，而那台机器上根本没有网关（例如把 `http://127.0.0.1:41790/` 发到手机——手机上的 127.0.0.1 是手机自己）。

**处置**

```bash
# 1) 确认网关与端口
curl -s -H "x-dsh-panel: 1" http://127.0.0.1:41790/api/access/health
curl -s http://127.0.0.1:41790/api/access/self     # 不需要 x-dsh-panel，返回 instanceId/pid/version
#    连不上 → 网关没起：重启 DSH
netstat -ano | findstr :41790                      # 有人占着 → 走 ③

# 2) 面板探测的基址顺序（前端会依次试，全失败才提示）
#    上次成功的基址（localStorage wr_base）→ http://127.0.0.1:41790 → http://127.0.0.1:41791 → 当前页面 origin
curl -s -o /dev/null -w '%{http_code}\n' -H "x-dsh-panel: 1" http://127.0.0.1:41790/api/access/cards
curl -s -o /dev/null -w '%{http_code}\n' -H "x-dsh-panel: 1" http://127.0.0.1:41791/api/access/cards

# 3) 看日志里有没有反复 rebind / 端口占用
grep -Ei "port|rebind|occupied|listen" ~/.dsh/dsh-web-remote/access.log | tail -20
```

> 手机端出现这行时，先把 `127.0.0.1` 换成本机内网 IP（面板「局域网」卡复制的那个链接）。手机上访问 `127.0.0.1` 永远指向手机自己。

> **想在真机上稳定复现这个提示**（而不是被自动回退掩盖）：用 `http://127.0.0.1:5188/?nofallback=1` 打开设置页。
> 这个参数让面板只尝试「上次成功的网关地址」和当前页面同源，**不会**自动回退去试 41790 / 41791——所以在网关没起来时，提示会老老实实留在那里。
> 反过来说：如果面板顶部出现浅色的「已连接到备用基址 127.0.0.1:41790」，那是**正常回退**（网关换了端口，面板找到了备用的那条），不是故障。

---

## ② 面板顶部显示「网关重试中（第 N 次）」

**症状**：四张卡可能还在（或部分在），但标题**上方**多了一条黄色横幅「网关重试中（第 N 次）」。

**原因**：这条横幅只在 `gateway.policy.state !== 'ok'` 时出现，意思是**端口没抢到，网关正在后台退避重试**——不是坏了，是在等。
两种占用：

- `occupied-by-self`：上一次的 DSH 进程还没退干净（旧实例还占着 41790）。**插件不会强杀它**（这是纪律，防止误杀别的进程），等它自己退出；
- `occupied-foreign`：别的程序占着这个端口。

退避序列：`1.2s → 2s → 3s → 5s → 8s → 13s → 20s`，之后**固定 20s**（第 5 档封顶，不再有 30/45/60s），**永不放弃**。所以 N 会一直涨，直到端口空出来。
换成人话：**第 5 次之后每分钟会试 3 次**，端口一空出来最多等约 20s 就被接管。面板横幅会写「网关重试中（第 N 次），约 X 秒后重试」，X 就是 `(policy.nextRetryAt - now)/1000`——**别背退避表，看倒计时**。

**处置**

```bash
# 1) 看清是 self 还是 foreign，以及 lastError 指名的是谁
curl -s -H "x-dsh-panel: 1" http://127.0.0.1:41790/api/access/health | python -m json.tool | head -40
#    （没有 python 就 curl -s ... | head -c 600）

# 2) 探一下占用者是不是「自己的旧实例」
curl -s http://127.0.0.1:41790/api/access/self
#    能返回 {plugin:"dsh-web-remote", instanceId:"i-..."} → 旧实例还在跑
#    把这个 instanceId 和 $STATE/state.json 里的对比：不一样就是另一个 DSH 在跑

# 3) 旧实例：正常退出那个 DSH 窗口（不要 kill -9），端口会在下个退避点被接管
#    外来程序：见 ③

# 4) 接管后确认
curl -s -H "x-dsh-panel: 1" http://127.0.0.1:41790/api/access/health
#    期望：gateway.policy.state="ok"、listening=true，横幅消失
```

---

## ③ 端口 41790 被别的程序占用

**症状**：日志出现「端口被占用 / occupied-foreign」，或 `EADDRINUSE`；面板横幅见 ②。

**原因**：常见是上一个 DSH 没退、其它本地服务（另一个开发服务器、Windows 的 Hyper-V 端口保留段、代理软件）占了 41790。

**处置**

```powershell
# Windows：谁占的
netstat -ano | findstr :41790
Get-NetTCPConnection -LocalPort 41790 -State Listen | Select-Object LocalAddress,OwningProcess
# 拿到 PID 后看是什么程序
tasklist /FI "PID eq <PID>"
Get-Process -Id <PID> | Select-Object Id,ProcessName,Path
```

```bash
# macOS / Linux
lsof -nP -iTCP:41790 -sTCP:LISTEN
ps -p <PID> -o pid,comm,args
```

处理顺序：

1. **是自己的旧 DSH** → 正常退出那个进程/窗口（别 `taskkill /F`，会留下半开的端口和锁）；
2. **是别的程序** → 关掉它，或把它挪到别的端口；
3. **Windows 出现「端口在保留段内」**（`Get-NetTCPConnection` 查不到占用者但就是绑不上）：

```powershell
netsh interface ipv4 show excludedportrange protocol=tcp
# 若 41790 落在保留区间：换端口（改配置）或重启 winnat 释放保留段
net stop winnat && net start winnat
```

4. **想直接换网关端口**：改配置里 `gateway.port`（默认 41790），重启 DSH；注意面板前端内置的探测基址是 41790/41791，改端口后请从页面 origin 进入面板。
5. 换完再验一次：

```bash
curl -s -H "x-dsh-panel: 1" http://127.0.0.1:<新端口>/api/access/health
```

> 插件对端口冲突的态度：**让位 + 后台退避重试**，不抛错、不退出、不强杀占用者。所以「DSH 启动日志没报错但面板 502」时，先看 ①②，别急着重装。

---

## ④ Worker 502 / 卡片提示「Worker 指向的隧道已失效，正在重试同步」

**症状**：打开 `https://dsh-relay.<account>.workers.dev/` 返回 **502**（Worker 活着但回源失败）；面板 Cloudflare 卡上出现黄字「Worker 指向的隧道已失效，正在重试同步」。

**原因**：`cloudflared` 每次重启都会换一个 `*.trycloudflare.com` 地址。Worker 靠 Cloudflare KV 里的 `primary` 找当前隧道；只要 KV 落后，就一定 502。

M1 起这件事是**自动**的：插件每 **5 秒**（`routes.worker.syncMs`，env `DSH_WEB_REMOTE_SYNC_MS`）读一次 `$STATE/primary.txt`，地址变了就写 KV：

- 地址没变 → 不写（去重，避免每 5 秒打一次 Cloudflare）；
- 写失败 → 记 `ok:false` + 错误原因，**下个周期继续重试**，卡片黄字常驻；
- 没配 Cloudflare（缺 `cf-token.txt` / `cf-account.txt` / `cf-kv.txt` 任一个）→ 一次网络请求都不发（「未配置」，不误报失败）。

**处置**

```bash
# 1) 当前隧道地址 vs 已同步的值
cat ~/.dsh/dsh-web-remote/primary.txt
cat ~/.dsh/dsh-web-remote/kv-sync.json
#    {"value":"https://xxx.trycloudflare.com","at":1700000000000,"ok":true,"error":""}
#    ok:false 时 error 会说清原因（例："CF 403: Authentication error"）

# 2) 健康端点里的 sync 段（和上面同源）
curl -s -H "x-dsh-panel: 1" http://127.0.0.1:41790/api/access/health | grep -o '"sync":{[^}]*}'

# 3) primary.txt 是不是空/不是 http(s)
#    空 → cloudflared 还没起来（看 access.log 里 cloudflared 的退出码）

# 4) KV 写失败常见三种：
#    CF 403  → token 权限不够：需 Workers Scripts:Edit + Workers KV Storage:Edit + Account Settings:Read
#    CF 404  → cf-kv.txt 里的 namespace id 不对（或已被删）
#    CF 429  → 见 ⑥

# 5) 手动重同步一次（token 已在本地时可省略 CF_TOKEN）
node scripts/cf-sync.mjs
```

> 判断「是不是这个原因」最快的一招：把 `primary.txt` 的内容和 `kv-sync.json` 的 `value` 比一下，不一致且超过 10 秒没追上，就是同步卡住了。
> **不要手动改 `kv-sync.json` 去骗过同步**：`value` 一样且 `ok:true` 时它是去重依据，手改只会让它以为「已同步」，反而停止真正写 KV。

---

## ⑤ workers.dev 在国内不可达

**症状**：`https://dsh-relay.<account>.workers.dev/` 超时、`curl` 卡住、浏览器 `ERR_CONNECTION_RESET`；但同一台机器访问局域网 / Tailscale 那两条卡完全正常。面板里 Cloudflare 卡的延迟徽标是红字或「超时」。

**原因**：`*.workers.dev` 的域名在国内经常整段不可达（DNS 污染或链路被重置），**不是插件的问题**，Worker 本身是好的。

**处置**

1. **换通道**：日常自己用优先 Tailscale（30–80ms）或局域网；固定域名只用于「发给别人」。
2. **给 Worker 绑自定义域名**（治本）：在 Cloudflare 面板给这个 Worker 加一条 Custom Domain（用自己的域名 + 同账号 zone），把 `worker-domain.txt` 换成新域名即可：

```bash
cat ~/.dsh/dsh-web-remote/worker-domain.txt      # 看现在用的是哪个
# 想换成自定义域名：改这个文件（或重新走一次「配置 Worker」）
echo "dsh-relay.<your-domain>" > ~/.dsh/dsh-web-remote/worker-domain.txt
```

3. **验证到底是「域名不通」还是「Worker 挂了」**：

```bash
curl -sS -o /dev/null -w '%{http_code} %{time_total}s\n' https://dsh-relay.<account>.workers.dev/
#   超时/000 → 域名不可达（本节）
#   502     → 域名通，回源失败（见 ④）
#   200     → 一切正常，是客户端的问题
```

---

## ⑥ cloudflared 429（Too Many Requests）

**症状**：`access.log` 里 cloudflared 退出或报 `429`、`rate limited`；隧道地址反复变，`primary.txt` 内容一直跳。

**原因**：快速反复重启 DSH / cloudflared，短时间内创建了太多临时隧道，Cloudflare 侧限流。

**处置**

```bash
# 1) 看是不是在反复重启
grep -Ei "cloudflared|429|rate" ~/.dsh/dsh-web-remote/access.log | tail -30

# 2) 停手 1–2 分钟，别再重启 DSH；期间用局域网/Tailscale 那条继续干活

# 3) 起来后确认隧道稳定（地址能连续两次读到同一个值）
cat ~/.dsh/dsh-web-remote/primary.txt; sleep 10; cat ~/.dsh/dsh-web-remote/primary.txt
#    两次一样 → 稳定；还在变 → 继续等

# 4) 想彻底告别「临时隧道地址漂移」：配 Cloudflare 固定域名那条（Worker + KV），地址就固定了
```

> 备注：临时隧道（trycloudflare）是「够用」方案，不适合天天重启。要长期稳定请用 Worker 固定域名或 Tailscale。

---

## ⑦ 手机和电脑同一个 Wi-Fi，局域网卡却打不开

**症状**：手机连的是同一个 Wi-Fi，点「局域网」卡的链接打不开（超时/连接被拒）；或者面板上局域网卡的地址是 `100.x.x.x` 之类，看着就不对。

**原因**（三条，逐条对）

1. **地址选错了网卡**。插件的选路规则是显式的（真机验收踩过坑，见 `lib/lan-ip.js` 注释）：
   - 只接受 RFC1918 私网：`10/8`、`172.16/12`、`192.168/16`；
   - **显式排除 `100.64/10`**（Tailscale CGNAT 段），手机在内网扫不到它；
   - 排除虚拟/隧道网卡（Tailscale、WireGuard、utun、tun/tap、VMware、Hyper-V、VirtualBox、WSL、Loopback）；
   - 只有 `100.64/10` 时不假装可用，会给出提示。
2. **Windows 防火墙**没放行局域网端口（默认 `routes.lan.port`，示例里是 41794）。
3. 路由器开了 **AP 隔离 / 客户端隔离**，同 Wi-Fi 设备之间互不可达。

**处置**

```powershell
# 1) 看本机真实内网 IP（挑 192.168 / 10. / 172.16-31 那个）
ipconfig | findstr /i "IPv4"
Get-NetIPAddress -AddressFamily IPv4 | Select-Object IPAddress,InterfaceAlias
```

```bash
# 2) 机器上有 ip 命令时（macOS/Linux/WSL）
ip -4 addr show | grep -E "inet (10\.|172\.(1[6-9]|2[0-9]|3[01])\.|192\.168\.)"
```

```powershell
# 3) 放行端口（管理员 PowerShell；端口按面板显示的来）
New-NetFirewallRule -DisplayName "DSH web remote LAN" -Direction Inbound -Protocol TCP -LocalPort 41794 -Action Allow
```

```bash
# 4) 选错了网卡就手工指定（插件支持覆盖）
set DSH_ACCESS_CONSOLE_LAN_IP=192.168.1.10       # cmd
$env:DSH_ACCESS_CONSOLE_LAN_IP="192.168.1.10"    # PowerShell
export DSH_ACCESS_CONSOLE_LAN_IP=192.168.1.10    # bash
# 然后重启 DSH，局域网卡会显示 http://192.168.1.10:<port>/?k=<key>
```

```bash
# 5) 从电脑自己验一遍（排除手机因素）
curl -sS -o /dev/null -w '%{http_code}\n' "http://192.168.1.10:41794/?k=<key>"
# 电脑能通、手机不通 → 大概率是防火墙或路由器的客户端隔离
```

---

## ⑧ 钥匙失效 / 想换钥匙 / 链接里 `k=` 不对

**症状**：链接打开是 401 / 一直要求输入钥匙 / 换过钥匙后旧链接全失效。

**原因**：钥匙来源有优先级（`lib/support.js` 的 `loadAccessKey`）：

1. 配置里 `access.key`（不是 `auto` 时**优先**，写了就固定用它）；
2. 否则读 `$STATE/access-key.txt`（长度 ≥ 24 才算数）；
3. 都没有就随机生成一把（24 字节 base64url），写进 `access-key.txt`（权限 600）。

所以「钥匙失效」通常是：换了 `access-key.txt`、或配置里写死了另一把、或链接里的 `k=` 被截断/URL 编码坏了。

**处置**

```bash
# 1) 看现在用的是哪一把、从哪来的
cat ~/.dsh/dsh-web-remote/access-key.txt
curl -s -H "x-dsh-panel: 1" http://127.0.0.1:41790/api/access/health >/dev/null && echo "gateway ok"

# 2) 面板里怎么看：设置 → 远程访问 → 每张卡的链接里就带着 ?k=<key>

# 3) 想换一把新钥匙（旧链接会立即失效）
mv ~/.dsh/dsh-web-remote/access-key.txt ~/.dsh/dsh-web-remote/access-key.txt.bak
# 重启 DSH → 自动生成新钥匙并写回 access-key.txt
cat ~/.dsh/dsh-web-remote/access-key.txt

# 4) 想固定成自己指定的钥匙：配置里写 access.key（长度补足，别用弱口令）
#    access: { key: "<your-own-key-at-least-24-chars>" }

# 5) 确认钥匙真的生效（带 k 应 200，不带应 401/跳钥匙页）
curl -s -o /dev/null -w 'with key: %{http_code}\n' "http://192.168.1.10:41794/?k=<key>"
curl -s -o /dev/null -w 'no key:   %{http_code}\n' "http://192.168.1.10:41794/"
```

> 换钥匙后记得重新「添加到主屏幕」，或者至少重开一次页面——PWA 会缓存旧页面。

---

## ⑨ 面板/接口返回 401 `PANEL_UNAUTHORIZED`（不是钥匙错）

**症状**：打开某个 `/api/access/...` 地址，或从别处（另一台设备、Worker 域名、curl）打接口，返回：

```json
{"ok":false,"code":"PANEL_UNAUTHORIZED","error":"panel header required","reason":"…"}
```

带面板头但 Origin 不对时是 `"code":"PANEL_ORIGIN_FORBIDDEN"`。**页面本身正常、四张卡也在**，只是这个请求被拒。

**原因**（三条闸，缺一条就 401）：

1. **没带面板头**：所有 `/api/access/*` 管理端点都要求 `x-dsh-panel: 1`（`/api/access/self` 与 `/ping` 例外，它们不加闸）；
2. **Origin 不是回环**：带 `https://` 的外部 Origin（含 Worker 域名、局域网 IP）一律拒——这是防「别的网页偷偷调你本机接口」；
3. **peer 不是回环**：请求不是从 `127.0.0.1`/`::1` 发来的（例如经 Worker 从公网打进来）。

**处置**

- **正常用法**：在面板里点按钮（面板自己带对了头和 Origin），不要手敲接口 URL，也不要把 `/api/access/...` 当链接发给手机；
- **本地调试**：

```bash
curl -s -H 'x-dsh-panel: 1' http://127.0.0.1:41790/api/access/health | head -c 200
# 期望 200；去掉 -H 就是 401 —— 这就是设计
```

- **看到 401 就重置钥匙 = 走错方向**：401 与钥匙无关（钥匙错是 429/钥匙页）。真正的排查顺序见上面的「重启 DSH 后的 3 分钟自检」② 与 ⑧。

**这是有意的安全设计，不是配置错误。** 换句话说：**如果本机以外的地方也能 200 拿到 `/api/access/*` 的数据，那才是漏洞。**

> 顺带一条安全说明：`/api/access/bootstrap` 从 t18 起**不再回明文钥匙**（`key` 字段只回打码值，另给 `keyMasked` / `keyLength`），`routes` / `entries` / `deploy` / `logs` 的响应体里也确认没有明文钥匙。所以你在 bootstrap 输出里看到 `"keyMasked":"k-bo…f0（长度 24）"` 是正常的，**不表示泄露**。

## 附：状态目录里都有什么（排障时最常翻的）

| 文件 | 作用 | 能不能删 |
|---|---|---|
| `access-key.txt` | 访问钥匙 | 删了等于换钥（旧链接失效） |
| `primary.txt` | 当前隧道地址（唯一数据源） | 别删，删了卡片会退回「配置 Worker」 |
| `cf-token.txt` | Cloudflare API Token | **别删**，删了 KV 同步会停 |
| `cf-account.txt` / `cf-kv.txt` | 账号 ID / KV namespace | **别删**，同上 |
| `worker-domain.txt` | 已部署的固定域名 | **别删**，删了面板退回「配置 Worker」 |
| `kv-sync.json` | 最近一次隧道→KV 同步结果 | 可删（会立刻重新同步一次），但**不要手改** |
| `state.json` | 实例 ID / 交接密钥等 | 别删（实例身份会变） |
| `secret.json` | 交接签名密钥 | 别删 |
| `access.log` | 日志（排障主要看这个） | 可清空 |

## 附：环境变量速查（临时排障用）

| 变量 | 默认 | 作用 |
|---|---|---|
| `DSH_WEB_REMOTE_STATE` | `~/.dsh/dsh-web-remote` | 换状态目录（**测试必须用临时目录**） |
| `DSH_WEB_REMOTE_HEALTH_MS` | `15000` | 健康自检间隔 |
| `DSH_WEB_REMOTE_SYNC_MS` | `5000` | 隧道→KV 同步间隔 |
| `DSH_WEB_REMOTE_PORT_RETRY_BASE_MS` | `1200` | 端口退避基数（缩到 100 可肉眼观察整条曲线） |
| `DSH_WEB_REMOTE_PORT_RETRY_WINDOW_MS` | `120000` | 退避累计窗口 |
| `DSH_WEB_REMOTE_SELF_PROBE_MS` | `600` | 判断「占用者是不是自己」的探测超时 |
| `DSH_ACCESS_CONSOLE_LAN_IP` | 自动探测 | 手工指定局域网卡用哪个 IP |

## 附：公网链接能读到 `/api/access/cards`（2026-12-06 已修并重启验证）

**现象**：不登录、只带一个 `x-dsh-panel: 1` 头，从 Worker / quick tunnel 访问
`/api/access/cards` 返回 200，body 里有完整 access key。

```bash
curl -s -o /dev/null -w '%{http_code}\n' \
  -H 'x-dsh-panel: 1' https://<worker-domain>/api/access/cards
# 旧进程：200（漏洞）；修复后：401 PANEL_PROXIED
```

**原因**：隧道反代进来时 peer 恒为 `127.0.0.1`，旧逻辑只靠 Origin；不带 Origin 的请求被放行。
**修复**：`lib/gateway.js` 的 `panelDenial()` 增加代理头（`cf-connecting-ip` / `cf-ray` /
`x-forwarded-for` / `x-forwarded-host` / `x-real-ip` / `forwarded` / `tailscale-user-*`）
与非回环 `Host` 两道闸。
**生效**：已重启 DSH 验证（新 PID 52328；Worker / quick tunnel / Tailscale 均 401）：

```cmd
restart-dsh.cmd
```

重启后再跑上面的 curl，期望 401 `PANEL_PROXIED`；本机 `http://localhost:41790/` 的面板仍正常。

## 附：根页面 30s 不返回 / 上游连接暴涨（代理长连接泄漏，2026-12-06 已修并重启验证）

**现象**：`/ping`、`/api/access/cards` 正常，但 `/`、`/assets/*`、`/favicon.ico` 全部超时；
`netstat -ano | findstr 38292 | findstr 48896` 能看到上百条 ESTABLISHED。

**原因**：客户端刷新/关标签时，`proxy()` 没有销毁上游请求，SSE/长连接在 upstream 留下僵尸
socket；`agent.maxSockets=64` 被占满后，新的代理请求排队等死。
**修复**：`res.on('close')` / `req.on('aborted')` 时 `up.destroy()`；回归用例
`test/host-selftest.mjs` 的 t47。
**恢复**：已重启 DSH 验证（旧进程泄漏的 socket 随进程退出释放）：

```cmd
restart-dsh.cmd
```

重启后 `curl -s -m 5 -o /dev/null -w '%{http_code}\n' http://127.0.0.1:41790/` 应恢复 200。

## 附：DSH 桌面窗口里「远程访问」一直「网关未就绪」（dsh-app://，2026-12-06 已修）

**现象**：在 DeepSeek Harness 桌面窗口的「设置 → 远程访问」里，标题下一直显示
「网关未就绪，正在重试…（第 N 次）」，没有四张卡；但本机 `curl -H 'x-dsh-panel: 1'
http://127.0.0.1:41790/api/access/cards` 是 200。

**原因**：新版 DSH 桌面页面的源是 `dsh-app://app`，不是 `null`。旧闸把 `dsh-app://app`
当跨站 Origin 拒绝；CORS 预检 OPTIONS 也没回 `access-control-allow-origin` /
`access-control-allow-private-network`，浏览器连 GET 都没发出去。所以网关侧看不到
`/api/access/cards` 请求，面板只能报「网关未就绪」。

**修复**（0.6.1）：
- `panelDenial()` 接受 `dsh-app:` / `dsh-web:` / `file:` 作为本地面板源（仍要求回环 peer、
  `x-dsh-panel`、回环 Host，并拒绝代理头）；
- `applyCors()` 回显该源，补 `Access-Control-Allow-Private-Network: true`；
- `verify-cards.mjs` t48 三条断言：GET 200、OPTIONS 204、PNA=true。

**验证**（本机）：

```bash
curl -s -D - -o /dev/null -X OPTIONS \
  -H 'Origin: dsh-app://app' \
  -H 'Access-Control-Request-Method: GET' \
  -H 'Access-Control-Request-Headers: x-dsh-panel' \
  -H 'Access-Control-Request-Private-Network: true' \
  http://127.0.0.1:41791/api/access/cards
# 期望 204 + access-control-allow-origin: dsh-app://app
# + access-control-allow-headers: content-type, x-dsh-panel
# + access-control-allow-private-network: true
```

**生效**：必须重启 DSH（宿主启动时加载）。桌面窗口里的面板在重启后应直接出四张卡；
如果仍是「第 9 次」，先关掉设置窗口再打开一次。**不要**用手机公网链接开这个面板：
管理 API 仍只允许本机直连。
