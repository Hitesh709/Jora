import test from "node:test";
import assert from "node:assert/strict";
import {CustomerApplicationFactoryControlPlane,CustomerArtifactSecurityGate,CustomerProductionUrlRegistry} from "../src/core/customer-application-factory-v3.70.js";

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
