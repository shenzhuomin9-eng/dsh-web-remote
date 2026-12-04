import fs from "node:fs";
import crypto from "node:crypto";
import zlib from "node:zlib";

const BASE = "https://desktop-79mmd3o.tail203bf5.ts.net";
const html = fs.readFileSync("C:/tmp/d1.html", "utf8").length ? fs.readFileSync("C:/tmp/d1.html", "utf8") : "";
console.log("html len", html.length);
console.log("has integrity=", /integrity=/.test(html));
console.log("has CSP meta", /http-equiv=["']Content-Security-Policy/i.test(html));
const srcs = [...html.matchAll(/<script[^>]+src=["']([^"']+)["']/g)].map((m) => m[1]);
const links = [...html.matchAll(/<link[^>]+href=["']([^"']+)["'][^>]*>/g)].map((m) => m[1]).filter((h) => /\.css$/.test(h));
console.log("scripts", srcs.length, "css", links.length);
for (const s of srcs.slice(0, 6)) {
  const r = await fetch(BASE + "/" + s.replace(/^\.?\//, ""), { headers: { "accept-encoding": "gzip" } });
  const buf = Buffer.from(await r.arrayBuffer());
  let plain = buf;
  if (/gzip/i.test(r.headers.get("content-encoding") || "")) { try { plain = zlib.gunzipSync(buf) } catch (e) {} }
  const head = plain.slice(0, 30).toString("utf8").replace(/\s+/g, " ");
  console.log(JSON.stringify({ s, status: r.status, enc: r.headers.get("content-encoding"), wire: buf.length, plain: plain.length, head }));
}
