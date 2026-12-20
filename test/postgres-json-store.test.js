import test from "node:test";
import assert from "node:assert/strict";
import {PostgresJsonStore} from "../src/core/postgres-json-store.js";

test("PostgresJsonStore reads defaults and persists one isolated JSON state key",async()=>{
  const rows=new Map();
  const calls=[];
  const pool={query:async(sql,params=[])=>{
    calls.push({sql,params});
    if(sql.startsWith("SELECT value FROM jora_json_state")) {
      const value=rows.get(params[0]+"|"+params[1]);
      return {rows:value===undefined?[]:[{value}]};
    }
    if(sql.startsWith("INSERT INTO jora_json_state")) {
      const value=JSON.parse(params[2]);
      rows.set(params[0]+"|"+params[1],value);
      return {rows:[{value,updated_at:new Date().toISOString()}]};
    }
    return {rows:[]};
  }};
  const store=new PostgresJsonStore({pool,namespace:"tenant-space",key:"missions"});
  assert.deepEqual(await store.read([]),[]);
  const saved=[{id:"m1",tenantId:"t1",status:"QUEUED"}];
  assert.deepEqual(await store.write(saved),saved);
  assert.deepEqual(await store.read([]),saved);
  const other=new PostgresJsonStore({pool,namespace:"tenant-space",key:"billing"});
  assert.deepEqual(await other.read({}),{});
  assert.ok(calls.some(x=>x.sql.includes("PRIMARY KEY(namespace,state_key)")));
  assert.ok(calls.some(x=>x.sql.includes("ON CONFLICT(namespace,state_key)")));
});

test("PostgresJsonStore rejects missing pool and missing namespace/key",()=>{
  assert.throws(()=>new PostgresJsonStore({}),/pool with query/);
  assert.throws(()=>new PostgresJsonStore({pool:{query(){}},namespace:"",key:"x"}),/namespace and key/);
});

 
test("Postgres quota reservation uses conditional atomic upsert and release",async()=>{const calls=[];let used=0;const pool={query:async(sql,params=[])=>{calls.push({sql,params});if(sql.includes("INSERT INTO jora_quota_reservations")){const req=Number(params[3]),limit=Number(params[4]);if(used+req<=limit){used+=req;return {rows:[{used,quota_limit:limit}]};}return {rows:[]};}if(sql.includes("SELECT used,quota_limit"))return {rows:[{used,quota_limit:2}]};if(sql.includes("UPDATE jora_quota_reservations")){used=Math.max(0,used-Number(params[3]));return {rows:[{used}]};}return {rows:[]};}};const {PostgresQuotaReservationStore}=await import("../src/core/postgres-json-store.js");const store=new PostgresQuotaReservationStore({pool,namespace:"test"});assert.equal((await store.reserveQuota({tenantId:"t1",metric:"missions",limit:2})).allowed,true);assert.equal((await store.reserveQuota({tenantId:"t1",metric:"missions",limit:2})).allowed,true);assert.equal((await store.reserveQuota({tenantId:"t1",metric:"missions",limit:2})).allowed,false);assert.equal(await store.releaseQuota({tenantId:"t1",metric:"missions"}),1);assert.ok(calls.some(c=>c.sql.includes("WHERE jora_quota_reservations.used+EXCLUDED.used<=EXCLUDED.quota_limit")));});

 
test("PostgresJsonStore atomically appends and removes JSON array records by id",async()=>{const calls=[];const pool={query:async(sql,params=[])=>{calls.push({sql,params});return {rows:[{value:[]}]};}};const store=new PostgresJsonStore({pool,namespace:"n",key:"events"});await store.appendItem({id:"e1",tenantId:"t1"});await store.removeItemById("e1");assert.ok(calls.some(x=>x.sql.includes("COALESCE(jora_json_state.value,'[]'::jsonb)||EXCLUDED.value")));assert.ok(calls.some(x=>x.sql.includes("jsonb_array_elements(value)")&&x.sql.includes("item->>'id'")));});


test("PostgresJsonStore supports atomic per-id updates and unique-field workspace insertion",async()=>{const calls=[];const pool={query:async(sql,params=[])=>{calls.push({sql,params});return {rows:[{value:[{id:"w1",tenantId:"t",projectId:"p",environment:"prod"}]}]};}};const store=new PostgresJsonStore({pool,namespace:"n",key:"items"});await store.updateItemById("m1",{id:"m1",status:"DONE"});await store.appendUniqueItem({id:"w2",tenantId:"t",projectId:"p",environment:"prod"},["tenantId","projectId","environment"]);await assert.rejects(()=>store.appendUniqueItem({id:"bad"},["tenantId; DROP TABLE jora_json_state"]),/valid unique fields/);assert.ok(calls.some(x=>x.sql.includes("jsonb_agg(CASE WHEN entry->>'id'=$3 THEN $4::jsonb")));assert.ok(calls.some(x=>x.sql.includes("ON CONFLICT(namespace,state_key) DO UPDATE SET value=CASE WHEN EXISTS")&&x.sql.includes("entry->>'tenantId'")&&x.sql.includes("entry->>'projectId'")&&x.sql.includes("entry->>'environment'")));});

test("Postgres quota store rejects fractional, unsafe and negative reservation quantities",async()=>{const {PostgresQuotaReservationStore}=await import("../src/core/postgres-json-store.js");const store=new PostgresQuotaReservationStore({pool:{query:async()=>({rows:[]})},namespace:"test"});await assert.rejects(()=>store.reserveQuota({tenantId:"t",metric:"m",limit:1.5}),/integer limit/);await assert.rejects(()=>store.reserveQuota({tenantId:"t",metric:"m",limit:5,requested:0}),/positive integer requested/);await assert.rejects(()=>store.reserveQuota({tenantId:"t",metric:"m",limit:5,requested:1.2}),/positive integer requested/);await assert.rejects(()=>store.releaseQuota({tenantId:"t",metric:"m",quantity:-1}),/positive integer release/);});
