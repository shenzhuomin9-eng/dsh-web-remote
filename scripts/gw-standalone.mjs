import { createAccessConsole } from "file:///C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/index.js";
const inst = createAccessConsole({
  plugin: { logLevel: "error", singleInstance: false },
  gateway: { host: "127.0.0.1", port: 41790 },
  access: { key: "E7_NLvpZwVJnzFsCqAna2Te6nRsyklYH" },
  routes: { lan: { enabled: true, host: "0.0.0.0", port: 41794 }, relay: { enabled: true, host: "127.0.0.1", port: 41901 } },
});
await inst.start();
console.log("READY 41790");
setInterval(() => {}, 1000);
