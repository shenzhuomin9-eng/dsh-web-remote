# 迁移指南：手写网关 → dsh-web-remote 插件

> 适用：本机已在用 `D:/dsh-home/mobile-web-gateway`（手写 `gateway.mjs`，监听 **40790/40791**），
> 现在换成插件 `dsh-web-remote`（网关 **41790**、局域网入口 **41791**）。
> 原则：**先并存、后切换**——插件跑通之前不动手写网关；任何一步都可单独回滚。

---

## 0. 两套东西的差异（先看清再动手）

| 维度 | 手写网关（现网） | 插件 dsh-web-remote |
|---|---|---|
| 启动方式 | 你手动 / `supervise.cmd` 拉起的独立 node 进程 | DSH 宿主按 profile 加载，或 `node lib/index.js --serve` |
| 端口 | 40790（tailnet）/ 40791（public） | 41790（网关）/ 41791（lan 入口，按需开启） |
| 线路 | 写死在脚本里 | 5 条 provider（lan / tailnet-direct / tailnet-funnel / cloudflare / frp），面板可开关 |
| 状态目录 | 脚本自己定 | `$DSH_HOME/dsh-web-remote/`（`access-key.txt` / `secret.json` / `access.log`） |
| 钥匙 | `?k=` + cookie（脚本内） | 同一套思路，钥匙首次启动自动生成并写 `access-key.txt`（0600） |
| 面板 | 无（只有日志） | 设置 → 远程访问（线路卡 / 测速选路 / 二维码 / 公网一键关） |

端口段不重叠（4079x vs 4179x），**两套可以同时跑**，这是安全迁移的前提。

---

## 1. 迁移前检查（先备份 + 看清现状）

```bash
# 1.1 确认手写网关在跑、端口与 PID
netstat -ano | findstr :4079

# 1.2 备份手写网关（配置 + 脚本 + 守护任务定义），不改内容
cp -r /d/dsh-home/mobile-web-gateway /d/dsh-home/backups-$(date +%Y%m%d)/mobile-web-gateway
schtasks /query /tn "DSH-AccessConsole" > /d/dsh-home/backups-$(date +%Y%m%d)/schtasks-DSH-AccessConsole.txt 2>&1

# 1.3 备份 profile 里会被改到的两个文件
cd /d/dsh-home/profiles/desktop
cp package.json "package.json.bak-migrate-$(date +%Y%m%d-%H%M%S)"
cp cordis.patch.yml "cordis.patch.yml.bak-migrate-$(date +%Y%m%d-%H%M%S)"
```

> 本次（t14）实际已备份：`package.json.bak-t14-20261201-150357`、`cordis.patch.yml.bak-t14-20261201-150357`。

---

## 2. 安装插件（并存阶段）

### 2.1 包落在哪里

包源码在 `C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote`。
装进本机 desktop profile 的两件事（**本机没有 pnpm，故手工做，等价于 `dsh plugin add`**）：

```bash
# ① 包副本进 profile 的 node_modules
cd /d/dsh-home/profiles/desktop/node_modules
rm -rf dsh-web-remote
cp -r "/c/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote" dsh-web-remote
```

② 改 profile 的 `package.json`（两处，缺一不可）：

```json
{
  "dependencies": { "dsh-web-remote": "file:C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote" },
  "dsh": { "profile": { "bundles": [ "...", "dsh-web-remote" ] } }
}
```

若本机有 pnpm，等价命令是：

```bash
cd /d/dsh-home/profiles/desktop && pnpm add "file:C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote"
# 然后把 "dsh-web-remote" 加进 package.json 的 dsh.profile.bundles
```

### 2.2 不重启 Host 也能验证的部分

```bash
cd /d/dsh-home/profiles/desktop
node --input-type=module -e "const m = await import('dsh-web-remote'); console.log(m.PLUGIN_ID, m.PLUGIN_VERSION)"
# → dsh-web-remote 0.2.0

# 从安装副本直接起网关（真上游，真端口）
DSH_HOME='D:/dsh-home' node node_modules/dsh-web-remote/lib/index.js --serve
```

另一窗口验：

```bash
curl -s -w '%{http_code}\n' http://127.0.0.1:41790/ping          # 200 pong
curl -s -o /dev/null -w '%{http_code} %{content_type}\n' http://127.0.0.1:41790/   # 401 text/html（可读钥匙页）
KEY=$(cat /d/dsh-home/dsh-web-remote/access-key.txt)
curl -s -c /tmp/jar -o /dev/null -w '%{http_code}\n' "http://127.0.0.1:41790/?k=$KEY"   # 302
curl -s -b /tmp/jar -o /dev/null -w '%{http_code} %{size_download}\n' http://127.0.0.1:41790/   # 200 52195（真实首页）
```

### 2.3 面板（需要重启 Host）

「设置 → 远程访问」由宿主加载 client bundle 后才出现。**重启 Host 是人工动作**：

```text
应用菜单退出 DSH → 重新打开 → 设置 → 远程访问
应看到：≥5 张线路卡、底部「一键测速并选路」、右上公网红条（当有 public 线路开启时）
```

> 为什么没由代理自动做：本会话就跑在该 Host 进程里（127.0.0.1:11477），重启会杀掉正在验收的会话。
> 本次验收已完成重启前的全部项目，见 `docs/acceptance.md` §8。

---

## 3. 切换（并跑验证通过之后）

顺序很重要：**先开插件线路 → 验手机 → 再停手写网关 → 最后取消它的守护**。

```bash
# 3.1 开 lan（面板开关或 API）
KEY=$(cat /d/dsh-home/dsh-web-remote/access-key.txt)
curl -s -c /tmp/jar -o /dev/null "http://127.0.0.1:41790/?k=$KEY"
curl -s -b /tmp/jar -X POST -H 'content-type: application/json' \
     -d '{"id":"lan","enabled":true}' http://127.0.0.1:41790/api/access/routes
netstat -ano | findstr :41791          # 应看到 0.0.0.0:41791 LISTENING

# 3.2 手机同 Wi-Fi 扫码
#     设置 → 远程访问 → lan 卡片二维码；或 curl -b /tmp/jar /api/access/entries 取 url
#     ⚠ 已知缺陷 F4：入口 IP 目前会选 Tailscale 的 100.x（本机应为 192.168.76.75），见 §5

# 3.3 手写网关降级为只读观察（先别杀，观察 1 天）
#     把它的入口二维码从手机主屏移除，改用插件入口

# 3.4 确认无回退需求后，停掉手写网关并取消其守护
#     Windows:
schtasks /query /tn "DSH-AccessConsole" && schtasks /end /tn "DSH-AccessConsole"
schtasks /delete /tn "DSH-AccessConsole" /f
#     然后再决定是否删除表项（脚本目录建议保留到下次清理）
```

**本任务约束**：`D:/dsh-home/mobile-web-gateway` 里的现网配置与脚本**没有被修改**；3.4 步骤留给人工在观察后执行。

---

## 4. 回滚（任何一步都能单独退）

| 层 | 回滚动作 |
|---|---|
| 插件线路 | 面板关掉对应线路；或 `POST /api/access/routes {"id":"lan","enabled":false}` |
| 插件进程 | 停掉 `node lib/index.js --serve`（或面板关闭） |
| profile 声明 | 用备份还原：`cp package.json.bak-t14-20261201-150357 package.json` 与 `cp cordis.patch.yml.bak-t14-20261201-150357 cordis.patch.yml`，再删 `node_modules/dsh-web-remote` |
| 插件状态 | 删 `D:/dsh-home/dsh-web-remote/`（含 access-key.txt / secret.json / access.log）→ 下次启动重新生成钥匙 |
| 手写网关 | 若已停：`schtasks /run /tn "DSH-AccessConsole"` 或按原方式启动 `node gateway.mjs`；脚本目录按 §1.2 备份还原 |

回滚后手机侧恢复用原手写网关的二维码即可（两套的钥匙互不相干）。

---

## 5. 已知问题（迁移时务必看）

- **F4（P1）**：`lan` 入口 IP 选了 Tailscale 的 `100.70.141.25`，而本机同网段地址是 `192.168.76.75`。
  影响「手机同 Wi-Fi 扫码」这条主路径。修复方向见 `docs/acceptance.md` §8.5；修复前想立刻可用，
  可以把手机连到 Tailscale 用 100.x 入口，或等修复。
- **F1（P2）**：`files[]` 未含 `test`，npm tarball 安装的副本里 `npm test` 跑不了（目录复制安装不受影响）。
- **状态目录名**：插件名与目录已统一为 `dsh-web-remote`；旧目录 `dsh-access-console` 若存在可直接删，
  插件不会读取它（钥匙会重新生成，旧二维码失效）。

---

## 6. 本次迁移的实际执行记录（t14）

```text
1. 备份：.t14-backup/dsh-access-console-20261201-150130（952K）
2. 改名：scripts/rename.mjs --apply --window-ok → 55 文件 / 132 行 / 133 处；--check 残留 0
3. 目录：default-workspace/dsh-access-console → dsh-web-remote（同卷原子 mv）
4. 校验：node --check 全绿；npm run verify 8/8 + 20/20；test/host-selftest 19/19
5. 安装：profile node_modules 副本 + package.json（dependencies + bundles），备份两份 .bak-t14-*
6. 真跑：login 302 → home 200 / 52195 B；POST lan 200 → 41791 LISTENING；WS 101 + permessage-deflate
7. 收尾：停掉测试网关进程，端口释放；未改 D:/dsh-home/mobile-web-gateway
```
