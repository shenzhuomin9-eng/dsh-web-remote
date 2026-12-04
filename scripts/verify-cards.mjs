import { buildCards, CARD_ORDER, RELAY_PORT } from "file:///C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/cards.js";
let pass = 0, fail = 0;
const chk = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? "ok   " : "FAIL ") + n + (x ? "  [" + x + "]" : "")) };

const deps = { stateDir: "C:/tmp/none", lanIp: () => "192.168.76.75", lanPort: 41794, key: "k", lanListening: true,
  tailscale: { loggedIn: true, hostname: "desktop-x.ts.net", funnelOn: true },
  worker: { domain: "dsh.example.workers.dev" }, relay: { port: RELAY_PORT, listening: true } };
const cards = buildCards(deps);

chk("4 张卡且顺序正确", cards.length === 4 && cards.map((c) => c.id).join(",") === CARD_ORDER.join(","), cards.map((c) => c.id).join(">"));
chk("每卡只有一个 action 且字段完整", cards.every((c) => c.action && c.action.label && c.action.op && typeof c.action.terminal === "boolean"), "ok");
chk("全对象不存在 download 字段", !JSON.stringify(cards).includes('"download"'), "no-download");
chk("不再有 stageLabel", !JSON.stringify(cards).includes("stageLabel"), "no-stageLabel");
const relay = cards.find((c) => c.id === "relay");
chk("中转卡给出本机端口", relay && relay.link === "http://127.0.0.1:" + RELAY_PORT + "/", relay && relay.link);
chk("中转卡说明端口映射并给出穿透工具", relay && /端口映射/.test(relay.desc) && (relay.tools || []).length >= 2, "tools=" + (relay.tools || []).map((t) => t.name).join("/"));
chk("卡片 3/4 不再有底部提示行", !cards.find((c) => c.id === "cf-fixed").note && !relay.note, "no-note");
chk("终态卡 action.terminal 为 true", cards.filter((c) => c.action.terminal).length >= 2, cards.filter((c) => c.action.terminal).map((c) => c.id).join(","));
chk("未配置的卡给出非空按钮", cards.every((c) => c.action.label.length > 1), "ok");
chk("无链接时必须给原因", cards.every((c) => c.link || c.reason), "ok");

const fresh = buildCards({ stateDir: "C:/tmp/none", lanIp: () => "", tailscale: {}, relay: { listening: false } });
chk("空环境不抛异常且仍有 4 张", fresh.length === 4, "ok");
console.log("\nSUMMARY total=" + (pass + fail) + " pass=" + pass + " fail=" + fail);
process.exit(fail ? 1 : 0);
