import test from "node:test";
import assert from "node:assert/strict";
import {CustomerApplicationFactoryControlPlane,CustomerArtifactSecurityGate,CustomerProductionUrlRegistry} from "../src/core/customer-application-factory-v3.70.js";
import {CustomerPlanBillingController} from "../src/core/customer-saas-control-plane-v3.80.js";

test("v3.71-v3.80 customer SaaS control foundation",async()=>{
  const data=[]; const store={async read(){return data;},async write(v){data.splice(0,data.length,...v);}};
  const urls=new CustomerProductionUrlRegistry({store});
  await urls.record({tenantId:"t",projectId:"p",missionId:"m",url:"https://app.example",status:"DELIVERED"});
  assert.equal(urls.list({tenantId:"t"})[0].url,"https://app.example");
});

test("v3.71 security remains enforced for SaaS delivery",()=>{
  const factory=new CustomerApplicationFactoryControlPlane({security:new CustomerArtifactSecurityGate()});
  assert.equal(factory.validateArtifacts({files:[{path:".git/config",content:"x"}]}).allowed,false);
  assert.equal(factory.status().version,"3.70.0");
});


test("customer identity and API key writes roll back memory on persistence failure",async()=>{
 const failing={async read(){return [];},async write(){throw new Error("database unavailable");}};
 const {CustomerIdentityDirectory,CustomerApiKeyManager}=await import("../src/core/customer-saas-control-plane-v3.80.js");
 const identities=new CustomerIdentityDirectory({store:failing});
 await assert.rejects(()=>identities.create({tenantId:"t1",email:"a@example.com"}),/database unavailable/);
 assert.equal(identities.list().length,0);
 const keys=new CustomerApiKeyManager({store:failing});
 await assert.rejects(()=>keys.issue({tenantId:"t1",projectId:"p1"}),/database unavailable/);
 assert.equal(keys.list().length,0);
});

test("API key revocation restores active state when durable save fails",async()=>{
 let fail=false;const store={async read(){return [];},async write(){if(fail)throw new Error("database unavailable");}};
 const {CustomerApiKeyManager}=await import("../src/core/customer-saas-control-plane-v3.80.js");
 const keys=new CustomerApiKeyManager({store});const issued=await keys.issue({tenantId:"t1",projectId:"p1"});fail=true;
 await assert.rejects(()=>keys.revoke(issued.id),/database unavailable/);
 assert.equal(keys.list()[0].status,"ACTIVE");
});


test("billing events roll back memory when durable write fails",async()=>{let fail=false;const store={async read(){return [];},async write(){if(fail)throw new Error("db unavailable");}};const {CustomerPlanBillingController}=await import("../src/core/customer-saas-control-plane-v3.80.js");const billing=new CustomerPlanBillingController({store});await billing.record({tenantId:"t1",metric:"missions",quantity:1,unitPrice:2});fail=true;await assert.rejects(()=>billing.record({tenantId:"t1",metric:"missions",quantity:1,unitPrice:2}),/db unavailable/);assert.equal(billing.summary({tenantId:"t1"}),2);assert.equal(billing.events.length,1);});

test("legacy API key hash migration rolls back memory on durable write failure",async()=>{let fail=false;const secret="jora_legacysecret";const store={async read(){return [{id:"k1",tenantId:"t1",projectId:"p1",status:"ACTIVE",secretHash:Buffer.from(secret).toString("base64")}];},async write(){if(fail)throw new Error("db unavailable");}};const {CustomerApiKeyManager}=await import("../src/core/customer-saas-control-plane-v3.80.js");const keys=new CustomerApiKeyManager({store});await keys.load();fail=true;await assert.rejects(()=>keys.authenticate(secret),/db unavailable/);assert.equal(keys.keys[0].secretHash,Buffer.from(secret).toString("base64"));});


test("billing event durable writes append atomically and avoid whole-array overwrite",async()=>{const saved=[];let writes=0;const store={appendItem:async(event)=>saved.push(event),write:async()=>{writes++;throw new Error("stale full-state write must not occur");}};const billing=new CustomerPlanBillingController({store});const event=await billing.record({tenantId:"t1",metric:"missions",quantity:2,unitPrice:3});assert.equal(event.amount,6);assert.equal(saved.length,1);assert.equal(billing.events.length,1);assert.equal(writes,0);});
