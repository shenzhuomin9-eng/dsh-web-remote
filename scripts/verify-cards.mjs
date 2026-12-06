import { buildCards, CARD_ORDER, RELAY_PORT } from "../lib/cards.js";
let pass = 0, fail = 0;
const chk = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? "ok   " : "FAIL ") + n + (x ? "  [" + x + "]" : "")) };

const deps = { stateDir: "C:/tmp/none", lanIp: () => "192.168.1.10", lanPort: 41794, key: "k", lanListening: true,
  tailscale: { loggedIn: true, hostname: "desktop-x.ts.net", funnelOn: true },
  worker: { domain: "dsh.example.workers.dev" }, relay: { port: RELAY_PORT, listening: true } };
const cards = buildCards(deps);

chk("4 张卡且顺序正确", cards.length === 4 && cards.map((c) => c.id).join(",") === CARD_ORDER.join(","), cards.map((c) => c.id).join(">"));
chk("每卡只有一个 action 且字段完整", cards.every((c) => c.action && c.action.label && c.action.op && typeof c.action.terminal === "boolean"), "ok");
chk("全对象不存在 download 字段", !JSON.stringify(cards).includes('"download"'), "no-download");
chk("不再有 stageLabel", !JSON.stringify(cards).includes("stageLabel"), "no-stageLabel");
const relay = cards.find((c) => c.id === "relay");
chk("中转卡给出本机端口", relay && relay.link === "http://127.0.0.1:" + RELAY_PORT + "/", relay && relay.link);
chk("中转卡说明端口映射并给出穿透工具", relay && /端口映射/.test(relay.desc) && (relay.tools || []).length >= 2, "tools=" + (relay.tools || []).map((t) => t.name).join("/"));
chk("卡片 3/4 不再有底部提示行", !cards.find((c) => c.id === "cf-fixed").note && !relay.note, "no-note");
chk("终态卡 action.terminal 为 true", cards.filter((c) => c.action.terminal).length >= 2, cards.filter((c) => c.action.terminal).map((c) => c.id).join(","));
chk("未配置的卡给出非空按钮", cards.every((c) => c.action.label.length > 1), "ok");
chk("无链接时必须给原因", cards.every((c) => c.link || c.reason), "ok");

const fresh = buildCards({ stateDir: "C:/tmp/none", lanIp: () => "", tailscale: {}, relay: { listening: false } });
chk("空环境不抛异常且仍有 4 张", fresh.length === 4, "ok");

// ---- t49：Tailscale 未安装 / Cloudflare 无隧道时的卡片文案 ----
const noTs = buildCards({ stateDir: "C:/tmp/none", lanIp: () => "", tailscale: { installed: false, loggedIn: false }, worker: {}, relay: { listening: false } }).find((c) => c.id === "tailscale");
chk("Tailscale 未安装 → 按钮是「安装 Tailscale」且给出 winget 命令",
  Boolean(noTs) && noTs.action.label === "安装 Tailscale" && /winget install --id Tailscale\.Tailscale/.test(String(noTs.note)) && /(还没)?安装/.test(String(noTs.reason)),
  noTs && (noTs.action.label + " | " + noTs.reason + " | " + String(noTs.note).slice(0, 50)));
const cfNoTunnel = buildCards({ stateDir: "C:/tmp/none", lanIp: () => "", tailscale: { installed: false }, worker: {}, cloudflare: { installed: false }, relay: { listening: false } }).find((c) => c.id === "cf-fixed");
chk("Cloudflare 无隧道 → 按钮是「启动 Cloudflare 隧道」且给出 cloudflared 安装命令",
  Boolean(cfNoTunnel) && cfNoTunnel.action.label === "启动 Cloudflare 隧道" &&
  /winget install --id Cloudflare\.cloudflared/.test(String(cfNoTunnel.note)),
  cfNoTunnel && (cfNoTunnel.action.label + " | " + String(cfNoTunnel.note).slice(0, 60)));
const cfTunneled = buildCards({ stateDir: "C:/tmp/none", lanIp: () => "", tailscale: { installed: false }, tunnel: "https://abc.trycloudflare.com", worker: {}, relay: { listening: false } }).find((c) => c.id === "cf-fixed");
chk("Cloudflare 有临时隧道 → 按钮「配置 Worker」+ 临时可用",
  Boolean(cfTunneled) && cfTunneled.action.label === "配置 Worker" && cfTunneled.badge === "临时可用",
  cfTunneled && (cfTunneled.action.label + " | " + cfTunneled.badge));

// ---- t50：固定域名 + quick tunnel，进程掉线时卡片不得仍写「可用」 ----
const cfStale = buildCards({ stateDir: "C:/tmp/none", lanIp: () => "", tailscale: { installed: false },
  tunnel: "https://abc.trycloudflare.com", worker: { domain: "dsh.example.workers.dev" },
  cloudflare: { installed: true, running: false, managed: true }, relay: { listening: false } }).find((c) => c.id === "cf-fixed");
chk("隧道掉线 → 按钮「重新启动隧道」+ 徽标「重连中」+ 自动重连说明",
  Boolean(cfStale) && cfStale.action.label === "重新启动隧道" && cfStale.action.terminal === false &&
  cfStale.badge === "重连中" && /自动重连/.test(String(cfStale.note)),
  cfStale && (cfStale.action.label + " | " + cfStale.badge + " | " + String(cfStale.note).slice(0, 40)));
const cfAlive = buildCards({ stateDir: "C:/tmp/none", lanIp: () => "", tailscale: { installed: false },
  tunnel: "https://abc.trycloudflare.com", worker: { domain: "dsh.example.workers.dev" },
  cloudflare: { installed: true, running: true, managed: true }, relay: { listening: false } }).find((c) => c.id === "cf-fixed");
chk("隧道在线 → 恢复「可用」且没有重连提示",
  Boolean(cfAlive) && cfAlive.action.label === "可用" && cfAlive.action.terminal === true &&
  cfAlive.badge === "" && !/自动重连/.test(String(cfAlive.note)),
  cfAlive && (cfAlive.action.label + " | " + cfAlive.badge));

// ---- t20/F1：FR-1.5 要求问号说明 ≤60 字（含标点）——四卡全量硬断言，超一个字就 FAIL ----
const descLens = cards.map((c) => [c.id, Array.from(String(c.desc || "")).length]);
chk("四张卡 desc 全部 ≤60 字（FR-1.5）", descLens.every(([, n]) => n <= 60), descLens.map(([id, n]) => id + "=" + n).join(" "));
const relayDescLen = (descLens.find(([id]) => id === "relay") || [])[1];
chk("中转卡 desc 从 70 字压到 ≤58 字且仍说清「本机端口 + 端口映射」",
  relayDescLen <= 58 && /127\.0\.0\.1:\d+/.test(relay.desc) && /端口映射/.test(relay.desc), "len=" + relayDescLen + " desc=" + relay.desc);

// ---- t20/F2：relay 端口单一来源（非默认端口时全卡不得残留 41901）----
const custom = buildCards({ stateDir: "C:/tmp/none", lanIp: () => "192.168.1.10", lanPort: 41794, key: "k", lanListening: true,
  tailscale: { loggedIn: true, hostname: "h.ts.net", funnelOn: true }, worker: {}, relay: { port: 41819, listening: true } });
const customRelay = custom.find((c) => c.id === "relay");
const customBlob = JSON.stringify(customRelay);
chk("换端口 41819 后中转卡不再出现 41901、且出现 41819",
  customBlob.indexOf("41901") < 0 && customBlob.indexOf("41819") >= 0,
  "has41901=" + (customBlob.indexOf("41901") >= 0) + " has41819=" + (customBlob.indexOf("41819") >= 0));
chk("换端口后四个工具的 steps/prompt 也都用 41819",
  (customRelay.tools || []).every((t) => JSON.stringify(t).indexOf("41901") < 0 && JSON.stringify(t).indexOf("41819") >= 0),
  (customRelay.tools || []).map((t) => t.id).join("/"));
// ---- t20/F3：全新 DSH_HOME（没有 .credentials.yaml）冷启动不再崩 ----
// ---- t41：中转卡不能自相矛盾（按钮可点 + 提示已监听），relayOn 必须来自真实探测 ----
const relayOn = buildCards({ stateDir: "C:/tmp/none", lanIp: () => "192.168.1.10", lanPort: 41794, key: "k",
  tailscale: {}, worker: {}, relay: { port: RELAY_PORT, listening: true, probe: "self" } }).find((c) => c.id === "relay");
chk("t41：探测到本插件 relay 在听 → 卡片直接是「可用」且终态（不再让人再点一次）",
  Boolean(relayOn) && relayOn.action.terminal === true && relayOn.action.label === "可用",
  "label=" + (relayOn && relayOn.action.label) + " terminal=" + (relayOn && relayOn.action.terminal));
const relayTaken = buildCards({ stateDir: "C:/tmp/none", lanIp: () => "192.168.1.10", lanPort: 41794, key: "k",
  tailscale: {}, worker: {}, relay: { port: RELAY_PORT, listening: false, probe: "foreign", pid: 4321 } }).find((c) => c.id === "relay");
chk("t41：端口被外部进程占着 → 不可用且卡片写明被占（含 PID），不冒充可用",
  Boolean(relayTaken) && relayTaken.action.terminal === false && relayTaken.action.label === "启用端口" &&
  /被其它程序占用/.test(String(relayTaken.note)) && /4321/.test(String(relayTaken.note)),
  "label=" + (relayTaken && relayTaken.action.label) + " note=" + String(relayTaken && relayTaken.note).slice(0, 80));

// 子进程里跑真正的 createAccessConsole：空 DSH_HOME + 空状态目录，起来后要能 200 出 cards，
// 并且 stderr 只有一行 credentials warn（不带堆栈）。
const { spawn } = await import("node:child_process");
const os = await import("node:os");
const fs2 = await import("node:fs");
const path2 = await import("node:path");
const net2 = await import("node:net");
const tmpRoot = path2.join(os.tmpdir(), "wr-coldstart-" + process.pid + "-" + Date.now());
const coldHome = path2.join(tmpRoot, "home");
const coldState = path2.join(tmpRoot, "state");
fs2.mkdirSync(coldHome, { recursive: true });
fs2.mkdirSync(coldState, { recursive: true });
const coldPort = await new Promise((resolve) => {
  const srv = net2.createServer();
  srv.listen(0, "127.0.0.1", () => { const p = srv.address().port; srv.close(() => resolve(p)) });
});
const coldScript = path2.join(tmpRoot, "cold.mjs");
fs2.writeFileSync(coldScript, [
  "import http from 'node:http';",
  "import { createAccessConsole } from " + JSON.stringify(new URL("../lib/index.js", import.meta.url).href) + ";",
  "const inst = createAccessConsole({ plugin: { logLevel: 'error', singleInstance: false },",
  "  gateway: { host: '127.0.0.1', port: " + coldPort + " },",
  "  routes: { lan: { enabled: false }, relay: { enabled: false } } });",
  "await inst.start();",
  "const body = await new Promise((resolve) => {",
  "  const req = http.request({ host: '127.0.0.1', port: " + coldPort + ", path: '/api/access/cards', headers: { 'x-dsh-panel': '1' } }, (res) => {",
  "    let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => resolve({ status: res.statusCode, body: d }));",
  "  });",
  "  req.on('error', (e) => resolve({ status: 0, body: String(e && e.message) }));",
  "  req.end();",
  "});",
  "console.log('RESULT ' + JSON.stringify({ status: body.status, ok: (() => { try { return JSON.parse(body.body).ok === true } catch (e) { return false } })() }));",
  "await inst.stop();",
  "process.exit(0);",
].join("\n"));
const cold = spawn(process.execPath, [coldScript], {
  stdio: ["ignore", "pipe", "pipe"],
  env: Object.assign({}, process.env, {
    DSH_HOME: coldHome,
    DSH_WEB_REMOTE_STATE: coldState,
    DSH_WEB_REMOTE_HEALTH_MS: "600000",
    DSH_WEB_REMOTE_SYNC_MS: "600000",
    DSH_WEB_REMOTE_LEGACY_TUNNEL_DIRS: "",
  }),
});
let coldOut = "";
let coldErr = "";
cold.stdout.on("data", (c) => (coldOut += c));
cold.stderr.on("data", (c) => (coldErr += c));
await new Promise((resolve) => cold.on("exit", resolve));
const coldLine = (coldOut.match(/RESULT (\{[^\n]*\})/) || [])[1];
let coldRes = null;
try { coldRes = JSON.parse(coldLine); } catch (e) {}
chk("空 DSH_HOME 冷启动：实例能起来且 /api/access/cards 200（t20/F3）",
  Boolean(coldRes) && coldRes.status === 200 && coldRes.ok === true,
  coldRes ? "status=" + coldRes.status + " ok=" + coldRes.ok : ("out=" + coldOut.slice(-120) + " err=" + coldErr.slice(-120)));
// ---- t41：端口被外部进程占用时，动作必须回 RELAY_PORT_TAKEN + 真 PID（不许说「已在监听」）----
// 一个子进程里同时做两件事：先用普通 http server 占住端口（模拟「别的程序」），再起本插件实例指向同一端口。
const relayScript = path2.join(tmpRoot, "relay-taken.mjs");
fs2.writeFileSync(relayScript, [
  "import http from 'node:http';",
  "import { createAccessConsole } from " + JSON.stringify(new URL("../lib/index.js", import.meta.url).href) + ";",
  "const holder = http.createServer((q, s) => { s.writeHead(200, { 'content-type': 'text/plain' }); s.end('not a relay') });",
  "await new Promise((r) => holder.listen(0, '127.0.0.1', r));",
  "const relayPort = holder.address().port;",
  "const gwPort = await new Promise((resolve) => {",
  "  const probe = http.createServer(); probe.listen(0, '127.0.0.1', () => { const p = probe.address().port; probe.close(() => resolve(p)) });",
  "});",
  "const inst = createAccessConsole({ plugin: { logLevel: 'error', singleInstance: false },",
  "  gateway: { host: '127.0.0.1', port: gwPort },",
  "  routes: { lan: { enabled: false }, relay: { enabled: true, host: '127.0.0.1', port: relayPort } } });",
  "await inst.start();",
  "const post = (path) => new Promise((resolve) => {",
  "  const payload = JSON.stringify({ fields: {} });",
  "  const req = http.request({ host: '127.0.0.1', port: gwPort, path, method: 'POST', headers: { 'x-dsh-panel': '1', 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } }, (res) => {",
  "    let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => { let j = null; try { j = JSON.parse(d) } catch (e) {} ; resolve({ status: res.statusCode, json: j }) });",
  "  });",
  "  req.on('error', (e) => resolve({ status: 0, json: null, error: String(e && e.code) }));",
  "  req.write(payload); req.end();",
  "});",
  "const cardsRes = await new Promise((resolve) => {",
  "  http.get({ host: '127.0.0.1', port: gwPort, path: '/api/access/cards', headers: { 'x-dsh-panel': '1' } }, (res) => {",
  "    let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => { let j = null; try { j = JSON.parse(d) } catch (e) {} ; resolve(j) });",
  "  }).on('error', () => resolve(null));",
  "});",
  "const relayCard = cardsRes && (cardsRes.cards || []).find((c) => c.id === 'relay');",
  "const act = await post('/api/access/card/relay/next');",
  "console.log('RELAY ' + JSON.stringify({",
  "  holderPid: process.pid, relayPort,",
  "  cardTerminal: relayCard && relayCard.action && relayCard.action.terminal,",
  "  cardNote: relayCard && relayCard.note,",
  "  status: act.status, code: act.json && act.json.code, pid: act.json && act.json.pid, ok: act.json && act.json.ok,",
  "  message: act.json && act.json.message,",
  "}));",
  "await inst.stop();",
  "holder.close();",
  "process.exit(0);",
].join("\n"));
const relayTakenState = path2.join(tmpRoot, "state-relay-taken");
fs2.mkdirSync(relayTakenState, { recursive: true });
const relayChild = spawn(process.execPath, [relayScript], {
  stdio: ["ignore", "pipe", "pipe"],
  env: Object.assign({}, process.env, {
    DSH_HOME: coldHome,
    DSH_WEB_REMOTE_STATE: relayTakenState,
    DSH_WEB_REMOTE_HEALTH_MS: "600000",
    DSH_WEB_REMOTE_SYNC_MS: "600000",
    DSH_WEB_REMOTE_LEGACY_TUNNEL_DIRS: "",
  }),
});
let relayOut = "";
relayChild.stdout.on("data", (c) => (relayOut += c));
relayChild.stderr.on("data", (c) => (relayOut += c));
await new Promise((resolve) => relayChild.on("exit", resolve));
let relayRes = null;
try { relayRes = JSON.parse((relayOut.match(/RELAY (\{[^\n]*\})/) || [])[1]) } catch (e) {}
chk("t41：relay 端口被外部进程占用 → 动作回 RELAY_PORT_TAKEN 且带真 PID（不冒充「已在监听」）",
  Boolean(relayRes) && relayRes.code === "RELAY_PORT_TAKEN" && relayRes.ok === false &&
  Number(relayRes.pid) === Number(relayRes.holderPid) && relayRes.cardTerminal === false,
  relayRes ? "code=" + relayRes.code + " pid=" + relayRes.pid + " holder=" + relayRes.holderPid + " cardTerminal=" + relayRes.cardTerminal
    : ("out=" + relayOut.slice(-160)));

// ---- t44：Electron 面板（Origin: null）能读面板 API，真跨站仍被拦 ----
// 真机回归：应用窗口里的面板以非 http 源加载，fetch 带 `Origin: null`，被 D1 鉴权一刀切成 401
// → 所有基址失败 → 面板显示「网关未就绪」。这里把四类请求钉成断言。
const originScript = path2.join(tmpRoot, "origin-matrix.mjs");
fs2.writeFileSync(originScript, [
  "import http from 'node:http';",
  "import { createAccessConsole } from " + JSON.stringify(new URL("../lib/index.js", import.meta.url).href) + ";",
  "const PORT = await new Promise((r) => { const s = http.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)) }); });",
  "const inst = createAccessConsole({ plugin: { logLevel: 'error', singleInstance: false },",
  "  gateway: { host: '127.0.0.1', port: PORT }, access: { public: false, key: 'k-origin-fixture' },",
  "  routes: { lan: { enabled: false }, relay: { enabled: false } } });",
  "await inst.start();",
  "const call = (extra) => new Promise((resolve) => {",
  "  const headers = Object.assign({ 'x-dsh-panel': '1' }, extra);",
  "  if (!('x-dsh-panel' in extra)) headers['x-dsh-panel'] = '1';",
  "  http.get({ host: '127.0.0.1', port: PORT, path: '/api/access/cards', headers }, (res) => {",
  "    let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: d }));",
  "  }).on('error', (e) => resolve({ status: 0, headers: {}, body: String(e && e.code) }));",
  "});",
  "const nullOrigin = await call({ origin: 'null' });",
  "const crossSite = await call({ origin: 'null', 'sec-fetch-site': 'cross-site' });",
  "const noOrigin = await call({});",
  "const loopback = await call({ origin: 'http://127.0.0.1:5188' });",
  "const evil = await call({ origin: 'https://evil.example' });",
  "const cf = await call({ 'cf-connecting-ip': '203.0.113.9' });",
  "const ray = await call({ 'cf-ray': 'a65a37624e075de0-HKG' });",
  "const xff = await call({ 'x-forwarded-for': '203.0.113.9' });",
  "const badHost = await call({ host: 'desktop-x.tailnet.ts.net' });",
  "const appOrigin = await call({ origin: 'dsh-app://app', 'sec-fetch-site': 'cross-site' });",
  "const preflight = await new Promise((resolve) => {",
  "  const req = http.request({ host: '127.0.0.1', port: PORT, path: '/api/access/cards', method: 'OPTIONS', headers: { origin: 'dsh-app://app', 'access-control-request-method': 'GET', 'access-control-request-headers': 'x-dsh-panel' } }, (res) => {",
  "    let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: d }));",
  "  }).on('error', () => resolve({ status: 0, headers: {}, body: '' }));",
  "  req.end();",
  "});",
  "const selfCf = await new Promise((resolve) => {",
  "  http.get({ host: '127.0.0.1', port: PORT, path: '/api/access/self', headers: { 'cf-connecting-ip': '203.0.113.9' } }, (res) => {",
  "    let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => resolve({ status: res.statusCode, body: d }));",
  "  }).on('error', () => resolve({ status: 0, body: '' }));",
  "});",
  "const selfHost = await new Promise((resolve) => {",
  "  http.get({ host: '127.0.0.1', port: PORT, path: '/api/access/self', headers: { host: 'desktop-x.tailnet.ts.net' } }, (res) => {",
  "    let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => resolve({ status: res.statusCode, body: d }));",
  "  }).on('error', () => resolve({ status: 0, body: '' }));",
  "});",
  "const nullNoHead = await new Promise((resolve) => {",
  "  http.get({ host: '127.0.0.1', port: PORT, path: '/api/access/cards', headers: { origin: 'null' } }, (res) => {",
  "    let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => resolve({ status: res.statusCode, body: d }));",
  "  }).on('error', () => resolve({ status: 0, body: '' }));",
  "});",
  "console.log('ORIGIN ' + JSON.stringify({",
  "  nullStatus: nullOrigin.status,",
  "  nullAcao: String(nullOrigin.headers['access-control-allow-origin'] || ''),",
  "  nullVary: String(nullOrigin.headers['vary'] || ''),",
  "  nullBodyOk: (() => { try { return JSON.parse(nullOrigin.body).ok === true } catch (e) { return false } })(),",
  "  crossStatus: crossSite.status,",
  "  crossCode: (() => { try { return JSON.parse(crossSite.body).code } catch (e) { return '' } })(),",
  "  noOriginStatus: noOrigin.status,",
  "  loopStatus: loopback.status,",
  "  loopAcao: String(loopback.headers['access-control-allow-origin'] || ''),",
  "  evilStatus: evil.status,",
  "  evilAcao: String(evil.headers['access-control-allow-origin'] || ''),",
  "  cfStatus: cf.status,",
  "  cfError: (() => { try { return JSON.parse(cf.body).error } catch (e) { return '' } })(),",
  "  rayStatus: ray.status,",
  "  xffStatus: xff.status,",
  "  badHostStatus: badHost.status,",
  "  badHostError: (() => { try { return JSON.parse(badHost.body).error } catch (e) { return '' } })(),",
  "  appOriginStatus: appOrigin.status,",
  "  appOriginAcao: String(appOrigin.headers['access-control-allow-origin'] || ''),",
  "  preflightStatus: preflight.status,",
  "  preflightAcao: String(preflight.headers['access-control-allow-origin'] || ''),",
  "  preflightHeaders: String(preflight.headers['access-control-allow-headers'] || ''),",
  "  preflightPna: String(preflight.headers['access-control-allow-private-network'] || ''),",
  "  selfCfStatus: selfCf.status,",
  "  selfHostStatus: selfHost.status,",
  "  noHeadStatus: nullNoHead.status,",
  "}));",
  "await inst.stop();",
  "process.exit(0);",
].join("\n"));
const originState = path2.join(tmpRoot, "state-origin");
fs2.mkdirSync(originState, { recursive: true });
const originChild = spawn(process.execPath, [originScript], {
  stdio: ["ignore", "pipe", "pipe"],
  env: Object.assign({}, process.env, {
    DSH_HOME: coldHome, DSH_WEB_REMOTE_STATE: originState,
    DSH_WEB_REMOTE_HEALTH_MS: "600000", DSH_WEB_REMOTE_SYNC_MS: "600000",
    DSH_WEB_REMOTE_LEGACY_TUNNEL_DIRS: "",
  }),
});
let originOut = "";
originChild.stdout.on("data", (c) => (originOut += c));
originChild.stderr.on("data", (c) => (originOut += c));
await new Promise((resolve) => originChild.on("exit", resolve));
let originRes = null;
try { originRes = JSON.parse((originOut.match(/ORIGIN (\{[^\n]*\})/) || [])[1]) } catch (e) {}
const O = originRes || {};
chk("t44 Origin: null（Electron 面板）→ 200 且 body 可读", O.nullStatus === 200 && O.nullBodyOk === true,
  "status=" + O.nullStatus + " bodyOk=" + O.nullBodyOk);
chk("t44 Origin: null 的响应回 access-control-allow-origin: null", O.nullAcao === "null", "acao=" + O.nullAcao);
chk("t44 Origin: null 的响应带 vary: Origin", /origin/i.test(O.nullVary), "vary=" + O.nullVary);
chk("t44 Origin: null + Sec-Fetch-Site: cross-site → 401（真跨站被拦）",
  O.crossStatus === 401 && /PANEL_/.test(String(O.crossCode)), "status=" + O.crossStatus + " code=" + O.crossCode);
chk("t44 缺 Origin（curl/原生客户端）→ 200（行为不变）", O.noOriginStatus === 200, "status=" + O.noOriginStatus);
chk("t44 Origin: http://127.0.0.1:5188 → 200 且回显该源",
  O.loopStatus === 200 && O.loopAcao === "http://127.0.0.1:5188", "status=" + O.loopStatus + " acao=" + O.loopAcao);
chk("t44 Origin: https://evil.example → 401 且不给 CORS 头",
  O.evilStatus === 401 && O.evilAcao === "", "status=" + O.evilStatus + " acao=" + (O.evilAcao || "(无)"));
chk("t44 只有 Origin: null 但没有 x-dsh-panel → 仍 401（面板头这层没被绕过）", O.noHeadStatus === 401, "status=" + O.noHeadStatus);
// t45：公网隧道/反代进来时 peer 也是 127.0.0.1 —— 必须靠代理头把「本机直连」与「隧道转发」分开。
// 实测：Cloudflare Worker 与 quick tunnel 都会带 cf-connecting-ip / cf-ray；frp/ngrok 常见 x-forwarded-for。
chk("t45 cf-connecting-ip（Cloudflare 隧道）→ 401 PANEL_PROXIED",
  O.cfStatus === 401 && O.cfError === 'PANEL_PROXIED', "status=" + O.cfStatus + " error=" + O.cfError);
chk("t45 cf-ray（Cloudflare Worker）→ 401", O.rayStatus === 401, "status=" + O.rayStatus);
chk("t45 x-forwarded-for（frp/ngrok 等）→ 401", O.xffStatus === 401, "status=" + O.xffStatus);
chk("t45 Host 不是回环（Tailscale/frp/自定义域名）→ 401 PANEL_HOST_FORBIDDEN",
  O.badHostStatus === 401 && O.badHostError === 'PANEL_HOST_FORBIDDEN', "status=" + O.badHostStatus + " error=" + O.badHostError);
chk("t48 dsh-app://app（Electron 面板）+ cross-site → 200 且回显该源",
  O.appOriginStatus === 200 && O.appOriginAcao === 'dsh-app://app', "status=" + O.appOriginStatus + " acao=" + O.appOriginAcao);
chk("t48 dsh-app:// 预检 OPTIONS → 204 + 允许 x-dsh-panel（否则面板永远『网关未就绪』）",
  O.preflightStatus === 204 && O.preflightAcao === 'dsh-app://app' && /x-dsh-panel/i.test(O.preflightHeaders),
  "status=" + O.preflightStatus + " acao=" + O.preflightAcao + " headers=" + O.preflightHeaders);
chk("t48 预检回 access-control-allow-private-network: true（Chrome PNA 要求）",
  O.preflightPna === 'true', "pna=" + O.preflightPna);
chk("t45 代理头只闸面板 API：/api/access/self 仍 200（跨实例探活不受影响）",
  O.selfCfStatus === 200, "status=" + O.selfCfStatus);
chk("t45 非回环 Host 也只闸面板 API：/api/access/self 仍 200",
  O.selfHostStatus === 200, "status=" + O.selfHostStatus);

const warnLines = coldErr.split(/\r?\n/).filter((line) => line.indexOf("credentials:") >= 0);
const stackLines = coldErr.split(/\r?\n/).filter((line) => /^\s+at\s/.test(line) || /Error:/.test(line));
chk("冷启动 stderr 只有一行 credentials warn 且不含堆栈（t20/F3）",
  warnLines.length === 1 && stackLines.length === 0,
  "warn=" + warnLines.length + " stack=" + stackLines.length + " sample=" + (warnLines[0] || "").slice(0, 80));
try { fs2.rmSync(tmpRoot, { recursive: true, force: true }) } catch (e) {}

console.log("\nSUMMARY total=" + (pass + fail) + " pass=" + pass + " fail=" + fail);
process.exit(fail ? 1 : 0);
