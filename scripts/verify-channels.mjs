// 逐条探测各连接方式的 /__probe，打印状态与耗时；不可用给出原因分类。
import http from "node:http";
import https from "node:https";

const BASE = process.env.GW || "http://127.0.0.1:41792";
const TIMEOUT = Number(process.env.TO || 12000);

function getJson(url) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith("https:") ? https : http;
    const req = mod.request(url, { method: "GET", timeout: TIMEOUT, headers: { "x-dsh-panel": "1" } }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))) } catch (e) { reject(new Error("bad json")) }
      });
    });
    req.on("timeout", () => { req.destroy(); reject(new Error("timeout")) });
    req.on("error", (e) => reject(e));
    req.end();
  });
}

function probe(url) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const mod = url.startsWith("https:") ? https : http;
    const req = mod.request(url + (url.endsWith("/") ? "" : "/") + "__probe", { method: "GET", timeout: TIMEOUT }, (res) => {
      res.resume();
      res.on("end", () => resolve({ ok: res.statusCode >= 200 && res.statusCode < 400, status: res.statusCode, ms: Date.now() - t0 }));
    });
    req.on("timeout", () => { req.destroy(); resolve({ ok: false, code: "TIMEOUT", ms: Date.now() - t0 }) });
    req.on("error", (e) => resolve({ ok: false, code: (e && e.code) || "ERROR", ms: Date.now() - t0 }));
    req.end();
  });
}

// 中转端口单独直测（它不一定在卡片链路上）
{
  const relay = await probe("http://127.0.0.1:41901");
  console.log((relay.ok ? "ok   " : "FAIL ") + "relay(41901)".padEnd(16) + " " + (relay.status || relay.code) + "  " + relay.ms + "ms");
}
const data = await getJson(BASE + "/api/access/cards");
console.log("网关 " + BASE + " → " + data.cards.length + " 张卡片\n");
let pass = 0, fail = 0, skip = 0;
for (const c of data.cards) {
  if (!c.link) { skip++; console.log("SKIP " + c.id.padEnd(16) + " 无链接（" + c.reason + "）"); continue }
  const r = await probe(c.link);
  if (r.ok) { pass++; console.log("ok   " + c.id.padEnd(16) + " " + r.status + "  " + r.ms + "ms  " + c.link) }
  else { fail++; console.log("FAIL " + c.id.padEnd(16) + " " + (r.code || r.status) + "  " + r.ms + "ms  " + c.link) }
}
console.log("\nSUMMARY pass=" + pass + " fail=" + fail + " skip=" + skip);
process.exit(fail ? 1 : 0);
