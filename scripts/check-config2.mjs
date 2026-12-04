import { normalizeConfig } from "../lib/index.js";
try {
  const r = normalizeConfig({ access: { key: "k-1234567890abcdef1234567890abcd" }, gateway: { port: 41841 } });
  console.log("OK", JSON.stringify({ public: r.access.public }).slice(0, 80));
} catch (e) {
  console.log("ERR", e.message);
  console.log("DETAIL", JSON.stringify(e.errors || e.detail || null).slice(0, 400));
}
