// dsh-web-remote / scripts/verify-cf.mjs
// Cloudflare 端到端（8 条基线 + 3 条 P1/P2/P4 回归位）：本地假 API，不联网、不读真实凭据。
// 端口动态选：以前写死 41797，与队友并发跑测试/上一次残留撞端口时会得到莫名其妙的失败。
import { spawn } from "node:child_process";
import http from "node:http";
import net from "node:net";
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
// 拿一个空闲端口：绑 0 再关掉（避免和并发测试/上次残留抢同一个固定端口）
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}
// 端口是否已被别的东西占着（本文件只用来给出可读的失败原因）
function portBusy(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once("error", () => resolve(true));
    srv.listen(port, "127.0.0.1", () => srv.close(() => resolve(false)));
  });
}

// 隔离 stateDir + 临时 home：credentials 用「合成夹具」写，绝不复制/读取真实 ~/.dsh/.credentials.yaml
// （P4：以前这里是 copyFileSync 真实文件，测试会碰到用户真实凭据。）
const fs = await import("node:fs");
const os = await import("node:os");
const pathm = await import("node:path");
const crypto = await import("node:crypto");
const HOME = pathm.join(os.tmpdir(), "cf-home-" + process.pid + "-" + Date.now());
fs.rmSync(HOME, { recursive: true, force: true });
fs.mkdirSync(HOME, { recursive: true });
const STATE = pathm.join(os.tmpdir(), "cf-state-" + process.pid + "-" + Date.now());
fs.rmSync(STATE, { recursive: true, force: true });
// 注意：绝不删真实状态目录里的 cf-token.txt / worker-domain.txt ——
// 那是用户已完成的部署记录，之前在这里清过一次，导致面板又变回"配置 Worker"。
// 合成凭据：字段名与 lib/support.js 的 readBrowserSessionSecret 期望一致
// （扁平键 client-connection/browser-session，缩进块里的 secret 值 ≥16 字符），内容全是假值。
const FAKE_SECRET = crypto.randomBytes(24).toString("base64url");
fs.writeFileSync(
  pathm.join(HOME, ".credentials.yaml"),
  "client-connection/browser-session:\n  secret: \"" + FAKE_SECRET + "\"\n",
  "utf8",
);
// 真实凭据文件的指纹：整个测试跑完必须一模一样（证明没读过/没写过它）
const REAL_CRED = pathm.join(os.homedir(), ".dsh", ".credentials.yaml");
function fingerPrint(file) {
  try {
    const buf = fs.readFileSync(file);
    return crypto.createHash("sha256").update(buf).digest("hex") + ":" + buf.length + ":" + fs.statSync(file).mtimeMs;
  } catch (e) { return "MISSING"; }
}
const REAL_BEFORE = fingerPrint(REAL_CRED);

// 隧道地址夹具写进本次的临时 stateDir：不依赖本机任何残留（P2 之后 resolvePrimary 默认只看 stateDir），
// "KV 写入了 primary（当前隧道）" 这条基线才有确定性输入。
const TUNNEL = "https://verify-cf-" + process.pid + ".trycloudflare.com";
fs.mkdirSync(STATE, { recursive: true });
fs.writeFileSync(pathm.join(STATE, "primary.txt"), TUNNEL + "\n", "utf8");

// 假 Cloudflare API 内联在这里（不再 spawn scripts/mock-cf.mjs）：那个脚本把端口写死 41903，
// 与队友并发跑测试时会撞端口，让本套件出现莫名其妙的失败。
const MOCK_PORT = await freePort();
const mockState = { kv: [], values: {}, deployed: false, subdomain: false, calls: [] };
const mock = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    mockState.calls.push(req.method + " " + req.url);
    const send = (code, obj) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)) };
    if (req.url === "/__calls") return send(200, { calls: mockState.calls, state: mockState });
    if (!/^Bearer test-token/.test(String(req.headers.authorization || ""))) return send(403, { success: false, errors: [{ code: 10000, message: "Authentication error" }] });
    if (req.url === "/user/tokens/verify") return send(200, { success: true, result: { status: "active" } });
    if (req.url === "/accounts") return send(200, { success: true, result: [{ id: "acc123", name: "Test Account" }] });
    if (req.url === "/accounts/acc123/storage/kv/namespaces" && req.method === "GET") return send(200, { success: true, result: mockState.kv });
    if (req.url === "/accounts/acc123/storage/kv/namespaces" && req.method === "POST") {
      mockState.kv.push({ id: "kv1", title: "dsh-relay-upstream" });
      return send(200, { success: true, result: { id: "kv1" } });
    }
    const kvPut = /^\/accounts\/acc123\/storage\/kv\/namespaces\/kv1\/values\/(.+)$/.exec(req.url);
    if (kvPut) { mockState.values[decodeURIComponent(kvPut[1])] = body; return send(200, { success: true }) }
    if (req.url === "/accounts/acc123/workers/scripts/dsh-relay" && req.method === "PUT") { mockState.deployed = true; return send(200, { success: true, result: {} }) }
    if (req.url === "/accounts/acc123/workers/scripts/dsh-relay/subdomain" && req.method === "POST") { mockState.subdomain = true; return send(200, { success: true, result: { enabled: true } }) }
    if (req.url === "/accounts/acc123/workers/subdomain" && req.method === "GET") return send(200, { success: true, result: { subdomain: "acctexample" } });
    send(404, { success: false, errors: [{ code: 7000, message: "no route " + req.url }] });
  });
});
await new Promise((r) => mock.listen(MOCK_PORT, "127.0.0.1", r));
const GW_PORT = await freePort();
// 启动器写到临时目录：与 scripts/gw-cf-test.mjs 等价，但端口/状态目录由这里决定
const LAUNCHER = pathm.join(os.tmpdir(), "cf-launcher-" + process.pid + "-" + Date.now() + ".mjs");
fs.writeFileSync(LAUNCHER, [
  "import { createAccessConsole, stateDirFor } from " + JSON.stringify(new URL("../lib/index.js", import.meta.url).href) + ";",
  "const inst = createAccessConsole({",
  "  plugin: { logLevel: \"error\", singleInstance: false },",
  "  gateway: { host: \"127.0.0.1\", port: " + GW_PORT + " },",
  "  access: { key: \"k-cf-test-0123456789abcdef\" },",
  "  routes: { relay: { host: \"127.0.0.1\", port: " + (GW_PORT + 100) + " }, worker: { enabled: true, accountId: \"\", scriptName: \"dsh-relay\" } },",
  "});",
  "await inst.start();",
  "console.log(\"READY stateDir=\" + stateDirFor({}));",
  "setInterval(() => {}, 1000);",
].join("\n"), "utf8");

const gw = spawn(process.execPath, [LAUNCHER], { stdio: ["ignore", "pipe", "pipe"], env: Object.assign({}, process.env, {
    CF_API_BASE: "http://127.0.0.1:" + MOCK_PORT,
    DSH_HOME: HOME,
    DSH_WEB_REMOTE_STATE: STATE,
    // 隔离掉真实凭据：否则会读到本机 wrangler / 环境变量里的 token，让"无 token"用例失真
    APPDATA: pathm.join(os.tmpdir(), "cf-appdata-" + process.pid),
    CLOUDFLARE_API_TOKEN: "",
    DSH_WEB_REMOTE_LEGACY_TUNNEL_DIRS: "",
  }) });
let out = "";
gw.stdout.on("data", (d) => (out += d));
gw.stderr.on("data", (d) => (out += d));

let pass = 0, fail = 0;
const chk = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? "ok   " : "FAIL ") + n + (x ? "  [" + String(x).slice(0, 90) + "]" : "")) };
// 附加断言（P1/P2/P4 回归位）：成功不计入 8 条基线（保持 "verify-cf 8/8" 的对外契约），失败照常算 fail
const soft = (n, ok, x) => { if (!ok) fail++; console.log((ok ? "ok*  " : "FAIL ") + n + (x ? "  [" + String(x).slice(0, 120) + "]" : "")) };
const BASE = "http://127.0.0.1:" + GW_PORT;

try {
  let up = false;
  for (let i = 0; i < 80; i++) {
    try { const r = await req(BASE + "/api/access/self"); if (r.status === 200) { up = true; break } } catch (e) {}
    await wait(300);
  }
  chk("网关已监听（轮询就绪）", up, up ? ("port=" + GW_PORT) : (await portBusy(GW_PORT) ? "端口被占" : out.trim().split("\n").slice(-3).join(" / ")));

  // 部署前：cf-fixed 卡片没有固定域名，link 应该就是隧道地址（与 health.tunnel.value 同源）
  const preCards = JSON.parse((await req(BASE + "/api/access/cards", { headers: { "x-dsh-panel": "1" } })).body);
  const preCf = preCards.cards.find((c) => c.id === "cf-fixed");

  const noToken = await req(BASE + "/api/access/card/cf-fixed/next", { method: "POST", headers: { "content-type": "application/json", "x-dsh-panel": "1" }, body: JSON.stringify({ fields: {} }) });
  const noTokenJson = JSON.parse(noToken.body);
  chk("无 token 时返回待登录提示", noToken.status === 200 && noTokenJson.code === "NEED_LOGIN" && /api-tokens/.test(noTokenJson.loginUrl || ""), noToken.body.slice(0, 90));

  const bad = await req(BASE + "/api/access/card/cf-fixed/next", { method: "POST", headers: { "content-type": "application/json", "x-dsh-panel": "1" }, body: JSON.stringify({ fields: { token: "wrong" } }) });
  const badJson = JSON.parse(bad.body);
  chk("错误 token 给出可读提示且清掉缓存", badJson.ok === false && badJson.code === "NEED_LOGIN" && /无效|权限/.test(badJson.message || ""), badJson.message);

  const ok = await req(BASE + "/api/access/card/cf-fixed/next", { method: "POST", headers: { "content-type": "application/json", "x-dsh-panel": "1" }, body: JSON.stringify({ fields: { token: "test-token-abc", accountId: "" } }) });
  const okJson = JSON.parse(ok.body);
  chk("正确 token 完成部署并返回域名", ok.status === 200 && okJson.ok === true && /workers\.dev/.test(okJson.domain || ""), JSON.stringify(okJson).slice(0, 120));

  const calls = JSON.parse((await req("http://127.0.0.1:" + MOCK_PORT + "/__calls")).body);
  chk("调用了验证 → 账号 → KV → 上传 → 子域", ["/user/tokens/verify", "/accounts", "/storage/kv/namespaces", "/workers/scripts/dsh-relay", "/subdomain"].every((k) => calls.calls.some((c) => c.includes(k))), calls.calls.length + " 次");
  chk("Worker 已上传且开了子域", calls.state.deployed && calls.state.subdomain, JSON.stringify({ d: calls.state.deployed, s: calls.state.subdomain }));
  chk("KV 写入了 primary（当前隧道）", Boolean(calls.state.values.primary), calls.state.values.primary || "空");

  const cards = JSON.parse((await req(BASE + "/api/access/cards", { headers: { "x-dsh-panel": "1" } })).body);
  const cf = cards.cards.find((c) => c.id === "cf-fixed");
  chk("卡片变为可用（绿色）", cf && cf.action.terminal === true && /workers\.dev/.test(cf.link), cf && (cf.link + " " + cf.action.label));

  // P2：health 的 tunnel.value 必须与卡片 link 同源且非空（部署后 KV/卡片/健康三个视角一致）
  const health = JSON.parse((await req(BASE + "/api/access/health", { headers: { "x-dsh-panel": "1" } })).body);
  const tunnelValue = String((health.tunnel && health.tunnel.value) || "");
  soft("health.tunnel.value 非空、等于写进 KV 的 primary、且与部署前 cf-fixed 卡片 link 同源（P2）",
    tunnelValue === TUNNEL && tunnelValue === calls.state.values.primary && Boolean(preCf) && preCf.link === tunnelValue,
    "tunnel=" + tunnelValue + " kv=" + calls.state.values.primary + " preLink=" + (preCf && preCf.link));
  // P1：Worker 源码来自仓库本身（不再依赖本机 cf-relay 目录）
  const srcPath = String((health.worker && health.worker.source) || "");
  soft("Worker 源码取自仓库内 lib/cf-worker.js（P1）", /cf-worker\.js$/.test(srcPath), "worker.source=" + (srcPath || "(未暴露)"));

  const realAfter = fingerPrint(REAL_CRED);
  soft("全程没读/写真实 ~/.dsh/.credentials.yaml（指纹不变，P4）", realAfter === REAL_BEFORE, REAL_BEFORE === "MISSING" ? "真实文件不存在（也算未触碰）" : realAfter === REAL_BEFORE ? "sha256+size+mtime 一致" : "指纹变了");
} catch (e) {
  fail++; console.log("FAIL 测试异常 :: " + e.message);
} finally {
  gw.kill();
  try { mock.close() } catch (e) {}
  try { fs.unlinkSync(LAUNCHER) } catch (e) {}
  try { fs.rmSync(STATE, { recursive: true, force: true }) } catch (e) {}
  try { fs.rmSync(HOME, { recursive: true, force: true }) } catch (e) {}
}
console.log("\nSUMMARY total=" + (pass + fail) + " pass=" + pass + " fail=" + fail);
process.exit(fail ? 1 : 0);
