// [已退役 2026-12-04] 本脚本验证的功能已下线，不再参与 CI，也不要直接运行
// （下面的相对 import 是旧路径，搬进 test/legacy/ 后已失效）。退役原因见 test/legacy/README.md。
import http from "node:http";
import { createAccessConsole } from "../lib/index.js";
const inst = createAccessConsole({ plugin: { logLevel: "error", singleInstance: false }, gateway: { host: "127.0.0.1", port: 41819 }, access: { key: "k-1234567890abcdef1234567890abcd" } });
await inst.start(); await inst.ready;
const page = await new Promise((resolve, reject) => {
  const r = http.request({ host: "127.0.0.1", port: 41819, path: "/", method: "GET",
    headers: { Host: "demo-node.tailnet-example.ts.net", Accept: "text/html", "x-dsh-panel": "1" } },
    (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => resolve({ s: res.statusCode, b })) });
  r.on("error", reject); r.end();
});
console.log(JSON.stringify({ status: page.s, isChooser: page.b.includes("正在选择最快线路"), fallback: page.b.includes("stay=1"), bytes: page.b.length }));
await inst.stop(); process.exit(0);
