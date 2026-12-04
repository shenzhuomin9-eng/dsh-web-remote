# 接手须知（HANDOFF）

> 给下一位接手这个项目的开发者/agent。先读这一页，再读 [REQUIREMENTS.md](REQUIREMENTS.md)。

## 1. 现状一句话

**四张通道卡片已可用、Cloudflare Worker 固定域名已真实部署、80 条断言全绿。** 距离发版只差健壮性三项与推送权限。

## 2. 一分钟跑起来

```bash
cd "E:/google drive mirror/Project/dsh_web_remote"
node --check lib/gateway.js

node scripts/verify-cards.mjs        # 卡片模型 11
node scripts/verify-cards-ui.mjs     # 面板渲染 12
node scripts/verify-cards-click.mjs  # 点击行为 6
node scripts/verify-cf.mjs           # Cloudflare 端到端 8（本地假 API，不联网）
node scripts/verify-contract.mjs     # 契约 20
node scripts/verify-package.mjs      # 打包 8
node scripts/verify-cred.mjs         # 凭据优先级 5
node scripts/verify-marketplace.mjs  # 市场自检 10
```

零 npm 依赖，只用 Node 内置模块；脚本全部相对路径，任何目录都能跑。

## 3. 关键位置

| 东西 | 位置 |
|---|---|
| 本仓库（开发用） | `E:\google drive mirror\Project\dsh_web_remote` |
| 插件安装软链 | `D:\dsh-home\profiles\desktop\node_modules\dsh-web-remote` → 本仓库 |
| 运行期状态（key/token/隧道） | `C:\Users\szm\.dsh\dsh-web-remote`（**不在仓库里**） |
| 网关端口 | 41790 插件内 · 41794 局域网 · 41901 中转 |

改完代码要**重启 DSH**（插件启动时加载）。

## 4. 还差什么

1. **M1 健壮性**：端口冲突让位、网关 15s 自愈、隧道地址漂移自动写 Cloudflare KV（REQUIREMENTS §4.1 NFR-1/2、§3 FR-3.2）；
2. **4 个验收脚本**：陌生用户旅程、端口冲突、隧道漂移、重启自愈（§5.2）；
3. **推送阻塞**：现有 fine-grained token 无新仓库写权限 → 改 Repository access 为 All repositories，或换 classic token（`repo`+`workflow`）（§6.1）；
4. **截图 5 张**（§12）。

## 5. 禁区（都踩过，别再踩）

- **不要删** `~/.dsh/dsh-web-remote` 下的 `cf-token.txt` / `worker-domain.txt` —— 删了面板会退回"配置 Worker"（真实事故）；
- 测试必须用 `DSH_WEB_REMOTE_STATE` 指向临时目录，**不许碰真实状态目录**；
- **不要加"自动切线路"** —— 产品主张是四通道并列、用户自己选；
- 不要提交 `.secrets/`、`cf-token.txt`、`worker-domain.txt`、`access-key.txt`、`primary.txt`（`.gitignore` 已覆盖，`git check-ignore` 可验证）。

## 6. 代码地图

| 文件 | 作用 |
|---|---|
| `lib/gateway.js` | 网关主体：路由、HTML 注入、缓存、卡片 API、卡片动作分发 |
| `lib/cards.js` | 四张卡的数据模型 + 中转工具清单（**改文案/顺序改这里**） |
| `lib/worker-deploy.js` | Cloudflare API：验证 token / 账号 / KV / 上传 / 子域 |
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
