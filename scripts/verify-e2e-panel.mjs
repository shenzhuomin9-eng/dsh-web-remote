import fs from "node:fs";
import vm from "node:vm";
import { createAccessConsole } from "file:///C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/index.js";

const inst = createAccessConsole({ plugin: { logLevel: "error", singleInstance: false }, gateway: { host: "127.0.0.1", port: 41809 }, access: { key: "k-1234567890abcdef1234567890abcd" } });
await inst.start(); await inst.ready;
const payload = await (await fetch("http://127.0.0.1:41809/api/access/bootstrap")).json();
await inst.stop();

const src = fs.readFileSync("C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/client/index.js", "utf8");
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
const flat = JSON.stringify(mod.SectionShell());
console.log(JSON.stringify({
  ready: payload.ready,
  link: payload.link && payload.link.primary,
  hasLink: flat.includes("https://desktop-79mmd3o.tail203bf5.ts.net/"),
  hasThreeSteps: ["Tailscale", "公网入口", "移动端适配"].every((t) => flat.includes(t)),
  hasCopyBtn: flat.includes("复制链接"),
  noQr: !flat.includes("二维码"),
  exportsOk: typeof mod.apply === "function" && mod.name === "dsh-web-remote",
}));
process.exit(0);
