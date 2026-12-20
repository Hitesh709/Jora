import test from "node:test";
import assert from "node:assert/strict";
import {PostgresExecutionStore,createPostgresExecutionStore} from "../src/core/postgres-execution-store.js";
function fakePool(){const rows=[];return {rows,async query(sql,p=[]){
  if(sql.includes("CREATE TABLE")||sql.includes("CREATE INDEX"))return {rows:[],rowCount:0};
  if(sql.startsWith("INSERT INTO jora_executions")){const row={id:p[0],namespace:p[1],task_id:p[2],agent_id:p[3],input:JSON.parse(p[4]),status:"RUNNING",trace:[],result:null,created_at:new Date(),updated_at:new Date()};rows.push(row);return {rows:[row],rowCount:1};}
  if(sql.startsWith("UPDATE jora_executions")&&sql.includes("trace=")){const row=rows.find(x=>x.id===p[0]&&x.namespace===p[1]);if(!row)return {rows:[],rowCount:0};row.trace.push(...JSON.parse(p[2]));return {rows:[row],rowCount:1};}
  if(sql.startsWith("UPDATE jora_executions")&&sql.includes("status=$3")){const row=rows.find(x=>x.id===p[0]&&x.namespace===p[1]);if(!row||row.status!=="RUNNING")return {rows:[],rowCount:0};row.status=p[2];row.result=JSON.parse(p[3]);return {rows:[row],rowCount:1};}
  if(sql.startsWith("SELECT * FROM jora_executions WHERE namespace=$1 AND id=$2")){const row=rows.find(x=>x.namespace===p[0]&&x.id===p[1]);return {rows:row?[row]:[],rowCount:row?1:0};}
  throw new Error("unexpected SQL");
}}}
test("postgres execution store persists execution lifecycle",async()=>{const store=new PostgresExecutionStore({pool:fakePool()});const e=await store.create({taskId:"build",agentId:"master",input:{command:"x"}});await store.append(e.id,{type:"BUILD_COMPLETE"});const done=await store.finish(e.id,"PROMOTED",{version:"1"});assert.equal(done.status,"PROMOTED");assert.equal((await store.get(e.id)).trace.length,1);assert.deepEqual((await store.get(e.id)).result,{version:"1"});});

test("execution store validates trace limit and only allows supported terminal statuses",async()=>{assert.throws(()=>new PostgresExecutionStore({pool:fakePool(),maxTraceEvents:0}),/maxTraceEvents/);const store=new PostgresExecutionStore({pool:fakePool()});const e=await store.create();await assert.rejects(()=>store.finish(e.id,"RUNNING",{}),/invalid terminal execution status/);await assert.rejects(()=>store.finish(e.id,"UNKNOWN",{}),/invalid terminal execution status/);});

test("execution store rejects malformed trace events and empty execution ids",async()=>{const store=new PostgresExecutionStore({pool:fakePool()});await assert.rejects(()=>store.append(" ",{type:"X"}),/execution id/);await assert.rejects(()=>store.append("e1",null),/trace event must be an object/);await assert.rejects(()=>store.append("e1",[]),/trace event must be an object/);});

test("execution store validates task, agent, input and finish id",async()=>{const store=new PostgresExecutionStore({pool:fakePool()});await assert.rejects(()=>store.create({taskId:" "}),/taskId must be a non-empty string/);await assert.rejects(()=>store.create({agentId:" "}),/agentId must be a non-empty string/);await assert.rejects(()=>store.create({input:[]}),/input must be an object/);await assert.rejects(()=>store.finish(" ","FAILED"),/execution id is required/);});

test("execution list rejects invalid limits and status filters",async()=>{const store=new PostgresExecutionStore({pool:fakePool()});await assert.rejects(()=>store.list({limit:1.5}),/limit must be an integer/);await assert.rejects(()=>store.list({limit:501}),/limit must be an integer/);await assert.rejects(()=>store.list({status:"UNKNOWN"}),/invalid execution status/);});

test("execution finish rejects array and primitive result payloads",async()=>{const store=new PostgresExecutionStore({pool:fakePool()});const e=await store.create();await assert.rejects(()=>store.finish(e.id,"FAILED",[]),/result must be an object or null/);await assert.rejects(()=>store.finish(e.id,"FAILED","bad"),/result must be an object or null/);});

test("execution lookup rejects blank identifiers",async()=>{const store=new PostgresExecutionStore({pool:fakePool()});await assert.rejects(()=>store.get(" "),/execution id is required/);await assert.rejects(()=>store.get(null),/execution id is required/);});

test("execution store trims task and agent identifiers",async()=>{const store=new PostgresExecutionStore({pool:fakePool()});const e=await store.create({taskId:"  compile  ",agentId:"  worker  "});assert.equal(e.taskId,"compile");assert.equal(e.agentId,"worker");});

test("execution store trims identifiers on append, finish and get",async()=>{const store=new PostgresExecutionStore({pool:fakePool()});const e=await store.create();assert.equal((await store.get(" "+e.id+" ")).id,e.id);await store.append(" "+e.id+" ",{type:"TRIM_TEST"});assert.equal((await store.finish(" "+e.id+" ","SUCCEEDED")).status,"SUCCEEDED");});

test("execution store does not close caller-owned pools by default",async()=>{let ended=0;const s=new PostgresExecutionStore({pool:{query:async()=>({rows:[]}),end:async()=>{ended++;}}});await s.close();assert.equal(ended,0);const owned=new PostgresExecutionStore({pool:{query:async()=>({rows:[]}),end:async()=>{ended++;}},ownsPool:true});await owned.close();assert.equal(ended,1);});

test("execution close is safe when pool has no end method",async()=>{const s=new PostgresExecutionStore({pool:{query:async()=>({rows:[]})}});await assert.doesNotReject(()=>s.close());});

test("execution initialize can retry after a transient schema failure",async()=>{let calls=0;const pool={query:async(sql)=>{if(sql.includes("CREATE TABLE")&&calls++===0)throw new Error("temporary db error");return {rows:[]};}};const s=new PostgresExecutionStore({pool});await assert.rejects(()=>s.initialize(),/temporary db error/);await assert.doesNotReject(()=>s.initialize());assert.equal(s.initialized,true);});

test("execution finish cannot overwrite a terminal status",async()=>{const store=new PostgresExecutionStore({pool:fakePool()});const e=await store.create();await store.finish(e.id,"SUCCEEDED",{ok:true});await assert.rejects(()=>store.finish(e.id,"FAILED",{ok:false}),/Unknown execution/);});


test("execution store rejects non-JSON payloads before database writes",async()=>{const store=new PostgresExecutionStore({pool:fakePool()});const circular={};circular.self=circular;await assert.rejects(()=>store.create({input:circular}),/input must be JSON serializable/);const e=await store.create();await assert.rejects(()=>store.append(e.id,{value:1n}),/trace event must be JSON serializable/);await assert.rejects(()=>store.finish(e.id,"FAILED",{value:1n}),/result must be JSON serializable/);});

test("execution store preserves chronological order while trimming trace history",async()=>{let sql;const pool=fakePool();const original=pool.query.bind(pool);pool.query=async(q,p)=>{if(q.includes("jsonb_agg"))sql=q;return original(q,p);};const store=new PostgresExecutionStore({pool,maxTraceEvents:2});const e=await store.create();await store.append(e.id,{type:"A"});assert.match(sql,/jsonb_agg\(value ORDER BY ord\)/);assert.match(sql,/ORDER BY ord DESC LIMIT \$4/);});

test("execution store factory validates connection pool size",async()=>{await assert.rejects(()=>createPostgresExecutionStore({connectionString:"postgres://unused",maxConnections:0}),/maxConnections must be an integer/);});
