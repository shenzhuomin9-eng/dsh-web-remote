try{
  const fs=require("node:fs");
  const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/gateway.js";
  let s=fs.readFileSync(p,"utf8");
  const bad="            const cands = priorityCandidates(rootPick.timings, hostHeader)\n            if (cands.length) { serveChooser(res, cands, keys.value); return }";
  const good="            const cands = priorityCandidates(rootPick.timings, hostHeader)\n            // 候选为空也要给页面：页面自己会 fallback 到 ?stay=1，不会白屏\n            serveChooser(res, cands, keys.value)\n            return";
  if(!s.includes(bad)){ console.log("PATTERN_MISS") } else { s=s.replace(bad,good); fs.writeFileSync(p,s); console.log("ALWAYS_CHOOSER") }
}catch(e){ console.log("ERR", e.message) }
