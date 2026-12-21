import test from "node:test";
import assert from "node:assert/strict";
import {PostgresSchemaRegistry} from "../src/core/postgres-schema-registry.js";

function fakePool(){
  const versions=[];
  return {versions,async query(sql,p=[]){
    if(sql.includes("CREATE TABLE"))return {rows:[],rowCount:0};
    if(sql.includes("COALESCE(MAX(version)"))return {rows:[{version:versions.length?Math.max(...versions.map(x=>x.version)):0}]};
    if(sql.includes("SELECT version,migration_name,checksum FROM"))return {rows:sql.includes("ORDER BY version DESC")?[...versions].sort((a,b)=>b.version-a.version):[...versions].sort((a,b)=>a.version-b.version)};
    if(sql.includes("SELECT version,migration_name,checksum,applied_at"))return {rows:[...versions]};
    if(sql.includes("INSERT INTO jora_schema_versions")){versions.push({version:p[1],migration_name:p[2],checksum:p[3]});return {rows:[],rowCount:1};}
    if(sql.includes("DELETE FROM jora_schema_versions")){const i=versions.findIndex(x=>x.version===p[1]);if(i>=0)versions.splice(i,1);return {rows:[],rowCount:1};}
    if(sql.includes("pg_advisory_xact_lock")||sql==="BEGIN"||sql==="COMMIT"||sql==="ROLLBACK")return {rows:[]};
    throw new Error("unexpected SQL "+sql);
  }};
}
test("schema registry applies sequential migrations and records version",async()=>{
  const pool=fakePool(),registry=new PostgresSchemaRegistry({pool,namespace:"test"});
  let count=0;
  const migrations=[{version:1,name:"base",checksum:"abc",up:async()=>{count++;}},{version:2,name:"next",checksum:"def",up:async()=>{count++;}}];
  assert.deepEqual(await registry.migrate(migrations),{version:2,applied:["base","next"]});
  assert.equal(await registry.currentVersion(),2);
  assert.equal(count,2);
});
test("schema registry refuses gaps and duplicate versions",async()=>{
  const registry=new PostgresSchemaRegistry({pool:fakePool()});
  await assert.rejects(()=>registry.migrate([{version:2,name:"gap",checksum:"x",up:async()=>{}}]),/sequence gap/);
  await assert.rejects(()=>registry.migrate([{version:1,name:"a",checksum:"x",up:async()=>{}},{version:1,name:"b",checksum:"y",up:async()=>{}}]),/duplicate migration version/);
});
test("schema registry detects changed checksum for an already applied migration",async()=>{
  const pool=fakePool(),registry=new PostgresSchemaRegistry({pool});
  await registry.migrate([{version:1,name:"base",checksum:"abc",up:async()=>{}}]);
  await assert.rejects(()=>registry.migrate([{version:1,name:"base",checksum:"changed",up:async()=>{}}]),/migration history mismatch/);
});
test("schema registry validates migration contracts",async()=>{
  const registry=new PostgresSchemaRegistry({pool:fakePool()});
  await assert.rejects(()=>registry.migrate([{version:0,name:"bad",checksum:"x",up:async()=>{}}]),/positive version/);
  await assert.rejects(()=>registry.migrate("not an array"),/array/);
});

test("schema registry rolls back migrations in reverse order and removes history",async()=>{
  const pool=fakePool(),registry=new PostgresSchemaRegistry({pool});
  const order=[];
  const migrations=[{version:1,name:"one",checksum:"a",up:async()=>{},down:async()=>order.push("one")},{version:2,name:"two",checksum:"b",up:async()=>{},down:async()=>order.push("two")}];
  await registry.migrate(migrations);
  const result=await registry.rollbackTo(0,migrations);
  assert.deepEqual(order,["two","one"]);
  assert.deepEqual(result,{version:0,rolledBack:["two","one"]});
  assert.equal(await registry.currentVersion(),0);
});
test("schema registry rollback refuses missing or mismatched down migration",async()=>{
  const pool=fakePool(),registry=new PostgresSchemaRegistry({pool});
  await registry.migrate([{version:1,name:"one",checksum:"a",up:async()=>{}}]);
  await assert.rejects(()=>registry.rollbackTo(0,[]),/rollback migration definition mismatch/);
});
