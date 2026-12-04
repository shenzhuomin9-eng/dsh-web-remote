import { refreshSnapshot, bootstrapState } from "../lib/bootstrap.js";
const dir = "D:/dsh-home/dsh-web-remote";
await refreshSnapshot(dir);
const s = bootstrapState({ stateDir: dir, lanPort: 41794, key: "k" });
console.log(JSON.stringify({ ts: s.tailscale, primary: s.link && s.link.primary }, null, 1).slice(0, 500));
