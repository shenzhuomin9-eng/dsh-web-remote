try{
  const fs=require("node:fs");
  const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/gateway.js";
  let s=fs.readFileSync(p,"utf8");
  if(s.includes("dirFromQuery")){ console.log("ALREADY") } else {
    const anchor="            .then(function () { return bootstrapAction(act, ";
    const idx=s.indexOf(anchor);
    if(idx<0){ console.log("NO_ANCHOR") } else {
      s=s.replace(anchor, "            .then(function () { const dirFromQuery = new URL('http://x' + String(req.url||'')).searchParams.get('dir') || ''\n              return bootstrapAction(act, ");
      s=s.replace("stateDir: stateDir, port: gwPort, funnelPort: rootPick.funnelPort", "stateDir: stateDir, port: gwPort, dir: dirFromQuery, funnelPort: rootPick.funnelPort");
      fs.writeFileSync(p,s);
      console.log("GW_DIR_PASSED");
    }
  }
}catch(e){console.log("ERR",e.message)}
