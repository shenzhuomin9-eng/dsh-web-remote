import http from "node:http";
function ws(port, path, headers) {
  return new Promise((resolve) => {
    const req = http.request({ host: "127.0.0.1", port, path, method: "GET", headers: Object.assign({ Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==", Host: "desktop-79mmd3o.tail203bf5.ts.net" }, headers || {}) });
    req.on("upgrade", (r, socket) => { socket.destroy(); resolve({ port, upgraded: true, status: r.statusCode }) });
    req.on("response", (r) => resolve({ port, upgraded: false, status: r.statusCode }));
    req.on("error", (e) => resolve({ port, error: String(e.message).slice(0, 30) }));
    req.end();
  });
}
console.log(JSON.stringify(await ws(41791, "/api/remote.mux")));
