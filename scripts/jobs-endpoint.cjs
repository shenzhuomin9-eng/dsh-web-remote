try{
  const fs=require("node:fs");
  const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/gateway.js";
  let s=fs.readFileSync(p,"utf8");
  if(s.includes("/api/access/jobs")){console.log("ALREADY")}else{
    s=s.replace("import { bootstrapState, bootstrapAction", "import { listJobs } from './jobs.js'\nimport { bootstrapState, bootstrapAction");
    const anchor="        if (rawPath === '/api/access/chooser.json') {";
    const ep=[
"        if (rawPath === '/api/access/jobs') {",
"          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })",
"          res.end(JSON.stringify({ jobs: listJobs() }))",
"          return",
"        }",
    ].join("\n");
    if(!s.includes(anchor)){console.log("NO_ANCHOR")}else{
      s=s.replace(anchor, ep+"\n"+anchor);
      fs.writeFileSync(p,s);
      console.log("JOBS_ENDPOINT");
    }
  }
}catch(e){console.log("ERR",e.message)}
