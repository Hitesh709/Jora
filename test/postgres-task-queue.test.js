import test from "node:test";
import assert from "node:assert/strict";
import {PostgresTaskQueue,createPostgresTaskQueue} from "../src/core/postgres-task-queue.js";

function fakePool(){
  const jobs=[];
  return {
    jobs,
    async query(sql,p=[]){
      if(sql.includes("CREATE TABLE")||sql.includes("CREATE INDEX")||sql.includes("ALTER TABLE")) return {rows:[],rowCount:0};
      if(sql.startsWith("INSERT INTO jora_jobs")){
        if(p[8]){const existing=jobs.find(x=>x.namespace===p[1]&&x.idempotency_key===p[8]);if(existing)return {rows:[],rowCount:0};}
        const row={id:p[0],namespace:p[1],command:p[2],constraints:JSON.parse(p[3]),context:JSON.parse(p[4]),status:"QUEUED",attempts:0,idempotency_key:p[8]??null};
        jobs.push(row);return {rows:[row],rowCount:1};
      }
      if(sql.includes("UPDATE jora_jobs SET")&&sql.includes("locked_until<NOW()")){this.lastRecoverySql=sql;return {rows:[],rowCount:0};}
      if(sql.includes("UPDATE jora_jobs j")){
        const row=jobs.find(x=>x.namespace===p[0]&&x.status==="QUEUED");
        if(!row)return {rows:[],rowCount:0};
        row.status="RUNNING";row.attempts++;row.locked_by=p[1];row.lease_token=p[3];return {rows:[{...row}],rowCount:1};
      }
      if(sql.startsWith("UPDATE jora_jobs SET status='SUCCEEDED'")){
        const row=jobs.find(x=>x.id===p[0]&&x.locked_by===p[1]&&x.lease_token===p[4]);
        if(!row)return {rows:[],rowCount:0};
        row.status="SUCCEEDED";row.result=JSON.parse(p[2]);row.locked_by=null;row.lease_token=null;return {rows:[row],rowCount:1};
      }
      if(sql.startsWith("UPDATE jora_jobs SET")&&sql.includes("status=CASE")){const row=jobs.find(x=>x.id===p[0]&&x.locked_by===p[1]&&x.lease_token===p[5]&&x.status==="RUNNING");if(!row)return {rows:[],rowCount:0};row.status=p[2]&&row.attempts<3?"QUEUED":"DEAD_LETTER";row.error=p[3];row.locked_by=null;row.lease_token=null;return {rows:[row],rowCount:1};}
      if(sql.startsWith("UPDATE jora_jobs SET status=$3")){
        const row=jobs.find(x=>x.id===p[0]&&x.locked_by===p[1]);
        if(!row)return {rows:[],rowCount:0};
        row.status=p[2];row.error=p[3];row.locked_by=null;return {rows:[row],rowCount:1};
      }
      if(sql.startsWith("SELECT * FROM jora_jobs WHERE namespace=$1 AND idempotency_key=$2")){const row=jobs.find(x=>x.namespace===p[0]&&x.idempotency_key===p[1]);return {rows:row?[row]:[],rowCount:row?1:0};}
      if(sql.startsWith("SELECT * FROM jora_jobs WHERE namespace=$1 AND id=$2")){
        const row=jobs.find(x=>x.namespace===p[0]&&x.id===p[1]);return {rows:row?[row]:[],rowCount:row?1:0};
      }
      throw new Error("unexpected SQL");
    }
  };
}
test("queue enqueues, claims and completes jobs",async()=>{
  const q=new PostgresTaskQueue({pool:fakePool()});
  const job=await q.enqueue({command:"Build agent"});
  assert.equal(job.status,"QUEUED");
  const claimed=await q.claim({workerId:"node-a"});
  assert.equal(claimed.id,job.id);
  assert.equal(claimed.status,"RUNNING");
  const done=await q.complete({id:job.id,workerId:"node-a",leaseToken:claimed.lease_token,result:{ok:true}});
  assert.equal(done.status,"SUCCEEDED");
  assert.deepEqual((await q.get(job.id)).result,{ok:true});
});

test("queue rejects invalid command and retry policy before insert",async()=>{const q=new PostgresTaskQueue({pool:fakePool()});await assert.rejects(()=>q.enqueue({command:""}),/non-empty string/);await assert.rejects(()=>q.enqueue({command:"build",maxAttempts:0}),/maxAttempts/);await assert.rejects(()=>q.enqueue({command:"build",backoffMs:-1}),/backoffMs/);await assert.rejects(()=>q.enqueue({command:"build",context:[]}),/objects/);});
test("queue requires a non-empty worker id",async()=>{const q=new PostgresTaskQueue({pool:fakePool()});await assert.rejects(()=>q.claim({workerId:" "}),/non-empty string/);});

test("queue rejects unsafe lease duration and namespace",()=>{const pool=fakePool();assert.throws(()=>new PostgresTaskQueue({pool,leaseMs:25}),/leaseMs must be an integer/);assert.throws(()=>new PostgresTaskQueue({pool,leaseMs:1000,namespace:" "}),/namespace must be a non-empty string/);});

test("queue validates completion and failure inputs",async()=>{const q=new PostgresTaskQueue({pool:fakePool()});await assert.rejects(()=>q.complete({id:" ",workerId:"w"}),/job id is required/);await assert.rejects(()=>q.complete({id:"id",workerId:"w",leaseToken:"token",result:[]}),/result must be an object/);await assert.rejects(()=>q.fail({id:"id",workerId:"w",leaseToken:"token",retry:"yes"}),/retry must be a boolean/);await assert.rejects(()=>q.fail({id:"id",workerId:"w",leaseToken:"token",error:{message:"bad"}}),/error must be a string/);});

test("queue list rejects invalid limits and statuses",async()=>{const q=new PostgresTaskQueue({pool:fakePool()});await assert.rejects(()=>q.list({limit:1.5}),/limit must be an integer/);await assert.rejects(()=>q.list({limit:201}),/limit must be an integer/);await assert.rejects(()=>q.list({status:"UNKNOWN"}),/invalid job status/);});

test("expired worker recovery applies retry budget and exponential backoff",async()=>{const pool=fakePool();const q=new PostgresTaskQueue({pool});await q.recoverExpired();const sql=pool.lastRecoverySql;assert.match(sql,/attempts >= max_attempts THEN 'DEAD_LETTER'/);assert.match(sql,/POWER\(2,GREATEST\(attempts-1,0\)\)/);assert.match(sql,/locked_until<NOW\(\)/);});

test("queue lookup rejects blank or non-string job identifiers",async()=>{const q=new PostgresTaskQueue({pool:fakePool()});await assert.rejects(()=>q.get(" "),/job id must be a non-empty string/);await assert.rejects(()=>q.get(null),/job id must be a non-empty string/);});

test("queue trims namespace whitespace after validating it",()=>{const q=new PostgresTaskQueue({pool:fakePool(),namespace:"  tenant-a  "});assert.equal(q.namespace,"tenant-a");});

test("queue trims command whitespace before storing",async()=>{const q=new PostgresTaskQueue({pool:fakePool()});const j=await q.enqueue({command:"  run build  "});assert.equal(j.command,"run build");});

test("queue trims worker identifiers consistently",async()=>{const q=new PostgresTaskQueue({pool:fakePool()});const j=await q.enqueue({command:"x"});const claimed=await q.claim({workerId:"  worker-a  "});assert.equal(claimed.locked_by,"worker-a");const done=await q.complete({id:j.id,workerId:"worker-a",leaseToken:claimed.lease_token,result:{ok:true}});assert.equal(done.status,"SUCCEEDED");});

test("queue initialization is shared across concurrent callers",async()=>{let creates=0;const pool={query:async(sql)=>{if(sql.includes("CREATE TABLE")){creates++;await new Promise(r=>setTimeout(r,5));}return {rows:[],rowCount:0};}};const q=new PostgresTaskQueue({pool});await Promise.all([q.initialize(),q.initialize(),q.initialize()]);assert.equal(creates,1);});

test("queue trims job ids for completion, failure and lookup",async()=>{const q=new PostgresTaskQueue({pool:fakePool()});const j=await q.enqueue({command:"x"});const claimed=await q.claim({workerId:"w"});assert.equal((await q.get(" "+j.id+" ")).id,j.id);assert.equal((await q.complete({id:" "+j.id+" ",workerId:"w",leaseToken:claimed.lease_token})).status,"SUCCEEDED");});

test("queue does not close caller-owned pools by default",async()=>{let ended=0;const q=new PostgresTaskQueue({pool:{query:async()=>({rows:[]}),end:async()=>{ended++;}}});await q.close();assert.equal(ended,0);const owned=new PostgresTaskQueue({pool:{query:async()=>({rows:[]}),end:async()=>{ended++;}},ownsPool:true});await owned.close();assert.equal(ended,1);});

test("queue close is safe when pool has no end method",async()=>{const q=new PostgresTaskQueue({pool:{query:async()=>({rows:[]})}});await assert.doesNotReject(()=>q.close());});

test("queue initialize can retry after a transient schema failure",async()=>{let calls=0;const pool={query:async(sql)=>{if(sql.includes("CREATE TABLE")&&calls++===0)throw new Error("temporary db error");return {rows:[]};}};const q=new PostgresTaskQueue({pool});await assert.rejects(()=>q.initialize(),/temporary db error/);await assert.doesNotReject(()=>q.initialize());assert.equal(q.initialized,true);});

test("queue complete rejects expired or mismatched leases",async()=>{const q=new PostgresTaskQueue({pool:fakePool()});const j=await q.enqueue({command:"x"});const claimed=await q.claim({workerId:"owner"});await assert.rejects(()=>q.complete({id:j.id,workerId:"other",leaseToken:claimed.lease_token}),/lease is not owned/);});

test("queue fail rejects expired or mismatched leases",async()=>{const q=new PostgresTaskQueue({pool:fakePool()});const j=await q.enqueue({command:"x"});const claimed=await q.claim({workerId:"owner"});await assert.rejects(()=>q.fail({id:j.id,workerId:"other",leaseToken:claimed.lease_token,error:"boom"}),/lease is not owned/);});

test("queue rejects malformed availableAt values before insert",async()=>{const q=new PostgresTaskQueue({pool:fakePool()});await assert.rejects(()=>q.enqueue({command:"run",availableAt:"not-a-date"}),/valid date/);});


test("queue rejects non-JSON job payloads and completion results",async()=>{const q=new PostgresTaskQueue({pool:fakePool()});const circular={};circular.self=circular;await assert.rejects(()=>q.enqueue({command:"run",context:circular}),/context must be JSON serializable/);const j=await q.enqueue({command:"run"});const claimed=await q.claim({workerId:"w"});await assert.rejects(()=>q.complete({id:j.id,workerId:"w",leaseToken:claimed.lease_token,result:{big:1n}}),/result must be JSON serializable/);});

test("queue factory validates max connection pool size",async()=>{await assert.rejects(()=>createPostgresTaskQueue({connectionString:"postgres://unused",maxConnections:101}),/maxConnections must be an integer/);});
test("queue requires a lease token and rejects stale tokens after reclaim",async()=>{const q=new PostgresTaskQueue({pool:fakePool()});const j=await q.enqueue({command:"fenced job"});const old=await q.claim({workerId:"same-worker"});await q.fail({id:j.id,workerId:"same-worker",leaseToken:old.lease_token,error:"retry",retry:true});const fresh=await q.claim({workerId:"same-worker"});assert.notEqual(fresh.lease_token,old.lease_token);await assert.rejects(()=>q.complete({id:j.id,workerId:"same-worker",leaseToken:old.lease_token}),/lease is not owned/);assert.equal((await q.complete({id:j.id,workerId:"same-worker",leaseToken:fresh.lease_token})).status,"SUCCEEDED");});
test("queue rejects completion without a lease fencing token",async()=>{const q=new PostgresTaskQueue({pool:fakePool()});const j=await q.enqueue({command:"fenced job"});await q.claim({workerId:"w"});await assert.rejects(()=>q.complete({id:j.id,workerId:"w"}),/leaseToken is required/);});


test("queue enqueue idempotency key returns original job instead of duplicating",async()=>{const q=new PostgresTaskQueue({pool:fakePool()});const first=await q.enqueue({command:"first command",idempotencyKey:" request-42 "});const replay=await q.enqueue({command:"different replay command",idempotencyKey:"request-42"});assert.equal(replay.id,first.id);assert.equal(replay.command,"first command");assert.equal(q.pool.jobs.length,1);});
test("queue validates idempotency key size and emptiness",async()=>{const q=new PostgresTaskQueue({pool:fakePool()});await assert.rejects(()=>q.enqueue({command:"x",idempotencyKey:" "}),/idempotencyKey/);await assert.rejects(()=>q.enqueue({command:"x",idempotencyKey:"k".repeat(201)}),/idempotencyKey/);});
