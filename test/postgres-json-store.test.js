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
