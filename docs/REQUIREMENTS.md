# dsh-web-remote 需求规格（唯一版本 · v2.0 · 2026-12-04）
> 接手开发请先看 [HANDOFF.md](HANDOFF.md)（现状 / 跑测试 / 还差什么 / 禁区）。

> 本文档合并了 requirements-v1 与其 v1.1 追加，作为唯一权威需求。
> 图例：✅ 已实现并测过 · 🚧 待实现 · ⏳ 之后再做 · ❌ 明确不做

---

## 1. 产品定义

**一句话**：把电脑上的 DeepSeek Harness 原样搬到手机、平板、任何设备上。

**三条卖点**

1. **公网可用，不局限局域网** —— 出门、切 Wi-Fi、蜂窝都能连回自己的电脑。
2. **原生官方 Web 端，和电脑一模一样** —— 转发的是 DSH 自己的 UI；**没有手机版要维护、不需要为功能做适配**；电脑装的插件/模型/配置，手机刷新即最新。
3. **全平台，拿到网址就能用** —— iOS Safari / iOS 主屏幕 / Android Chrome / 平板 / 别人的电脑；不装 App、不装证书、不改系统设置。

**关键产品主张**：四条通道**并列展示，由用户自己选**，插件不自动切线路；每条给实测延迟作为判断依据。

---

## 2. 用户与场景

| 角色 | 场景 | 成功标准 |
|---|---|---|
| A 自己日常用 | 家里 Wi-Fi / 外面蜂窝 | 主屏幕点开 ≤2s 出界面 |
| B 把链接发给别人 | 同事临时看一次 | 一个固定域名，发出去就能开 |
| C 陌生用户装插件 | `dsh plugin add` 后首次配置 | 全程有指引，没有"我该填什么"的死路 |
| D 维护者 | 收 issue / 发版 | 一条命令跑完全部测试，CI 绿 |

---

## 3. 功能需求

### 3.1 入口与面板

| ID | 需求 | 状态 |
|---|---|---|
| FR-1.1 | 默认入口直接进 DSH，无中间选路页；`?pick=1` 才出调试选路 | ✅ |
| FR-1.2 | 四张卡固定顺序：局域网 → Tailscale → Cloudflare → 中转代理 | ✅ |
| FR-1.3 | 可用即折叠：只留标题 + 链接 + 复制 | ✅ |
| FR-1.4 | 每卡一个动作按钮，位于问号左侧；完成后绿色禁用 | ✅ |
| FR-1.5 | 问号悬停（移动端点击）显示 ≤60 字说明 | ✅ |
| FR-1.6 | 每卡标题旁显示实测延迟徽标（<50ms 绿 / <200ms 黄 / 更慢或超时 红） | ✅ |
| FR-1.7 | 面板副标题一句话说明"四通道并列、自己挑" | ✅ |
| FR-1.8 | 面板顶部不出现常驻"存到主屏幕"提示；提示只在设置页复制按钮附近 | ✅ |

### 3.2 通道能力

| ID | 需求 | 状态 |
|---|---|---|
| FR-2.1 | 局域网：绑 `0.0.0.0:41794`，链接带 key；未绑定提示需重启 | ✅ |
| FR-2.2 | Tailscale：本机登录 + funnel 开启即「可用」；说明写清"手机也装走 P2P，只有电脑装走中继" | ✅ |
| FR-2.3 | Cloudflare 未配置：显示当前临时隧道链接 + 标签「临时可用」+ 按钮「配置 Worker」 | ✅ |
| FR-2.4 | Cloudflare 展开态：一行提示 + 打开创建页（权限预选）+ 复制链接 + Token 框（Account ID 默认隐藏） + 开始部署 | ✅ |
| FR-2.5 | 部署全自动：验证 → 账号 → 建/复用 KV → 上传 Worker（带 KV 绑定）→ 开 workers.dev 子域 → 写入隧道地址 → 卡片变可用并折叠 | ✅ |
| FR-2.6 | Token 来源优先级：面板粘贴 > 本地保存 > `CLOUDFLARE_API_TOKEN` > `wrangler login` 遗留 OAuth | ✅ |
| FR-2.7 | 中转代理：给本机固定端口 `127.0.0.1:41901` + 四个穿透工具标签（frpee / UU 远程 / cpolar / ngrok），点开三步操作 + 打开文档 + 复制提示词 | ✅ |
| FR-2.8 | 中转卡说明改为"本机 DSH 在某端口监听，自行做端口映射"，不用 localPort/remotePort 术语 | ✅ |

### 3.3 隧道与固定域名

| ID | 需求 | 状态 |
|---|---|---|
| FR-3.1 | 临时隧道地址变化时，卡片显示新地址（每次请求现读 `primary.txt`） | ✅ |
| FR-3.2 | 隧道地址变化时**自动**把新地址写入 Cloudflare KV（Worker 的 `primary`） | 🚧 |
| FR-3.3 | 支持给 Worker 绑自定义域名（解决国内 workers.dev 不可达） | ⏳ |
| FR-3.4 | Worker 的 `fallback` 键写入 Tailscale 固定地址，隧道挂了可回落 | ✅ |

---

## 4. 非功能需求（NFR）

### 4.1 健壮性

| ID | 需求 | 状态 |
|---|---|---|
| NFR-1 | **端口冲突让位**：41790 被占时，先判占用者是否自身旧实例；否则退避重试 ≥120s，面板显示"网关重试中" | 🚧 |
| NFR-2 | **网关健康自愈**：15s 自检监听，掉线自动重绑 | 🚧 |
| NFR-3 | **状态目录隔离**：所有测试用 `DSH_WEB_REMOTE_STATE`；**禁止删除真实 `cf-token.txt` / `worker-domain.txt`** | ✅（曾因违反而误删真实部署记录） |
| NFR-4 | 凭据只落本机状态目录，不进日志、不回传前端；面板显示打码 | ✅ |
| NFR-5 | 面板基址顺序：上次成功 → 41790 → 41791 → 同源；单次探测 1.2s 超时；全失败提示"网关未就绪" | ✅（提示语待补） |
| NFR-6 | 注入到 DSH 页面的脚本**不做自动切线路**，只注册 Service Worker | ✅ |

### 4.2 性能

| ID | 指标 | 目标 |
|---|---|---|
| NFR-7 | 面板首屏数据 | ≤300ms（死端口最多拖 1.2s） |
| NFR-8 | 手机二次打开（SW 命中） | ≤1.5s 出界面 |
| NFR-9 | 静态资源二次访问 | 304，0 字节 |

### 4.3 安全

| ID | 需求 | 状态 |
|---|---|---|
| NFR-10 | 所有对外通道要求访问钥匙 | ✅ |
| NFR-11 | `.gitignore` 覆盖 access-key / cf-token / worker-domain / primary / ts-hostname / frp.json / .secrets | ✅ |
| NFR-12 | 文档写明"暴露公网"的语义与最小权限（`docs/security.md`） | ✅ |
| NFR-13 | Cloudflare Token 权限最小化：Workers Scripts:Edit + KV Storage:Edit + Account Settings:Read | ✅ |

---

## 5. 测试与验收

### 5.1 现有套件（全部通过才算可发版）

| 脚本 | 覆盖 | 断言 |
|---|---|---|
| `verify-contract.mjs` | 配置契约、API 形状 | 20 |
| `verify-package.mjs` | 打包、README 章节、依赖为空 | 8 |
| `verify-cards.mjs` | 卡片模型、顺序、无 download 字段、中转工具 | 11 |
| `verify-cards-ui.mjs` | 渲染：四卡、四按钮、四问号、无"下载"、折叠、推荐徽标 | 12 |
| `verify-cards-click.mjs` | 点击：POST 目标、终态无副作用、表单先展开 | 6 |
| `verify-cf.mjs` | Cloudflare 全链路（模拟 API）：无凭据/错凭据/正确凭据 | 8 |
| `verify-cred.mjs` | 凭据优先级 | 5 |
| `verify-marketplace.mjs` | 市场提交硬性检查 | 10 |

**合计 80 条断言。**

### 5.2 待补的验收门

| 用例 | 内容 | 状态 |
|---|---|---|
| 陌生用户旅程 | 全新状态目录 → 只有"配置 Worker"可点 → 展开 → 贴 token → 部署 → 变可用并折叠 | 🚧 |
| 端口冲突 | 先占 41790 再起网关，断言让位/重试 | 🚧 |
| 隧道漂移 | 改 primary.txt → 断言 KV 自动更新 | 🚧 |
| 重启自愈 | 重启 DSH 后 30s 内面板恢复 | 🚧 |
| 真机冒烟 | iOS Safari / iOS 主屏幕 / Android Chrome / 桌面 | 🚧（需手动清单） |

---

## 6. 发布

### 6.1 GitHub 开源

| 项 | 状态 |
|---|---|
| 仓库 `shenzhuomin9-eng/dsh-web-remote`（Public，空仓库已建） | ✅ 已建 |
| 本地 3 个提交、208 文件、机密全部忽略 | ✅ |
| `LICENSE`(MIT) / `CHANGELOG.md` / `.gitignore` | ✅ |
| `.github/workflows/ci.yml`（node 20/22 × 9 项检查） | ✅ |
| `assets/icon-180.png`（180×180 位图） | ✅ |
| 推送代码到远端 | 🚧 **当前阻塞：令牌无该仓库写权限（403）** |
| `package.json` `private: true → false` | 🚧 |
| 发 `v0.6.0` Release + `npm pack` 产物 | 🚧 |
| `npm publish`（包名 `dsh-web-remote`） | 🚧 |

**阻塞解除方式（二选一）**
- 把 fine-grained token 的 Repository access 改为"All repositories"（或勾选该仓库）并给 Contents: Read and write；
- 或新建 **classic** token，勾 `repo` + `workflow`。

### 6.2 插件市场（awesome-dsh-plugin）

提交 PR 只加一个文件 `data/plugins/shenzhuomin9-eng__dsh-web-remote.yml`：

```yaml
url: https://github.com/shenzhuomin9-eng/dsh-web-remote
name: shenzhuomin9-eng/dsh-web-remote
category: remote
description:
  en: Reach your own DeepSeek Harness from a phone or tablet: four side-by-side channels (LAN, Tailscale, Cloudflare, FRP) with live latency, you pick the one to use.
  zh: 用手机或平板访问自己的 DSH，局域网/Tailscale/Cloudflare/FRP 四条通道并列展示，延迟可见、自己挑。
icon: https://raw.githubusercontent.com/shenzhuomin9-eng/dsh-web-remote/main/assets/icon-180.png
```

自动检查项（本地脚本已全绿 10/10）：文件名 slug、url 形状、category ∈ 列表、description.en 单行带句号、icon 为 GitHub 托管位图、`package.json` 声明 `dsh.bundle`。

**提交前提**：仓库已推送 + 有 Release（可选 tarball）+ icon 可公网访问。

### 6.3 发版检查表

- [ ] 全部测试套件绿（80 断言）
- [ ] `private` 改 `false`、版本号、`files` 干净
- [ ] `.gitignore` 覆盖机密与备份目录
- [ ] `npm pack` 产物挂 GitHub Release
- [ ] CHANGELOG 按 Keep a Changelog
- [ ] 市场 YAML 通过 `verify-marketplace.mjs`

---

## 7. 路线图与 DoD

| 里程碑 | 内容 | 完成定义（DoD） |
|---|---|---|
| **M0 现状** | 四卡面板、CF 一键部署、中转工具、80 断言 | ✅ |
| **M1 健壮性** | NFR-1 端口让位、NFR-2 自愈、FR-3.2 隧道自动同步 KV、NFR-5 提示语 | 端口冲突/隧道漂移/重启自愈 三脚本绿 |
| **M2 陌生用户** | 模拟用户旅程脚本 + 文档（安装/配置/排障/设备矩阵） | 新装用户 5 分钟内配通 |
| **M3 上线** | 推送、Release、npm publish、CI 绿 | 仓库可 clone 能装 |
| **M4 上架** | 市场 PR | CI 通过 + 维护者合并 |

---

## 8. 风险登记（含本会话真实事故）

| # | 风险 | 已发生 | 对策 | 状态 |
|---|---|---|---|---|
| R1 | 测试脚本删掉真实 `worker-domain.txt` → 面板退回"配置 Worker" | ✅ 发生过 | 测试只用隔离目录（NFR-3） | 已修 |
| R2 | 网关端口被占 → 静默死亡 → 面板 `Failed to fetch` | ✅ 发生过 | 端口让位 + 自愈（NFR-1/2） | 待做 |
| R3 | 隧道地址漂移 → Worker 502 | ✅ 发生过 | 自动同步 KV（FR-3.2） | 待做 |
| R4 | funnel 判定写死端口 → 一直提示"开启 funnel" | ✅ 发生过 | 判定不绑端口 | 已修 |
| R5 | Cloudflare 子域接口用 PUT → 405 | ✅ 发生过 | 改 POST + GET 账号子域 | 已修 |
| R6 | Worker 上传缺 KV 绑定 → 部署成功但 500 | ✅ 发生过 | metadata 带 bindings | 已修 |
| R7 | 面板请求打到 `dsh-web://app` → 404 误导 | ✅ 发生过 | 只认 http(s) 基址 | 已修 |
| R8 | 令牌无法建仓库/fork | ✅ 当前阻塞 | 换 classic 或放开仓库范围 | 待解 |

---

## 9. 明确不做

- 不做账号体系/多用户隔离（DSH 本身单用户）；
- 不做"自动帮你切线路"（与产品主张冲突）；
- 不内置 wrangler 一键登录（多下 ~100MB，收益低）；
- 不内置任何绕过/破解；只用官方 CLI（tailscale / cloudflared / frp / ngrok）。

---

## 10. 待办（按优先级）

1. **解除推送阻塞**（token 权限）→ 推送 → Release；
2. M1 三项健壮性 + 三个验收脚本；
3. M2 陌生用户旅程脚本 + `docs/device-matrix.md`；
4. 截图 5 张（面板总览 / CF 展开 / 中转工具 / 手机实机 / 通道示意）；
5. 市场 PR。
