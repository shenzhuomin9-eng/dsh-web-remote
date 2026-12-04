import { createAccessConsole, stateDirFor } from "file:///C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/index.js";
const inst = createAccessConsole({
  plugin: { logLevel: "error", singleInstance: false },
  gateway: { host: "127.0.0.1", port: 41797 },
  access: { key: "k-cf-test-0123456789abcdef" },
  routes: { worker: { enabled: true, accountId: "", scriptName: "dsh-relay" } },
});
await inst.start();
console.log("READY stateDir=" + stateDirFor({}));
setInterval(() => {}, 1000);
