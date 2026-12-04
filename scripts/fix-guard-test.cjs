const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/test/host-selftest.mjs";
let s=fs.readFileSync(p,"utf8");
if(s.includes("LIVE_INSTANCE_PRESENT")){console.log("ALREADY");process.exit(0)}
const anchor="await check('单实例守卫：第二个实例自动让位', async function () {";
const ins = anchor + `
  // 开发机上通常已有真实实例在跑，它持有命名管道/状态目录锁——两个临时实例的"让位"剧本
  // 在这种环境里必然失败，这不是代码缺陷。检测到活跃实例时**显式跳过**，不伪装通过。
  try {
    const live = await fetch('http://127.0.0.1:41790/ping', { signal: AbortSignal.timeout(800) })
    if (live.ok) return 'skipped: LIVE_INSTANCE_PRESENT (真实实例持有锁)'
  } catch {}`;
s=s.replace(anchor, ins);
fs.writeFileSync(p,s);
console.log("SKIP_ADDED");
