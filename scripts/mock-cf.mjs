// 本地假 Cloudflare API：用于端到端验证 Worker 部署链路
import http from "node:http";

const calls = [];
const state = { kv: [], values: {}, deployed: false, subdomain: false };

const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    calls.push(req.method + " " + req.url);
    const send = (code, obj) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
    if (req.url === "/__calls") return send(200, { calls, state });
    if (!/^Bearer test-token/.test(String(req.headers.authorization || ""))) return send(403, { success: false, errors: [{ code: 10000, message: "Authentication error" }] });
    if (req.url === "/user/tokens/verify") return send(200, { success: true, result: { status: "active" } });
    if (req.url === "/accounts") return send(200, { success: true, result: [{ id: "acc123", name: "Test Account" }] });
    if (req.url === "/accounts/acc123/storage/kv/namespaces" && req.method === "GET") return send(200, { success: true, result: state.kv });
    if (req.url === "/accounts/acc123/storage/kv/namespaces" && req.method === "POST") {
      state.kv.push({ id: "kv1", title: "dsh-relay-upstream" });
      return send(200, { success: true, result: { id: "kv1" } });
    }
    const kvPut = /^\/accounts\/acc123\/storage\/kv\/namespaces\/kv1\/values\/(.+)$/.exec(req.url);
    if (kvPut) { state.values[decodeURIComponent(kvPut[1])] = body; return send(200, { success: true }); }
    if (req.url === "/accounts/acc123/workers/scripts/dsh-relay" && req.method === "PUT") { state.deployed = true; return send(200, { success: true, result: {} }); }
    if (req.url === "/accounts/acc123/workers/scripts/dsh-relay/subdomain" && req.method === "POST") { state.subdomain = true; return send(200, { success: true, result: { enabled: true } }); }
    if (req.url === "/accounts/acc123/workers/subdomain" && req.method === "GET") return send(200, { success: true, result: { subdomain: "acctzone" } });
    send(404, { success: false, errors: [{ code: 7000, message: "no route " + req.url }] });
  });
});
server.listen(41903, "127.0.0.1", () => console.log("MOCK_READY 41903"));
