import { normalizeConfig } from "file:///C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/index.js";
const r = normalizeConfig({ plugin: { logLevel: "error", singleInstance: false }, gateway: { host: "127.0.0.1", port: 41841 }, access: { key: "k-1234567890abcdef1234567890abcd", public: true } });
console.log(JSON.stringify(r.ok ? { ok: true } : { ok: false, errors: r.errors }, null, 1).slice(0, 600));
