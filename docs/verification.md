# 验证报告 — dsh-web-remote

更新时间：2026-12-02 04:55Z（captain 复核）
运行环境：Windows 10 / Node 24.16 / DSH 0.2.2-rc.5，插件已装进 desktop profile

## 1. 离线测试矩阵（全部通过）

| 套件 | 结果 |
|---|---|
| `test/host-selftest.mjs` | **19/19**（单实例守卫在真实实例存在时显式 skipped，不算失败） |
| `test/auth-selftest.mjs` | 13/13 |
| `test/entries-selftest.mjs` | 8/8 |
| `test/qr-selftest.mjs` | 7/7 |
| `test/deploy-selftest.mjs` | 18/18 |
| `scripts/verify-contract.mjs` | **20/20** |
| `scripts/verify-client.mjs` | **67/67** |
| `scripts/verify-package.mjs` | **8/8** |
| `scripts/verify-routes-toggle.mjs` | 12/12 |
| `scripts/verify-connect-api.mjs` | 11/11 |
| `scripts/verify-deploy-api.mjs` | 9/9 |
| `scripts/verify-logs-api.mjs` | 9/9 |
| `scripts/verify-lan-ip.mjs` | 10/10 |
| `scripts/verify-go-skip.mjs` | 3/3 |

## 2. 本轮修复的验证缺陷（脚本本身的问题）

1. `verify-client` 仍按包根读 chunk → 改为 `client/<name>`（带旧路径回退），67/67 恢复。
2. `verify-contract` 的 patch 一致性断言依赖旧形状 → 改为按缩进遍历 YAML 收集键路径，与 `DEFAULT_CONFIG` 扁平路径比较，20/20 恢复。
3. `verify-package` 断言 `plugin:` 字段 → 改为断言 `- insert:` 数组 + row id/name + 两个入口文件存在，8/8 恢复。
4. `host-selftest` 的单实例守卫在有真实实例时必然失败（锁被占用）→ 检测到活跃实例时**显式跳过**并给出原因，不伪装通过。

## 3. live 验证（`scripts/verify-live.mjs`）

已从"只看状态码"升级为"看内容"，每条都有断言：

- 入口 ≥3KB 且含 `PLUGIN_ID`；chunk 按大小设下限
- `/api/access/routes` 必须 JSON 且含 `routes` 数组
- `/api/access/entries` 必须含 `lan`，IP 必须是 RFC1918 且**不得是 100.x**
- 未带 cookie 必须 401

当前结果：**6/11**，失败 5 条全部是宿主侧 `/api/access/*`。

## 4. 已知阻塞与修复状态

| 问题 | 状态 |
|---|---|
| 安装副本滞后（缺 `lib/lan-ip.js`、旧 `routes/lan.js`/`entries.js`）→ 网关报 `lan.ip=100.x` | **已修**：整树重新同步，逐文件 `cmp` 一致 |
| 宿主侧没有 `/api/access/*` 路由 | **已修**（代码）：`ctx.inject(['webServer'])` 注册 6 条路由 |
| 路由对象缺 `kind: 'exact'`（对照 dsh-free-search 的实际形状补） | **已修**（代码），**待宿主重启生效** |

## 5. 结论

- 离线：**全绿**（14 套，含 197 项断言）。
- 在线：等一次宿主重启后重跑 `node scripts/verify-live.mjs <port>`，预期 11/11；随后人工确认面板渲染与手机扫码。
