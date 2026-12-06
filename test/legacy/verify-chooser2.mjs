// [已退役 2026-12-04] 本脚本验证的功能已下线，不再参与 CI，也不要直接运行
// （下面的相对 import 是旧路径，搬进 test/legacy/ 后已失效）。退役原因见 test/legacy/README.md。
import http from "node:http";
import { createAccessConsole } from "../lib/index.js";
const KEY = "k-1234567890abcdef1234567890abcd";
const inst = createAccessConsole({ plugin: { logLevel: "error", singleInstance: false }, gateway: { host: "127.0.0.1", port: 41815 }, access: { key: KEY } });
await inst.start(); await inst.ready;
function req(path, headers) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: "127.0.0.1", port: 41815, path, method: "GET", headers }, (res) => {
      let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: b }));
    });
    r.on("error", reject); r.end();
  });
}
const login = await req("/?k=" + KEY, { accept: "text/html" });
const cookie = String(login.headers["set-cookie"] || "").split(";")[0];
const page = await req("/", { cookie, host: "demo-node.tailnet-example.ts.net", accept: "text/html" });
console.log(JSON.stringify({
  status: page.status,
  isChooser: page.body.includes("正在选择最快线路"),
  hasPriority: page.body.includes("tailnet-direct") || page.body.includes("cloudflare") || page.body.includes("lan"),
  bytes: page.body.length,
}));
await inst.stop(); process.exit(0);
