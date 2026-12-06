import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createAccessConsole } from "../lib/index.js";
// 隔离：默认状态目录会读到本机已部署的 Cloudflare 标记，会自动拉起真实隧道；
// cf-install 任务也会把 cloudflared 下载进真实状态目录。
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-jobs-"));
process.env.DSH_HOME = HOME;
process.env.DSH_WEB_REMOTE_STATE = path.join(HOME, "dsh-web-remote");
const inst = createAccessConsole({ plugin: { logLevel: "error", singleInstance: false }, gateway: { host: "127.0.0.1", port: 41831 }, access: { key: "k-1234567890abcdef1234567890abcd" } });
await inst.start(); await inst.ready;
const H = { "x-dsh-panel": "1" };
const get = async (p) => { const t0 = Date.now(); const r = await fetch("http://127.0.0.1:41831" + p, { headers: H }); const j = await r.json().catch(() => null); return { ms: Date.now() - t0, status: r.status, j } };
const before = await get("/api/access/jobs");
const start = await fetch("http://127.0.0.1:41831/api/access/bootstrap/cf-install", { method: "POST", headers: H }).then((r) => r.json());
const during1 = await get("/api/access/bootstrap");
await new Promise((r) => setTimeout(r, 1500));
const jobs = await get("/api/access/jobs");
const during2 = await get("/api/access/bootstrap");
console.log(JSON.stringify({
  jobsBefore: before.j && before.j.jobs && before.j.jobs.length,
  start,
  bootstrapLatencyWhileDownloading: [during1.ms, during2.ms],
  jobsRunning: (jobs.j.jobs || []).map((x) => x.id + ":" + x.state + ":" + x.percent + "%:" + (x.message || "").slice(0, 24)),
}));
await inst.stop(); process.exit(0);
