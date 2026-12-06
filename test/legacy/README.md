# test/legacy — 已退役的验证脚本

这里的脚本**不再参与 CI，也不进 npm 包**（`package.json` 的 `scripts.test` 不引用它们；发布排除由 release-eng 处理）。

退役不等于删除：公开仓库里留一份可追溯的记录，比「某天发现少了几个文件」好。每个文件头部都有 `[已退役]` 横幅，并且**不要直接运行**——它们用相对路径 `../lib/index.js` 引用被测代码，搬进 `test/legacy/` 后这个路径已经失效。

## 退役清单（2026-12-04）

| 文件 | 当年验什么 | 退役原因（实测） | 现在由谁覆盖 |
|---|---|---|---|
| `verify-chooser.mjs` | 首次访问弹「选哪条线路」的选路页，并验证候选清单/回退链接 | 选路页默认已下线（只有显式 `?pick=1` 才出调试入口），脚本还在等自动跳转；跑起来报 `Parse Error: Content-Length can't be present with Transfer-Encoding`（那是网关注入分支的历史 bug，已单独立 t17，与本脚本要验的行为无关） | `scripts/verify-go-skip.mjs`（选路跳过）、`scripts/verify-cards.mjs`（四条线路的卡片模型） |
| `verify-chooser2.mjs` | 选路页的第二版布局：分组、徽标、复制按钮 | 同上，页面对象已不存在；`Parse Error: …Transfer-Encoding`（同一根因） | 同上 |
| `verify-chooser3.mjs` | 选路页在「无候选」时的降级文案 | 页面对象已不存在。脚本现在还能 `exit 0`，但输出是 `{"status":200,"isChooser":false,...}` —— 断言早已恒真，属于**假绿**，比红更危险 | 同上 |
| `verify-chooser4.mjs` | 选路页在需要钥匙时的 401 分支 | 同上；现在输出 `{"status":401,"fallback":false,...}`，同样恒真 | `scripts/verify-panel-trust.mjs`（面板信任/钥匙分流） |
| `verify-channels.mjs` | 四条通道（lan / tailnet / cloudflare / frp）同时可用时的入口页 | 需要 `127.0.0.1:41792` 先有一个网关在跑，实测 `Error: connect ECONNREFUSED 127.0.0.1:41792`；「通道入口页」这个页面形态已随单文件面板下线 | `scripts/verify-cards.mjs`（四卡模型）、`scripts/verify-lan-ip.mjs`（局域网地址）、`scripts/verify-cf.mjs`（Cloudflare 链路） |
| `verify-console-page.mjs` | `/console` 那个纯 HTML 远程访问页（复制地址/二维码） | 该页面已由面板 `client/index.js` + `/api/access/*` 接管；脚本打印结果后退出时还会撞 libuv 断言 `!(handle->flags & UV_HANDLE_CLOSING) uv async.c:94` 崩溃 | `scripts/verify-client.mjs`（面板结构 + vm 渲染 36 条）、`scripts/verify-panel-ui.mjs` |
| `verify-mobile-step.mjs` | 手机端「安装到主屏幕」引导步骤页 | 该引导已并入面板卡片文案与 `bootstrap` 的 `mobile-install` 动作；脚本实测 `MOBILE_VERIFY_FAIL fetch failed`（它要连一个已不存在的页面地址） | `scripts/verify-bootstrap-http.mjs`（含 `mobile-install` action）、`verify-client.mjs`（「添加到主屏幕」文案断言） |
| `verify-live.mjs` | 对**运行中的真宿主**做只读冒烟（发现端口 → 现签 cookie → 代理取回首页 → 门禁） | `usage: node scripts/verify-live.mjs <dsh-port>`：必须人工给一个活宿主端口，CI 里无法自动跑，脚本也不自建环境 | `test/live-smoke.mjs`（同一件事，且自己启动网关写夹具）+ `docs/device-matrix.md`（真机冒烟清单，人工填） |

## 为什么这 8 个值得退役而不是修

它们验的**页面形态/交互**已经不在了：0.6.0 的面板是单文件 `client/index.js`（settings.section 里的一段 React），不再有独立的选路页、`/console` 页、手机引导页。把断言改到新形态上等于重写，而新形态已经有 `verify-client.mjs`（36 条）、`verify-cards*.mjs`、`verify-panel-ui.mjs` 覆盖——重写只会制造第二份互相矛盾的真相。

## 还有哪些「红」是刻意保留的

`test/auth-selftest.mjs`、`test/entries-selftest.mjs`、`test/live-smoke.mjs` **没有**退役：它们验的是现役功能，红的原因是**产品 bug**（网关注入分支同时发 `Content-Length` 与 `Transfer-Encoding`，严格 HTTP 客户端直接拒收），已开 t17 由 core-eng 修 `lib/gateway.js`。修好后这三套应当转绿，届时复跑即可；在那之前它们保持红，不去放宽断言。
