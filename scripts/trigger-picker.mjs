import { bootstrapAction } from "../lib/bootstrap.js";
const p = bootstrapAction("pick-vendor-dir", { stateDir: "D:/dsh-home/dsh-web-remote" });
setTimeout(() => { console.log("triggered"); process.exit(0) }, 1500);
