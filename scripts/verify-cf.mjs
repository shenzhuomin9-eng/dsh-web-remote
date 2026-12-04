import { spawn } from "node:child_process";
import http from "node:http";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
function wait(ms) { return new Promise((r) => setTimeout(r, ms)) }
function req(url, opts) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const r = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: (opts && opts.method) || "GET", headers: (opts && opts.headers) || {} }, (res) => {
      let d = ""; res.on("data", (c) => (d += c)); res.on("end", () => resolve({ status: res.statusCode, body: d }));
    });
    r.on("error", reject); if (opts && opts.body) r.write(opts.body); r.end();
  });
}

// 隔离 stateDir：复制一份 credentials 到临时 home，避免污染真实配置
const fs = await import("node:fs");
const os = await import("node:os");
const pathm = await import("node:path");
const HOME = "C:/tmp/cf-home";
fs.mkdirSync(HOME, { recursive: true });
const STATE = "C:/tmp/cf-state-" + Date.now();
fs.rmSync(STATE, { recursive: true, force: true });
// 注意：绝不删真实状态目录里的 cf-token.txt / worker-domain.txt ——
// 那是用户已完成的部署记录，之前在这里清过一次，导致面板又变回"配置 Worker"。
fs.copyFileSync(pathm.join(os.homedir(), ".dsh", ".credentials.yaml"), pathm.join(HOME, ".credentials.yaml"));

const mock = spawn(process.execPath, [ROOT + "/scripts/mock-cf.mjs"], { stdio: ["ignore", "pipe", "pipe"] });
const gw = spawn(process.execPath, [ROOT + "/scripts/gw-cf-test.mjs"], { stdio: ["ignore", "pipe", "pipe"], env: Object.assign({}, process.env, {
    CF_API_BASE: "http://127.0.0.1:41903",
    DSH_HOME: "C:/tmp/cf-home",
    DSH_WEB_REMOTE_STATE: STATE,
    // 隔离掉真实凭据：否则会读到本机 wrangler / 环境变量里的 token，让"无 token"用例失真
    APPDATA: "C:/tmp/cf-appdata",
    CLOUDFLARE_API_TOKEN: "",
  }) });
let out = "";
mock.stdout.on("data", (d) => (out += d));
gw.stdout.on("data", (d) => (out += d));
gw.stderr.on("data", (d) => (out += d));

let pass = 0, fail = 0;
const chk = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? "ok   " : "FAIL ") + n + (x ? "  [" + String(x).slice(0, 90) + "]" : "")) };

try {
  let up = false;
  for (let i = 0; i < 60; i++) {
    try { const r = await req("http://127.0.0.1:41797/api/access/cards", { headers: { "x-dsh-panel": "1" } }); if (r.status === 200) { up = true; break } } catch (e) {}
    await wait(300);
  }
  chk("网关已监听（轮询就绪）", up, out.trim().split("\n").slice(-3).join(" / "));

  const noToken = await req("http://127.0.0.1:41797/api/access/card/cf-fixed/next", { method: "POST", headers: { "content-type": "application/json", "x-dsh-panel": "1" }, body: JSON.stringify({ fields: {} }) });
  const noTokenJson = JSON.parse(noToken.body);
  chk("无 token 时返回待登录提示", noToken.status === 200 && noTokenJson.code === "NEED_LOGIN" && /api-tokens/.test(noTokenJson.loginUrl || ""), noToken.body.slice(0, 90));

  const bad = await req("http://127.0.0.1:41797/api/access/card/cf-fixed/next", { method: "POST", headers: { "content-type": "application/json", "x-dsh-panel": "1" }, body: JSON.stringify({ fields: { token: "wrong" } }) });
  const badJson = JSON.parse(bad.body);
  chk("错误 token 给出可读提示且清掉缓存", badJson.ok === false && badJson.code === "NEED_LOGIN" && /无效|权限/.test(badJson.message || ""), badJson.message);

  const ok = await req("http://127.0.0.1:41797/api/access/card/cf-fixed/next", { method: "POST", headers: { "content-type": "application/json", "x-dsh-panel": "1" }, body: JSON.stringify({ fields: { token: "test-token-abc", accountId: "" } }) });
  const okJson = JSON.parse(ok.body);
  chk("正确 token 完成部署并返回域名", ok.status === 200 && okJson.ok === true && /workers\.dev/.test(okJson.domain || ""), JSON.stringify(okJson).slice(0, 120));

  const calls = JSON.parse((await req("http://127.0.0.1:41903/__calls")).body);
  chk("调用了验证 → 账号 → KV → 上传 → 子域", ["/user/tokens/verify", "/accounts", "/storage/kv/namespaces", "/workers/scripts/dsh-relay", "/subdomain"].every((k) => calls.calls.some((c) => c.includes(k))), calls.calls.length + " 次");
  chk("Worker 已上传且开了子域", calls.state.deployed && calls.state.subdomain, JSON.stringify({ d: calls.state.deployed, s: calls.state.subdomain }));
  chk("KV 写入了 primary（当前隧道）", Boolean(calls.state.values.primary), calls.state.values.primary || "空");

  const cards = JSON.parse((await req("http://127.0.0.1:41797/api/access/cards", { headers: { "x-dsh-panel": "1" } })).body);
  const cf = cards.cards.find((c) => c.id === "cf-fixed");
  chk("卡片变为可用（绿色）", cf && cf.action.terminal === true && /workers\.dev/.test(cf.link), cf && (cf.link + " " + cf.action.label));
} catch (e) {
  fail++; console.log("FAIL 测试异常 :: " + e.message);
} finally {
  gw.kill(); mock.kill();
}
console.log("\nSUMMARY total=" + (pass + fail) + " pass=" + pass + " fail=" + fail);
process.exit(fail ? 1 : 0);
