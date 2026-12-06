// [已退役 2026-12-04] 本脚本验证的功能已下线，不再参与 CI，也不要直接运行
// （下面的相对 import 是旧路径，搬进 test/legacy/ 后已失效）。退役原因见 test/legacy/README.md。
// Live verification for dsh-web-remote against a running DSH host.
// Usage: node scripts/verify-live.mjs [port]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const port = Number(process.argv[2] || 0) || 0;
if (!port) { console.log("usage: node scripts/verify-live.mjs <dsh-port>"); process.exit(2); }
const credPath = path.join(os.homedir(), ".dsh", ".credentials.yaml");

function cookieFor(authority) {
  const raw = fs.readFileSync(credPath, "utf8");
  const block = raw.slice(raw.indexOf("client-connection/browser-session"));
  const secret = Buffer.from(/secret:\s*"?([A-Za-z0-9_-]{40,})"?/.exec(block)[1], "base64url");
  const now = Date.now();
  const body = Buffer.from(JSON.stringify({ version: 1, authority, issuedAt: now, expiresAt: now + 86400000 }), "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(body).digest("base64url");
  return "dsh-auth-" + crypto.createHash("sha256").update(authority).digest("base64url") + "=v1." + body + "." + sig;
}

const base = "http://127.0.0.1:" + port;
const cookie = cookieFor("127.0.0.1:" + port);

async function get(p, headers) {
  try {
    const res = await fetch(base + p, { headers, redirect: "manual" });
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, bytes: buf.length, type: res.headers.get("content-type") || "", text: buf.toString("utf8") };
  } catch (e) { return { status: 0, bytes: 0, type: "", text: String(e.message || e), error: true }; }
}

// Each check: name, path, headers, assertions on the response.
const checks = [
  ["host index", "/", { cookie }, (r) => r.status === 200 && r.bytes > 20000],
  ["plugin entry", "/plugins/??dsh-web-remote/client.js", { cookie }, (r) => r.status === 200 && r.bytes > 3000 && r.text.includes("PLUGIN_ID")],
  ["chunk styles", "/plugins/dsh-web-remote/client.styles.js", { cookie }, (r) => r.status === 200 && r.bytes > 300],
  ["chunk qr", "/plugins/dsh-web-remote/client.qr.js", { cookie }, (r) => r.status === 200 && r.bytes > 3000],
  ["chunk panel", "/plugins/dsh-web-remote/client.panel.js", { cookie }, (r) => r.status === 200 && r.bytes > 8000],
  ["api routes 200", "/api/access/routes", { cookie }, (r) => r.status === 200 && r.type.includes("json")],
  ["api routes shape", "/api/access/routes", { cookie }, (r) => { try { const j = JSON.parse(r.text); return Array.isArray(j.routes) && j.routes.length >= 1; } catch { return false; } }],
  ["api entries", "/api/access/entries", { cookie }, (r) => { try { const j = JSON.parse(r.text); return r.status === 200 && Array.isArray(j.entries || j.cards); } catch { return false; } }],
  ["api pair", "/api/access/pair", { cookie }, (r) => { try { const j = JSON.parse(r.text); return r.status === 200 && ("available" in j || "url" in j); } catch { return false; } }],
  ["lan ip is rfc1918", "/api/access/entries", { cookie }, (r) => { try { const j = JSON.parse(r.text); const s = JSON.stringify(j); return /"ip":"(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(s) && !/"ip":"100\./.test(s); } catch { return false; } }],
  ["unauth 401", "/api/access/routes", {}, (r) => r.status === 401],
];

let pass = 0, fail = 0;
const rows = [];
for (const [name, p, headers, ok] of checks) {
  const r = await get(p, headers);
  let good = false;
  try { good = ok(r) === true; } catch { good = false; }
  if (good) pass++; else fail++;
  rows.push((good ? "PASS " : "FAIL ") + name + " → " + r.status + " " + r.bytes + "B " + r.type.replace(/;.*/, "") + (good ? "" : "  body=" + JSON.stringify(r.text.slice(0, 80))));
}
console.log(rows.join("\n"));
console.log("SUMMARY pass=" + pass + " fail=" + fail);
process.exit(fail ? 1 : 0);
