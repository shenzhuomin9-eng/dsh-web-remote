// Fixed front door. KV: primary (fast tunnel) then fallback (tailscale funnel).
function targetFor(base, src) {
  return base.replace(/\/$/, "") + src.pathname + src.search;
}
async function tryFetch(base, request, src) {
  const headers = new Headers(request.headers);
  headers.delete("host");
  const init = { method: request.method, headers, redirect: "manual" };
  if (request.method !== "GET" && request.method !== "HEAD") init.body = request.body;
  const isUpgrade = /upgrade/i.test(request.headers.get("upgrade") || "");
  if (!isUpgrade) {
    const ctl = new AbortController();
    init.signal = ctl.signal;
    const timer = setTimeout(() => ctl.abort(), 8000);
    try {
      const resp = await fetch(targetFor(base, src), init);
      clearTimeout(timer);
      if (resp.status >= 500) return { resp: null, reason: "status " + resp.status };
      return { resp, reason: "ok" };
    } catch (e) {
      clearTimeout(timer);
      return { resp: null, reason: String((e && e.message) || e) };
    }
  }
  try {
    // Rewrite the URL but keep the original Request: it carries the upgrade state that a
    // rebuilt Headers object loses.
    const relayed = new Request(targetFor(base, src), request);
    const resp = await fetch(relayed);
    if (resp.status >= 500) return { resp: null, reason: "status " + resp.status };
    return { resp, reason: "ok" };
  } catch (e) {
    return { resp: null, reason: String((e && e.message) || e) };
  }
}
export default {
  async fetch(request, env) {
    const src = new URL(request.url);
    if (src.pathname === "/__relay") {
      const primary = (await env.UPSTREAM.get("primary")) || "";
      const fallback = (await env.UPSTREAM.get("fallback")) || "";
      return Response.json({ primary: primary || null, fallback: fallback || null, at: new Date().toISOString() });
    }
    const primary = (await env.UPSTREAM.get("primary")) || "";
    const fallback = (await env.UPSTREAM.get("fallback")) || "";
    const tried = [];
    for (const base of [primary, fallback]) {
      if (!base) continue;
      const out = await tryFetch(base, request, src);
      tried.push({ base, reason: out.reason });
      if (!out.resp) continue;
      // A 101 must be handed back untouched or the socket is lost.
      if (out.resp.status === 101 || out.resp.webSocket) return out.resp;
      const headers = new Headers(out.resp.headers);
      headers.set("x-relay-upstream", base);
      return new Response(out.resp.body, { status: out.resp.status, headers });
    }
    return new Response("relay: no upstream reachable\n" + JSON.stringify(tried, null, 2) + "\n", { status: 502 });
  },
};
