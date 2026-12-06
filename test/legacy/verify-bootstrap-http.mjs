// [已退役 2026-12-04] 功能已被 scripts/verify-bootstrap.mjs（9 条断言）覆盖；
// 另外它直呼 /api/access/bootstrap 不带 x-dsh-panel，t18 加闸后变 401，退出阶段还会撞 libuv 断言。
// 见 test/legacy/README.md。
import { createAccessConsole } from "../lib/index.js";
const inst = createAccessConsole({ plugin: { logLevel: "error", singleInstance: false }, gateway: { host: "127.0.0.1", port: 41807 }, access: { key: "k-1234567890abcdef1234567890abcdef" } });
await inst.start(); await inst.ready;
const B = "http://127.0.0.1:41807";
const boot = await (await fetch(B + "/api/access/bootstrap")).json();
console.log("GET  bootstrap:", JSON.stringify({ ready: boot.ready, link: boot.link && boot.link.primary, steps: (boot.steps||[]).map(s=>s.id+":"+(s.ready?"ready":s.action)) }));
const m = await (await fetch(B + "/api/access/bootstrap/mobile-install", { method: "POST" })).json();
console.log("POST mobile-install:", JSON.stringify(m).slice(0, 120));
const ts = await (await fetch(B + "/api/access/bootstrap/ts-login", { method: "POST" })).json();
console.log("POST ts-login:", JSON.stringify({ ok: ts.ok, already: ts.already, hostname: ts.hostname }));
await inst.stop(); process.exit(0);
