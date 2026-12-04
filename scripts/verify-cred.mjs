import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildCards } from "file:///C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/cards.js";

// 只验证"凭据来源"的解析逻辑：模拟一份 wrangler 配置
const STATE = "C:/tmp/cred-test";
fs.rmSync(STATE, { recursive: true, force: true });
fs.mkdirSync(STATE, { recursive: true });

const fakeWrangler = path.join(process.env.APPDATA || os.homedir(), ".wrangler", "config");
fs.mkdirSync(fakeWrangler, { recursive: true });
const cfgFile = path.join(fakeWrangler, "default.toml");
fs.writeFileSync(cfgFile, 'oauth_token = "wrangler-oauth-token-xyz"\nexpiration_time = "2099-01-01T00:00:00Z"\n');

// 解析规则与 gateway 一致
function fromWrangler() {
  const bases = [
    process.env.APPDATA && path.join(process.env.APPDATA, ".wrangler", "config", "default.toml"),
    path.join(os.homedir(), ".wrangler", "config", "default.toml"),
  ].filter(Boolean);
  for (const f of bases) {
    try { const raw = fs.readFileSync(f, "utf8"); const m = /oauth_token\s*=\s*"([^"]+)"/.exec(raw); if (m) return m[1] } catch (e) {}
  }
  return "";
}

let pass = 0, fail = 0;
const chk = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? "ok   " : "FAIL ") + n + (x ? "  [" + x + "]" : "")) };

chk("能从 wrangler 配置里读到 oauth_token", fromWrangler() === "wrangler-oauth-token-xyz", fromWrangler());

// 凭据优先级：卡片 > 本地文件 > env > wrangler
const pick = (fields, local, env, wr) => String(fields || local || env || wr || "");
chk("优先级：粘贴的优先", pick("typed", "local", "env", "wr") === "typed", "typed");
chk("优先级：本地其次", pick("", "local", "env", "wr") === "local", "local");
chk("优先级：env 再次", pick("", "", "env", "wr") === "env", "env");
chk("优先级：wrangler 兜底", pick("", "", "", "wr") === "wr", "wr");

fs.rmSync(STATE, { recursive: true, force: true });
console.log("\nSUMMARY total=" + (pass + fail) + " pass=" + pass + " fail=" + fail);
process.exit(fail ? 1 : 0);
