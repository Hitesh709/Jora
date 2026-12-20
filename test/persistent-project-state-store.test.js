import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {JsonStore} from "../src/core/json-store.js";
import {PersistentProjectStateStore} from "../src/core/persistent-project-state-store.js";

test("PersistentProjectStateStore persists compact project state and restores it",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"jora-project-state-"));
  const store=new PersistentProjectStateStore({store:new JsonStore({file:join(dir,"projects.json")}),maxRecords:10});
  await store.save("Mini Car Racing Game",{
    project:"mini car racing game",
    domain:"game",
    goal:"Build a mini car racing game",
    requirements:["Build a mini car racing game","Add score"],
    completed:[],
    pending:[],
    constraints:[],
    lastAction:"modify",
    lastRequest:"Add score",
    turnCount:2
  });
  const restored=await store.get("mini car racing game");
  assert.match(restored.projectId,/^[a-f0-9]{16}-mini-car-racing-game$/);
  assert.equal(restored.state.project,"mini car racing game");
  assert.equal(restored.state.requirements.length,2);
});

test("PersistentProjectStateStore bounds retained projects",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"jora-project-state-limit-"));
  const store=new PersistentProjectStateStore({store:new JsonStore({file:join(dir,"projects.json")}),maxRecords:20});
  for(let i=0;i<25;i++) await store.save("project-"+i,{project:"project-"+i,domain:"software",requirements:[]});
  const list=await store.list({limit:100});
  assert.equal(list.length,20);
});

test("project state IDs that normalize to the same slug remain distinct",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"jora-project-state-collision-"));
  const store=new PersistentProjectStateStore({store:new JsonStore({file:join(dir,"projects.json")})});
  await store.save("team/app",{project:"Slash project",goal:"Keep A"});
  await store.save("team-app",{project:"Dash project",goal:"Keep B"});
  assert.equal((await store.get("team/app")).state.goal,"Keep A");
  assert.equal((await store.get("team-app")).state.goal,"Keep B");
  assert.notEqual((await store.get("team/app")).projectId,(await store.get("team-app")).projectId);
});


test("PersistentProjectStateStore validates list bounds",async()=>{const store=new PersistentProjectStateStore({store:new JsonStore({file:join(await mkdtemp(join(tmpdir(),"jora-project-list-")),"projects.json")})});await assert.rejects(()=>store.list({limit:0}),/limit must be an integer/);await assert.rejects(()=>store.list({limit:501}),/limit must be an integer/);await assert.rejects(()=>store.list({limit:1.5}),/limit must be an integer/);});

test("PersistentProjectStateStore concurrent saves retain all distinct projects",async()=>{const dir=await mkdtemp(join(tmpdir(),"jora-project-concurrent-"));const file=join(dir,"projects.json");const stores=Array.from({length:4},()=>new PersistentProjectStateStore({store:new JsonStore({file}),maxRecords:100}));await Promise.all(Array.from({length:40},(_,i)=>stores[i%stores.length].save("project-"+i,{project:"project-"+i,domain:"software",requirements:[]})));assert.equal((await stores[0].list({limit:100})).length,40);});


test("PersistentProjectStateStore concurrent saves retain distinct projects",async()=>{const dir=await mkdtemp(join(tmpdir(),"jora-project-race-"));const file=join(dir,"projects.json");const stores=Array.from({length:4},()=>new PersistentProjectStateStore({store:new JsonStore({file}),maxRecords:100}));await Promise.all(Array.from({length:32},(_,i)=>stores[i%4].save("project-"+i,{project:"project-"+i,domain:"software",requirements:[]})));assert.equal((await stores[0].list({limit:100})).length,32);});

test("PersistentProjectStateStore rejects invalid list limits",async()=>{const dir=await mkdtemp(join(tmpdir(),"jora-project-limit-"));const store=new PersistentProjectStateStore({store:new JsonStore({file:join(dir,"projects.json")})});await assert.rejects(()=>store.list({limit:0}),/limit must be an integer/);await assert.rejects(()=>store.list({limit:501}),/limit must be an integer/);});
