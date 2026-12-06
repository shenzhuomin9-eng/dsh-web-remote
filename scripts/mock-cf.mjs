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
    if (req.url === "/accounts/acc123/workers/subdomain" && req.method === "GET") return send(200, { success: true, result: { subdomain: "acctexample" } });
    send(404, { success: false, errors: [{ code: 7000, message: "no route " + req.url }] });
  });
});
// 端口可被 MOCK_CF_PORT 覆盖：41903 被别的套件占着时，调用方换一个空闲口，
// 而不是静默连到别人的 mock 上读状态（那样 PUT 计数与旧值都是别人的，必然假红）。
// MOCK_CF_PORT=0 → 让系统分配一个空闲端口（首选，绝不可能撞车）；不带这个变量时仍默认 41903（verify-cf 等旧调用方）。
const PORT = process.env.MOCK_CF_PORT === undefined ? 41903 : Number(process.env.MOCK_CF_PORT);
server.listen(PORT, "127.0.0.1", () => console.log("MOCK_READY " + server.address().port));
