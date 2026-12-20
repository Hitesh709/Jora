import test from "node:test";
import assert from "node:assert/strict";
import {ProcessSandbox} from "../src/core/real-sandbox.js";

test("ProcessSandbox returns structured nonzero command failure instead of throwing",async()=>{
  const sandbox=new ProcessSandbox({command:process.execPath,timeoutMs:5000});
  const result=await sandbox.run(["-e","process.stdout.write('partial');process.exit(7)"],{cwd:process.cwd()});
  assert.equal(result.ok,false);
  assert.equal(result.code,7);
  assert.equal(result.stdout,"partial");
});

test("ProcessSandbox validates cwd and argument types",async()=>{
  const sandbox=new ProcessSandbox({command:process.execPath});
  await assert.rejects(()=>sandbox.run(["-e","1"],{}),/cwd is required/);
  await assert.rejects(()=>sandbox.run([{}],{cwd:process.cwd()}),/sandbox args must be strings/);
});

test("ProcessSandbox reports command timeout as a bounded failure",async()=>{
  const sandbox=new ProcessSandbox({command:process.execPath,timeoutMs:100});
  const result=await sandbox.run(["-e","setTimeout(()=>{},10000)"],{cwd:process.cwd()});
  assert.equal(result.ok,false);
  assert.equal(result.timedOut,true);
});
