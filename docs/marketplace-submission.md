# 插件市场提交材料 — awesome-dsh-plugin

> 生成时间：2026-12-04（M1 收尾轮）
> **状态：只准备，未提交。** 本轮没有 fork、没有建分支、没有开 PR、没有调用 GitHub API，
> 也没有对 `awesome-dsh-plugin` 仓库做任何写操作。
> 下面「§4 提交步骤」里的命令全部是**给你确认后自己跑**的，我一条都没执行。

---

## 1. 提交什么（就一个文件）

| 项 | 值 |
|---|---|
| 目标仓库 | `awesome-dsh-plugin` |
| 唯一新增文件 | `data/plugins/shenzhuomin9-eng__dsh-web-remote.yml` |
| 文件数 | **1**（市场规则：一个插件一个 YAML，不许顺带改别的文件） |
| 文件名来源 | `<owner>__<repo>.yml`，由 `url` 推出来，不能自己起名 |
| 分类 | `remote`（在允许列表内） |

---

## 2. YAML 全文（直接可粘贴，逐字对应 `scripts/verify-marketplace.mjs` 的输出）

```yaml
url: https://github.com/shenzhuomin9-eng/dsh-web-remote
name: shenzhuomin9-eng/dsh-web-remote
category: remote
description:
  en: Reach your own DeepSeek Harness from a phone or tablet: four side-by-side channels (LAN, Tailscale, Cloudflare, FRP) with live latency, you pick the one to use.
  zh: 用手机或平板访问自己的 DSH，局域网/Tailscale/Cloudflare/FRP 四条通道并列展示，延迟可见、自己挑。
icon: https://raw.githubusercontent.com/shenzhuomin9-eng/dsh-web-remote/main/assets/icon-180.png
```

字段约束（市场自动检查就用这几条，已在本机逐条验过）：

- `url`：`https://github.com/<owner>/<repo>` 形状，不带 `.git`、不带尾斜杠、不带子路径。
- `name`：`<owner>/<repo>`，与 `url` 一致。
- `category`：必须是列表内值（`remote` 在列表里）。
- `description.en`：**单行**、**句号结尾**、不许换行（换行会被 YAML 折叠成空格再判失败）。
- `description.zh`：一句中文，不加句号也行（按 zh 可读性优先）。
- `icon`：GitHub 托管的位图原始地址（`raw.githubusercontent.com/.../main/assets/icon-180.png`），
  **180×180 PNG**，不能是 SVG、不能是仓库首页链接、不能是相对路径。

---

## 3. 本地自检结果：10/10

命令：`node scripts/verify-marketplace.mjs`（零依赖、离线、只读本仓库文件）

```
ok   package.json 声明 dsh.bundle.patch  [./cordis.patch.yml]
ok   dsh.bundle.patch 文件存在  [./cordis.patch.yml]
ok   license 为 MIT  [MIT]
ok   包名可发布（非空且无大写）  [dsh-web-remote]
ok   市场文件名 = url 推出的 slug  [shenzhuomin9-eng__dsh-web-remote.yml]
ok   url 形状合法  [url: https://github.com/shenzhuomin9-eng/dsh-web-remote]
ok   category 在允许列表内  [remote]
ok   description.en 单行且句号结尾  [Reach your own DeepSeek Harness from a p…]
ok   assets/icon-180.png 是 180×180 位图  [180x180 png]
ok   .gitignore 覆盖机密文件  [cf-token.txt/worker-domain.txt/access-key.txt/primary.txt]

SUMMARY total=10 pass=10 fail=0
```

退出码 0。这条命令也是 CI 里的一项（`.github/workflows/ci.yml`），将来 PR 前会再跑一遍。
注意：**它只验本仓库这一侧**，验不了「远端仓库真的存在且 icon 真的能访问」——那三条在 §4 前置条件里。

---

## 4. 提交前置条件（现在还不满足，别急着开 PR）

市场自动检查会点你的 `url` 和 `icon`。**仓库是空的就等于没提交**。

| 前置条件 | 当前状态 | 怎么验 |
|---|---|---|
| 仓库 `shenzhuomin9-eng/dsh-web-remote` 已有代码（`main` 不是空分支） | ❌ 未推送（令牌 403，见 `docs/release-checklist.md` §7） | 浏览器打开仓库首页看得到文件 |
| 有 Release（可选 tarball，但「有 Release」这件事本身就是可信度信号） | ❌ 还没建 | 仓库右侧 Releases 有 `v0.6.0` |
| `assets/icon-180.png` 公网可达且是 PNG | ❌ 依赖上一条 | `curl -sI https://raw.githubusercontent.com/shenzhuomin9-eng/dsh-web-remote/main/assets/icon-180.png` 应回 `200` + `content-type: image/png` |
| `main` 分支名没变 | ✅ 本地就是 `main` | `git branch --show-current` |
| 提交时只加那一个 YAML | — | PR diff 必须 `1 file changed` |

顺序上必须是：**推代码 → 建 v0.6.0 Release → 验 icon 200 → 再提市场 PR**。
反过来做，市场检查拉到 404 会把这条挂掉。

---

## 5. 提交步骤（等你确认后再执行，我不执行）

```bash
# 1) fork 到自己账号下（网页点 Fork 更省事；gh 需要已登录且 token 有 public_repo）
gh repo fork <awesome-dsh-plugin 的 owner>/awesome-dsh-plugin --clone
cd awesome-dsh-plugin

# 2) 切分支（分支名无强制要求，用插件名最清楚）
git checkout -b add-dsh-web-remote

# 3) 只加这一个文件
mkdir -p data/plugins
cat > data/plugins/shenzhuomin9-eng__dsh-web-remote.yml <<'YAML'
url: https://github.com/shenzhuomin9-eng/dsh-web-remote
name: shenzhuomin9-eng/dsh-web-remote
category: remote
description:
  en: Reach your own DeepSeek Harness from a phone or tablet: four side-by-side channels (LAN, Tailscale, Cloudflare, FRP) with live latency, you pick the one to use.
  zh: 用手机或平板访问自己的 DSH，局域网/Tailscale/Cloudflare/FRP 四条通道并列展示，延迟可见、自己挑。
icon: https://raw.githubusercontent.com/shenzhuomin9-eng/dsh-web-remote/main/assets/icon-180.png
YAML

# 4) 确认只有一个文件动了
git status --short          # 期望：?? data/plugins/shenzhuomin9-eng__dsh-web-remote.yml
git diff --stat             # 期望：空（还没 add）

# 5) 提交并推到自己 fork
git add data/plugins/shenzhuomin9-eng__dsh-web-remote.yml
git commit -m "feat(plugins): add shenzhuomin9-eng/dsh-web-remote"
git push -u origin add-dsh-web-remote

# 6) 开 PR（标题/正文按下段模板）
gh pr create \
  --title "feat(plugins): add shenzhuomin9-eng/dsh-web-remote" \
  --body-file /tmp/pr-body.md
```

PR 正文模板（放到 `/tmp/pr-body.md`）：

```markdown
## 插件

- 仓库：https://github.com/shenzhuomin9-eng/dsh-web-remote
- 分类：remote
- 作用：用手机/平板访问自己的 DeepSeek Harness；局域网 / Tailscale / Cloudflare 固定域名 / 中转代理
  四条通道并列展示、各自实测延迟，用哪条由用户决定。

## 自查

- [x] `category` 在允许列表内（remote）
- [x] `description.en` 单行、句号结尾；`description.zh` 一句中文
- [x] `icon` 指向 `main` 分支的 180×180 PNG（`raw.githubusercontent.com` 原始地址）
- [x] 仓库自带 `dsh.bundle.patch`（`cordis.patch.yml`），MIT，零 npm 依赖
- [x] 本仓库只新增一个文件：`data/plugins/shenzhuomin9-eng__dsh-web-remote.yml`
```

风险：

- **PR 一开就是公开的**：仓库名、描述、icon 立刻对外可见，撤回 PR 也会留公开记录。
- `gh repo fork` 需要 token 有 `public_repo` 或 `repo` 作用域；403 的话直接网页 Fork 更省事。
- 上游可能对 `description.zh` 的标点/长度有额外约定，第一次被要求改很正常，改完 `git commit --amend` 再 force-push 到自己分支即可（不要 force 到上游）。
- 别在同一个 PR 里顺手改 `README`、`contributing.md` 或别人的插件行 —— 市场仓库通常直接 require 一个文件一个 PR。

---

## 6. 「看起来不对」时的对照表

| 现象 | 原因 | 处置 |
|---|---|---|
| `verify-marketplace.mjs` 报 `description.en 单行且句号结尾` | YAML 里换行折叠，或末尾没句号 | 保证 `en:` 后一整句在同一行、以 `.` 结尾 |
| 报 `市场文件名 = url 推出的 slug` | 文件名写成了插件名或大小写不一致 | 文件名必须是 `<owner>__<repo>.yml`（两个下划线） |
| 报 `assets/icon-180.png 是 180×180 位图` | 图不是 PNG 或尺寸不是 180×180 | 用 `scripts/make-market-icon.mjs` 重生成，别手缩 |
| 市场检查说 icon 404 | 仓库没推 / 分支不是 `main` / 图不在 `assets/` | 先满足 §4 三条前置再提 PR |
| 市场检查说 `dsh.bundle.patch` 缺 | `package.json` 只有 `dsh.client` | 本项目已有 `dsh.bundle.patch: ./cordis.patch.yml`，别删 |
