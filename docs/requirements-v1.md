# dsh-web-remote 需求与发布计划 v1（2026-12-04）

> **⚠️ 本文已归档**：内容已被 [REQUIREMENTS.md](REQUIREMENTS.md)（v2.0）取代，数字与状态以 v2 为准，本文仅作历史留档。
> 已知过期点举例：退避"30s 内面板恢复"实为"第 5 档起封顶 20s，实测 ~20s 接管（断言 ≤22s）"；断言条数、套件数量、审计状态均以 v2 与本轮 `node scripts/run-all.mjs` 总表为准。

> 目标：把它做成一个**陌生人装得上、用得通、坏了自己会好**的开源插件，并进入 awesome-dsh-plugin 市场。

## 0. 一句话定位

手机/平板打开一条链接就能用自己电脑上的 DSH；四条通道（局域网 / Tailscale / Cloudflare 固定域名 / 中转端口）**并列展示，由用户自己挑**，每条带实测延迟；配置一次之后不再打扰。

## 1. 用户与场景

| 角色 | 场景 | 成功标准 |
|---|---|---|
| A. 我自己 | 家里 Wi-Fi、外面蜂窝、想在手机上接着用 | 主屏幕点开 ≤2s 内出界面 |
| B. 我要把链接发给别人 | 同事/朋友临时看一次 | 一个固定域名，发出去就能开 |
| C. 陌生用户装插件 | `dsh plugin add` 之后第一次配置 | 全程有指引，不出现"我该填什么"的死路 |
| D. 维护者 | 收 issue / 发版 | 一条命令跑完全部测试，CI 绿 |

## 2. 功能需求（FR）

### FR-1 入口与选路
- FR-1.1 默认入口直接进 DSH，不再有选路页；`?pick=1` 才出调试选路页。（已实现）
- FR-1.2 四条通道按固定顺序呈现：局域网 → Tailscale → Cloudflare → 中转代理。（已实现）
- FR-1.3 可用通道标绿「可用」并**折叠成一行**（标题 + 链接 + 复制）。（已实现）
- FR-1.4 每卡只有一个动作按钮，位于问号左侧；未配置=可点，配置完成=绿色禁用。（已实现）
- FR-1.5 问号悬停（移动端点击）显示**≤60 字**说明。（已实现）

### FR-2 通道能力
- FR-2.1 局域网：绑定 `0.0.0.0:41794`，链接带 key；未绑定时提示需重启。
- FR-2.2 Tailscale：本机登录 + funnel 开启即「可用」；说明里写清"手机也装 Tailscale 走 P2P 最快，只有电脑装走中继"。
- FR-2.3 Cloudflare 固定域名：
  - FR-2.3.1 未配置时显示**当前临时隧道链接**（可复制）+ 标签「临时可用」+ 按钮「配置 Worker」。
  - FR-2.3.2 点按钮展开折叠框：一行提示 + 「打开 Cloudflare 创建页」（权限预选）+ 「复制链接」（没弹窗时用）+ Token 输入框 + 「开始部署」。
  - FR-2.3.3 Token 来源优先级：面板粘贴 > 本地保存 > `CLOUDFLARE_API_TOKEN` > `wrangler login` 留下的 OAuth。（已实现）
  - FR-2.3.4 部署全自动：验证 → 取账号 → 建/复用 KV → 上传 Worker（带 KV 绑定）→ 开 workers.dev 子域 → 写入隧道地址。（已实现，实测 8/8）
  - FR-2.3.5 Account ID 输入框默认隐藏，只有 Cloudflare 明确回 NEED_ACCOUNT 才出现。（已实现）
  - FR-2.3.6 部署成功后卡片变「可用」并折叠为固定域名。（已实现）
- FR-2.4 中转代理：给出本机固定端口 `127.0.0.1:41901` + 四个穿透工具小标签（frpee / UU 远程 / cpolar / ngrok），点开看三步操作、「打开文档」、「复制提示词」。（已实现）

### FR-3 稳定性（本轮新增，必须做）
- FR-3.1 **端口冲突让位**：网关启动时若端口被占，先探测占用者是否为自身旧实例；是则复用，不是则退避重试 ≥120s，并在面板显示"网关正在重试（第 N 次）"。
- FR-3.2 **网关健康自愈**：进程内每 15s 自检监听状态；掉线自动重绑，面板暴露 `health` 字段。
- FR-3.3 **隧道地址漂移自动同步**：cloudflared 地址变化 → 自动写 KV（`primary`），无需手动跑脚本；失败时卡片显示"Worker 指向的隧道已失效"。
- FR-3.4 **状态目录隔离**：所有测试必须用 `DSH_WEB_REMOTE_STATE` 指向临时目录；**禁止删除真实目录里的 `cf-token.txt` / `worker-domain.txt`**（本轮真实事故）。
- FR-3.5 **凭据安全**：token 只写状态目录、不进日志、不随错误信息回传；面板显示时永远打码。
- FR-3.6 **面板容错**：网关基址按"上次成功地址 → 41790 → 41791 → 同源"顺序，单次探测 1.2s 超时；全部失败时提示"网关未就绪，正在重试"而不是 `Failed to fetch`。（部分已实现，需补提示语）

### FR-4 可观测
- FR-4.1 面板显示每个通道的**最后一次检测时间与耗时**（折叠时不显示，展开时可看）。
- FR-4.2 `/api/access/health` 返回：网关监听、目标端口、隧道地址、Worker 域名、KV 同步时间。

## 3. 非目标（明确不做）

- 不做账号体系/多用户隔离（DSH 自身是单用户）。
- 不内置 cloudflared/tailscale 的破解或绕过；只用官方 CLI。
- 不做公网中继自建（用户自己有 VPS 时通过 FRP 卡自行配置）。

## 4. 测试与验收

### 4.1 分层测试（现有）
| 层 | 脚本 | 断言数 | 状态 |
|---|---|---|---|
| 契约 | `verify-contract.mjs` | 20 | ✅ |
| 打包 | `verify-package.mjs` | 8 | ✅ |
| 卡片模型 | `verify-cards.mjs` | 11 | ✅ |
| 卡片渲染 | `verify-cards-ui.mjs` | 12 | ✅ |
| 点击行为 | `verify-cards-click.mjs` | 6 | ✅ |
| Cloudflare 端到端（模拟 API） | `verify-cf.mjs` | 8 | ✅ |
| 凭据优先级 | `verify-cred.mjs` | 5 | ✅ |

### 4.2 本轮需补的测试（验收门）
1. **模拟陌生用户**（`verify-user-journey.mjs`）：全新状态目录 → 面板只有「配置 Worker」可点 → 展开 → 贴 token（mock）→ 部署 → 卡片变可用 → 折叠。断言每一步的 DOM/数据。
2. **端口冲突**（`verify-port-race.mjs`）：先占 41790 再启动网关，断言让位/重试行为与 health 字段。
3. **隧道漂移**（`verify-tunnel-drift.mjs`）：改 `primary.txt` → 断言 KV 被自动更新（mock CF）。
4. **真实设备冒烟**（手动清单，写进 `docs/device-matrix.md`）：iOS Safari / iOS 主屏幕 / Android Chrome / 桌面 Chrome，各自验证首屏时间与 WS 连接。
5. **重启 DSH 后自愈**：重启 → 30s 内面板恢复，无 502。

### 4.3 性能验收
- 面板首屏数据 ≤300ms（本机）；死端口最多拖 1.2s。
- 手机第二次打开（SW 命中）≤1.5s 出界面。

## 5. 发布：GitHub 开源

### 5.1 仓库结构（直接用于 `package.json` 的 files）
```
dsh-web-remote/
├─ package.json        # private:false, license: MIT, dsh.bundle.patch 必须存在
├─ cordis.patch.yml
├─ lib/                # gateway / cards / bootstrap / worker-deploy / routes
├─ client/             # 面板（模块加载器格式）
├─ docs/               # 安装、配置、通道说明、故障排查、设备矩阵
├─ scripts/            # verify-* 全套 + cf-sync + make-preview
├─ test/               # 宿主自检
├─ README.md           # 30 秒上手 + 四条通道对比表 + 截图
├─ LICENSE (MIT)
├─ CHANGELOG.md
└─ .github/workflows/ci.yml   # node 20/22 × {check, verify, test}
```

### 5.2 发版步骤
1. `npm run check && npm run verify && npm test` 全绿；
2. `git tag v0.6.0 && git push --tags`；
3. GitHub Release 附 `npm pack` 产物（`dsh-web-remote-0.6.0.tgz`）——市场可选 `tarball` 字段要用它；
4. `npm publish`（若走 npm 分发；`private` 必须先改 false）。
5. CHANGELOG 按 Keep a Changelog 写：Added / Changed / Fixed。

### 5.3 安全与合规
- `.gitignore` 必须排除：`cf-token.txt`、`worker-domain.txt`、`access-key.txt`、`primary.txt`、日志；
- 读 README 的人应知道：**这是把 DSH 暴露到公网**，默认 `access.public` 语义要在文档里写清楚；
- 提供 `docs/security.md`：key 轮换、token 权限最小化、建议只在自己网络使用。

## 6. 发布：awesome-dsh-plugin 市场

### 6.1 硬性要求（来自 contributing.md，自动检查）
- PR 只加**一个文件**：`data/plugins/<owner>__<repo>.yml`
- `url` 必须是 `https://github.com/owner/repo`
- `filename` 必须与 url 推出的 slug 一致
- `category` 必须取自列表；本项目用 **`remote`**
- `description.en` 必填、单行、以句号结尾
- `icon`（可选）必须是 **GitHub 托管的位图**（png/jpg/webp），本项目可放 `assets/icon-180.png`
- `tarball`（可选）必须指向 GitHub Release 的 `.tgz`
- **仓库 `package.json` 必须声明 `dsh.bundle`**（只有 `dsh.client` 会被拒）

### 6.2 我们的提交文件（模板）
```yaml
url: https://github.com/<owner>/dsh-web-remote
name: <owner>/dsh-web-remote
category: remote
description:
  en: Reach your own DeepSeek Harness from a phone or tablet with automatic LAN, Tailscale, Cloudflare and FRP routing.
  zh: 用手机或平板访问自己的 DSH，局域网/Tailscale/Cloudflare/FRP 四条通道并列展示，延迟可见、自己挑。
icon: https://raw.githubusercontent.com/<owner>/dsh-web-remote/main/assets/icon-180.png
```

### 6.3 提交前自检（我会做成脚本 `scripts/verify-marketplace.mjs`）
- slug 与文件名一致；
- category ∈ 列表；
- description.en 单行 + 句号；
- icon 是 180×180 位图且 URL 可访问；
- package.json 有 `dsh.bundle.patch` 且文件存在。

## 7. 路线图

| 里程碑 | 内容 | 验收 |
|---|---|---|
| M1 健壮性（1–2 天） | FR-3.1/3.2/3.3/3.6 + 端口让位 + 健康接口 | 4.2 的 1–3 号测试绿 |
| M2 陌生人可用（1 天） | 模拟用户旅程测试 + 文档（安装/配置/排障/设备矩阵） | 4.2-1 绿 + README 可照做 |
| M3 开源发布（半天） | LICENSE/CI/Release/CHANGELOG + `verify-marketplace` | Release 有 tgz，CI 绿 |
| M4 上架（半天） | 按 6.2 提 PR | CI 绿 + 维护者无异议 |

## 8. 待你拍板

1. GitHub 的 **owner/repo 名**（我按 `<你的账号>/dsh-web-remote` 写模板）；
2. 是否 `npm publish`（还是只走 GitHub Release + 市场 tarball）；
3. 是否接受"内置 wrangler 一键登录"（首次多下 ~100MB，换更傻瓜的 Cloudflare 登录）；
4. 是否要我在面板加 `health` 区块（展示隧道/Worker/KV 同步时间）；
5. 是否要真的做 `docs/security.md` 的公网暴露提示（我建议必须做）。


---

# v1.1 追加（2026-12-04 决策落定）

## 9. 已拍板的五件事

| # | 问题 | 决定 | 状态 |
|---|---|---|---|
| 1 | GitHub owner/repo | 你的账号 + 仓库名 `dsh-web-remote` | 待你给 owner |
| 2 | 分发 | **npm publish + GitHub Release tarball 都做** | 待发版 |
| 3 | 内置 wrangler 一键登录 | **不做**；wrangler 仅做被动复用 | 完成 |
| 4 | health 区块 | **不做区块**，改为**每卡标题旁延迟徽标** | 已实现 |
| 5 | docs/security.md | **做** | 完成 |

### 延迟徽标规则（已实现）
- 每卡用 `<link>/__probe` 探一次，4s 超时；
- <50ms 绿、<200ms 黄、更慢或超时 红；
- 折叠卡也显示，不影响"可用即折叠"。

## 10. 正式卖点文案（README 已按此重写）

**一句话**：把电脑上的 DeepSeek Harness 原样搬到手机、平板、任何设备上。

- **公网可用，不局限局域网**：出门、切 Wi-Fi、蜂窝都能连回自己电脑；**四条通道并列摆出来，用哪条你自己决定**，每条带实测延迟。
- **原生官方 Web 端，和电脑一模一样**：转发的就是 DSH 自己的 UI，**没有"手机版"要维护、不需要为功能做适配**；电脑装的插件/模型/配置，手机刷新即最新。
- **全平台，拿到网址就能用**：iOS Safari / iOS 主屏幕 / Android Chrome / 平板 / 别人的电脑，有浏览器就能开；不装 App、不装证书。

次级卖点：零 npm 依赖；固定域名配置一次永久不变；70+ 断言一条命令跑完。

## 11. 拓展方向（按性价比）

1. 每条通道**二维码**分享（旧版有，可回归）；
2. **访问钥匙一键轮换**；
3. 按设备记住首选通道（连过局域网就优先它）；
4. 访问日志面板（最近 50 次 IP/UA/耗时）；
5. **隧道地址失效自动重开并写 KV**（RB-3 增强）；
6. 给 Worker 绑**自定义域名**（解决国内 workers.dev 不可达）；
7. Windows 服务化/开机自启；
8. 面板 i18n（zh/en）；
9. 深色模式精调配色；
10. 卡片排序/隐藏。

## 12. 截图清单（README 用，后续补）

1. 面板总览（四卡 + 延迟徽标）；2. Cloudflare 展开态；3. 中转工具标签展开；4. 手机实机（Safari 界面 + 主屏图标）；5. 三通道示意简图。
要求：统一 1280 宽、浅色主题、隐去真实域名与 key。

## 13. 发版检查表

- [ ] `npm run check` / `npm run verify` 通过
- [ ] `verify-cards*`、`verify-cf`、`verify-cred` 全绿
- [ ] `package.json`：private→false、版本号、files 干净
- [ ] `.gitignore` 覆盖 cf-token.txt / worker-domain.txt / access-key.txt / primary.txt / *.log
- [ ] LICENSE（MIT）、CHANGELOG（Keep a Changelog）
- [ ] `assets/icon-180.png` 位图存在
- [ ] `npm pack` 产物挂 Release
- [ ] 市场 PR：`data/plugins/<owner>__dsh-web-remote.yml`，category `remote`

> 本文已合并进 [REQUIREMENTS.md](REQUIREMENTS.md)（v2.0 唯一权威版本）。
