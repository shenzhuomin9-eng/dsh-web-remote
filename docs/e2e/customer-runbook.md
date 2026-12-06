# 客户级 E2E runbook（真人操作版）

> 目的：不只看接口返回，而是把 DSH 当成一个真实产品：用真实浏览器、真实点击/输入/滚动，
> 从「主人配置」到「客户拿到链接并使用」完整走一遍。
> 证据落到 `docs/e2e/customer-<日期>.md` 与 `docs/images/e2e-customer/`。

## 0. 安全边界（先读）

- **不碰真实状态目录**：`C:\Users\szm\.dsh\dsh-web-remote` 只读；测试前 `e2e-customer-setup.mjs` 会自动 `--backup`。
- **不碰真实端口**：真实网关 41790 / 局域网 41794 / 中转 41901 不重启、不 kill。
- **隔离实例**：41820（主网关）/ 41819（中转）/ 随机端口（假 CF），状态目录 `C:/tmp/wr-customer-e2e/state`。
- **临时工作区**：`C:/tmp/wr-customer-e2e/workspace`，只放 `test/fixtures/customer/` 的虚构素材；收尾可整体删除。
- **客户路径**用真实固定域名（`WORKER_URL`，形如 `https://<worker-domain>/`）；故障路径只用隔离实例。
- 真实 DSH 会产生少量模型调用；测试会话统一命名 `customer-e2e-*`，结束删除。

## 1. 启动隔离环境

```bash
cd "E:/google drive mirror/Project/dsh_web_remote"
node scripts/e2e-customer-setup.mjs
node scripts/e2e-customer-setup.mjs --status
```

期望首行：

```text
CUSTOMER_SETUP_READY {"ok":true,"ports":{"gateway":41820,"relay":41819,"mockCf":<随机>},"dirs":{...},"backupDir":"C:\\tmp\\wr-e2e-backup-..."}
```

记下 `backupDir`、`dirs.workspace`、`ports.mockCf`。

## 2. 素材（“单纯的东西”）

| 文件 | 用在哪一步 |
|---|---|
| `test/fixtures/customer/hello.txt` | 客户自述；读文件并总结 |
| `test/fixtures/customer/faq.md` | 客服 FAQ；按 FAQ 回答退款问题 |
| `test/fixtures/customer/numbers.csv` | 5 行小表；做成表格 |
| `test/fixtures/customer/questions.md` | 6 条客户台词 |
| `test/fixtures/customer/tiny.png` | 可选图片上传/预览 |

## 3. 角色与步骤

### 3.1 主人（Owner）· 桌面

在真实 DSH（`http://127.0.0.1:41790/`）里：

1. 打开 **设置 → 远程访问**。
2. 断言四张卡顺序：`局域网 → Tailscale → Cloudflare 固定域名 → 中转代理`。
3. 断言每张卡有标题、状态/延迟徽标、动作按钮、问号；问号在按钮左侧。
4. 逐张点问号：说明出现、≤60 字、不遮住按钮。
5. 点「局域网」和「Cloudflare 固定域名」的「复制」，读系统剪贴板，必须等于卡片链接（钥匙打码记录）。
6. 390 宽复核：无横向滚动；按钮可点；问号不盖按钮。

### 3.2 客户（Customer）· 桌面 + 手机视口

1. 新开浏览器会话，打开 `WORKER_URL`（固定域名，模拟客户收到的链接）。
2. 断言：标题 `DeepSeek Harness`；≤2s 出界面；无登录墙；控制台 0 error。
3. 新建会话 `customer-e2e-<时间>`。
4. 发送 `你好，请用一句话介绍你自己。`
5. 采样 3 次：回复必须**逐步增长**（真流式），不是先空白十几秒再整段出现。
6. 打开 DevTools/Network，确认 WS `101 Switching Protocols`。
7. 把 `hello.txt` 的内容粘进会话（或放进测试工作区后让 DSH 读），问「用一句话总结」。
8. 问「请把 2+2 的结果写入 answer.txt」；在文件面板/工作区确认 `answer.txt` 内容为 `4`。
9. 流式输出中途按 F5；断言会话仍在、历史不丢、不重复输出。
10. 开第二个标签页，同样发一条；断言两个会话互不串台。

### 3.3 客服（Support）· FAQ 场景

1. 在测试工作区确认 `faq.md` 可见；如果 UI 不支持选工作区，就把 `faq.md` 内容粘进会话。
2. 客户问：`我买的青松云盘标准版，退款一般多久到账？`
3. 期望回答与 `faq.md` 一致：**审核通过后 3–5 个工作日原路退回**。
4. 追问：`那发票怎么开？` 期望回答：订单详情申请、电子普票 3 个工作日。
5. 让 DSH 把咨询记录写入 `ticket-001.md`；期望文件出现且包含客户问题与答复摘要。

### 3.4 急躁/移动客户

1. 390×844 视口打开 `WORKER_URL`；重复 3.2 的 4/5。
2. 快速双击发送、连发两条；断言不重复、不崩、两条都能流式。
3. 点问号、复制按钮、输入框；断言触控目标可点、无横向溢出。

### 3.5 倒霉客户（只用隔离实例）

1. **端口冲突**：先占 `41820`，再起隔离网关；打开 `scripts/e2e-panel-harness.mjs?base=http://127.0.0.1:41820`。
   - 期望：顶部「网关重试中（第 N 次），约 X 秒后重试」；四张卡仍在；进程不退出。
   - 释放 41820；期望 ≤22s 接管，横幅消失。
2. **网关停掉**：停隔离网关；面板期望「网关未就绪，正在重试…（第 N 次）」，不是 `Failed to fetch`；重启后自动恢复。
3. **隧道漂移**：改隔离状态目录的 `primary.txt` 为新的 `https://...trycloudflare.com`；假 CF 的 KV 期望 5s 内更新；失败时卡片常驻「Worker 指向的隧道已失效，正在重试同步」。

### 3.6 安全探针

1. 浏览器直接打开 `http://127.0.0.1:41820/api/access/cards`（不带 `x-dsh-panel`）→ 401 `PANEL_UNAUTHORIZED`。
2. 带 `Origin: https://evil.example` 访问 → 401。
3. `GET /api/access/bootstrap` 带头 → 200，但 body 只有 `keyMasked`/`keyLength`，没有明文钥匙。
4. `GET /api/access/self` 与 `/ping` 不带面板头 → 200（只回身份/探活）。
5. 检查页面 HTML / localStorage / 控制台：不出现 `cf-token.txt` 内容或完整 access key。

## 4. 判定与证据

- UI 断言只认浏览器里的真实点击/输入/滚动；API 只用于环境准备与独立核对。
- 每步证据：截图 + DOM 快照摘要 + 控制台错误数 + 关键网络状态 + 耗时 + PASS/FAIL。
- 任一白屏、5xx、控制台红错、横向溢出、非流式、状态被改 → FAIL。
- flaky 步骤最多重试一次；第二次仍失败记 FAIL。
- 最终必须连续两轮 `run-all` 全绿 + 本 runbook 全部 PASS。

## 5. 收尾

```bash
node scripts/e2e-customer-setup.mjs --cleanup
node scripts/e2e-cleanroom.mjs --verify
node scripts/run-all.mjs
```

期望：
- `CUSTOMER_SETUP_CLEANUP ... "remaining":{}`
- `e2e-cleanroom --verify` → `ok:true`、`mismatched:[]`
- `run-all` → `TOTAL suites=33 pass=33 fail=0`

需要彻底删临时目录时：

```bash
node scripts/e2e-customer-setup.mjs --purge
```
