import http from "node:http";
import { createAccessConsole } from "file:///C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/index.js";
const inst = createAccessConsole({ plugin: { logLevel: "error", singleInstance: false }, gateway: { host: "127.0.0.1", port: 41817 }, access: { key: "k-1234567890abcdef1234567890abcd" } });
await inst.start(); await inst.ready;
const page = await new Promise((resolve, reject) => {
  const r = http.request({ host: "127.0.0.1", port: 41817, path: "/", method: "GET", headers: {
    host: "desktop-79mmd3o.tail203bf5.ts.net", accept: "text/html", "x-dsh-panel": "1",
  } }, (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => resolve({ status: res.statusCode, body: b })) });
  r.on("error", reject); r.end();
});
console.log(JSON.stringify({
  status: page.status,
  isChooser: page.body.includes("正在选择最快线路"),
  hasFallbackLink: page.body.includes("stay=1"),
  bytes: page.body.length,
}));
await inst.stop(); process.exit(0);
