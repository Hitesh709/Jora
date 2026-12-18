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
    customer:{versions:{record:input=>({version:"v1",...input})}}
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
