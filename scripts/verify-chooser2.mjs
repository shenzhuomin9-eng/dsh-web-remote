import http from "node:http";
import { createAccessConsole } from "file:///C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/index.js";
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
const page = await req("/", { cookie, host: "desktop-79mmd3o.tail203bf5.ts.net", accept: "text/html" });
console.log(JSON.stringify({
  status: page.status,
  isChooser: page.body.includes("正在选择最快线路"),
  hasPriority: page.body.includes("tailnet-direct") || page.body.includes("cloudflare") || page.body.includes("lan"),
  bytes: page.body.length,
}));
await inst.stop(); process.exit(0);
