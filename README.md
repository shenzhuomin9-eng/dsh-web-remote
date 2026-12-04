# dsh-web-remote

**把电脑上的 DeepSeek Harness 原样搬到手机、平板、任何设备上。**

不是另做一个手机版，也不是截屏投屏——是**同一个官方 Web 端**，在手机上打开。电脑上能用的，手机上一样能用：会话、模型、插件、文件、终端，全部原样。

MIT · 零 npm 依赖 · 只用 Node 内置模块

---

## 三个核心卖点

### 1. 公网可用，不局限局域网

出门在外、切换 Wi-Fi、用蜂窝网络都能连回自己的电脑。
**四条通道并列摆在你面前，用哪条你自己决定**——每条都带实测延迟，选之前先看数。

### 2. 原生官方 Web 端，和电脑用起来一模一样

转发的就是 DSH 自己的 Web UI——**没有"手机版"需要维护，也不需要为每个功能做适配**。
电脑上装了插件、改了配置、加了模型，手机上刷新就是最新的；反过来也一样。
不存在"这个功能手机端还没适配"这种事：电脑有的，Web 端天生就有。

### 3. 全平台，拿到网址就能用

iOS Safari、iOS 主屏幕（PWA）、Android Chrome、平板、别人的电脑、甚至另一台手机——
**只要是浏览器，拿到链接就能开**。不装 App、不装证书、不改系统设置。

---

## 四条通道（面板里就是这么排的）

| # | 通道 | 适用场景 | 典型延迟 | 需要什么 |
|---|---|---|---|---|
| 1 | **局域网** | 手机和电脑同一个 Wi-Fi | 5–30 ms | 无 |
| 2 | **Tailscale** | 在外面自己用；手机也装 TS 则 P2P 最快 | 30–80 ms（P2P）/ 200–400 ms（中继） | 电脑装 Tailscale，免费 |
| 3 | **Cloudflare 固定域名** | 要把链接发给别人、要求地址永不变 | 200–600 ms | Cloudflare 免费账号（一次性配一次） |
| 4 | **中转代理** | 自己有 VPS 或穿透工具 | 取决于你的线路 | frpee / UU 远程 / cpolar / ngrok 任一 |

面板会给每张卡测一次延迟并标在标题旁（<50ms 绿、<200ms 黄、更慢或超时 红）。
**它只负责把数据和选择摊开，不会替你切线路**——你点哪条就是哪条。

---

## 安装

```bash
dsh plugin add dsh-web-remote
```

或从源码：

```bash
git clone https://github.com/shenzhuomin9-eng/dsh-web-remote
cd dsh-web-remote
dsh plugin add .
```

装完后：**设置 → 远程访问**。

---

## 五分钟上手

1. **局域网已可用**：手机连同一个 Wi-Fi，点「复制」，粘到手机浏览器打开即可。
2. **想在外面也能用**：点 Tailscale 卡的按钮 → 装 Tailscale（免费）→ 登录 → 自动开启 funnel → 卡片变绿。
3. **想把链接发给别人**：点 Cloudflare 卡的「配置 Worker」→ 打开创建页（权限已预选）→ 创建令牌 → 粘回来 → 插件自动部署、自动拿到固定域名。
4. **想更稳更私密**：把面板上的本机端口（默认 `127.0.0.1:41901`）填进你自己的穿透工具，点中转代理卡上的工具标签有分步说明。

配好后把链接「添加到主屏幕」，以后一点直达。

---

## 安全（请务必读一下）

这个插件的作用就是**把你电脑上的 DSH 暴露到网络上**。开之前请确认：

- 默认所有对外线路都需要**访问钥匙**（面板可查、可换）；
- Cloudflare Token 只写本机状态目录，不进日志、不回传；
- 建议只在自己受控的网络上使用；公网暴露的语义见 [docs/security.md](docs/security.md)。

---

## 故障排查

| 现象 | 原因 / 处理 |
|---|---|
| 手机上白屏 | 大概率是隧道地址变了：看 Cloudflare 卡是否显示「临时可用」并给出新地址 |
| 打开很慢 | 看卡片标题旁的延迟徽标；绿色那条最值得点 |
| 面板显示"连接失败" | 网关没起来：重启一次 DSH，或看 `~/.dsh/dsh-web-remote/access.log` |
| 换了 Wi-Fi 就连不上 | 局域网只在同一 Wi-Fi 有效，改用 Tailscale 或固定域名那条 |
| iOS 主屏幕还是旧页面 | 删掉图标重加一次（PWA 缓存独立） |

---

## 权限

- 网关与 DSH 同权限运行，**不要用管理员/root 跑**；
- 对外线路一律要求访问钥匙（`~/.dsh/dsh-web-remote/access-key.txt`，面板可查）；
- Cloudflare Token 只写本地状态目录，权限最小化即可（Workers Scripts:Edit + KV Storage:Edit + Account Settings:Read）；
- 状态目录含密钥，勿提交到仓库（见 `.gitignore`）。

## provider（自定义线路）

四条内置通道之外，你可以用自己的线路：在配置里加 `routes.<你的id>`，实现三个方法即可被面板收录：

```js
// lib/routes/custom.js
export function createCustomRoute(options) {
  return {
    id: 'custom',
    describe: () => ({ label: '我的线路', url: 'https://example.com/' }), // 面板展示
    probe: async () => true,                                            // 可达性
    start: async () => ({ ok: true }),                                  // 启动
  }
}
```

`routes` 是唯一允许出现未知键的配置分组，其余分组的未知名会被校验拦下（`CFG_UNKNOWN_KEY`）。

## 开发

```bash
npm run check     # 语法检查
npm run verify    # 契约 + 打包
npm test          # 宿主自检
node scripts/verify-cards.mjs        # 卡片模型
node scripts/verify-cards-ui.mjs     # 面板渲染
node scripts/verify-cards-click.mjs  # 点击行为
node scripts/verify-cf.mjs           # Cloudflare 端到端（模拟 API）
```

目录：`lib/`（网关、卡片模型、Guard、路由）、`client/`（面板）、`scripts/`（测试与工具）、`docs/`。

---

## 许可

MIT
