const fs = require("node:fs");
const bases = [
  "C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote",
  "C:/Users/szm/.dsh/profiles/desktop/node_modules/dsh-web-remote",
];
const REL = ["host: host,", "routeList: routeList,"];
for (const base of bases) {
  const gw = base + "/lib/gateway.js";
  let g = fs.readFileSync(gw, "utf8");
  if (!g.includes("handleAccess:")) {
    const anchor = "    routeList: routeList,";
    const ins = anchor + "\n    handleAccess: function (req, res) {\n      const url = new URL(req.url || '/', 'http://127.0.0.1')\n      return accessApi(req, res, url)\n    },";
    if (!g.includes(anchor)) { console.log("ANCHOR_MISS gateway", base); continue; }
    g = g.replace(anchor, ins);
    fs.writeFileSync(gw, g);
  }
  const ix = base + "/lib/index.js";
  let s = fs.readFileSync(ix, "utf8");
  if (!s.includes("ACCESS_PATHS")) {
    const anchor = "  const dispose = function () {";
    const block = [
      "  const ACCESS_PATHS = ['/api/access/routes', '/api/access/entries', '/api/access/pair', '/api/access/connect', '/api/access/deploy', '/api/access/logs']",
      "  if (ctx && typeof ctx.inject === 'function') {",
      "    try {",
      "      ctx.inject(['webServer'], function (sctx) {",
      "        const server = sctx.get('webServer')",
      "        if (!server || typeof server.register !== 'function') return",
      "        for (const path of ACCESS_PATHS) {",
      "          server.register({ path: path, handler: function (req, res) { return instance.handleAccess(req, res) } })",
      "        }",
      "      })",
      "    } catch (e) { try { instance.logger.warn('plugin', 'webServer 注册失败: ' + e.message) } catch {} }",
      "  }",
      "",
    ].join("\n");
    if (!s.includes(anchor)) { console.log("ANCHOR_MISS index", base); continue; }
    s = s.replace(anchor, block + anchor);
    fs.writeFileSync(ix, s);
  }
  console.log("patched", base);
}
