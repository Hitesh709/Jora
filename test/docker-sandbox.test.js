import test from "node:test";
import assert from "node:assert/strict";
import {DockerSandbox} from "../src/core/docker-sandbox.js";

test("DockerSandbox builds hardened default arguments with valid absolute workspace",()=>{
  const sandbox=new DockerSandbox({runner:{run(){}}});
  const args=sandbox.buildArgs({cwd:"/tmp/jora-work",command:"npm",commandArgs:["test"]});
  assert.ok(args.includes("--network"));
  assert.ok(args.includes("none"));
  assert.ok(args.includes("--cap-drop"));
  assert.ok(args.includes("ALL"));
  assert.ok(args.includes("--read-only"));
  assert.ok(args.includes("/tmp/jora-work:/workspace:rw"));
});

test("DockerSandbox rejects relative workspace paths and malformed commands",()=>{
  const sandbox=new DockerSandbox({runner:{run(){}}});
  assert.throws(()=>sandbox.buildArgs({cwd:"workspace"}),/absolute sandbox cwd/);
  assert.throws(()=>sandbox.buildArgs({cwd:"/tmp/w",command:""}),/command and string commandArgs/);
  assert.throws(()=>sandbox.buildArgs({cwd:"/tmp/w",commandArgs:[{}]}),/command and string commandArgs/);
});

test("DockerSandbox rejects invalid or out-of-range published ports",()=>{
  const sandbox=new DockerSandbox({runner:{run(){}}});
  assert.throws(()=>sandbox.buildArgs({cwd:"/tmp/w",ports:[0]}),/ports must be integers/);
  assert.throws(()=>sandbox.buildArgs({cwd:"/tmp/w",ports:[65536]}),/ports must be integers/);
  assert.throws(()=>sandbox.buildArgs({cwd:"/tmp/w",ports:["abc"]}),/ports must be integers/);
});
