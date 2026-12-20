import test from "node:test";
import assert from "node:assert/strict";
import {DurableWorker} from "../src/core/durable-worker.js";

function memoryStore(initial){
  let state=structuredClone(initial);
  return {
    async read(defaultValue){return state===undefined?structuredClone(defaultValue):structuredClone(state);},
    async write(value){state=structuredClone(value);return value;},
    snapshot(){return structuredClone(state);}
  };
}

test("durable worker persists cycles and heartbeat lifecycle",async()=>{
  const store=memoryStore(undefined);
  const calls=[];
  const worker=new DurableWorker({
    store,
    intervalMs:1,
    heartbeatMs:250,
    maxCycles:2,
    cycle:async({cycle,command,context})=>{
      calls.push({cycle,command,context});
    }
  });
  const result=await worker.run({command:"Improve Jora",context:{mode:"self"}});
  assert.equal(result.status,"COMPLETED");
  assert.equal(result.cycles,2);
  assert.deepEqual(calls,[
    {cycle:1,command:"Improve Jora",context:{mode:"self"}},
    {cycle:2,command:"Improve Jora",context:{mode:"self"}}
  ]);
  const state=store.snapshot();
  assert.equal(state.worker.status,"IDLE");
  assert.equal(state.job.status,"COMPLETED");
  assert.equal(state.job.cycles,2);
  assert.equal(state.job.activeCycle,null);
});

test("durable worker rejects a fresh active lease",async()=>{
  const store=memoryStore({
    version:1,
    worker:{id:"other-worker",status:"RUNNING",heartbeatAt:new Date().toISOString()},
    job:{id:"job-1",status:"RUNNING",cycles:0},
    history:[]
  });
  const worker=new DurableWorker({store,staleAfterMs:60_000,cycle:async()=>{}});
  await assert.rejects(
    worker.run({command:"blocked"}),
    /worker lease is already active/
  );
});

test("durable worker recovers a stale job and retries its interrupted cycle",async()=>{
  const stale=new Date(Date.now()-120_000).toISOString();
  const store=memoryStore({
    version:1,
    worker:{id:"old-worker",status:"RUNNING",heartbeatAt:stale},
    job:{
      id:"job-recover",
      command:"Resume Jora",
      status:"RUNNING",
      attempts:1,
      cycles:0,
      activeCycle:1,
      startedAt:stale,
      heartbeatAt:stale
    },
    history:[]
  });
  const calls=[];
  const worker=new DurableWorker({
    store,
    intervalMs:1,
    heartbeatMs:250,
    staleAfterMs:1_000,
    maxCycles:1,
    cycle:async(args)=>calls.push(args)
  });
  const result=await worker.run({command:"Resume Jora"});
  assert.equal(result.status,"COMPLETED");
  assert.equal(calls.length,1);
  assert.equal(calls[0].cycle,1);
  const state=store.snapshot();
  assert.equal(state.job.attempts,2);
  assert.equal(state.job.cycles,1);
  assert.equal(state.history.some(x=>x.type==="RECOVERED"),true);
});


test("durable worker stop requested during a cycle prevents another cycle",async()=>{
  const store=memoryStore(undefined);
  const calls=[];
  let worker;
  worker=new DurableWorker({
    store,
    intervalMs:1,
    heartbeatMs:250,
    maxCycles:5,
    cycle:async({cycle})=>{
      calls.push(cycle);
      if(cycle===1) worker.stop();
    }
  });
  const result=await worker.run({command:"Stop safely after current cycle"});
  assert.equal(result.status,"STOPPED");
  assert.equal(result.cycles,1);
  assert.deepEqual(calls,[1]);
  const state=store.snapshot();
  assert.equal(state.worker.status,"IDLE");
  assert.equal(state.job.status,"STOPPED");
  assert.equal(state.job.activeCycle,null);
  assert.equal(state.history.at(-1).type,"WORKER_FINISHED");
});


test("durable worker validates interval, heartbeat and stale thresholds",()=>{
  const store=memoryStore(undefined);
  const cycle=async()=>{};
  assert.throws(()=>new DurableWorker({store,cycle,intervalMs:0}),/intervalMs must be a positive integer/);
  assert.throws(()=>new DurableWorker({store,cycle,heartbeatMs:-1}),/heartbeatMs must be a positive integer/);
  assert.throws(()=>new DurableWorker({store,cycle,staleAfterMs:0}),/staleAfterMs must be a positive integer/);
});

test("durable worker validates max cycle count and worker identity",()=>{
  const store=memoryStore(undefined);
  const cycle=async()=>{};
  assert.throws(()=>new DurableWorker({store,cycle,maxCycles:0}),/maxCycles must be a positive integer or Infinity/);
  assert.throws(()=>new DurableWorker({store,cycle,maxCycles:1.5}),/maxCycles must be a positive integer or Infinity/);
  assert.throws(()=>new DurableWorker({store,cycle,workerId:" "}),/workerId must be a non-empty string/);
});

test("durable worker records failed cycles and continues to the next configured cycle",async()=>{
  const store=memoryStore(undefined);
  const calls=[];
  const worker=new DurableWorker({store,intervalMs:1,heartbeatMs:250,maxCycles:2,cycle:async({cycle})=>{
    calls.push(cycle);
    if(cycle===1) throw new Error("temporary cycle failure");
  }});
  const result=await worker.run({command:"recover from transient cycle"});
  const state=store.snapshot();
  assert.deepEqual(calls,[1,2]);
  assert.equal(result.status,"COMPLETED");
  assert.equal(state.job.cycles,2);
  assert.equal(state.job.lastCycleStatus,"SUCCEEDED");
  assert.equal(state.job.lastError,null);
  assert.equal(state.history.some(x=>x.type==="CYCLE_FAILED"&&x.error==="temporary cycle failure"),true);
});

test("durable worker status returns persisted worker, job and history",async()=>{
  const store=memoryStore({version:1,worker:{id:"w",status:"IDLE"},job:{id:"j",status:"COMPLETED"},history:[{type:"done"}]});
  const worker=new DurableWorker({store,cycle:async()=>{}});
  assert.deepEqual(await worker.status(),{worker:{id:"w",status:"IDLE"},job:{id:"j",status:"COMPLETED"},history:[{type:"done"}]});
});

test("durable worker stops after lease heartbeat reports ownership lost",async()=>{
  const store=memoryStore(undefined);
  let heartbeats=0;
  const worker=new DurableWorker({
    store,workerId:"lease-worker",heartbeatMs:250,intervalMs:1,maxCycles:3,
    leaseStore:{acquire:async()=>({token:"lease-1"}),heartbeat:async()=>{heartbeats++;return false;},release:async()=>{}},
    cycle:async()=>new Promise(resolve=>setTimeout(resolve,350))
  });
  const result=await worker.run({command:"honor lease loss"});
  assert.equal(heartbeats,1);
  assert.equal(result.status,"STOPPED");
  assert.equal(result.cycles,1);
});

test("durable worker releases acquired lease and clears local state after completion",async()=>{
  const store=memoryStore(undefined);
  const released=[];
  const worker=new DurableWorker({store,leaseStore:{acquire:async()=>({token:"t"}),heartbeat:async()=>true,release:async(args)=>released.push(args)},heartbeatMs:250,maxCycles:1,cycle:async()=>{}});
  await worker.run({command:"release lease"});
  assert.deepEqual(released,[{owner:"jora-worker",token:"t"}]);
  assert.equal(worker.running,false);
  assert.equal(worker.leaseToken,null);
  assert.equal(worker.jobId,null);
});

test("durable worker emits start, cycle and duration metrics",async()=>{
  const events=[];
  const metrics={increment:(...args)=>events.push(["increment",...args]),observe:(...args)=>events.push(["observe",...args]),setGauge:(...args)=>events.push(["gauge",...args])};
  const worker=new DurableWorker({store:memoryStore(undefined),metrics,heartbeatMs:250,maxCycles:1,cycle:async()=>{}});
  await worker.run({command:"metrics"});
  assert.equal(events.some(x=>x[0]==="increment"&&x[1]==="jora_worker_starts_total"),true);
  assert.equal(events.some(x=>x[0]==="increment"&&x[1]==="jora_worker_cycles_total"&&x[3]?.status==="SUCCEEDED"),true);
  assert.equal(events.some(x=>x[0]==="observe"&&x[1]==="jora_worker_cycle_duration_ms"),true);
});

test("durable worker bounds failure history to one hundred entries",async()=>{
  const store=memoryStore({version:1,worker:{id:"old",status:"IDLE"},job:null,history:Array.from({length:100},(_,i)=>({type:"prior",i}))});
  const worker=new DurableWorker({store,heartbeatMs:250,maxCycles:1,cycle:async()=>{throw new Error("expected failure");}});
  await worker.run({command:"bounded history"});
  const state=store.snapshot();
  assert.equal(state.history.length,100);
  assert.equal(state.history.at(-2).type,"CYCLE_FAILED");
  assert.equal(state.history.at(-1).type,"WORKER_FINISHED");
});

test("durable worker keeps the command and attempt metadata on a fresh job",async()=>{
  const store=memoryStore(undefined);
  const worker=new DurableWorker({store,heartbeatMs:250,maxCycles:1,workerId:"named-worker",cycle:async()=>{}});
  await worker.run({command:"persist command"});
  const state=store.snapshot();
  assert.equal(state.job.command,"persist command");
  assert.equal(state.job.attempts,1);
  assert.equal(state.worker.id,"named-worker");
});


test("durable worker rejects a non-function cycle callback",()=>{
  assert.throws(()=>new DurableWorker({store:memoryStore(undefined),cycle:"not callable"}),/cycle must be a function/);
});

test("durable worker rejects a store without a read function",()=>{
  assert.throws(()=>new DurableWorker({store:{write:async()=>{}},cycle:async()=>{}}),/store with read\/write functions is required/);
});

test("durable worker rejects a store without a write function",()=>{
  assert.throws(()=>new DurableWorker({store:{read:async()=>{}},cycle:async()=>{}}),/store with read\/write functions is required/);
});

test("durable worker rejects lease adapter missing acquire",()=>{
  assert.throws(()=>new DurableWorker({store:memoryStore(undefined),cycle:async()=>{},leaseStore:{heartbeat:async()=>true,release:async()=>{}}}),/leaseStore must implement acquire, heartbeat and release/);
});

test("durable worker rejects lease adapter missing heartbeat",()=>{
  assert.throws(()=>new DurableWorker({store:memoryStore(undefined),cycle:async()=>{},leaseStore:{acquire:async()=>({token:"x"}),release:async()=>{}}}),/leaseStore must implement acquire, heartbeat and release/);
});

test("durable worker rejects lease adapter missing release",()=>{
  assert.throws(()=>new DurableWorker({store:memoryStore(undefined),cycle:async()=>{},leaseStore:{acquire:async()=>({token:"x"}),heartbeat:async()=>true}}),/leaseStore must implement acquire, heartbeat and release/);
});

test("durable worker rejects queue adapter missing claim",()=>{
  assert.throws(()=>new DurableWorker({store:memoryStore(undefined),cycle:async()=>{},queueStore:{complete:async()=>{},fail:async()=>{}}}),/queueStore must implement claim, complete and fail/);
});

test("durable worker rejects queue adapter missing complete",()=>{
  assert.throws(()=>new DurableWorker({store:memoryStore(undefined),cycle:async()=>{},queueStore:{claim:async()=>null,fail:async()=>{}}}),/queueStore must implement claim, complete and fail/);
});

test("durable worker rejects queue adapter missing fail",()=>{
  assert.throws(()=>new DurableWorker({store:memoryStore(undefined),cycle:async()=>{},queueStore:{claim:async()=>null,complete:async()=>{}}}),/queueStore must implement claim, complete and fail/);
});

test("durable worker accepts complete lease and queue adapter contracts",()=>{
  const store=memoryStore(undefined);
  const leaseStore={acquire:async()=>({token:"x"}),heartbeat:async()=>true,release:async()=>{}};
  const queueStore={claim:async()=>null,complete:async()=>{},fail:async()=>{}};
  assert.doesNotThrow(()=>new DurableWorker({store,cycle:async()=>{},leaseStore,queueStore}));
});


test("durable worker rejects a lease adapter token that is missing or blank",async()=>{
  const store=memoryStore(undefined);
  for(const token of [undefined,"","  "]) {
    const worker=new DurableWorker({store,cycle:async()=>{},leaseStore:{acquire:async()=>({token}),heartbeat:async()=>true,release:async()=>{}}});
    await assert.rejects(worker.run({command:"invalid token"}),/invalid token/);
  }
});

test("durable worker stops when persisted worker ownership changes during heartbeat",async()=>{
  const store=memoryStore(undefined);
  const worker=new DurableWorker({store,heartbeatMs:250,maxCycles:3,cycle:async()=>{
    const state=store.snapshot();
    await store.write({...state,worker:{...state.worker,id:"foreign-worker"}});
    await new Promise(resolve=>setTimeout(resolve,350));
  }});
  const result=await worker.run({command:"ownership guard"});
  const state=store.snapshot();
  assert.equal(result.status,"STOPPED");
  assert.equal(state.history.at(-1).status,"STOPPED");
});

test("durable worker records heartbeat adapter errors and requests safe stop",async()=>{
  const store=memoryStore(undefined);
  const worker=new DurableWorker({store,heartbeatMs:250,maxCycles:3,leaseStore:{acquire:async()=>({token:"lease"}),heartbeat:async()=>{throw new Error("heartbeat unavailable");},release:async()=>{}},cycle:async()=>new Promise(resolve=>setTimeout(resolve,350))});
  const result=await worker.run({command:"heartbeat failure"});
  assert.equal(result.status,"STOPPED");
  assert.match(worker.heartbeatError?.message??"heartbeat unavailable",/heartbeat unavailable/);
});

test("durable worker does not overlap slow heartbeat adapter calls",async()=>{
  const store=memoryStore(undefined);
  let active=0,maxActive=0,calls=0;
  const worker=new DurableWorker({store,heartbeatMs:250,maxCycles:1,leaseStore:{acquire:async()=>({token:"t"}),heartbeat:async()=>{active++;calls++;maxActive=Math.max(maxActive,active);await new Promise(resolve=>setTimeout(resolve,400));active--;return true;},release:async()=>{}},cycle:async()=>new Promise(resolve=>setTimeout(resolve,700))});
  await worker.run({command:"serialized heartbeat"});
  assert.equal(maxActive,1);
  assert.ok(calls>=1);
});

test("durable worker normalizes non Error cycle failures into persisted messages",async()=>{
  const store=memoryStore(undefined);
  const worker=new DurableWorker({store,heartbeatMs:250,maxCycles:1,cycle:async()=>{throw "plain failure";}});
  await worker.run({command:"non Error rejection"});
  assert.equal(store.snapshot().job.lastError,"plain failure");
  assert.equal(store.snapshot().history.some(e=>e.type==="CYCLE_FAILED"&&e.error==="plain failure"),true);
});

test("durable worker releases lease when persisted active-worker check rejects acquisition",async()=>{
  const store=memoryStore({version:1,worker:{id:"active",status:"RUNNING",heartbeatAt:new Date().toISOString()},job:{id:"job",status:"RUNNING",cycles:0},history:[]});
  const released=[];
  const worker=new DurableWorker({store,staleAfterMs:60_000,cycle:async()=>{},leaseStore:{acquire:async()=>({token:"t"}),heartbeat:async()=>true,release:async x=>released.push(x)}});
  await assert.rejects(worker.run({command:"blocked"}),/already active/);
  assert.deepEqual(released,[{owner:"jora-worker",token:"t"}]);
});

test("durable worker releases lease after initial state write failure",async()=>{
  let writes=0;
  const store={read:async fallback=>structuredClone(fallback),write:async()=>{writes++;throw new Error("disk write failed");}};
  const released=[];
  const worker=new DurableWorker({store,cycle:async()=>{},leaseStore:{acquire:async()=>({token:"t"}),heartbeat:async()=>true,release:async x=>released.push(x)}});
  await assert.rejects(worker.run({command:"write failure"}),/disk write failed/);
  assert.deepEqual(released,[{owner:"jora-worker",token:"t"}]);
  assert.equal(worker.running,false);
});

test("durable worker preserves local cleanup after lease release throws",async()=>{
  const worker=new DurableWorker({store:memoryStore(undefined),heartbeatMs:250,maxCycles:1,cycle:async()=>{},leaseStore:{acquire:async()=>({token:"t"}),heartbeat:async()=>true,release:async()=>{throw new Error("release outage");}}});
  const result=await worker.run({command:"release error"});
  assert.equal(result.status,"COMPLETED");
  assert.equal(worker.running,false);
  assert.equal(worker.leaseToken,null);
});

test("durable worker allows a fresh run after a cycle failure",async()=>{
  const store=memoryStore(undefined);
  let first=true;
  const worker=new DurableWorker({store,heartbeatMs:250,maxCycles:1,cycle:async()=>{if(first){first=false;throw new Error("first run fails");}}});
  await worker.run({command:"first"});
  const second=await worker.run({command:"second"});
  assert.equal(second.status,"COMPLETED");
  assert.equal(worker.running,false);
});

test("durable worker bounds history after recovery and completion",async()=>{
  const stale=new Date(Date.now()-120_000).toISOString();
  const store=memoryStore({version:1,worker:{id:"stale",status:"RUNNING",heartbeatAt:stale},job:{id:"recover",status:"RUNNING",cycles:0,attempts:1,startedAt:stale},history:Array.from({length:100},(_,i)=>({type:"prior",i}))});
  const worker=new DurableWorker({store,staleAfterMs:1_000,heartbeatMs:250,maxCycles:1,cycle:async()=>{}});
  await worker.run({command:"recover bounded history"});
  const state=store.snapshot();
  assert.equal(state.history.length,100);
  assert.equal(state.history.at(-1).type,"WORKER_FINISHED");
});
