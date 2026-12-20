import test from "node:test";
import assert from "node:assert/strict";
import {createPostgresTaskQueue} from "../src/core/postgres-task-queue.js";

const connectionString=process.env.DATABASE_URL;
test("PostgreSQL queue persists jobs and prevents duplicate concurrent claims", {skip:!connectionString}, async()=>{
  const namespace="ci_"+crypto.randomUUID();
  const queue=await createPostgresTaskQueue({connectionString,namespace,leaseMs:5000,maxConnections:8});
  try {
    const job=await queue.enqueue({command:"integration job",context:{durable:true},maxAttempts:2});
    assert.equal((await queue.get(job.id)).status,"QUEUED");
    const claims=await Promise.all(Array.from({length:8},(_,i)=>queue.claim({workerId:"worker-"+i})));
    const active=claims.filter(Boolean);
    assert.equal(active.length,1,"one queued job must be claimed by only one worker");
    assert.equal(active[0].id,job.id);
    const done=await queue.complete({id:job.id,workerId:active[0].locked_by,result:{verified:true}});
    assert.equal(done.status,"SUCCEEDED");
    assert.deepEqual((await queue.get(job.id)).result,{verified:true});
  } finally {
    await queue.pool.query("DELETE FROM jora_jobs WHERE namespace=$1",[namespace]);
    await queue.close();
  }
});

test("PostgreSQL queue enforces lease ownership and retries failed jobs", {skip:!connectionString}, async()=>{
  const namespace="ci_"+crypto.randomUUID();
  const queue=await createPostgresTaskQueue({connectionString,namespace,leaseMs:5000,maxConnections:4});
  try {
    const job=await queue.enqueue({command:"retry integration",maxAttempts:2,backoffMs:0});
    const first=await queue.claim({workerId:"owner-1"});
    await assert.rejects(()=>queue.complete({id:job.id,workerId:"wrong-worker"}),/lease is not owned/);
    const failed=await queue.fail({id:job.id,workerId:"owner-1",error:"temporary",retry:true});
    assert.equal(failed.status,"QUEUED");
    const second=await queue.claim({workerId:"owner-2"});
    assert.equal(second.id,job.id);
    assert.equal(second.attempts,2);
    const dead=await queue.fail({id:job.id,workerId:"owner-2",error:"final",retry:true});
    assert.equal(dead.status,"DEAD_LETTER");
    assert.equal((await queue.get(job.id)).status,"DEAD_LETTER");
  } finally {
    await queue.pool.query("DELETE FROM jora_jobs WHERE namespace=$1",[namespace]);
    await queue.close();
  }
});
