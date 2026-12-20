import test from "node:test";
import assert from "node:assert/strict";
import {PostgresLeaseStore,createPostgresLeaseStore} from "../src/core/postgres-lease-store.js";

function fakePool() {
  const rows=[];
  return {
    rows,
    async query(sql,params=[]) {
      if(sql.includes("CREATE TABLE") || sql.includes("CREATE INDEX")) return {rows:[],rowCount:0};
      if(sql.startsWith("INSERT INTO jora_leases")) {
        const existing=rows.find(r=>r.namespace===params[0]);
        if(existing && existing.expiresAt>Date.now() && existing.owner!==params[1]) return {rows:[],rowCount:0};
        const row={namespace:params[0],owner:params[1],token:params[2],expiresAt:Date.now()+Number(params[3]),metadata:JSON.parse(params[4])};
        if(existing) Object.assign(existing,row); else rows.push(row);
        return {rows:[row],rowCount:1};
      }
      if(sql.startsWith("UPDATE jora_leases")) {
        const row=rows.find(r=>r.namespace===params[0] && r.owner===params[1] && r.token===params[2] && r.expiresAt>Date.now());
        if(!row) return {rows:[],rowCount:0};
        row.expiresAt=Date.now()+Number(params[3]);
        return {rows:[],rowCount:1};
      }
      if(sql.startsWith("DELETE FROM jora_leases")) {
        const index=rows.findIndex(r=>r.namespace===params[0] && r.owner===params[1] && r.token===params[2]);
        if(index<0) return {rows:[],rowCount:0};
        rows.splice(index,1);
        return {rows:[],rowCount:1};
      }
      if(sql.startsWith("SELECT namespace")) {
        const row=rows.find(r=>r.namespace===params[0]);
        return {rows:row?[row]:[],rowCount:row?1:0};
      }
      throw new Error("unexpected SQL");
    }
  };
}

test("postgres lease store prevents concurrent owners and supports renewal",async()=>{
  const pool=fakePool();
  const a=new PostgresLeaseStore({pool,namespace:"test",ttlMs:1000});
  const b=new PostgresLeaseStore({pool,namespace:"test",ttlMs:1000});
  const first=await a.acquire({owner:"a"});
  assert.ok(first?.token);
  assert.equal((await b.acquire({owner:"b"})),null);
  assert.equal(await a.heartbeat({owner:"a",token:first.token}),true);
  assert.equal(await b.release({owner:"b",token:first.token}),false);
  assert.equal(await a.release({owner:"a",token:first.token}),true);
  assert.ok(await b.acquire({owner:"b"}));
});

test("expired lease can be recovered",async()=>{
  const pool=fakePool();
  const a=new PostgresLeaseStore({pool,namespace:"recover",ttlMs:1000});
  const b=new PostgresLeaseStore({pool,namespace:"recover",ttlMs:1000});
  const first=await a.acquire({owner:"a"});
  pool.rows[0].expiresAt=Date.now()-1;
  const second=await b.acquire({owner:"b"});
  assert.ok(second?.token);
  assert.notEqual(second.token,first.token);
});

test("lease store rejects unsafe TTL and blank owner or invalid metadata",async()=>{assert.throws(()=>new PostgresLeaseStore({pool:fakePool(),ttlMs:0}),/ttlMs must be an integer/);assert.throws(()=>new PostgresLeaseStore({pool:fakePool(),ttlMs:100.5}),/ttlMs must be an integer/);const store=new PostgresLeaseStore({pool:fakePool(),ttlMs:1000});await assert.rejects(()=>store.acquire({owner:" "}),/non-empty string/);await assert.rejects(()=>store.acquire({owner:"worker",metadata:[]}),/metadata must be an object/);});

test("lease store validates namespace and heartbeat metadata",async()=>{const pool=fakePool();assert.throws(()=>new PostgresLeaseStore({pool,namespace:" "}),/namespace must be a non-empty string/);const store=new PostgresLeaseStore({pool,ttlMs:1000});await assert.rejects(()=>store.heartbeat({owner:"worker",token:"t",metadata:[]}),/metadata must be an object/);assert.equal(await store.heartbeat({owner:" ",token:"t"}),false);});

test("lease release rejects blank and non-string credentials",async()=>{const store=new PostgresLeaseStore({pool:fakePool(),ttlMs:1000});assert.equal(await store.release({owner:" ",token:"t"}),false);assert.equal(await store.release({owner:"worker",token:" "}),false);assert.equal(await store.release({owner:7,token:"t"}),false);});

test("lease store trims owner names on acquire",async()=>{const store=new PostgresLeaseStore({pool:fakePool(),ttlMs:1000});const lease=await store.acquire({owner:"  worker-z  "});assert.equal(lease.owner,"worker-z");});

test("lease store initialization is shared across concurrent callers",async()=>{let creates=0;const pool={query:async(sql)=>{if(sql.includes("CREATE TABLE")){creates++;await new Promise(r=>setTimeout(r,5));}return {rows:[],rowCount:0};}};const store=new PostgresLeaseStore({pool,ttlMs:1000});await Promise.all([store.initialize(),store.initialize(),store.initialize()]);assert.equal(creates,1);});

test("lease store trims owner and token on heartbeat and release",async()=>{const store=new PostgresLeaseStore({pool:fakePool(),ttlMs:1000});const lease=await store.acquire({owner:"worker"});assert.equal(await store.heartbeat({owner:" worker ",token:" "+lease.token+" "}),true);assert.equal(await store.release({owner:" worker ",token:" "+lease.token+" "}),true);});

test("lease store does not close caller-owned pools",async()=>{let ended=0;const pool={query:async()=>({rows:[]}),end:async()=>{ended++;}};const s=new PostgresLeaseStore({pool,ttlMs:1000});await s.close();assert.equal(ended,0);});

test("lease release trims owner and token credentials",async()=>{const store=new PostgresLeaseStore({pool:fakePool(),ttlMs:1000});const lease=await store.acquire({owner:"worker"});assert.equal(await store.release({owner:" worker ",token:" "+lease.token+" "}),true);});

test("lease close is safe when pool has no end method",async()=>{const s=new PostgresLeaseStore({pool:{query:async()=>({rows:[]})},ttlMs:1000});await assert.doesNotReject(()=>s.close());});

test("lease initialize can retry after a transient schema failure",async()=>{let calls=0;const pool={query:async(sql)=>{if(sql.includes("CREATE TABLE")&&calls++===0)throw new Error("temporary db error");return {rows:[]};}};const s=new PostgresLeaseStore({pool,ttlMs:1000});await assert.rejects(()=>s.initialize(),/temporary db error/);await assert.doesNotReject(()=>s.initialize());assert.equal(s.initialized,true);});

test("lease heartbeat rejects a mismatched token",async()=>{const store=new PostgresLeaseStore({pool:fakePool(),ttlMs:1000});await store.acquire({owner:"worker"});assert.equal(await store.heartbeat({owner:"worker",token:"wrong"}),false);});

test("lease store rejects circular metadata before issuing SQL",async()=>{let writes=0;const pool={query:async(sql)=>{if(sql.startsWith("INSERT"))writes++;return {rows:[],rowCount:0};}};const store=new PostgresLeaseStore({pool,ttlMs:1000});const metadata={};metadata.self=metadata;await assert.rejects(()=>store.acquire({owner:"worker",metadata}),/metadata must be JSON serializable/);assert.equal(writes,0);});

test("lease heartbeat rejects circular metadata before issuing SQL",async()=>{let writes=0;const pool={query:async(sql)=>{if(sql.startsWith("UPDATE"))writes++;return {rows:[],rowCount:0};}};const store=new PostgresLeaseStore({pool,ttlMs:1000});const metadata={};metadata.self=metadata;await assert.rejects(()=>store.heartbeat({owner:"worker",token:"token",metadata}),/metadata must be JSON serializable/);assert.equal(writes,0);});

test("lease factory validates connection pool size",async()=>{await assert.rejects(()=>createPostgresLeaseStore({connectionString:"postgres://unused",maxConnections:0}),/maxConnections must be an integer from 1 to 100/);await assert.rejects(()=>createPostgresLeaseStore({connectionString:"postgres://unused",maxConnections:1.5}),/maxConnections must be an integer from 1 to 100/);});

test("owned lease pool is closed by store close",async()=>{let ended=0;const s=new PostgresLeaseStore({pool:{query:async()=>({rows:[]}),end:async()=>{ended++;}},ttlMs:1000,ownsPool:true});await s.close();assert.equal(ended,1);});
