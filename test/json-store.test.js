import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,readFile,writeFile,readdir} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {JsonStore} from "../src/core/json-store.js";

test("JsonStore quarantines malformed JSON and restores the default state", async()=>{
  const dir=await mkdtemp(join(tmpdir(),"jora-json-store-"));
  const file=join(dir,"state.json");
  await writeFile(file,'{"broken": true} trailing',"utf8");

  const store=new JsonStore({file});
  const value=await store.read({items:[]});

  assert.deepEqual(value,{items:[]});
  assert.deepEqual(JSON.parse(await readFile(file,"utf8")),{items:[]});

  const files=await readdir(dir);
  assert.equal(files.filter(name=>name.startsWith("state.json.corrupt-")).length,1);
});

test("JsonStore still propagates non-JSON filesystem errors", async()=>{
  const store=new JsonStore({file:"/dev/null/jora-state.json"});
  await assert.rejects(()=>store.read({items:[]})); 
});


test("JsonStore serializes concurrent writes to the same file",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"jora-json-race-"));
  const file=join(dir,"observability.json");
  const storeA=new JsonStore({file});
  const storeB=new JsonStore({file});
  await Promise.all([
    storeA.write({events:[{id:"a"}]}),
    storeB.write({events:[{id:"b"}]}),
    storeA.write({events:[{id:"c"}]}),
    storeB.write({events:[{id:"d"}]})
  ]);
  const value=JSON.parse(await readFile(file,"utf8"));
  assert.ok(Array.isArray(value.events));
  assert.equal(value.events.length,1);
});


test("JsonStore atomic mutate preserves increments under concurrent callers",async()=>{const dir=await mkdtemp(join(tmpdir(),"jora-json-mutate-"));const file=join(dir,"counter.json");const stores=Array.from({length:5},()=>new JsonStore({file}));await Promise.all(Array.from({length:100},(_,i)=>stores[i%stores.length].mutate({count:0},async db=>{await new Promise(r=>setTimeout(r,i%3));db.count=(db.count||0)+1;return db;})));assert.equal(JSON.parse(await readFile(file,"utf8")).count,100);});


test("JsonStore atomic mutate prevents lost increments across instances",async()=>{const dir=await mkdtemp(join(tmpdir(),"jora-json-mutate-"));const file=join(dir,"counter.json");const stores=Array.from({length:4},()=>new JsonStore({file}));await Promise.all(Array.from({length:80},(_,i)=>stores[i%4].mutate({count:0},async db=>{await new Promise(r=>setTimeout(r,i%2));db.count++;return db;})));assert.equal(JSON.parse(await readFile(file,"utf8")).count,80);});
