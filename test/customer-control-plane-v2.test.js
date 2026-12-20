import test from "node:test";
import assert from "node:assert/strict";
import {CustomerTenantRegistry,ProjectRegistry,CustomerMissionManager,QuotaGuard,UsageMeter,CustomerExecutionRouter,CustomerControlPlaneV2,CustomerWorkspaceRegistry,CustomerVersionRegistry} from "../src/core/customer-control-plane-v2.js";

test("v2.81 tenant lifecycle creates and suspends tenants",async()=>{
  const tenants=new CustomerTenantRegistry();
  const tenant=await tenants.create({name:"Acme"});
  assert.equal(tenant.status,"ACTIVE");
  assert.equal((await tenants.suspend(tenant.id)).status,"SUSPENDED");
});

test("v2.82 project isolation binds projects to tenants",()=>{
  const projects=new ProjectRegistry();
  const p=projects.create({tenantId:"t1",name:"app"});
  assert.equal(p.tenantId,"t1");
  assert.equal(projects.list("t2").length,0);
});

test("v2.83 usage metering aggregates customer activity",()=>{
  const meter=new UsageMeter();
  meter.record({tenantId:"t1",metric:"missions",quantity:2});
  meter.record({tenantId:"t1",metric:"missions",quantity:3});
  assert.equal(meter.summarize({tenantId:"t1"}).missions,5);
});

test("v2.84 quota guard blocks excess usage",()=>{
  const q=new QuotaGuard({limits:{missions:5}});
  assert.equal(q.evaluate({metric:"missions",current:5,requested:1}).status,"QUOTA_EXCEEDED");
});

test("v2.85 customer mission router enforces tenant/project ownership",async()=>{
  const tenants=new CustomerTenantRegistry();
  const projects=new ProjectRegistry();
  const missions=new CustomerMissionManager();
  const meter=new UsageMeter();
  const router=new CustomerExecutionRouter({tenantRegistry:tenants,projectRegistry:projects,missionManager:missions,quotaGuard:new QuotaGuard(),meter});
  const t=await tenants.create({name:"Acme"});
  const p=projects.create({tenantId:t.id,name:"app"});
  const accepted=await router.submit({tenantId:t.id,projectId:p.id,objective:"Build API"});
  assert.equal(accepted.status,"MISSION_ACCEPTED");
  const denied=await router.submit({tenantId:"wrong",projectId:p.id,objective:"Build API"});
  assert.equal(denied.status,"TENANT_NOT_FOUND");
});

test("v2.90 customer control plane exposes capabilities",()=>{
  const plane=new CustomerControlPlaneV2();
  assert.equal(plane.status().version,"3.50.0");
  assert.equal(plane.status().capabilities.executionRouting,true);
});


test("durable mission creation rolls back in-memory state when persistence fails",async()=>{
  const missions=new CustomerMissionManager({store:{write:async()=>{throw new Error("disk unavailable");}}});
  await assert.rejects(()=>missions.createDurable({tenantId:"t1",projectId:"p1",objective:"Build"}),/disk unavailable/);
  assert.equal(missions.list().length,0);
});

test("durable usage recording rolls back in-memory event when persistence fails",async()=>{
  const meter=new UsageMeter({store:{write:async()=>{throw new Error("disk unavailable");}}});
  await assert.rejects(()=>meter.recordDurable({tenantId:"t1",metric:"missions"}),/disk unavailable/);
  assert.equal(meter.list().length,0);
});


test("tenant create and suspend roll back memory when durable writes fail",async()=>{
  let fail=false;
  const tenants=new CustomerTenantRegistry({store:{write:async()=>{if(fail)throw new Error("store unavailable");}}});
  fail=true;
  await assert.rejects(()=>tenants.create({name:"Acme"}),/store unavailable/);
  assert.equal(tenants.list().length,0);
  fail=true;
  tenants.tenants.set("t1",{id:"t1",name:"Acme",status:"ACTIVE"});
  await assert.rejects(()=>tenants.suspend("t1"),/store unavailable/);
  assert.equal((await tenants.get("t1")).status,"ACTIVE");
});

test("durable project creation and repository attachment roll back on persistence failure",async()=>{
  let fail=false;
  const projects=new ProjectRegistry({store:{write:async()=>{if(fail)throw new Error("store unavailable");}}});
  fail=true;
  await assert.rejects(()=>projects.createDurable({tenantId:"t1",name:"app"}),/store unavailable/);
  assert.equal(projects.list().length,0);
  fail=false;
  const project=await projects.createDurable({tenantId:"t1",name:"app"});
  fail=true;
  await assert.rejects(()=>projects.attachRepository(project.id,{owner:"o",name:"r"}),/store unavailable/);
  assert.equal(project.repository,null);
});

test("durable workspace and version records roll back memory on persistence failure",async()=>{
  const store={write:async()=>{throw new Error("store unavailable");}};
  const workspaces=new CustomerWorkspaceRegistry({store});
  await assert.rejects(()=>workspaces.ensure({tenantId:"t1",projectId:"p1",path:"/tmp/ws"}),/store unavailable/);
  assert.equal(workspaces.list().length,0);
  const versions=new CustomerVersionRegistry({store});
  await assert.rejects(()=>versions.recordDurable({tenantId:"t1",projectId:"p1",missionId:"m1"}),/store unavailable/);
  assert.equal(versions.list().length,0);
});


test("legacy synchronous registry APIs refuse fire-and-forget writes when durable stores are configured",()=>{
  const store={write:async()=>{throw new Error("should not be called by sync API");}};
  const projects=new ProjectRegistry({store});
  assert.throws(()=>projects.create({tenantId:"t",name:"p"}),/use createDurable/);
  assert.equal(projects.list().length,0);
  const meter=new UsageMeter({store});
  assert.throws(()=>meter.record({tenantId:"t",metric:"missions"}),/use recordDurable/);
  assert.equal(meter.list().length,0);
  const missions=new CustomerMissionManager({store});
  assert.throws(()=>missions.create({tenantId:"t",projectId:"p",objective:"build"}),/use createDurable/);
  assert.equal(missions.list().length,0);
  const versions=new CustomerVersionRegistry({store});
  assert.throws(()=>versions.record({tenantId:"t",projectId:"p",missionId:"m"}),/use recordDurable/);
  assert.equal(versions.list().length,0);
});


test("router removes newly-created durable workspace when mission creation fails",async()=>{const tenants=new CustomerTenantRegistry();const projects=new ProjectRegistry();const t=await tenants.create({name:"Acme"});const p=projects.create({tenantId:t.id,name:"app"});const workspaces=new CustomerWorkspaceRegistry({store:{write:async()=>{}}});const missions=new CustomerMissionManager({store:{write:async()=>{throw new Error("mission DB failed");}}});const router=new CustomerExecutionRouter({tenantRegistry:tenants,projectRegistry:projects,missionManager:missions,quotaGuard:new QuotaGuard(),meter:new UsageMeter(),workspaceRegistry:workspaces});await assert.rejects(()=>router.submit({tenantId:t.id,projectId:p.id,objective:"build"}),/mission DB failed/);assert.equal(workspaces.list().length,0);});


test("router serializes same-tenant quota checks to prevent concurrent over-quota acceptance",async()=>{const tenants=new CustomerTenantRegistry();const projects=new ProjectRegistry();const missions=new CustomerMissionManager();const meter=new UsageMeter();const t=await tenants.create({name:"Acme"});const p=projects.create({tenantId:t.id,name:"app"});const router=new CustomerExecutionRouter({tenantRegistry:tenants,projectRegistry:projects,missionManager:missions,quotaGuard:new QuotaGuard({limits:{missions:2}}),meter});const results=await Promise.all(Array.from({length:8},()=>router.submit({tenantId:t.id,projectId:p.id,objective:"parallel build"})));assert.equal(results.filter(x=>x.accepted).length,2);assert.equal(results.filter(x=>x.status==="QUOTA_EXCEEDED").length,6);assert.equal(missions.list(t.id).length,2);assert.equal(meter.summarize({tenantId:t.id}).missions,2);});

test("router keeps quota locks isolated across tenants",async()=>{const tenants=new CustomerTenantRegistry();const projects=new ProjectRegistry();const missions=new CustomerMissionManager();const meter=new UsageMeter();const t1=await tenants.create({name:"A"});const t2=await tenants.create({name:"B"});const p1=projects.create({tenantId:t1.id,name:"app"});const p2=projects.create({tenantId:t2.id,name:"app"});const router=new CustomerExecutionRouter({tenantRegistry:tenants,projectRegistry:projects,missionManager:missions,quotaGuard:new QuotaGuard({limits:{missions:1}}),meter});const results=await Promise.all([router.submit({tenantId:t1.id,projectId:p1.id,objective:"A"}),router.submit({tenantId:t2.id,projectId:p2.id,objective:"B"})]);assert.equal(results.filter(x=>x.accepted).length,2);});

 
test("router uses atomic quota reservations and releases them on mission persistence failure",async()=>{let held=0;const reservation={reserveQuota:async({limit,requested})=>{if(held+requested>limit)return {allowed:false,reserved:false,current:held};held+=requested;return {allowed:true,reserved:true,current:held};},releaseQuota:async({quantity})=>{held=Math.max(0,held-quantity);}};const tenants=new CustomerTenantRegistry(),projects=new ProjectRegistry(),meter=new UsageMeter();const t=await tenants.create({name:"Quota DB"}),p=projects.create({tenantId:t.id,name:"app"});const missions=new CustomerMissionManager({store:{write:async()=>{throw new Error("mission store unavailable");}}});const router=new CustomerExecutionRouter({tenantRegistry:tenants,projectRegistry:projects,missionManager:missions,quotaGuard:new QuotaGuard({limits:{missions:1}}),meter,quotaReservationStore:reservation});await assert.rejects(()=>router.submit({tenantId:t.id,projectId:p.id,objective:"test"}),/mission store unavailable/);assert.equal(held,0);});

 
test("durable usage meter uses atomic append/remove store operations when supported",async()=>{const saved=[];const store={read:async()=>[...saved],appendItem:async(item)=>{saved.push(item);},removeItemById:async(id)=>{const i=saved.findIndex(x=>x.id===id);if(i>=0)saved.splice(i,1);}};const meter=new UsageMeter({store});await meter.load();const event=await meter.recordDurable({tenantId:"t1",metric:"missions",quantity:1});assert.equal(saved.length,1);assert.equal(meter.summarize({tenantId:"t1"}).missions,1);await meter.removeDurable(event.id);assert.equal(saved.length,0);assert.equal(meter.summarize({tenantId:"t1"}).missions||0,0);});


test("durable tenant and mission creation use atomic append instead of replacing shared state",async()=>{const saved=[];let wholeWrites=0;const store={appendItem:async(item)=>{saved.push(item);},write:async(rows)=>{wholeWrites++;saved.splice(0,saved.length,...rows);}};const tenants=new CustomerTenantRegistry({store});const missions=new CustomerMissionManager({store});const t=await tenants.create({name:"Concurrent tenant"});const m=await missions.createDurable({tenantId:t.id,projectId:"p1",objective:"Build"});assert.equal(saved.length,2);assert.equal(saved.find(x=>x.id===t.id).name,"Concurrent tenant");assert.equal(saved.find(x=>x.id===m.id).status,"QUEUED");assert.equal(wholeWrites,0);});

test("durable workspace creation delegates uniqueness to atomic store and adopts canonical row",async()=>{const canonical={id:"workspace_existing",tenantId:"t1",projectId:"p1",environment:"production",path:"/canonical",status:"READY"};let calls=0;const store={appendUniqueItem:async(item,fields)=>{calls++;assert.deepEqual(fields,["tenantId","projectId","environment"]);return canonical;},write:async()=>{throw new Error("non-atomic write must not run");}};const registry=new CustomerWorkspaceRegistry({store});const result=await registry.ensure({tenantId:"t1",projectId:"p1",path:"/candidate"});assert.equal(result.id,canonical.id);assert.equal(result.path,"/canonical");assert.equal(registry.list().length,1);assert.equal(calls,1);});
