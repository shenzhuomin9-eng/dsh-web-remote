// [已退役 2026-12-04] 本脚本验证的功能已下线，不再参与 CI，也不要直接运行
// （下面的相对 import 是旧路径，搬进 test/legacy/ 后已失效）。退役原因见 test/legacy/README.md。
import { createAccessConsole } from "file:///C:/Users/szm/.dsh/profiles/desktop/node_modules/dsh-web-remote/lib/index.js";
const inst = createAccessConsole({ plugin: { logLevel: "error", singleInstance: false }, gateway: { host: "127.0.0.1", port: 41802 }, access: { key: "k-1234567890abcdef1234567890abcdef" } });
await inst.start(); await inst.ready;
const r = await fetch("http://127.0.0.1:41802/console");
const body = await r.text();
console.log(JSON.stringify({ status: r.status, bytes: body.length, hasTitle: body.includes("远程访问"), hasCopy: body.includes("复制地址") }));
const j = await (await fetch("http://127.0.0.1:41802/api/access/routes")).json();
console.log("routes:", (j.routes||[]).map(x=>x.id).join(","));
await inst.stop(); process.exit(0);
