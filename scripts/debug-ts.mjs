import { refreshSnapshot, bootstrapState } from "file:///C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/bootstrap.js";
const dir = "D:/dsh-home/dsh-web-remote";
await refreshSnapshot(dir);
const s = bootstrapState({ stateDir: dir, lanPort: 41794, key: "k" });
console.log(JSON.stringify({ ts: s.tailscale, primary: s.link && s.link.primary }, null, 1).slice(0, 500));
