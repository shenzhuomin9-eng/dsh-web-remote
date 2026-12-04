
import http from "node:http";
function ws(path, headers) {
  return new Promise((resolve) => {
    const req = http.request({ host: "127.0.0.1", port: 41791, path, method: "GET", headers: Object.assign({ Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==", Host: "desktop-79mmd3o.tail203bf5.ts.net" }, headers || {}) });
    req.on("upgrade", (r, socket) => { socket.destroy(); resolve({ path, upgraded: true, status: r.statusCode }) });
    req.on("response", (r) => resolve({ path, upgraded: false, status: r.statusCode }));
    req.on("error", (e) => resolve({ path, error: String(e.message).slice(0, 40) }));
    req.end();
  });
}
console.log(JSON.stringify([await ws("/api/remote.mux"), await ws("/api/remote.mux", { "Sec-WebSocket-Extensions": "permessage-deflate; client_max_window_bits" })]));
