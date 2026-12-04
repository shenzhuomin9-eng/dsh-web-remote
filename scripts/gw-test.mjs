import { createAccessConsole } from "file:///C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/index.js";
const inst = createAccessConsole({
  plugin: { logLevel: "error", singleInstance: false },
  gateway: { host: "127.0.0.1", port: 41792 },
  access: { key: "k-test-1234567890abcdef" },
  routes: { lan: { enabled: true, host: "0.0.0.0", port: 41795 } },
});
await inst.start();
console.log("READY");
setInterval(() => {}, 1000);
