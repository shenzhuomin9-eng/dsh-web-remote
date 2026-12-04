import http from "node:http";
import { createAccessConsole } from "file:///C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/index.js";
const inst = createAccessConsole({ plugin: { logLevel: "error", singleInstance: false }, gateway: { host: "127.0.0.1", port: 41819 }, access: { key: "k-1234567890abcdef1234567890abcd" } });
await inst.start(); await inst.ready;
const page = await new Promise((resolve, reject) => {
  const r = http.request({ host: "127.0.0.1", port: 41819, path: "/", method: "GET",
    headers: { Host: "desktop-79mmd3o.tail203bf5.ts.net", Accept: "text/html", "x-dsh-panel": "1" } },
    (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => resolve({ s: res.statusCode, b })) });
  r.on("error", reject); r.end();
});
console.log(JSON.stringify({ status: page.s, isChooser: page.b.includes("正在选择最快线路"), fallback: page.b.includes("stay=1"), bytes: page.b.length }));
await inst.stop(); process.exit(0);
