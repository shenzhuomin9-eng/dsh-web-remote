import https from "node:https";
const HOST = "desktop-79mmd3o.tail203bf5.ts.net";
const IP = "208.111.35.209";
function ws(path) {
  return new Promise((resolve) => {
    const req = https.request({
      hostname: HOST, port: 443, path, method: "GET",
      servername: HOST,
      lookup: (h, o, cb) => cb(null, IP, 4),
      headers: {
        Host: HOST,
        Connection: "Upgrade", Upgrade: "websocket",
        "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
      },
    });
    const timer = setTimeout(() => { try { req.destroy() } catch (e) {} ; resolve({ path, result: "timeout" }) }, 12000);
    req.on("upgrade", (r, socket) => { clearTimeout(timer); socket.destroy(); resolve({ path, result: "101", status: r.statusCode }) });
    req.on("response", (r) => { clearTimeout(timer); resolve({ path, result: "response", status: r.statusCode }) });
    req.on("error", (e) => { clearTimeout(timer); resolve({ path, result: "error", message: String(e.message).slice(0, 50) }) });
    req.end();
  });
}
console.log(JSON.stringify([await ws("/api/remote.mux"), await ws("/")]));
