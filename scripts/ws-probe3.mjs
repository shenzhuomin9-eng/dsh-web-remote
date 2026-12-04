import http from "node:http";
function ws(port, path, headers) {
  return new Promise((resolve) => {
    const req = http.request({ host: "127.0.0.1", port, path, method: "GET", headers: Object.assign({ Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==", Host: "desktop-79mmd3o.tail203bf5.ts.net" }, headers || {}) });
    req.on("upgrade", (r, socket) => { socket.destroy(); resolve({ port, path, upgraded: true, status: r.statusCode }) });
    req.on("response", (r) => resolve({ port, path, upgraded: false, status: r.statusCode }));
    req.on("error", (e) => resolve({ port, path, error: String(e.message).slice(0, 40) }));
    req.end();
  });
}
console.log(JSON.stringify([await ws(41790, "/api/remote.mux"), await ws(41790, "/api/remote.mux", { "Sec-WebSocket-Extensions": "permessage-deflate" })]));
