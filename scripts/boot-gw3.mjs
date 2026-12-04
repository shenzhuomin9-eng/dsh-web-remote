import { createAccessConsole } from "file:///C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/index.js";
const inst = createAccessConsole({ plugin: { logLevel: "error", singleInstance: false }, gateway: { host: "127.0.0.1", port: 41841 }, access: { key: "k-1234567890abcdef1234567890abcd", public: true } });
await inst.start(); await inst.ready; console.log("READY");
setInterval(() => {}, 1000);
