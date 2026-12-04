# 配置 schema（config v1）

> 对应代码：`lib/index.js` 的 `DEFAULT_CONFIG` / `normalizeConfig()` / `validateConfig()`。
> 对应补丁：`cordis.patch.yml` 的 `config`。
> 三处逐键一致；第 7 节给可复现的一致性检查命令。

---

## 1. 加载顺序与优先级

低 → 高，后者覆盖前者（深合并，对象逐键、数组整体替换）：

1. `lib/index.js` 的 `DEFAULT_CONFIG`
2. `cordis.patch.yml` 的 `config`（随插件发行，装机即生效）
3. 用户配置文件 `$DSH_HOME/dsh-web-remote/config.json`
4. 环境变量（第 4 节）
5. 设置页「远程访问」面板的写入（只写第 3 项，写完热生效）

`normalizeConfig()` 做深合并 + 全量校验，失败抛 `ConfigError`（`code = 'CFG_INVALID'`，`errors[]` 逐项含 `code`/`path`）。

## 2. 完整默认值

### 2.1 plugin / gateway / dsh

| 键 | 默认值 | 类型 | 说明 |
|---|---|---|---|
| `config.plugin.logLevel` | `info` | `debug|info|warn|error` | 日志级别 |
| `config.plugin.singleInstance` | `true` | boolean | 单实例守卫：端口被同插件旧进程占用时接管而非报错 |
| `config.gateway.host` | `127.0.0.1` | string | 网关本机监听地址，**默认只本机** |
| `config.gateway.port` | `41790` | 1–65535 | 网关端口；与既有 `mobile-web-gateway` 的 40790/40791 错开，避免抢端口 |
| `config.dsh.host` | `127.0.0.1` | string | 上游 DSH Web Host 地址 |
| `config.dsh.port` | `null` | number\|null | `null` = 自动发现；写死则跳过 netstat |
| `config.dsh.probePath` | `/` | string | 端口发现时用现签 cookie 探这个路径，200 才算找到 |
| `config.dsh.probeTimeoutMs` | `800` | 100–10000 | 单次发现探测超时 |
| `config.dsh.refreshMs` | `30000` | 1000–600000 | 端口失效后重探间隔 |

### 2.2 access（访问钥匙）

| 键 | 默认值 | 类型 | 说明 |
|---|---|---|---|
| `config.access.key` | `auto` | string | `auto` = 首启生成 32 位 hex 存 `secret.json`；显式给值则至少 16 字符 |
| `config.access.public` | `true` | boolean | `true` = 只要有链接就能打开（默认）；`false` = 需要 `access.key` |
| `config.access.cookieName` | `dsh_access` | string | 通过钥匙后下发的 cookie 名 |
| `config.access.cookieMaxAgeMs` | `315360000000` | 60000–315360000000 | 10 年，手机不必反复输钥匙 |
| `config.access.secureCookie` | `auto` | `auto|true|false` | `auto` = 按请求是否 https 决定加不加 `Secure` |
| `config.access.keyPage` | `true` | boolean | 无钥匙访问公网端口时返回可读钥匙页（不是白屏、不是纯文本 401） |
| `config.access.failLimit` | `10` | 1–1000 | 失败限速：窗口内失败次数上限 |
| `config.access.failWindowMs` | `60000` | 1000–3600000 | 失败计数窗口 |
| `config.access.lockoutMs` | `300000` | 1000–86400000 | 触发后的锁定时长 |
| `config.access.handoff.enabled` | `true` | boolean | 跨 origin 交接令牌总开关 |
| `config.access.handoff.ttlMs` | `90000` | 5000–300000 | 一次性令牌有效期（需求规定 90 s） |
| `config.access.handoff.alg` | `sha256` | 枚举 | 令牌签名算法，v1 只允许 `sha256` |

### 2.3 routes（线路开关与参数）

| 键 | 默认值 | 类型 | 说明 |
|---|---|---|---|
| `config.routes.lan.enabled` | `false` | boolean | 局域网直连；开启即对外监听，按需求必须配合钥匙 |
| `config.routes.lan.host` | `0.0.0.0` | string | 局域网入口绑定地址 |
| `config.routes.lan.port` | `41791` | 1–65535 | 局域网入口端口 |
| `config.routes.tailnet-direct.enabled` | `false` | boolean | `tailscale serve` 暴露，P2P 打洞 |
| `config.routes.tailnet-direct.bin` | `tailscale` | string | tailscale 可执行文件（含绝对路径） |
| `config.routes.tailnet-direct.servePort` | `8443` | 1–65535 | tailnet 侧端口 |
| `config.routes.tailnet-direct.targetHost` | `127.0.0.1` | string | serve 反代目标地址（配合 gateway.port） |
| `config.routes.tailnet-funnel.enabled` | `false` | boolean | Funnel 兜底；公网可达 |
| `config.routes.tailnet-funnel.bin` | `tailscale` | string | 同上 |
| `config.routes.tailnet-funnel.funnelPort` | `10000` | 1–65535 | 本地映射端口；公网入口固定 443 |
| `config.routes.tailnet-funnel.targetHost` | `127.0.0.1` | string | 反代目标地址 |
| `config.routes.cloudflare.enabled` | `false` | boolean | Quick Tunnel；地址会变 |
| `config.routes.cloudflare.bin` | `cloudflared` | string | cloudflared 可执行文件 |
| `config.routes.cloudflare.protocol` | `quic` | `quic|http2` | 隧道协议；UDP 被封时改 `http2` |
| `config.routes.cloudflare.addressRefreshMs` | `5000` | 1000–300000 | 抓地址失败的重试间隔 |
| `config.routes.frp.enabled` | `false` | boolean | 自建 VPS 转发 |
| `config.routes.frp.bin` | `frpc` | string | frpc 可执行文件 |
| `config.routes.frp.server` | `''` | `host:port` | 启用时必填，否则校验报 `CFG_FRP_SERVER` |
| `config.routes.frp.token` | `''` | string | **敏感**：日志与 API 一律打码 |
| `config.routes.frp.remotePort` | `0` | 0–65535 | 0 = 未配置，卡片置灰 |
| `config.routes.relay.enabled` | `true` | boolean | 中转端口：给外部穿透客户端一个稳定目标 |
| `config.routes.relay.host` | `127.0.0.1` | string | 绑定地址，默认只本机 |
| `config.routes.relay.port` | `41901` | 1–65535 | 本机监听端口，面板展示该端口 |
| `config.routes.worker.enabled` | `false` | boolean | Cloudflare Worker 固定域名（302 → 当前隧道） |
| `config.routes.worker.accountId` | `''` | string | 留空则登录后自动取第一个账号 |
| `config.routes.worker.scriptName` | `'dsh-relay'` | string | Worker 脚本名 |

> 自定义线路用 `config.routes.<你的id>`（如 `custom`）：`routes` 是唯一允许出现未知键的分组，其余分组出现未知名即 `CFG_UNKNOWN_KEY`。

### 2.4 cache（HTTP 缓存）

| 键 | 默认值 | 类型 | 说明 |
|---|---|---|---|
| `config.cache.immutableMaxAgeMs` | `315360000000` | 60000–315360000000 | content-hash 静态资源 → `immutable`，二次访问 0 字节 |
| `config.cache.pollTtlMs` | `3000` | 0–60000 | 后台轮询去重窗口。实测 1.5 s 几乎必然错过（客户端一轮 ~1.1 s），3 s 命中 66.7% |
| `config.cache.maxEntryBytes` | `2097152` | 65536–16777216 | 单条缓存上限 2 MB |
| `config.cache.maxEntries` | `40` | 1–500 | FIFO 条目上限 |
| `config.cache.skipBodyOver` | `524288` | 全局 | POST body 超过 512 KB 直接透传不进缓存 |
| `config.cache.rules[].id` | `settings` / `teams` | string | 规则 id，必须唯一 |
| `config.cache.rules[].method` | `POST` / `GET` | string | 匹配方法 |
| `config.cache.rules[].path` | `/api/settings/describe` / `/plugins/dsh-agent-teams/state` | string | 匹配路径（前缀） |
| `config.cache.rules[].freshMs` | `30000` / `15000` | ms | 命中即回内存副本 |
| `config.cache.rules[].staleMs` | `120000` / `60000` | ms | SWR 窗口，必须 `>= freshMs` |

> 缓存 key 必须带 session 维度：`<rule>|<规范化URL>|<body sha1>|<accept-encoding>`；URL 规范化只丢缓存驱逐参数（`_`/`t`/`ts`/`cb`），保留 `session`/`archived`/`summary`。否则会话之间会串数据。

### 2.5 compress（压缩）

| 键 | 默认值 | 类型 | 说明 |
|---|---|---|---|
| `config.compress.httpThresholdBytes` | `1024` | 0–1048576 | HTTP 响应小于此值不压缩 |
| `config.compress.wsThresholdBytes` | `64` | 0–1048576 | WS 单帧阈值。实测 200 偏高（小帧占多数），降到 64 |
| `config.compress.minGainRatio` | `0.9` | 0–1 | **压不小就不压**：压缩后 `>= raw * 0.9` 时按原样发，避免「压了更慢」 |
| `config.compress.contextTakeover` | `false` | boolean | `permessage-deflate` 的 `server_no_context_takeover`，实测该组合稳定（压缩比 3.56:1） |

### 2.6 watchdog / stats

| 键 | 默认值 | 类型 | 说明 |
|---|---|---|---|
| `config.watchdog.enabled` | `true` | boolean | 子进程巡检总开关 |
| `config.watchdog.intervalMs` | `5000` | 1000–120000 | 巡检间隔；与既有 `supervise.cmd` 的 5 s 拉起节奏一致 |
| `config.watchdog.backoffMs` | `[5000,10000,30000,60000]` | number[] | 连续崩溃退避序列，用尽后停在上限 |
| `config.watchdog.maxRestarts` | `0` | 0–100 | 0 = 不限次数（受 `crashWindowMs` 约束） |
| `config.watchdog.crashWindowMs` | `600000` | 60000–86400000 | 崩溃计数的滑动窗口 |
| `config.stats.intervalMs` | `60000` | 5000–3600000 | `STATS` 汇总行间隔 |
| `config.stats.includeRouteBytes` | `true` | boolean | 统计行按线路拆分下行字节 |

## 3. JSON Schema（draft 2020-12 子集）

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://dsh.dev/schemas/dsh-web-remote.config.v1.json",
  "type": "object",
  "additionalProperties": false,
  "required": ["gateway"],
  "properties": {
    "plugin": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "logLevel": { "enum": ["debug", "info", "warn", "error"] },
        "singleInstance": { "type": "boolean" }
      }
    },
    "gateway": {
      "type": "object",
      "additionalProperties": false,
      "required": ["host", "port"],
      "properties": {
        "host": { "type": "string" },
        "port": { "type": "integer", "minimum": 1, "maximum": 65535 }
      }
    },
    "dsh": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "host": { "type": "string" },
        "port": { "type": ["integer", "null"], "minimum": 1, "maximum": 65535 },
        "probePath": { "type": "string" },
        "probeTimeoutMs": { "type": "integer", "minimum": 100, "maximum": 10000 },
        "refreshMs": { "type": "integer", "minimum": 1000, "maximum": 600000 }
      }
    },
    "access": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "key": { "type": "string", "minLength": 0 },
        "cookieName": { "type": "string", "minLength": 1 },
        "cookieMaxAgeMs": { "type": "integer", "minimum": 60000, "maximum": 315360000000 },
        "secureCookie": { "enum": ["auto", true, false] },
        "keyPage": { "type": "boolean" },
        "failLimit": { "type": "integer", "minimum": 1, "maximum": 1000 },
        "failWindowMs": { "type": "integer", "minimum": 1000, "maximum": 3600000 },
        "lockoutMs": { "type": "integer", "minimum": 1000, "maximum": 86400000 },
        "handoff": {
          "type": "object",
          "additionalProperties": false,
          "properties": {
            "enabled": { "type": "boolean" },
            "ttlMs": { "type": "integer", "minimum": 5000, "maximum": 300000 },
            "alg": { "const": "sha256" }
          }
        }
      }
    },
    "routes": {
      "type": "object",
      "properties": {
        "lan": {
          "type": "object",
          "additionalProperties": false,
          "properties": {
            "enabled": { "type": "boolean" },
            "host": { "type": "string" },
            "port": { "type": "integer", "minimum": 1, "maximum": 65535 }
          }
        },
        "tailnet-direct": {
          "type": "object",
          "additionalProperties": false,
          "properties": {
            "enabled": { "type": "boolean" },
            "bin": { "type": "string" },
            "servePort": { "type": "integer", "minimum": 1, "maximum": 65535 },
            "targetHost": { "type": "string" }
          }
        },
        "tailnet-funnel": {
          "type": "object",
          "additionalProperties": false,
          "properties": {
            "enabled": { "type": "boolean" },
            "bin": { "type": "string" },
            "funnelPort": { "type": "integer", "minimum": 1, "maximum": 65535 },
            "targetHost": { "type": "string" }
          }
        },
        "cloudflare": {
          "type": "object",
          "additionalProperties": false,
          "properties": {
            "enabled": { "type": "boolean" },
            "bin": { "type": "string" },
            "protocol": { "enum": ["quic", "http2"] },
            "addressRefreshMs": { "type": "integer", "minimum": 1000, "maximum": 300000 }
          }
        },
        "frp": {
          "type": "object",
          "additionalProperties": false,
          "properties": {
            "enabled": { "type": "boolean" },
            "bin": { "type": "string" },
            "server": { "type": "string" },
            "token": { "type": "string" },
            "remotePort": { "type": "integer", "minimum": 0, "maximum": 65535 }
          }
        }
      },
      "additionalProperties": { "type": "object" }
    },
    "cache": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "immutableMaxAgeMs": { "type": "integer", "minimum": 60000, "maximum": 315360000000 },
        "pollTtlMs": { "type": "integer", "minimum": 0, "maximum": 60000 },
        "maxEntryBytes": { "type": "integer", "minimum": 65536, "maximum": 16777216 },
        "maxEntries": { "type": "integer", "minimum": 1, "maximum": 500 },
        "skipBodyOver": { "type": "integer", "minimum": 0 },
        "rules": {
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": ["id", "method", "path", "freshMs", "staleMs"],
            "properties": {
              "id": { "type": "string", "minLength": 1 },
              "method": { "type": "string" },
              "path": { "type": "string" },
              "freshMs": { "type": "integer", "minimum": 0 },
              "staleMs": { "type": "integer", "minimum": 0 }
            }
          }
        }
      }
    },
    "compress": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "httpThresholdBytes": { "type": "integer", "minimum": 0 },
        "wsThresholdBytes": { "type": "integer", "minimum": 0 },
        "minGainRatio": { "type": "number", "minimum": 0, "maximum": 1 },
        "contextTakeover": { "type": "boolean" }
      }
    },
    "watchdog": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "enabled": { "type": "boolean" },
        "intervalMs": { "type": "integer", "minimum": 1000, "maximum": 120000 },
        "backoffMs": { "type": "array", "items": { "type": "integer", "minimum": 1000 } },
        "maxRestarts": { "type": "integer", "minimum": 0, "maximum": 100 },
        "crashWindowMs": { "type": "integer", "minimum": 60000 }
      }
    },
    "stats": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "intervalMs": { "type": "integer", "minimum": 5000, "maximum": 3600000 },
        "includeRouteBytes": { "type": "boolean" }
      }
    }
  }
}
```

## 4. 环境变量覆盖

| 变量 | 覆盖键 | 说明 |
|---|---|---|
| `DSH_ACCESS_LOG_LEVEL` | `plugin.logLevel` | 常用，便于现场排障 |
| `DSH_ACCESS_GATEWAY_PORT` | `gateway.port` | 端口冲突时的逃生口 |
| `DSH_ACCESS_KEY` | `access.key` | 容器/CI 里免生成；值不少于 16 字符 |
| `DSH_ACCESS_KEY_FILE` | `access.key` 的来源文件 | 默认 `$DSH_HOME/dsh-web-remote/secret.json` |
| `DSH_ACCESS_ROUTES` | `routes.*.enabled` | 逗号分隔白名单，如 `lan,tailnet-direct`；只开启列出的线路 |
| `DSH_ACCESS_CONFIG` | 整份配置 | 指向另一个 `config.json`，便于测试 |

环境变量只覆盖已声明的键；未知变量按 `CFG_UNKNOWN_KEY` 记 `warn` 但不中断启动。

## 5. 密钥与文件权限

`$DSH_HOME` 默认 `%USERPROFILE%\.dsh`（Windows）/ `~/.dsh`（macOS、Linux）。

| 文件 | 权限 | 内容 |
|---|---|---|
| `dsh-web-remote/secret.json` | `0600`（Windows 用当前用户 ACL） | `{ "accessKey": "...", "handoffSecret": "...", "version": 1 }` |
| `dsh-web-remote/state.json` | `0600` | 线路最近地址、子进程 pid、上次探测结果 |
| `dsh-web-remote/access.log` | `0600` | 访问行（`out=<bytes> cache=<hit|fresh|swr|poll|304>`）、WS close 行、`STATS` 行 |

硬性要求：钥匙、`handoffSecret`、`routes.frp.token` 只在本地生成与保存，进日志一律打码成 `***`，任何 API 返回都做同样处理。

## 6. 校验规则与错误码

`validateConfig()` 返回 `{ ok, errors[], config }`；`normalizeConfig()` 在 `ok === false` 时抛 `ConfigError`。

| code | 触发条件 | 处理 |
|---|---|---|
| `CFG_UNKNOWN_KEY` | `routes` 之外出现未声明键 | 报错，不启动 |
| `CFG_TYPE` | 类型不匹配（含 `null` 与非 `null` 混用） | 报错 |
| `CFG_RANGE` | 数字越界 | 报错 |
| `CFG_ENUM` | 枚举值非法（如 `handoff.alg`） | 报错 |
| `CFG_KEY_TOO_SHORT` | `access.key` 非 `auto` 且短于 16 字符 | 报错 |
| `CFG_PUBLIC_NEEDS_KEY` | 公网线路 enabled 且 `access.key === ''` | 报错（对应需求「对外监听必须启用钥匙」） |
| `CFG_FRP_SERVER` | `routes.frp.enabled` 为真但 `server` 为空 | 报错 |
| `CFG_CACHE_RULE` | 规则 `id` 重复/缺失，或 `staleMs < freshMs` | 报错 |

## 7. 一致性检查（第三方可复现）

在 `default-workspace/dsh-web-remote/` 下执行：

```bash
node --check lib/index.js && node --check client/index.js
node scripts/verify-contract.mjs   # 等价于 npm run verify
```

`scripts/verify-contract.mjs`（零依赖，仅 Node 内置模块）逐项断言，任一失败退出码 1：

| # | 检查项 | 断言内容 |
|---|---|---|
| 1 | 包形态 | `main=lib/index.js`；`exports` 四入口（`.` / `./client` / `./cordis.patch.yml` / `./package.json`）且目标文件存在；`dependencies` 为空；`dsh.bundle.patch=./cordis.patch.yml`；`dsh.client={ platform:'web', inject:['dsh-client-ui-slots','dsh-client-ui-settings'] }`（宿主包名数组，非路径） |
| 2 | 补丁一致性 | 自带的 YAML 子集解析器读 `cordis.patch.yml`，与 `DEFAULT_CONFIG` 递归逐键比对（键集 + 值 + 数组顺序），差异逐条列出 |
| 3 | 文档一致性 | `DEFAULT_CONFIG` 的 57 个标量叶子都在本文以 `config.<path>` 出现；`docs/provider-api.md` 覆盖 5 个 provider id/title 与 8 个接口成员 |
| 4 | 线路契约 | 5 条线路的假实现全部通过 `assertRoute`；缺方法、`probeUrl` 非 http 的实现被 `ROUTE_CONTRACT` 拦下；注册表 `add` 即校验 |
| 5 | 选路骨架 | `selectFastest` 选中最快线路、`disabled`/`no-probe-url` 进 `skipped`、探测失败只记录不抛、缺 `probe` 注入项时抛 `TypeError` |
| 6 | 配置校验 | 默认值自洽（10 年 cookie、41790 端口）；越界/未知键/公网无钥匙/frp 缺 server/缓存规则倒挂 五类错误码各自触发；`ConfigError` 带 `errors[]` |
| 7 | 面板模型 | `buildPanelModel` 输出 `CARD_FIELDS` 全字段、`winner` 标记、`publicCount` 计数 |

预期输出末行：`SUMMARY total=20 pass=20 fail=0`。

## 8. 参数出处（为什么是这些数）

| 参数 | 值 | 依据 |
|---|---|---|
| `cache.pollTtlMs` | 3000 | 客户端一轮轮询 ~1.1 s；1.5 s 窗口几乎必然错过，3 s 实测命中 66.7%（12/18） |
| `cache.rules.settings` | 30 s / 120 s | `POST /api/settings/describe` 每次切换必重拿，单次 41,957 B；SWR 后 304 命中 |
| `cache.rules.teams` | 15 s / 60 s | `GET /plugins/dsh-agent-teams/state` 23,698 B，命中率 71.4% |
| `compress.wsThresholdBytes` | 64 | 原 200 时大量小帧绕过压缩 |
| `compress.contextTakeover` | `false` | `server_no_context_takeover` 组合下 WS 下行压缩比 3.56:1（2.38 MB / 8.47 MB） |
| `watchdog.intervalMs` | 5000 | 与既有 `supervise.cmd` 的 5 s 拉起节奏一致 |
| `access.handoff.ttlMs` | 90000 | 需求「交接令牌 90 秒过期」 |

