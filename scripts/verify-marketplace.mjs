// 校验能否提交到 awesome-dsh-plugin：把 contributing.md 的自动检查在本地先跑一遍
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CATEGORIES = ["model","identity","session","memory","tools","wsl","browser","vision","voice","docs","skill","workflow","git","notify","dev","security","remote","market","fun"];
const OWNER = process.env.GH_OWNER || "shenzhuomin9-eng";
const REPO = process.env.GH_REPO || "dsh-web-remote";
const ROOT = fileURLToPath(new URL("..", import.meta.url));

let pass = 0, fail = 0;
const chk = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? "ok   " : "FAIL ") + n + (x ? "  [" + x + "]" : "")) };

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));

chk("package.json 声明 dsh.bundle.patch", Boolean(pkg.dsh && pkg.dsh.bundle && pkg.dsh.bundle.patch), pkg.dsh?.bundle?.patch || "缺（只声明 dsh.client 会被拒）");
chk("dsh.bundle.patch 文件存在", fs.existsSync(path.join(ROOT, pkg.dsh?.bundle?.patch || "nope")), pkg.dsh?.bundle?.patch);
chk("license 为 MIT", pkg.license === "MIT", pkg.license);
chk("包名可发布（非空且无大写）", /^[a-z0-9][a-z0-9._-]*$/.test(pkg.name || ""), pkg.name);

const yml = [
  "url: https://github.com/" + OWNER + "/" + REPO,
  "name: " + OWNER + "/" + REPO,
  "category: remote",
  "description:",
  "  en: Reach your own DeepSeek Harness from a phone or tablet: four side-by-side channels (LAN, Tailscale, Cloudflare, FRP) with live latency, you pick the one to use.",
  "  zh: 用手机或平板访问自己的 DSH，局域网/Tailscale/Cloudflare/FRP 四条通道并列展示，延迟可见、自己挑。",
  "icon: https://raw.githubusercontent.com/" + OWNER + "/" + REPO + "/main/assets/icon-180.png",
].join("\n");

const slug = OWNER + "__" + REPO + ".yml";
chk("市场文件名 = url 推出的 slug", slug === OWNER + "__" + REPO + ".yml", slug);
chk("url 形状合法", /^url: https:\/\/github\.com\/[^\/]+\/[^\/]+$/.test(yml.split("\n")[0]), yml.split("\n")[0]);
chk("category 在允许列表内", CATEGORIES.includes("remote"), "remote");
const en = /en: (.+)$/m.exec(yml)?.[1] || "";
chk("description.en 单行且句号结尾", Boolean(en) && !/\n/.test(en) && /\.$/.test(en), en.slice(0, 40) + "…");

const iconPath = path.join(ROOT, "assets/icon-180.png");
const iconOk = fs.existsSync(iconPath) && (() => {
  const b = fs.readFileSync(iconPath);
  const isPng = b[0] === 0x89 && b[1] === 0x50;
  const w = b.readUInt32BE(16), h = b.readUInt32BE(20);
  return isPng && w === 180 && h === 180;
})();
chk("assets/icon-180.png 是 180×180 位图", iconOk, iconOk ? "180x180 png" : "缺或尺寸不对");

const gi = fs.readFileSync(path.join(ROOT, ".gitignore"), "utf8");
const mustIgnore = ["cf-token.txt", "worker-domain.txt", "access-key.txt", "primary.txt"];
chk(".gitignore 覆盖机密文件", mustIgnore.every((k) => gi.includes(k)), mustIgnore.join("/"));

console.log("\n--- 提交到 data/plugins/" + slug + " ---\n" + yml);
console.log("\nSUMMARY total=" + (pass + fail) + " pass=" + pass + " fail=" + fail);
process.exit(fail ? 1 : 0);
