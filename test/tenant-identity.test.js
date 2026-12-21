import test from "node:test";
import assert from "node:assert/strict";
import {createIdentityContext,assertTenantScope,assertUserOwnership,tenantStorageNamespace,assertTenantQuota} from "../src/core/tenant-identity.js";

test("identity context canonicalizes trusted identity and roles",()=>{
  const ctx=createIdentityContext({userId:" user-1 ",organizationId:"org-1",tenantId:"tenant-1",roles:["Admin","admin","member"]});
  assert.equal(ctx.userId,"user-1");
  assert.equal(ctx.tenantId,"tenant-1");
  assert.deepEqual(ctx.roles,["admin","member"]);
  assert.throws(()=>{ctx.tenantId="other";},TypeError);
});
test("identity context rejects missing and unsafe identity values",()=>{
  assert.throws(()=>createIdentityContext({userId:"",tenantId:"t"}),/userId must be/);
  assert.throws(()=>createIdentityContext({userId:"u",tenantId:"../other"}),/tenantId must be/);
  assert.throws(()=>createIdentityContext({userId:"u",tenantId:"t",roles:[3]}),/roles must be/);
});
test("tenant scope denies cross-tenant resources and missing context",()=>{
  const ctx=createIdentityContext({userId:"u1",tenantId:"t1"});
  assert.equal(assertTenantScope(ctx,{tenantId:"t1"}),true);
  assert.throws(()=>assertTenantScope(ctx,{tenantId:"t2"}),/cross-tenant access denied/);
  assert.throws(()=>assertTenantScope(null,{tenantId:"t1"}),/verified tenant identity/);
  assert.throws(()=>assertTenantScope(ctx,{}),/resource tenant identity/);
});
test("ownership checks require exact verified user",()=>{
  const ctx=createIdentityContext({userId:"u1",tenantId:"t1"});
  assert.equal(assertUserOwnership(ctx,{ownerUserId:"u1"}),true);
  assert.throws(()=>assertUserOwnership(ctx,{ownerUserId:"u2"}),/resource ownership denied/);
});
test("storage namespace always includes validated tenant and resource scope",()=>{
  const ctx=createIdentityContext({userId:"u1",tenantId:"t1"});
  assert.equal(tenantStorageNamespace(ctx,"project","p-1"),"tenant/t1/project/p-1");
  assert.throws(()=>tenantStorageNamespace(ctx,"../project","p"),/resourceType must be/);
});
test("tenant quota validates bounds and blocks over-limit requests",()=>{
  assert.deepEqual(assertTenantQuota({used:4,requested:2,limit:8}),{used:4,requested:2,limit:8,remaining:2});
  assert.throws(()=>assertTenantQuota({used:7,requested:2,limit:8}),/tenant resource quota exceeded/);
  assert.throws(()=>assertTenantQuota({used:-1,requested:1,limit:8}),/used must be/);
});

test("tenant middleware obtains verified principal and blocks resource tenant mismatch",async()=>{
  const {createTenantAuthorizationMiddleware}=await import("../src/core/tenant-identity.js");
  let nextError=null;const req={};const next=e=>{nextError=e??null;};
  const store={authorize:async p=>createIdentityContext(p)};
  const guard=createTenantAuthorizationMiddleware({store,resolvePrincipal:async()=>({userId:"u1",tenantId:"t1"}),resolveResource:async()=>({tenantId:"t2"})});
  await guard(req,{},next);
  assert.match(nextError.message,/cross-tenant access denied/);
  assert.equal(req.tenantContext,undefined);
});
test("tenant middleware refuses unverified or incomplete principal",async()=>{
  const {createTenantAuthorizationMiddleware}=await import("../src/core/tenant-identity.js");
  let error;const guard=createTenantAuthorizationMiddleware({store:{authorize:async()=>{}},resolvePrincipal:async()=>({userId:"u1"})});
  await guard({}, {}, e=>{error=e;});assert.match(error.message,/verified principal/);
});
