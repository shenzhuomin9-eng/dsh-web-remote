import https from "node:https";
import zlib from "node:zlib";

const HOST = "desktop-79mmd3o.tail203bf5.ts.net";
const IP = process.env.FORCE_IP || "";
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

function get(path, extra) {
  return new Promise((resolve) => {
    const opts = {
      hostname: HOST, port: 443, path, method: "GET", servername: HOST,
      headers: Object.assign({ Host: HOST, "user-agent": UA, accept: "*/*", "accept-encoding": "gzip" }, extra || {}),
    };
    if (IP) opts.lookup = (h, o, cb) => cb(null, IP, 4);
    const req = https.request(opts, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        let buf = Buffer.concat(chunks);
        const enc = res.headers["content-encoding"] || "";
        if (/gzip/.test(enc)) { try { buf = zlib.gunzipSync(buf) } catch (e) {} }
        resolve({ status: res.statusCode, enc, type: res.headers["content-type"] || "", body: buf });
      });
    });
    req.on("error", (e) => resolve({ status: 0, err: String(e.message).slice(0, 40) }));
    req.setTimeout(20000, () => { try { req.destroy() } catch (e) {} ; resolve({ status: 0, err: "timeout" }) });
    req.end();
  });
}

const page = await get("/");
const html = page.body.toString("utf8");
const scripts = [...html.matchAll(/<script[^>]+src=["']([^"']+)["']/g)].map((m) => m[1].replace(/&amp;/g, "&"));
const css = [...html.matchAll(/<link[^>]+href=["']([^"']+)["']/g)].map((m) => m[1].replace(/&amp;/g, "&")).filter((h) => /\.css/.test(h));

const rows = [{ what: "HTML", status: page.status, bytes: page.body.length, head: html.slice(0, 15).replace(/\n/g, " ") }];
for (const s of [...scripts, ...css]) {
  const u = "/" + s.replace(/^\.?\//, "");
  const r = await get(u);
  const head = r.body.slice(0, 20).toString("utf8").replace(/\s+/g, " ");
  rows.push({ what: s.slice(0, 48), status: r.status, bytes: r.body.length, head, bad: /<!doctype|<html/i.test(head) });
}
console.log(JSON.stringify(rows, null, 1));
