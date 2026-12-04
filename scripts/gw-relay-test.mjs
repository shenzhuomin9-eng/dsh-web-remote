import { createAccessConsole } from "file:///C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/index.js";
const inst = createAccessConsole({
  plugin: { logLevel: "error", singleInstance: false },
  gateway: { host: "127.0.0.1", port: 41796 },
  access: { key: "k-relay-test-0123456789abcdef" },
  routes: { relay: { enabled: true, host: "127.0.0.1", port: 41902 } },
});
await inst.start();
console.log("READY relay=41902");
setInterval(() => {}, 1000);
