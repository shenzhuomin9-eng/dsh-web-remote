import { createAccessConsole } from "file:///C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/index.js";
const KEY = "k-1234567890abcdef1234567890abcd";
const inst = createAccessConsole({ plugin: { logLevel: "error", singleInstance: false }, gateway: { host: "127.0.0.1", port: 41811 }, access: { key: KEY } });
await inst.start(); await inst.ready;
const B = "http://127.0.0.1:41811";
const login = await fetch(B + "/?k=" + KEY, { redirect: "manual" });
const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
const r = await fetch(B + "/", { headers: { cookie, host: "desktop-79mmd3o.tail203bf5.ts.net", accept: "text/html" }, redirect: "manual" });
const body = await r.text();
console.log(JSON.stringify({
  status: r.status,
  isChooser: body.includes("正在选择最快线路"),
  hasPriorityList: body.includes("tailnet-direct") || body.includes("funnel") || body.includes("lan"),
  location: r.headers.get("location") || "",
  bytes: body.length,
}));
await inst.stop(); process.exit(0);
