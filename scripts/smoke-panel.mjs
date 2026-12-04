import fs from "node:fs";
const src = fs.readFileSync("C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/client/index.js", "utf8");
const captured = {};
const fakeReact = {
  createElement: (type, props, ...kids) => ({ type, props: props || {}, kids: kids.flat().filter(Boolean) }),
  useState: (init) => { captured.state = init; return [init, (fn) => { captured.state = typeof fn === "function" ? fn(captured.state) : fn }] },
  useEffect: (fn) => { captured.effect = fn },
};
const bootstrapPayload = JSON.parse(fs.readFileSync(new URL("./.tmp-boot.json", import.meta.url), "utf8"));
const sandboxFetch = async (url) => ({ json: async () => bootstrapPayload });
const ctx = {
  window: { __ModuleLoader__: { load: (def) => { captured.def = def } } },
  require: (name) => (name === "react" ? fakeReact : {}),
  fetch: sandboxFetch,
  location: { hostname: "127.0.0.1", origin: "http://127.0.0.1:41790" },
  navigator: { clipboard: { writeText: async () => {} } },
  console,
  setInterval: () => 0,
  clearInterval: () => {},
  setTimeout: () => 0,
};
const vm = await import("node:vm");
vm.createContext(ctx);
vm.runInContext(src, ctx);
const mod = captured.def.factory(ctx.require);
const tree = mod.SectionShell();
const flat = JSON.stringify(tree);
console.log(JSON.stringify({
  hasLink: flat.includes("https://desktop-79mmd3o.tail203bf5.ts.net/"),
  hasThreeSteps: ["Tailscale", "公网入口", "移动端适配"].every((t) => flat.includes(t)),
  hasCopyBtn: flat.includes("复制链接"),
  noQr: !flat.includes("二维码"),
  exportsOk: typeof mod.apply === "function" && mod.name === "dsh-web-remote",
}));
