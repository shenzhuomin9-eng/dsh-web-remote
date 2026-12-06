import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { createAccessConsole } from "../lib/index.js";

// 隔离：这个探针要起真网关；默认状态目录会读到本机已部署的 Cloudflare 标记并拉起隧道。
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-e2e-panel-"));
process.env.DSH_HOME = HOME;
process.env.DSH_WEB_REMOTE_STATE = path.join(HOME, "dsh-web-remote");

const inst = createAccessConsole({ plugin: { logLevel: "error", singleInstance: false }, gateway: { host: "127.0.0.1", port: 41809 }, access: { key: "k-1234567890abcdef1234567890abcd" } });
await inst.start(); await inst.ready;
// 面板口从 t18 起要求 x-dsh-panel:1（面板前端同样发这个头）
const payload = await (await fetch("http://127.0.0.1:41809/api/access/bootstrap", { headers: { "x-dsh-panel": "1" } })).json();
await inst.stop();

// 路径按本文件定位（以前写 "../client/index.js" 是相对 cwd，从仓库根跑就 ENOENT）
const HERE = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(HERE, "..", "client", "index.js"), "utf8");
const captured = {};
const fakeReact = {
  createElement: (type, props, ...kids) => ({ type, props: props || {}, kids: kids.flat().filter(Boolean) }),
  useState: (init) => { const seeded = init && typeof init === 'object' && 'data' in init ? Object.assign({}, init, { data: payload }) : init; return [seeded, () => {}] },
  useEffect: () => {},
};
const ctx = {
  window: { __ModuleLoader__: { load: (def) => { captured.def = def } } },
  require: (n) => (n === "react" ? fakeReact : {}),
  fetch: async () => ({ json: async () => payload }),
  location: { hostname: "127.0.0.1", origin: "http://127.0.0.1:41809" },
  navigator: { clipboard: { writeText: async () => {} } },
  console, setInterval: () => 0, clearInterval: () => {}, setTimeout: () => 0,
};
vm.createContext(ctx);
vm.runInContext(src, ctx);
const mod = captured.def.factory(ctx.require);
// 面板现在没有 SectionShell 这种导出（旧版的三步向导 + 二维码形态已下线），
// 改成走真实契约：apply() 往 settings.section 注册一个组件，再用一帧成片渲染看骨架。
const registered = [];
mod.apply({ slots: { inject: (n, fn) => fn(), register: (desc, comp) => { registered.push({ desc: desc, comp: comp }); return () => {} } } });
const reg = registered[0] || {};
const state = { loading: false, cards: [], err: '', copying: '', open: '', fields: {}, folding: {}, msgs: {}, needAccount: {}, lat: {}, offline: 0, gateway: null, health: null, tool: {} };
fakeReact.useState = () => [state, () => {}];
const flat = JSON.stringify(typeof reg.comp === 'function' ? reg.comp() : {});
console.log(JSON.stringify({
  bootstrapOk: Boolean(payload && typeof payload === 'object'),
  registeredSection: Boolean(reg.desc) && reg.desc.name === 'settings.section' && reg.desc.order === 23,
  labelIsRemoteAccess: Boolean(reg.desc) && typeof reg.desc.label === 'function' && /远程访问/.test(reg.desc.label()),
  exportsOk: typeof mod.apply === 'function' && mod.name === 'dsh-web-remote',
  rendersTitle: flat.indexOf('web remote') >= 0,
  noQr: flat.indexOf('二维码') < 0,
}));
process.exit(0);
