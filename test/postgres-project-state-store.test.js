import test from "node:test";
import assert from "node:assert/strict";
import {PostgresProjectStateStore,projectStateKey,createPostgresProjectStateStore} from "../src/core/postgres-project-state-store.js";

test("Postgres project store validates namespace and retention limits",()=>{
  const pool={query:async()=>({rows:[]})};
  assert.throws(()=>new PostgresProjectStateStore({pool,namespace:" "}),/namespace must be a non-empty string/);
  assert.throws(()=>new PostgresProjectStateStore({pool,maxRecords:10}),/maxRecords must be an integer/);
  assert.throws(()=>new PostgresProjectStateStore({pool,maxRecords:20.5}),/maxRecords must be an integer/);
});

test("Postgres project store validates list limit and creates collision-resistant keys",async()=>{
  const pool={query:async(sql)=>{if(sql.includes("SELECT project_id,state,updated_at"))return {rows:[]};return {rows:[],rowCount:0};}};
  const store=new PostgresProjectStateStore({pool});
  await assert.rejects(()=>store.list({limit:0}),/limit must be an integer/);
  await assert.rejects(()=>store.list({limit:501}),/limit must be an integer/);
  assert.notEqual(projectStateKey("team/app"),projectStateKey("team-app"));
  assert.match(projectStateKey("team/app"),/^[a-f0-9]{16}-/);
});

test("Postgres project state store rejects non-object state payloads",async()=>{const pool={query:async()=>({rows:[{project_id:"p",state:{},updated_at:new Date()}],rowCount:1})};const store=new PostgresProjectStateStore({pool});await assert.rejects(()=>store.save("p",null),/project state must be an object/);await assert.rejects(()=>store.save("p",[]),/project state must be an object/);});

test("Postgres project store rejects non-string identifiers",async()=>{const pool={query:async()=>({rows:[],rowCount:0})};const store=new PostgresProjectStateStore({pool});await assert.rejects(()=>store.get(123),/projectId must be a string/);await assert.rejects(()=>store.save(123,{project:"p"}),/projectId must be a string/);});

test("project state initialization is shared across concurrent callers",async()=>{let creates=0;const pool={query:async(sql)=>{if(sql.includes("CREATE TABLE")){creates++;await new Promise(r=>setTimeout(r,5));}return {rows:[],rowCount:0};}};const store=new PostgresProjectStateStore({pool});await Promise.all([store.initialize(),store.initialize(),store.initialize()]);assert.equal(creates,1);});

test("project state lookup trims surrounding identifier whitespace",async()=>{let requested;const pool={query:async(sql,p)=>{if(sql.includes("SELECT project_id,state,updated_at")){requested=p[1];return {rows:[]};}return {rows:[]};}};const store=new PostgresProjectStateStore({pool});await store.get(" project name ");assert.equal(requested,projectStateKey("project name"));});

test("project state store close delegates to pool shutdown",async()=>{let ended=0;const s=new PostgresProjectStateStore({pool:{query:async()=>({rows:[]}),end:async()=>{ended++;}}});await s.close();assert.equal(ended,1);});

test("project state close is safe when pool has no end method",async()=>{const s=new PostgresProjectStateStore({pool:{query:async()=>({rows:[]})}});await assert.doesNotReject(()=>s.close());});

test("project state initialize can retry after a transient schema failure",async()=>{let calls=0;const pool={query:async(sql)=>{if(sql.includes("CREATE TABLE")&&calls++===0)throw new Error("temporary db error");return {rows:[]};}};const s=new PostgresProjectStateStore({pool});await assert.rejects(()=>s.initialize(),/temporary db error/);await assert.doesNotReject(()=>s.initialize());assert.equal(s.initialized,true);});

test("project state save normalizes payload before persistence",async()=>{let saved;const pool={query:async(sql,p)=>{if(sql.startsWith("INSERT INTO jora_project_states")){saved=JSON.parse(p[2]);return {rows:[{project_id:p[1],state:saved,updated_at:new Date()}]};}return {rows:[]};}};const store=new PostgresProjectStateStore({pool});const result=await store.save("demo",{project:"demo",status:"active"});assert.equal(result.state.project,"demo");assert.deepEqual(saved,result.state);});


test("project state store rejects non-JSON normalized state",async()=>{const store=new PostgresProjectStateStore({pool:{query:async()=>({rows:[]})}});const circular={project:"x"};circular.loop=circular;await assert.rejects(()=>store.save("x",{project:"x",requirements:[circular]}),/project state must be JSON serializable/);});

test("project state store factory validates pool size before connecting",async()=>{await assert.rejects(()=>createPostgresProjectStateStore({connectionString:"postgres://unused",maxConnections:-1}),/maxConnections must be an integer/);});

test("project state store factory accepts a custom retention limit",async()=>{assert.equal(new PostgresProjectStateStore({pool:{query:async()=>({rows:[]})},maxRecords:40}).maxRecords,40);});
test("project state save rolls back write when retention pruning fails",async()=>{
  const statements=[];
  const pool={query:async(sql)=>{statements.push(sql);if(sql.startsWith("INSERT INTO jora_project_states"))return {rows:[{project_id:"p",state:{project:"p"},updated_at:new Date()}]};if(sql.startsWith("DELETE FROM jora_project_states"))throw new Error("prune failed");return {rows:[]};}};
  const store=new PostgresProjectStateStore({pool});
  await assert.rejects(()=>store.save("p",{project:"p"}),/prune failed/);
  assert.ok(statements.includes("BEGIN"));
  assert.ok(statements.includes("ROLLBACK"));
  assert.ok(!statements.includes("COMMIT"));
});
