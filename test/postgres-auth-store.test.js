import test from "node:test";
import assert from "node:assert/strict";
import {PostgresAuthStore} from "../src/core/postgres-auth-store.js";

function fakePool(){
  const calls=[];return {calls,async query(sql,args=[]){calls.push({sql,args});return {rows:[],rowCount:0};}};
}
test("Postgres auth store initializes isolated session/token/audit tables",async()=>{
  const pool=fakePool(),store=new PostgresAuthStore({pool,namespace:"test-app"});
  await store.initialize();await store.initialize();
  assert.equal(pool.calls.filter(x=>x.sql.includes("CREATE TABLE IF NOT EXISTS jora_auth_sessions")).length,1);
  assert.ok(pool.calls.some(x=>x.sql.includes("jora_auth_api_tokens")));
  assert.ok(pool.calls.some(x=>x.sql.includes("jora_auth_audit")));
  assert.ok(pool.calls.filter(x=>x.args.length).every(x=>x.args[0]==="test-app"));
});
test("Postgres auth store creates session and stores credential digests, not plaintext",async()=>{
  const pool=fakePool(),store=new PostgresAuthStore({pool});
  const session=await store.createSession({userId:"u",tenantId:"t",roles:["member"]});
  assert.ok(session.accessToken&&session.refreshToken&&session.sessionId);
  const insert=pool.calls.find(x=>x.sql.includes("INSERT INTO jora_auth_sessions"));
  assert.ok(insert);assert.notEqual(insert.args[7],session.accessToken);assert.notEqual(insert.args[8],session.refreshToken);
  assert.ok(pool.calls.some(x=>x.sql.includes("INSERT INTO jora_auth_audit")));
});
test("Postgres auth store API token credentials are hashed and scopes persisted",async()=>{
  const pool=fakePool(),store=new PostgresAuthStore({pool});
  const token=await store.issueApiToken({userId:"u",tenantId:"tenant-x",scopes:["jobs:read"],ttlMs:5000});
  const insert=pool.calls.find(x=>x.sql.includes("INSERT INTO jora_auth_api_tokens"));
  assert.ok(token.token);assert.notEqual(insert.args[4],token.token);
  assert.equal(insert.args[3],"tenant-x");assert.deepEqual(JSON.parse(insert.args[5]),["jobs:read"]);
});
test("Postgres auth store revocation is scoped by owner and namespace",async()=>{
  const pool=fakePool(),store=new PostgresAuthStore({pool,namespace:"tenant-app"});
  assert.equal(await store.revokeApiToken("token-id","owner"),false);
  const update=pool.calls.find(x=>x.sql.includes("UPDATE jora_auth_api_tokens"));
  assert.deepEqual(update.args.slice(0,3),["tenant-app","token-id","owner"]);
});
