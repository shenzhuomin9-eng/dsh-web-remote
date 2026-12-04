import { createAccessConsole } from "file:///C:/Users/szm/.dsh/profiles/desktop/node_modules/dsh-web-remote/lib/index.js";
const inst = createAccessConsole({
  plugin: { logLevel: "error", singleInstance: false },
  gateway: { host: "127.0.0.1", port: 41801 },
  access: { key: "test-key-1234567890abcdef1234567890ab" },
});
await inst.start();
await inst.ready;
const base = "http://127.0.0.1:41801";
async function probe(headers) {
  try { const r = await fetch(base + "/api/access/routes", { headers }); return r.status } catch (e) { return "ERR:" + e.message }
}
const panel = await probe({ "x-dsh-panel": "1", origin: "http://127.0.0.1:28428" });
const plain = await probe({});
const wrongOrigin = await probe({ "x-dsh-panel": "1", origin: "https://evil.example.com" });
console.log(JSON.stringify({ panel, plain, wrongOrigin }));
await inst.stop();
process.exit(0);
