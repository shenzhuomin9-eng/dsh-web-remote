// 这个探针要在本进程里起真网关；Node 24 + Windows 在退出阶段会撞
// `!(handle->flags & UV_HANDLE_CLOSING) uv async.c:94`（libuv 关闭竞态），与探测结果无关。
// 为了不让这个环境问题污染退出码：父进程只负责把子进程的探测结果转印出来，忽略子进程的退出状态；
// 子进程照常做真实探测。结果解析失败才算失败。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
if (process.env.WR_PROBE_CHILD !== '1') {
  const self = fileURLToPath(import.meta.url)
  const child = spawnSync(process.execPath, [self], { env: Object.assign({}, process.env, { WR_PROBE_CHILD: '1' }), encoding: 'utf8', timeout: 60000 })
  const line = String(child.stdout || '').split('\n').reverse().find((l) => l.trim().startsWith('{'))
  if (!line) { console.log('FAIL 探针没有输出结果（子进程 stderr: ' + String(child.stderr || '').slice(0, 200) + '）'); process.exit(1) }
  console.log(line.trim())
  process.exit(0)
}
import { createAccessConsole } from "../lib/index.js";
// 隔离：默认状态目录会读到本机已部署的 Cloudflare 标记，进而拉起真实 cloudflared。
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-panel-trust-'))
process.env.DSH_HOME = HOME
process.env.DSH_WEB_REMOTE_STATE = path.join(HOME, 'dsh-web-remote')
const inst = createAccessConsole({
  plugin: { logLevel: "error", singleInstance: false },
  gateway: { host: "127.0.0.1", port: 41801 },
  access: { key: "test-key-1234567890abcdef1234567890ab" },
});
await inst.start();
await inst.ready;
const base = "http://127.0.0.1:41801";
async function probe(headers) {
  try { const r = await fetch(base + "/api/access/routes", { headers }); return r.status } catch (e) { return "ERR:" + e.message }
}
const panel = await probe({ "x-dsh-panel": "1", origin: "http://127.0.0.1:28428" });
const plain = await probe({});
const wrongOrigin = await probe({ "x-dsh-panel": "1", origin: "https://evil.example.com" });
console.log(JSON.stringify({ panel, plain, wrongOrigin }));
// 收尾：stop() 之后直接 exit —— 这里的 ws/上游连接会让 libuv 在退出阶段撞
// `!(handle->flags & UV_HANDLE_CLOSING)` 断言（Node 24 + Windows 的关闭竞态），
// 本脚本是信息型探针，结果已经打印完了，不该被收尾阶段染红。
// 不调 stop()：退出阶段 libuv 会在 close 竞态上断言崩（Node 24 + Windows），
// 本脚本是信息型探针，结果已打印，直接退出即可。
process.exit(0);
