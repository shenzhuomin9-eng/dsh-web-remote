import fs from "node:fs";
import { verifyToken, listAccounts, ensureKv, deployWorker, enableSubdomain, putKv, workerSource } from "file:///C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/worker-deploy.js";

const token = process.env.CF_TOKEN;
const out = {};
try {
  out.verify = await verifyToken(token);
  const accounts = await listAccounts(token);
  out.accounts = accounts.map((a) => a.id + " / " + a.name);
  const accountId = accounts[0].id;
  const kv = await ensureKv(token, accountId, "dsh-relay-upstream");
  out.kv = kv.id + (kv.reused ? " (复用)" : " (新建)");
  await deployWorker({ token, accountId, scriptName: "dsh-relay", workerSource: workerSource("D:/dsh-home/cf-relay"), kvNamespaceId: kv.id });
  out.deployed = true;
  const sub = await enableSubdomain({ token, accountId, scriptName: "dsh-relay" });
  out.domain = sub.domain;
  const tunnel = fs.readFileSync("D:/dsh-home/dsh-web-remote/primary.txt", "utf8").trim();
  await putKv({ token, accountId, namespaceId: kv.id, key: "primary", value: tunnel });
  await putKv({ token, accountId, namespaceId: kv.id, key: "fallback", value: "https://desktop-79mmd3o.tail203bf5.ts.net/" });
  out.kvWritten = tunnel;
} catch (e) {
  out.error = String(e && e.message || e);
}
console.log(JSON.stringify(out, null, 1));
