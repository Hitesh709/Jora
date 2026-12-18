import test from "node:test";
import assert from "node:assert/strict";
import { AgentRuntime, ModelGateway, ToolRegistry, Sandbox, AgentRegistry, TaskRegistry, Orchestrator, STATUS } from "../src/index.js";

test("tool registry enforces permissions", async () => {
  const tools = new ToolRegistry();
  tools.register({name:"echo", inputSchema:{type:"object"}, permissions:["basic"], handler:({value})=>value});
  assert.deepEqual(await tools.execute("echo",{value:"ok"},["basic"]),"ok");
  await assert.rejects(() => tools.execute("echo",{value:"no"},[]), /Permission denied/);
});

test("tool registry rejects invalid required fields and types before invoking handlers", async () => {
  let invoked = false;
  const tools = new ToolRegistry();
  tools.register({
    name:"write",
    inputSchema:{type:"object",required:["path","content"],properties:{path:{type:"string",minLength:1},content:{type:"string"}},additionalProperties:false},
    permissions:["write"],
    handler:async()=>{invoked=true;return "written";}
  });
  await assert.rejects(()=>tools.execute("write",{path:"",content:"ok"},["write"]),/too short/);
  await assert.rejects(()=>tools.execute("write",{path:"file",content:12},["write"]),/must be string/);
  await assert.rejects(()=>tools.execute("write",{path:"file",content:"ok",extra:true},["write"]),/not allowed/);
  assert.equal(invoked,false);
  assert.equal(await tools.execute("write",{path:"file",content:"ok"},["write"]),"written");
});

test("tool registry rejects duplicate names and invalid permission declarations", () => {
  const tools=new ToolRegistry();
  const handler=()=>{};
  tools.register({name:"once",handler});
  assert.throws(()=>tools.register({name:"once",handler}),/already registered/);
  assert.throws(()=>tools.register({name:"bad",handler,permissions:["",3]}),/permissions/);
});

test("model gateway routes to registered provider", async () => {
  const gateway = new ModelGateway({defaultModel:"mock"});
  gateway.register("mock",{complete:async()=>({content:"hello"})});
  const result = await gateway.complete({messages:[]});
  assert.equal(result.content,"hello");
  assert.equal(result.model,"mock");
});

test("model gateway prevents silent provider replacement and validates responses", async () => {
  const gateway=new ModelGateway({defaultModel:"mock"});
  gateway.register("mock",{complete:async()=>({content:"first"})});
  assert.throws(()=>gateway.register("mock",{complete:async()=>({content:"replacement"})}),/already registered/);
  gateway.register("mock",{complete:async()=>({content:"replacement"})},{replace:true});
  assert.equal((await gateway.complete({messages:[]})).content,"replacement");
  gateway.register("broken",{complete:async()=>"not-an-object"});
  await assert.rejects(()=>gateway.complete({model:"broken"}),/invalid response/);
  assert.throws(()=>new ModelGateway({defaultModel:""}),/defaultModel/);
});

test("agent runtime can execute a tool then finish", async () => {
  const tools = new ToolRegistry();
  tools.register({name:"echo", permissions:["basic"], handler:({value})=>({value})});
  let call = 0;
  const gateway = new ModelGateway({defaultModel:"mock"});
  gateway.register("mock",{complete:async ({messages}) => {
    call++;
    if (call === 1) return {toolCall:{name:"echo",arguments:{value:"done"}}};
    return {content:messages[0].content};
  }});
  const runtime = new AgentRuntime({toolRegistry:tools,modelGateway:gateway});
  const result = await runtime.run({id:"coder",permissions:["basic"]},"build");
  assert.equal(result.status,"COMPLETED");
  assert.equal(call,2);
});

test("agent runtime rejects invalid inputs and malformed tool calls", async () => {
  const tools=new ToolRegistry();
  const gateway=new ModelGateway({defaultModel:"mock"});
  gateway.register("mock",{complete:async()=>({toolCall:{arguments:{}}})});
  const runtime=new AgentRuntime({toolRegistry:tools,modelGateway:gateway});
  await assert.rejects(()=>runtime.run({id:"agent"},42),/Input is required/);
  await assert.rejects(()=>runtime.run({id:"agent"},"task",{maxSteps:0}),/maxSteps/);
  await assert.rejects(()=>runtime.run({id:"agent"},"task"),/invalid tool call/);
  gateway.register("mock",{complete:async()=>({content:123})},{replace:true});
  await assert.rejects(()=>runtime.run({id:"agent"},"task"),/content must be a string/);
});

test("sandbox enforces execution timeout", async () => {
  const sandbox = new Sandbox({executor:async()=>new Promise(r=>setTimeout(()=>r("late"),100)),limits:{timeoutMs:10}});
  await assert.rejects(() => sandbox.run("slow"), /Sandbox timeout/);
});

test("sandbox validates limits, caps output and rejects unserializable results", async () => {
  assert.throws(()=>new Sandbox({executor:async()=>{},limits:{timeoutMs:0}}),/timeoutMs/);
  assert.throws(()=>new Sandbox({executor:async()=>{},limits:{maxOutputBytes:0}}),/maxOutputBytes/);
  const large=new Sandbox({executor:async()=>({data:"x".repeat(100)}),limits:{maxOutputBytes:20}});
  await assert.rejects(()=>large.run("inspect"),/output limit/);
  const circular={};circular.self=circular;
  const invalid=new Sandbox({executor:async()=>circular});
  await assert.rejects(()=>invalid.run("inspect"),/not serializable/);
  await assert.rejects(()=>invalid.run("inspect",{timeoutMs:0}),/positive finite/);
});

test("agent registry versions agents", () => {
  const registry = new AgentRegistry();
  registry.register({id:"coder",version:1,capabilities:["coding"]});
  assert.equal(registry.get("coder").version,1);
});

test("task registry returns defensive copies and evidence updates", () => {
  const registry=new TaskRegistry([{id:"a",status:STATUS.READY}]);
  const external=registry.get("a");
  external.status=STATUS.DONE;
  external.evidence.push("fake");
  assert.equal(registry.get("a").status,STATUS.READY);
  assert.deepEqual(registry.get("a").evidence,[]);
  const updated=registry.recordEvidence("a",{kind:"test",passed:true});
  assert.equal(updated.evidence.length,1);
  assert.deepEqual(registry.get("a").evidence[0],{kind:"test",passed:true});
  assert.throws(()=>registry.recordEvidence("a",null),/Evidence is required/);
});

test("task registry rejects unknown and self dependencies", () => {
  assert.throws(()=>new TaskRegistry([{id:"a",dependencies:["missing"]}]),/Unknown dependency/);
  assert.throws(()=>new TaskRegistry([{id:"a",dependencies:["a"]}]),/cannot depend on itself/);
  assert.throws(()=>new TaskRegistry([{id:"a"},{id:"a"}]),/already exists/);
});

test("task registry enforces dependency completion before starting", () => {
  const registry=new TaskRegistry([{id:"base",status:STATUS.READY},{id:"next",status:STATUS.READY,dependencies:["base"]}]);
  assert.equal(registry.canStart("next"),false);
  assert.throws(()=>registry.transition("next",STATUS.IN_PROGRESS),/Dependencies are not complete/);
  registry.transition("base",STATUS.IN_PROGRESS);
  registry.transition("base",STATUS.IMPLEMENTED);
  registry.transition("base",STATUS.TESTING);
  registry.transition("base",STATUS.REVIEW);
  registry.transition("base",STATUS.APPROVED);
  registry.transition("base",STATUS.DEPLOYED);
  registry.transition("base",STATUS.DONE);
  assert.equal(registry.canStart("next"),true);
  assert.equal(registry.transition("next",STATUS.IN_PROGRESS).status,STATUS.IN_PROGRESS);
});

test("orchestrator sorts priority levels safely and validates limits", () => {
  const registry=new TaskRegistry([
    {id:"low",priority:"P3",status:STATUS.READY},
    {id:"high",priority:"P1",status:STATUS.READY},
    {id:"numeric",priority:0,status:STATUS.READY},
    {id:"normal",priority:"P2",status:STATUS.READY}
  ]);
  const orchestrator=new Orchestrator({registry});
  assert.deepEqual(orchestrator.readyTasks().map(t=>t.id),["numeric","high","normal","low"]);
  assert.deepEqual(orchestrator.readyTasks(2).map(t=>t.id),["numeric","high"]);
  assert.throws(()=>orchestrator.readyTasks(-1),/non-negative integer/);
  assert.throws(()=>orchestrator.plan("  "),/Objective is required/);
});
