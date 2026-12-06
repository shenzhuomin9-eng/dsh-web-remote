import { createAccessConsole } from "../lib/index.js";
const inst = createAccessConsole({
  plugin: { logLevel: "error", singleInstance: false },
  gateway: { host: "127.0.0.1", port: 41790 },
  // 夹具钥匙：绝不写真实 access key（历史事故：真钥匙曾写死在本文件里）
  access: { key: process.env.DSH_ACCESS_KEY || "demo-standalone-fixture" },
  routes: { lan: { enabled: true, host: "0.0.0.0", port: 41794 }, relay: { enabled: true, host: "127.0.0.1", port: 41901 } },
});
await inst.start();
console.log("READY 41790");
setInterval(() => {}, 1000);
