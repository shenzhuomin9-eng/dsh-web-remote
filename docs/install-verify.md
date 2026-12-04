# 真机安装记录 + 重启后验证操作单（t14 · D/E 组）

> 安装对象：`dsh-web-remote@0.2.0`（源码 `C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote`）
> 安装目标：`D:/dsh-home/profiles/desktop`（本机正在使用的 desktop profile）
> **未重启 DSH Host**：重启由 captain 统一执行；本文件 §4 是重启后逐条怎么验。

## 1. `dsh plugin add` 为什么没有执行（先看这里）

本机**没有 `dsh` 命令**，D 组第 1 条的命令行工具不存在：

```text
> where dsh
INFO: Could not find files for the given pattern(s).

# profile 的 .bin 里也只有插件自带的工具，没有 dsh：
anthropic-ai-sdk / codex / dsh-agent-teams-doctor / dsh-agy-image / dsh-connect-workbuddy / mnemon …

# 桌面版是 Electron 外壳，没有暴露 CLI：
D:/apps/DeepSeek Harness/resources/app/package.json → "name": "@deepseek-ai/dsh-desktop",
"main": "lib/main.js"，无 "bin" 字段
```

结论：`dsh plugin --profile desktop add <path>` 在本机无法执行（不是失败重试问题，是工具缺失）。
改用**等价安装**（file: 依赖落盘 + bundles 登记），两步与 `add` 的落盘结果一致。

## 2. 实际执行的安装（等价形态）

```bash
# ① 包副本进 profile
cd /d/dsh-home/profiles/desktop/node_modules
rm -rf dsh-web-remote
cp -r "/c/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote" dsh-web-remote
rm -rf dsh-web-remote/.rename-backup
# → 968K，6 个关键文件与源码 cmp 一致（package.json / README.md / docs/acceptance.md /
#   docs/migration.md / client/index.js / lib/index.js 全部 same）

# ② profile manifest 两处登记（等价于 add 写 package.json）
#   dependencies["dsh-web-remote"] = "file:C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote"
#   dsh.profile.bundles += "dsh-web-remote"
```

**变更前后 diff（`diff -u package.json.bak-t14-20261201-150357 package.json`）**：

```diff
@@ -21,7 +21,8 @@
     "dsh-ssh-ops": "0.4.13",
     "dsh-unlag": "1.17.13",
     "dsh-web-mobile": "^3.3.6",
-    "dshmarket": "1.85.1"
+    "dshmarket": "1.85.1",
+    "dsh-web-remote": "file:C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote"
   },
@@ -51,7 +52,8 @@
         "dsh-prompt-rewriter",
         "dsh-unlag",
         "dshmarket",
-        "dsh-plugin-weixin"
+        "dsh-plugin-weixin",
+        "dsh-web-remote"
       ]
```

`cordis.patch.yml`：**未改动**（`diff -q` → UNCHANGED）。插件自己的 `dsh.bundle.patch` 会带配置，profile 不需要加条目。

**安装后自检**：

```bash
cd /d/dsh-home/profiles/desktop
node --input-type=module -e "const m = await import('dsh-web-remote'); console.log(m.PLUGIN_ID, m.PLUGIN_VERSION)"
# → dsh-web-remote 0.2.0   （bundles 里也已是 dsh-web-remote，manifest JSON 解析通过）
```

**备份（E 组）**：

```text
D:/dsh-home/profiles/desktop/package.json.bak-t14-20261201-150357
D:/dsh-home/profiles/desktop/cordis.patch.yml.bak-t14-20261201-150357
C:/Users/szm/Documents/deepseek-harness/default-workspace/.t14-backup/dsh-access-console-20261201-150130（952K，改名前的整包）
```

## 3. 移除 / 回滚（两条路，任选）

```bash
# A. 走备份还原（最稳，等于没装过）
cd /d/dsh-home/profiles/desktop
cp package.json.bak-t14-20261201-150357 package.json
cp cordis.patch.yml.bak-t14-20261201-150357 cordis.patch.yml
rm -rf node_modules/dsh-web-remote
rm -rf /d/dsh-home/dsh-web-remote          # 状态目录（钥匙/日志），删掉等于换钥匙，旧二维码失效

# B. 若将来机器上装了 dsh CLI，官方等价命令
dsh plugin --profile desktop remove dsh-web-remote
#   然后确认 package.json 的 dsh.profile.bundles 里已无该条目
```

回滚后手写网关（`D:/dsh-home/mobile-web-gateway`，4079x）**全程未被动过**，手机换回原二维码即可。

## 4. 重启 Host 之后，逐条怎么验（D 组）

> 重启由 captain 执行。下面每条都给命令 + 期望 + 失败时先看哪里。

| # | 检查 | 命令 / 动作 | 期望 | 失败先查 |
|---|---|---|---|---|
| 1 | 面板出现 | 设置 → 远程访问 | 面板正常渲染，≥5 张线路卡，无白屏、控制台无 `CHUNK_LOADER_MISSING` | Host 日志里 `dsh-web-remote` 是否加载；`node_modules/dsh-web-remote/client/index.js` 是否存在 |
| 2 | 网关起来了 | `curl -s http://127.0.0.1:41790/ping` | `pong`（200） | 41790 被占？`netstat -ano \| findstr :41790` |
| 3 | 钥匙页 | `curl -s -o /dev/null -w '%{http_code} %{content_type}\n' http://127.0.0.1:41790/` | `401 text/html` | 钥匙文件 `D:/dsh-home/dsh-web-remote/access-key.txt` |
| 4 | 局域网入口 | 面板 lan 卡片开关 → 打开 | `netstat` 出现 `0.0.0.0:41791 LISTENING`，卡片显示二维码 + 可复制地址 | **F4 已知缺陷**：地址可能选到 Tailscale 的 `100.x`，见 §6 |
| 5 | 手机同网段扫码 | 手机连同一 Wi-Fi（192.168.76.x）扫 lan 二维码 | 进入后**会话列表能加载**（WS 通）；侧栏会话可点开 | 若地址是 100.x 说明命中 F4；临时用面板里「复制链接」把 IP 换成 `192.168.76.75` 再试 |
| 6 | 与 4079x 不冲突 | `netstat -ano \| findstr ":4079 :4179"` | 40xxx 与 417xxx 两组端口各自独立，无 `EADDRINUSE` | 若 41790 被占用，改 `gateway.port` |
| 7 | `/go` 选路 | 浏览器打开 `http://127.0.0.1:41790/go?k=<key>`（或用面板「一键测速并选路」） | 并行探测、给出最快线路并跳转；被跳过线路灰字标原因 | 全部无法到达时页面给修复建议而不是 500 |
| 8 | cloudflared 关掉回落 | 不装/不启 cloudflared，重复 #7 | 5 秒内给出 tailnet/LAN 候选，不报错 | 依赖缺失应显示「未安装」而不是抛异常 |
| 9 | 公网无钥匙 | 对公网入口（funnel/cloudflare）访问 `/` 不带 cookie | 可读钥匙页（HTML 401） | 见 §3 的钥匙文件 |
| 10 | 静态资源 + WS | 面板进入会话后 DevTools → Network | 二次加载资源为 `(from disk cache)`（immutable）；WS 帧压缩比 ≥3:1 | 网关对 `/assets/*` 应回 `cache-control: public, max-age=315360000, immutable` |

重启后如果只想先确认"装没装对"，跑这三条就够：

```bash
cd /d/dsh-home/profiles/desktop
node -e "const j=require('./package.json');console.log('bundles has plugin =', j.dsh.profile.bundles.includes('dsh-web-remote'), '| dep =', j.dependencies['dsh-web-remote'])"
curl -s http://127.0.0.1:41790/ping                       # → pong
curl -s -o /dev/null -w '%{http_code} %{content_type}\n' http://127.0.0.1:41790/   # → 401 text/html
```

## 5. 安装前已完成的真跑证据（不依赖 Host 重启）

从安装副本直接起网关，对着真实 DSH（127.0.0.1:11477）：

```text
login=302 → home=200 size=52195 → routes=200 → POST lan=200
41791 LISTENING 0.0.0.0；entries: lan reachable=true + ?t= 令牌
WS /api/remote.mux → 101 + permessage-deflate; server_no_context_takeover; client_no_context_takeover
```

详见 `docs/acceptance.md` §8。测试进程已停止，41790/41791 当前无监听。

## 6. 已知缺陷（会影响上面的 #4/#5）

**F4（P1）**：lan 入口地址当前选到 **Tailscale 的 `100.70.141.25`**，而本机同网段地址是 `192.168.76.75`。
手机连 192.168.76.x 的 Wi-Fi 扫 100.x 的二维码会打不开。修复方向：入口 IP 按 RFC1918 物理网卡优先、
排除 100.64/10 与虚拟网卡；或面板给「选择网卡」下拉。修复前的人工绕过：把二维码里的 IP 手动换成
`192.168.76.75`（端口 41791 不变，令牌仍有效）。
