import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {Pool} from "pg";
import {createPostgresTaskQueue} from "../src/core/postgres-task-queue.js";
import {PostgresExecutionStore} from "../src/core/postgres-execution-store.js";
import {PostgresProjectStateStore} from "../src/core/postgres-project-state-store.js";

const connectionString=process.env.DATABASE_URL;
test("PostgreSQL queue persists jobs and prevents duplicate concurrent claims", {skip:!connectionString}, async()=>{
  const namespace="ci_"+randomUUID();
  const queue=await createPostgresTaskQueue({connectionString,namespace,leaseMs:5000,maxConnections:8});
  try {
    const job=await queue.enqueue({command:"integration job",context:{durable:true},maxAttempts:2});
    assert.equal((await queue.get(job.id)).status,"QUEUED");
    const claims=await Promise.all(Array.from({length:8},(_,i)=>queue.claim({workerId:"worker-"+i})));
    const active=claims.filter(Boolean);
    assert.equal(active.length,1,"one queued job must be claimed by only one worker");
    assert.equal(active[0].id,job.id);
    const done=await queue.complete({id:job.id,workerId:active[0].locked_by,leaseToken:active[0].lease_token,result:{verified:true}});
    assert.equal(done.status,"SUCCEEDED");
    assert.deepEqual((await queue.get(job.id)).result,{verified:true});
  } finally {
    await queue.pool.query("DELETE FROM jora_jobs WHERE namespace=$1",[namespace]);
    await queue.close();
  }
});

test("PostgreSQL queue enforces lease ownership and retries failed jobs", {skip:!connectionString}, async()=>{
  const namespace="ci_"+randomUUID();
  const queue=await createPostgresTaskQueue({connectionString,namespace,leaseMs:5000,maxConnections:4});
  try {
    const job=await queue.enqueue({command:"retry integration",maxAttempts:2,backoffMs:0});
    const first=await queue.claim({workerId:"owner-1"});
    await assert.rejects(()=>queue.complete({id:job.id,workerId:"wrong-worker",leaseToken:first.lease_token}),/lease is not owned/);
    const failed=await queue.fail({id:job.id,workerId:"owner-1",leaseToken:first.lease_token,error:"temporary",retry:true});
    assert.equal(failed.status,"QUEUED");
    const second=await queue.claim({workerId:"owner-2"});
    assert.equal(second.id,job.id);
    assert.equal(second.attempts,2);
    const dead=await queue.fail({id:job.id,workerId:"owner-2",leaseToken:second.lease_token,error:"final",retry:true});
    assert.equal(dead.status,"DEAD_LETTER");
    assert.equal((await queue.get(job.id)).status,"DEAD_LETTER");
  } finally {
    await queue.pool.query("DELETE FROM jora_jobs WHERE namespace=$1",[namespace]);
    await queue.close();
  }
});


test("PostgreSQL queue namespace isolates job visibility and claims", {skip:!connectionString}, async()=>{const ns="ci_"+randomUUID();const a=await createPostgresTaskQueue({connectionString,namespace:ns+"_a"});const b=await createPostgresTaskQueue({connectionString,namespace:ns+"_b"});try{const job=await a.enqueue({command:"private namespace job"});assert.equal(await b.get(job.id),null);assert.equal(await b.claim({workerId:"b"}),null);assert.equal((await a.get(job.id)).status,"QUEUED");}finally{await a.pool.query("DELETE FROM jora_jobs WHERE namespace LIKE $1",[ns+"%"]);await a.close();await b.close();}});

test("PostgreSQL expired worker lease is recovered with bounded retry", {skip:!connectionString}, async()=>{const namespace="ci_"+randomUUID();const queue=await createPostgresTaskQueue({connectionString,namespace,leaseMs:1000});try{const job=await queue.enqueue({command:"crash recovery",maxAttempts:2,backoffMs:0});const claimed=await queue.claim({workerId:"crashed-worker"});assert.equal(claimed.id,job.id);await queue.pool.query("UPDATE jora_jobs SET locked_until=NOW()-INTERVAL '1 second' WHERE namespace=$1 AND id=$2",[namespace,job.id]);assert.equal(await queue.recoverExpired(),1);const retry=await queue.claim({workerId:"recovery-worker"});assert.equal(retry.id,job.id);assert.equal(retry.attempts,2);}finally{await queue.pool.query("DELETE FROM jora_jobs WHERE namespace=$1",[namespace]);await queue.close();}});

test("PostgreSQL execution records remain tenant scoped", {skip:!connectionString}, async()=>{const namespace="ci_"+randomUUID();const a=new PostgresExecutionStore({pool:new Pool({connectionString,max:2}),namespace:namespace+"_a"});const bPool=new Pool({connectionString,max:2});const b=new PostgresExecutionStore({pool:bPool,namespace:namespace+"_b"});try{const e=await a.create({taskId:"scoped"});assert.equal(await b.get(e.id),undefined);assert.equal((await a.get(e.id)).taskId,"scoped");}finally{await a.pool.query("DELETE FROM jora_executions WHERE namespace LIKE $1",[namespace+"%"]);await a.close();await b.close();}});

test("PostgreSQL execution trace keeps newest events in chronological order", {skip:!connectionString}, async()=>{const namespace="ci_"+randomUUID();const pool=new Pool({connectionString,max:2});const store=new PostgresExecutionStore({pool,namespace,maxTraceEvents:2});try{const e=await store.create();await store.append(e.id,{seq:1});await store.append(e.id,{seq:2});await store.append(e.id,{seq:3});assert.deepEqual((await store.get(e.id)).trace,[{seq:2},{seq:3}]);}finally{await pool.query("DELETE FROM jora_executions WHERE namespace=$1",[namespace]);await store.close();}});

test("PostgreSQL project state retention is namespace scoped", {skip:!connectionString}, async()=>{const namespace="ci_"+randomUUID();const pool=new (await import("pg")).Pool({connectionString,max:2});const store=new PostgresProjectStateStore({pool,namespace,maxRecords:20});try{for(let i=0;i<22;i++)await store.save("project-"+i,{project:"project-"+i,status:"active"});assert.equal((await store.list({limit:50})).length,20);assert.equal(await store.get("project-0"),undefined);}finally{await pool.query("DELETE FROM jora_project_states WHERE namespace=$1",[namespace]);await store.close();}});
