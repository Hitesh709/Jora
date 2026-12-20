import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,readFile,stat} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {JsonStore} from "../src/core/json-store.js";
import {PersistentExecutionStore} from "../src/core/persistent-execution-store.js";

test("PersistentExecutionStore does not persist generated source files in execution history",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"jora-execution-store-"));
  const file=join(dir,"executions.json");
  const store=new PersistentExecutionStore({store:new JsonStore({file}),maxRecords:10});
  const created=await store.create({taskId:"task-1",agentId:"jora-master",input:{command:"Build image viewer",tenantId:"default"}});
  const hugeResult={
    status:"PROMOTED",
    files:Array.from({length:20},(_,i)=>({path:"src/file-"+i+".js",content:"x".repeat(500000)})),
    candidate:{project:{files:[{path:"src/index.html",content:"x".repeat(500000)}]}}
  };
  await store.finish(created.id,"PROMOTED",hugeResult);
  const saved=JSON.parse(await readFile(file,"utf8"));
  assert.equal(saved.executions.length,1);
  assert.equal(saved.executions[0].result.files,undefined);
  assert.equal(saved.executions[0].result.candidate,undefined);
  const size=(await stat(file)).size;
  assert.ok(size<20000,"execution state unexpectedly large: "+size+" bytes");
});


test("PersistentExecutionStore restores an execution by request task id",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"jora-execution-store-task-"));
  const file=join(dir,"executions.json");
  const store=new PersistentExecutionStore({store:new JsonStore({file}),maxRecords:10});
  const created=await store.create({taskId:"request-42",agentId:"jora-master",input:{command:"Build a racing game"}});
  await store.finish(created.id,"SUCCEEDED",{status:"SUCCEEDED",version:"v1"});
  const restored=await store.getByTaskId("request-42");
  assert.equal(restored?.id,created.id);
  assert.equal(restored?.taskId,"request-42");
  assert.equal(restored?.status,"SUCCEEDED");
});


test("PersistentExecutionStore accepts only terminal statuses and cannot overwrite them",async()=>{const dir=await mkdtemp(join(tmpdir(),"jora-execution-terminal-"));const store=new PersistentExecutionStore({store:new JsonStore({file:join(dir,"executions.json")})});const e=await store.create({taskId:"t",agentId:"a",input:{}});await assert.rejects(()=>store.finish(e.id,"RUNNING"),/invalid terminal execution status/);await store.finish(e.id,"SUCCEEDED",{ok:true});await assert.rejects(()=>store.finish(e.id,"FAILED",{ok:false}),/already terminal/);assert.equal((await store.get(e.id)).status,"SUCCEEDED");});


test("PersistentExecutionStore concurrent creates do not lose records",async()=>{const dir=await mkdtemp(join(tmpdir(),"jora-execution-concurrent-"));const file=join(dir,"executions.json");const stores=Array.from({length:4},()=>new PersistentExecutionStore({store:new JsonStore({file}),maxRecords:100}));const records=await Promise.all(Array.from({length:40},(_,i)=>stores[i%stores.length].create({taskId:"task-"+i,agentId:"agent",input:{command:"run"}})));const persisted=JSON.parse(await readFile(file,"utf8"));assert.equal(persisted.executions.length,40);assert.equal(new Set(persisted.executions.map(x=>x.id)).size,40);assert.ok(records.every(x=>persisted.executions.some(y=>y.id===x.id)));});


test("PersistentExecutionStore terminal statuses cannot be overwritten",async()=>{const dir=await mkdtemp(join(tmpdir(),"jora-exec-terminal-"));const store=new PersistentExecutionStore({store:new JsonStore({file:join(dir,"executions.json")})});const e=await store.create({taskId:"terminal-test",agentId:"jora",input:{command:"test"}});await assert.rejects(()=>store.finish(e.id,"RUNNING"),/invalid terminal execution status/);await store.finish(e.id,"SUCCEEDED",{ok:true});await assert.rejects(()=>store.finish(e.id,"FAILED",{ok:false}),/already terminal/);assert.equal((await store.get(e.id)).status,"SUCCEEDED");});

test("PersistentExecutionStore concurrent creates do not lose rows",async()=>{const dir=await mkdtemp(join(tmpdir(),"jora-exec-race-"));const file=join(dir,"executions.json");const stores=Array.from({length:4},()=>new PersistentExecutionStore({store:new JsonStore({file}),maxRecords:100}));const rows=await Promise.all(Array.from({length:32},(_,i)=>stores[i%4].create({taskId:"task-"+i,agentId:"agent",input:{command:"test"}})));const db=JSON.parse(await readFile(file,"utf8"));assert.equal(db.executions.length,32);assert.equal(new Set(db.executions.map(x=>x.id)).size,32);assert.ok(rows.every(x=>db.executions.some(y=>y.id===x.id)));});
