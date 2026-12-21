import test from "node:test";
import assert from "node:assert/strict";
import {AuthSecurityService} from "../src/core/auth-security-service.js";

test("sessions authenticate, rotate refresh tokens, and invalidate previous access",()=>{
  let now=1000;const auth=new AuthSecurityService({clock:()=>now,sessionTtlMs:1000,refreshTtlMs:5000});
  const first=auth.createSession({userId:"u1",tenantId:"t1",roles:["member"],permissions:["project:read"]});
  assert.deepEqual(auth.authenticate(first.accessToken,first.sessionId),{id:"u1",tenantId:"t1",roles:["member"],permissions:["project:read"],sessionId:first.sessionId});
  const rotated=auth.rotateRefresh(first.refreshToken);assert.ok(rotated);
  assert.equal(auth.authenticate(first.accessToken,first.sessionId),null);
  assert.equal(auth.authenticate(rotated.accessToken,rotated.sessionId).id,"u1");
  assert.equal(auth.rotateRefresh(first.refreshToken),null,"reuse of old refresh token revokes the session");
  assert.equal(auth.authenticate(rotated.accessToken,rotated.sessionId),null);
});

test("session revocation and expiry fail closed",()=>{
  let now=0;const auth=new AuthSecurityService({clock:()=>now,sessionTtlMs:50});
  const session=auth.createSession({userId:"u"});
  assert.equal(auth.revokeSession(session.sessionId),true);
  assert.equal(auth.authenticate(session.accessToken,session.sessionId),null);
  const next=auth.createSession({userId:"u"});now=51;
  assert.equal(auth.authenticate(next.accessToken,next.sessionId),null);
});

test("API tokens enforce scope, expiry, tenant and explicit revocation",()=>{
  let now=0;const auth=new AuthSecurityService({clock:()=>now,apiTokenTtlMs:100});
  const token=auth.issueApiToken({userId:"u",tenantId:"t",scopes:["build:read"],ttlMs:20});
  assert.equal(auth.authenticateApiToken(token.token,"build:read").tenantId,"t");
  assert.equal(auth.authenticateApiToken(token.token,"build:write"),null);
  assert.equal(auth.revokeApiToken(token.id,"other"),false);
  assert.equal(auth.revokeApiToken(token.id,"u"),true);
  assert.equal(auth.authenticateApiToken(token.token),null);
});

test("login limiter counts failures, resets on success, and expires window",()=>{
  let now=0;const auth=new AuthSecurityService({clock:()=>now,maxLoginAttempts:2,loginWindowMs:100});
  assert.equal(auth.checkLoginRateLimit("ip:user").allowed,true);
  auth.recordLoginFailure("ip:user");assert.equal(auth.checkLoginRateLimit("ip:user").allowed,true);
  auth.recordLoginFailure("ip:user");assert.equal(auth.checkLoginRateLimit("ip:user").allowed,false);
  auth.recordLoginSuccess("ip:user");assert.equal(auth.checkLoginRateLimit("ip:user").allowed,true);
  auth.recordLoginFailure("ip:user");auth.recordLoginFailure("ip:user");now=101;
  assert.equal(auth.checkLoginRateLimit("ip:user").allowed,true);
});

test("password policy and scrypt hashing use timing-safe verification",async()=>{
  assert.equal(AuthSecurityService.validatePassword("weak").valid,false);
  const stored=await AuthSecurityService.hashPassword("Secure-Password-2026!");
  assert.equal(await AuthSecurityService.verifyPassword("Secure-Password-2026!",stored),true);
  assert.equal(await AuthSecurityService.verifyPassword("wrong",stored),false);
  assert.equal(await AuthSecurityService.verifyPassword("x",{algorithm:"unknown"}),false);
});

test("auth audit records security lifecycle events without raw credentials",()=>{
  const auth=new AuthSecurityService({clock:()=>123});
  const s=auth.createSession({userId:"u"});auth.revokeSession(s.sessionId);
  const events=auth.auditEvents();
  assert.deepEqual(events.map(x=>x.type),["SESSION_CREATED","SESSION_REVOKED"]);
  assert.ok(events.every(x=>!JSON.stringify(x).includes(s.accessToken)));
});
