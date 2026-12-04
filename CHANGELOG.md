# CHANGELOG

本文件记录 dsh-web-remote 的可见变更。版本号与 package.json / PLUGIN_VERSION 同步。

## 未发布（p11：安装引导 + 一键部署 → 交付网址）

### 新增
- `lib/install.js`：cloudflared 便携安装。官方白名单（`github.com/cloudflare/cloudflared` + GitHub 资产 CDN，
  每一跳重定向复检、最多 5 跳）、路径前缀校验、大小上下限（4 MiB–200 MiB）、`content-length` 比对、
  落地后执行 `--version` 验证、失败自动删文件；macOS 的 `.tgz` 用内置 ustar 读取器解，零 npm 依赖。
  安装目录 `$DSH_HOME/bin`（`DSH_ACCESS_CONSOLE_BIN_DIR` 可覆盖），不写系统目录、不提权。
- `lib/deploy.js`：一键部署管线 `依赖 → 授权 → 起线路 → 探测可达 → 交付`，四个 stage 与
  `client.cards.js` 的 `DEPLOY_STAGES` 对齐；quick tunnel 不需要登录，named tunnel/tailscale 才走授权；
  失败一律经 `FAILURE_TABLE` 翻译成「可执行的下一步」+ 可点动作（429 / cert.pem / 权限不足 / 超时各有专属文案）。
- `/api/access/deploy`：`GET`（jobs/last/plan 概览）、`GET /plan?route=`、`POST {route|routeId, confirmDownload?, hostname?, action?}`；
  成功返回 `{url, qr:{svg,pngDataUrl}, dependency, stable, nextStep}`（含平台无关的「加到主屏」文案）。
  `/api/access/routes` 与 `/api/access/entries` 的线路 payload 追加 `deploy` 与 `failureCode`，正好是面板写下的宿主契约。
- `docs/deploy-flow.md`：白名单域名表、下载校验方式、失败文案表、状态机、安全边界、12.3 验收对照。
- `test/deploy-selftest.mjs`：18 项（白名单/确认/大小/可执行/管线/失败文案/HTTP API）。

### 变更
- `lib/index.js`：装配 `createDeployService`，并把 `installDir()` 同时传给 auth 与 deploy（同一个 bin 目录，装完立刻能探测到）。
- `package.json`：`test` 增加 deploy-selftest，`check` 覆盖两个新模块。

## 0.2.0 — 2026-12-01（p4：打包、平台守护、开源文档）

### 新增
- `scripts/watchdog.mjs`：三平台守护脚本生成器（Windows `schtasks` / macOS `launchd` / Linux `systemd --user`），
  只生成命令与文件，不安装；`--mode=serve|supervise`、`--task-name`、`--node`、`--entry`、`--json`、`--write`。
- `scripts/verify-package.mjs`：打包自检 8 项（元数据、exports/files 一致、零依赖、dsh 挂载声明、
  patch 同时挂载 host 与 client、PLUGIN_VERSION 同步、开源文档齐备、守护生成器存在）。
- `README.md` 重写：架构图、安装、密钥与权限、provider 扩展、平台守护、故障排查（VPN 抢槽 / DNS 污染 / 429 / 端口变化）。
- `LICENSE`（MIT）、`.gitignore`、本 `CHANGELOG.md`。
- `package.json` 增加 `files`（含 LICENSE/CHANGELOG）、`scripts.verify|test|watchdog|serve|supervise|status`。

### 修复
- `package.json` 的 `name` 由 `dsh-web-remote` 改回 `dsh-web-remote`，与目录名、`PLUGIN_ID`、
  `cordis.patch.yml` 的 `plugin` 字段、面板 id `dsh-web-remote-settings` 一致（此前导致契约自检 18/20）。
- `watchdogDescriptor` 支持 `mode`（`serve` / `supervise`），launchd plist 的 `ProgramArguments` 不再写死 `--serve`；
  Windows 的 `ONLOGON` 任务不再只靠登录拉起——`supervise` 会带退避重启子进程。

### 变更
- 版本号 0.1.0 → 0.2.0（`lib/index.js` 的 `PLUGIN_VERSION` 与 `package.json` 同步）。
- `scripts/verify-package.mjs` 的包名断言改为「dsh-* 形式 + 必须等于 PLUGIN_ID」，不再写死字面量，
  以免与 `docs/rename.md`（draft：dsh-web-remote → dsh-web-remote）撞车；命名如要整体迁移，
  必须 package.name / PLUGIN_ID / cordis.patch.yml 的 plugin 字段 / 状态目录 / systemd unit 名 一次性同步。
- `cordis.patch.yml` 补充挂载说明注释（host = `entry`，client = `client`），配置键与 `DEFAULT_CONFIG` 保持逐键一致。

## 0.1.2 — 2026-12-01（p3：设置页「远程访问」面板）
- 设置页卡片：名称/状态/kind/公网徽标/延迟/探测错误/复制链接/二维码/打开/一键测速选路。
- 公网红线提示条 + 一键关闭；窄屏 sheet 布局；零依赖二维码编码器（EC-M，v1-10，与 qrcode-generator@1.4.4 逐格 diff=0）。

## 0.1.1 — 2026-12-01（p2：宿主侧网关）
- `lib/gateway.js` 端口发现、凭证注入、三级缓存、WS 双路径（压缩隧道 / 原始隧道）、门禁、`/go` 选路、面板 API。
- `lib/support.js` 钥匙、`v1` cookie 签名、90 s 交接令牌、单实例锁、守护描述、HTTP 探测。
- `lib/routes/{lan,tailnet,cloudflare,frp}.js` 四个 provider（tailnet 下分 direct / funnel 两条线路）。
- `lib/index.js` 装配 + CLI（`--serve` / `--supervise` / `--status` / `--print-watchdog` / `--install-watchdog`）。

## 0.1.0 — 2026-12-01（p1：接口与骨架定稿，contract v1）
- `docs/provider-api.md`：`AccessRoute` 六成员语义、错误码、5 个内置 provider 字段表、生命周期状态机、扩展指南。
- `docs/config-schema.md`：配置键、默认值、范围、JSON Schema 2020-12、9 个校验错误码。
- `lib/index.js` 默认配置 / provider 清单 / 契约校验 / 选路骨架；`scripts/verify-contract.mjs` 20 项断言。