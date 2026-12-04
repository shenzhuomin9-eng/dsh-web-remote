const fs=require("node:fs");
const p="C:/Users/szm/Documents/deepseek-harness/default-workspace/dsh-web-remote/lib/gateway.js";
let s=fs.readFileSync(p,"utf8");
if(s.includes("from './jobs.js'")){console.log("ALREADY")}else{
  const m=/^import \{[^}]*\} from '\.\/bootstrap\.js'$/m.exec(s);
  if(!m){console.log("NO_IMPORT_LINE")}else{
    s=s.replace(m[0], "import { listJobs } from './jobs.js'\n" + m[0]);
    fs.writeFileSync(p,s);
    console.log("JOBS_IMPORT_ADDED");
  }
}
