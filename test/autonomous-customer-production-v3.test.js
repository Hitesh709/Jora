import test from "node:test";
import assert from "node:assert/strict";
import {CustomerControlPlaneV2} from "../src/core/customer-control-plane-v2.js";
import {AutonomousCustomerProductionPlatform,CustomerPolicyGate,CustomerMissionOrchestrator} from "../src/core/autonomous-customer-production-v3.js";

test("v2.91 customer mission reaches production execution platform",async()=>{
  const customer=new CustomerControlPlaneV2();
  const calls=[];
  const execution={control:async input=>(calls.push(input),{status:"COMPLETED",missionId:input.context.missionId})};
  const platform=new AutonomousCustomerProductionPlatform({customerControl:customer,executionPlatform:execution});
  const tenant=await customer.tenants.create({name:"Acme"});
  const project=customer.projects.create({tenantId:tenant.id,name:"SaaS"});
  const result=await platform.submit({tenantId:tenant.id,projectId:project.id,objective:"Build billing API"});
  assert.equal(result.status,"MISSION_EXECUTED");
  assert.equal(result.mission.status,"READY_FOR_EXECUTION");
  assert.equal(calls.length,1);
});

test("v2.92 policy gate blocks high-risk work without approval",()=>{
  const gate=new CustomerPolicyGate();
  assert.equal(gate.evaluate({tenantId:"t",projectId:"p",objective:"deploy",risk:"high"}).status,"CUSTOMER_APPROVAL_REQUIRED");
  assert.equal(gate.evaluate({tenantId:"t",projectId:"p",objective:"deploy",risk:"high",approved:true}).allowed,true);
});

test("v2.94 artifact lineage records customer production result",async()=>{
  const customer=new CustomerControlPlaneV2();
  const execution={control:async()=>({status:"COMPLETED"})};
  const platform=new AutonomousCustomerProductionPlatform({customerControl:customer,executionPlatform:execution});
  const t=await customer.tenants.create({name:"Acme"});
  const p=customer.projects.create({tenantId:t.id,name:"App"});
  await platform.submit({tenantId:t.id,projectId:p.id,objective:"Create app"});
  assert.equal(platform.lineage.list({tenantId:t.id}).length,1);
});

test("v3.00 exposes end-to-end customer production capabilities",()=>{
  const customer=new CustomerControlPlaneV2();
  const platform=new AutonomousCustomerProductionPlatform({customerControl:customer,executionPlatform:{}});
  assert.equal(platform.status().version,"3.50.0");
  assert.equal(platform.status().capabilities.productionPipeline,true);
});


test("customer mission orchestrator carries planning evidence through delivery and production URL",async()=>{
  const transitions=[];
  const mission={id:"mission-1",tenantId:"tenant-1",projectId:"project-1",objective:"Build a tested web app"};
  const missionManager={transition:(id,status,evidence={})=>{transitions.push({id,status,evidence});return {id,status,evidence};}};
  const records=[];
  const factory={
    createDelivery:async input=>({id:"delivery-1",...input}),
    updateDelivery:async(id,patch)=>records.push({id,patch}),
    recordProductionUrl:async input=>records.push({productionUrl:input})
  };
  const executionPlatform={
    control:async()=>({ready:true}),
    externalEndToEnd:async input=>({status:"DELIVERED",commit:"rev-123",productionUrl:"https://app.example.test",deploymentStatus:{id:"deploy-1"},mutation:{result:{commit:"rev-123"}}})
  };
  const orchestrator=new CustomerMissionOrchestrator({
    missionManager,executionPlatform,
    productUnderstanding:{understand:async()=>({features:["app"],acceptanceCriteria:["tests pass"]})},
    architecturePlanner:{plan:async()=>({plan:{stack:"web"},risks:[]})},
    taskDAGGenerator:{generate:async()=>({dag:[{id:"build",dependsOn:[]}]})},
    applicationFactory:factory,
    customerControl:{versions:{record:input=>({version:"v1",...input})}}
  });
  const result=await orchestrator.execute(mission,{context:{delivery:{branch:"jora-candidate",files:[{path:"index.html",content:"ok"}],payload:{repo:"demo"}}}});
  assert.equal(result.status,"DELIVERED");
  assert.equal(result.evidence.planning.specification.features[0],"app");
  assert.equal(result.evidence.planning.architecture.stack,"web");
  assert.equal(result.evidence.planning.dag[0].id,"build");
  assert.equal(result.evidence.delivery.productionUrl,"https://app.example.test");
  assert.equal(result.evidence.version.revision,"rev-123");
  assert.deepEqual(transitions.map(x=>x.status),["RUNNING","PLANNED","DELIVERED"]);
  assert.equal(records.length,2);
  assert.equal(records[0].productionUrl.status,"DELIVERED");
  assert.equal(records[1].patch.revision,"rev-123");
});


test("customer mission blocks before planning or delivery when control gate denies readiness",async()=>{
  const transitions=[];
  let planned=0, delivered=0;
  const orchestrator=new CustomerMissionOrchestrator({
    missionManager:{transition:(id,status,evidence={})=>(transitions.push(status),{id,status,evidence})},
    executionPlatform:{control:async()=>({ready:false,reason:"approval required"}),externalEndToEnd:async()=>{delivered++;}},
    productUnderstanding:{understand:async()=>{planned++;}}
  });
  const result=await orchestrator.execute({id:"blocked-1",tenantId:"t",projectId:"p",objective:"deploy"});
  assert.equal(result.status,"BLOCKED");
  assert.deepEqual(transitions,["RUNNING","BLOCKED"]);
  assert.equal(planned,0);
  assert.equal(delivered,0);
});

test("customer mission records failed delivery and does not publish a production URL",async()=>{
  const transitions=[],records=[];
  const orchestrator=new CustomerMissionOrchestrator({
    missionManager:{transition:(id,status,evidence={})=>(transitions.push(status),{id,status,evidence})},
    executionPlatform:{control:async()=>({ready:true}),externalEndToEnd:async()=>({status:"FAILED",commit:"failed-rev"})},
    applicationFactory:{
      createDelivery:async()=>({id:"delivery-fail"}),
      updateDelivery:async(id,patch)=>records.push({id,patch}),
      recordProductionUrl:async()=>records.push({url:"unexpected"})
    },
    customerControl:{versions:{record:input=>({version:"v1",...input})}},
    productUnderstanding:{understand:async()=>({features:[]})},
    architecturePlanner:{plan:async()=>({plan:{stack:"web"}})},
    taskDAGGenerator:{generate:async()=>({dag:[]})}
  });
  const result=await orchestrator.execute({id:"failed-1",tenantId:"t",projectId:"p",objective:"build"},{context:{delivery:{branch:"candidate",files:[]}}});
  assert.equal(result.status,"FAILED");
  assert.deepEqual(transitions,["RUNNING","PLANNED","FAILED"]);
  assert.equal(records.length,1);
  assert.equal(records[0].patch.status,"FAILED");
  assert.equal(records[0].patch.revision,"failed-rev");
  assert.equal(records[0].patch.productionUrl,null);
});


test("customer policy rejects unknown risk levels instead of bypassing approval rules",()=>{
  const gate=new CustomerPolicyGate();
  assert.deepEqual(gate.evaluate({tenantId:"t",projectId:"p",objective:"deploy",risk:"critical"}),{allowed:false,status:"INVALID_RISK_LEVEL"});
  assert.equal(gate.evaluate({tenantId:"t",projectId:"p",objective:"deploy",risk:"low"}).allowed,true);
  assert.equal(gate.evaluate({tenantId:"t",projectId:"p",objective:"deploy",risk:"high"}).status,"CUSTOMER_APPROVAL_REQUIRED");
});


test("customer policy rejects non-boolean approval claims",()=>{
  const gate=new CustomerPolicyGate();
  assert.equal(gate.evaluate({tenantId:"t",projectId:"p",objective:"deploy",risk:"high",approved:"true"}).status,"INVALID_APPROVAL_VALUE");
  assert.equal(gate.evaluate({tenantId:"t",projectId:"p",objective:"deploy",risk:"high",approved:1}).status,"INVALID_APPROVAL_VALUE");
});

test("customer artifact lineage awaits durable store writes",async()=>{
  let persisted=null;
  const lineage=new (await import("../src/core/autonomous-customer-production-v3.js")).CustomerArtifactLineage({store:{write:async records=>{await new Promise(resolve=>setTimeout(resolve,5));persisted=records;}}});
  const record=await lineage.record({tenantId:"t",projectId:"p",missionId:"m",artifact:"test"});
  assert.equal(persisted[0].id,record.id);
  assert.equal(lineage.list().length,1);
});


test("customer policy validates mission identifiers and objective types",()=>{
  const gate=new CustomerPolicyGate();
  assert.equal(gate.evaluate({tenantId:7,projectId:"p",objective:"build"}).status,"INVALID_MISSION");
  assert.equal(gate.evaluate({tenantId:"t",projectId:"p",objective:{text:"deploy"}}).status,"INVALID_MISSION");
  assert.equal(gate.evaluate({tenantId:"t",projectId:"p",objective:"  "}).status,"INVALID_MISSION");
  assert.equal(gate.evaluate({tenantId:"t",projectId:"p",objective:" build ",risk:" HIGH ",approved:true}).allowed,true);
});


test("customer mission converts initial RUNNING transition errors into a failure result",async()=>{
  const transitions=[];
  const orchestrator=new CustomerMissionOrchestrator({
    missionManager:{transition:(id,status,evidence={})=>{
      transitions.push({status,evidence});
      if(status==="RUNNING") throw new Error("mission state store unavailable");
      return {id,status,evidence};
    }},
    executionPlatform:{control:async()=>({ready:true})}
  });
  const result=await orchestrator.execute({id:"transition-error",tenantId:"t",projectId:"p",objective:"build"});
  assert.equal(result.status,"FAILED");
  assert.equal(result.evidence.error,"mission state store unavailable");
  assert.deepEqual(transitions.map(x=>x.status),["RUNNING","FAILED"]);
});


test("customer artifact lineage does not publish an in-memory record when durable write fails",async()=>{
  const lineage=new (await import("../src/core/autonomous-customer-production-v3.js")).CustomerArtifactLineage({
    store:{write:async()=>{throw new Error("lineage storage unavailable");}}
  });
  await assert.rejects(lineage.record({tenantId:"t",projectId:"p",missionId:"m",artifact:"failed-write"}),/lineage storage unavailable/);
  assert.equal(lineage.list().length,0);
});


test("customer mission manager awaits persistence and rolls back failed transitions",async()=>{
  const {CustomerMissionManager}=await import("../src/core/customer-control-plane-v2.js");
  let failWrites=false;
  const manager=new CustomerMissionManager({store:{write:async()=>{if(failWrites)throw new Error("mission store unavailable");}}});
  const mission=await manager.createDurable({tenantId:"t",projectId:"p",objective:"build"});
  const originalStatus=mission.status;
  failWrites=true;
  await assert.rejects(manager.transition(mission.id,"RUNNING"),/mission store unavailable/);
  assert.equal(manager.get(mission.id).status,originalStatus);
});

test("customer mission orchestrator rejects malformed mission before state mutation",async()=>{
  let transitions=0;
  const orchestrator=new CustomerMissionOrchestrator({missionManager:{transition:async()=>{transitions++;}}});
  const result=await orchestrator.execute({id:"",tenantId:"t",projectId:"p",objective:"build"});
  assert.deepEqual(result,{accepted:false,status:"INVALID_MISSION"});
  assert.equal(transitions,0);
});


test("customer mission cannot report DELIVERED when durable version persistence fails",async()=>{
  const transitions=[];
  const orchestrator=new CustomerMissionOrchestrator({
    missionManager:{transition:async(id,status,evidence={})=>{transitions.push(status);return {id,status,evidence};}},
    executionPlatform:{
      control:async()=>({ready:true}),
      externalEndToEnd:async()=>({status:"DELIVERED",commit:"rev-456",productionUrl:"https://app.example.test"})
    },
    applicationFactory:{
      createDelivery:async()=>({id:"delivery-durable"}),
      updateDelivery:async()=>{},
      recordProductionUrl:async()=>{}
    },
    customerControl:{versions:{
      recordDurable:async()=>{throw new Error("version store unavailable");},
      record:()=>({id:"legacy-version"})
    }},
    productUnderstanding:{understand:async()=>({features:["app"]})},
    architecturePlanner:{plan:async()=>({plan:{stack:"web"}})},
    taskDAGGenerator:{generate:async()=>({dag:[]})}
  });
  const result=await orchestrator.execute(
    {id:"durable-failure",tenantId:"t",projectId:"p",objective:"build and deploy"},
    {context:{delivery:{branch:"candidate",files:[]}}}
  );
  assert.equal(result.status,"FAILED");
  assert.equal(result.evidence.error,"version store unavailable");
  assert.equal(transitions.at(-1),"FAILED");
  assert.equal(transitions.includes("DELIVERED"),false);
});
