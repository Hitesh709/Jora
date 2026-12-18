import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {writeWorkspaceFiles,readWorkspaceFile} from "../src/core/workspace-engine.js";
import {ModelProjectBuilder,AutonomousBuildPipeline} from "../src/index.js";

function makeBuilder(text,writes,calls=[]) {
  return new ModelProjectBuilder({
    modelGateway:{complete:async(request)=>{calls.push(request);return {text,model:"test"}}},
    repository:{write:async(p,c)=>{writes.push([p,c]);return {path:p}}}
  });
}

test("model project builder parses and writes generated files",async()=>{
  const writes=[];
  const builder=makeBuilder(JSON.stringify({files:[{path:"index.js",content:"console.log('ok')"}]}),writes);
  const result=await builder.build({command:"build agent",specification:{}});
  assert.equal(result.status,"SUCCEEDED");
  assert.equal(writes.length,1);
});

test("model project builder accepts prose plus a complete JSON object",async()=>{
  const writes=[];
  const payload=JSON.stringify({files:[{path:"app.js",content:"export default 1;"}]});
  const builder=makeBuilder("Here is the project:\n"+payload+"\nDone.",writes);
  const result=await builder.build({command:"build app",specification:{}});
  assert.equal(result.status,"SUCCEEDED");
  assert.deepEqual(writes,[["app.js","export default 1;"]]);
});

test("model project builder ignores a trailing JSON document",async()=>{
  const writes=[];
  const project=JSON.stringify({files:[{path:"main.js",content:"console.log('ok')"}]});
  const trailing=JSON.stringify({status:"DONE",message:"extra model metadata"});
  const builder=makeBuilder(project+trailing,writes);
  const result=await builder.build({command:"build app",specification:{}});
  assert.equal(result.status,"SUCCEEDED");
  assert.deepEqual(writes,[["main.js","console.log('ok')"]]);
});

test("autonomous build pipeline evaluates sandbox tests",async()=>{
  const p=new AutonomousBuildPipeline({projectBuilder:{build:async()=>({status:"SUCCEEDED"})},testRunner:async()=>({ok:true}),evaluator:{evaluate:x=>({passed:true,...x})}});
  const result=await p.executeProject({request:{command:"x"},specification:{}});
  assert.equal(result.status,"SUCCEEDED");
  const evaluation=await p.evaluateProject({request:{command:"x",context:{}},specification:{},result});
  assert.equal(evaluation.passed,true);
});


test("autonomous build pipeline uses repository workspace when request context has no workspace",async()=>{
  let testedCwd=null;
  const p=new AutonomousBuildPipeline({
    projectBuilder:{
      repository:{root:"/tmp/jora-generated-project"},
      build:async()=>({status:"SUCCEEDED"})
    },
    testRunner:async({cwd})=>{testedCwd=cwd;return {ok:true}},
    evaluator:{evaluate:x=>({passed:true,...x})}
  });
  const result=await p.executeProject({request:{command:"today's date",context:{}},specification:{}});
  const evaluation=await p.evaluateProject({request:{command:"today's date",context:{}},specification:{},result});
  assert.equal(evaluation.passed,true);
  assert.equal(testedCwd,"/tmp/jora-generated-project");
});


test("model project builder passes product planning and demands real workflows",async()=>{
  const writes=[];
  const calls=[];
  const builder=makeBuilder(JSON.stringify({files:[{path:"src/index.html",content:"<main>booking workflow</main>"}]}),writes,calls);
  await builder.build({
    command:"Build a restaurant booking platform",
    specification:{goals:["search restaurants","create booking"],entities:["restaurant","booking"]},
    context:{planning:{architecture:{components:["search","booking"]},dag:{nodes:[{title:"Implement booking workflow"}]}}}
  });
  const prompt=calls[0].messages.find(message=>message.role==="user").content;
  assert.match(prompt,/restaurant booking platform/i);
  assert.match(prompt,/search restaurants/i);
  assert.match(prompt,/Implement booking workflow/i);
  assert.match(prompt,/real implementation/i);
});


test("autonomous build pipeline repairs a failed project and verifies it on retry",async()=>{
  let testRuns=0;
  const buildContexts=[];
  const p=new AutonomousBuildPipeline({
    maxRepairCycles:2,
    projectBuilder:{
      repository:{root:"/tmp/jora-generated-project"},
      build:async(args)=>{
        buildContexts.push(args.context);
        return {status:"SUCCEEDED",files:[{path:"src/index.js",hash:"fixed"}]};
      }
    },
    testRunner:async()=>{
      testRuns++;
      return testRuns===1
        ? {ok:false,code:1,stderr:"AssertionError: expected booking button"}
        : {ok:true,code:0,stdout:"2 tests passed"};
    },
    evaluator:{evaluate:x=>({passed:x.testsPassed&&x.securityPassed,...x})}
  });
  const result=await p.executeProject({request:{command:"Build booking app",context:{}},specification:{}});
  const evaluation=await p.evaluateProject({
    request:{command:"Build booking app",context:{}},
    specification:{},
    result
  });
  assert.equal(testRuns,2);
  assert.equal(evaluation.passed,true);
  assert.equal(evaluation.repairCycles,1);
  assert.match(buildContexts[1].repairFeedback.diagnosis,/failed/i);
});


test("repair cycle receives the real project snapshot and failing file list",async()=>{
  let repairContext=null;
  const repository={
    root:"/tmp/jora-repair",
    snapshot:async()=>[{path:"src/index.js",content:"broken()"}],
    write:async(p,c)=>({path:p})
  };
  const p=new AutonomousBuildPipeline({
    maxRepairCycles:1,
    projectBuilder:{
      repository,
      build:async(args)=>{ repairContext=args.context; return {status:"SUCCEEDED",files:[]}; }
    },
    testRunner:async()=>({ok:false,code:1,files:["src/index.js"],stderr:"AssertionError"}),
    evaluator:{evaluate:x=>({passed:false,...x})}
  });
  await p.evaluateProject({request:{command:"repair app",context:{}},specification:{},result:{status:"SUCCEEDED"}});
  assert.deepEqual(repairContext.existingProject.files,[{path:"src/index.js",content:"broken()"}]);
  assert.deepEqual(repairContext.repairFeedback.failingFiles,["src/index.js"]);
});


test("runtime verifier checks the generated application's HTTP response",async()=>{
  const calls=[];
  const verifier=(await import("../src/core/project-runtime-verifier.js")).createProjectRuntimeVerifier({
    sandbox:{
      start:async(args)=>{
        calls.push(args);
        return {ok:true,stop:async()=>{calls.push({stopped:true});}};
      }
    },
    port:4173
  });
  const originalFetch=globalThis.fetch;
  globalThis.fetch=async()=>new Response("<html>Jora app</html>",{
    status:200,
    headers:{"content-type":"text/html"}
  });
  try {
    const result=await verifier({cwd:"/tmp/jora-app"});
    assert.equal(result.ok,true);
    assert.equal(result.status,200);
    assert.equal(calls[0].ports[0],4173);
    assert.equal(calls[1].stopped,true);
  } finally {
    globalThis.fetch=originalFetch;
  }
});

test("model project builder rejects duplicate paths before writing any file",async()=>{
  const writes=[];
  const builder=makeBuilder(JSON.stringify({files:[
    {path:"src/App.js",content:"first"},
    {path:"src/app.js",content:"duplicate on case-insensitive filesystems"}
  ]}),writes);
  await assert.rejects(()=>builder.build({command:"build app",specification:{}}),/Duplicate generated file path/);
  assert.deepEqual(writes,[]);
});

test("model project builder rejects traversal and reserved dependency paths before writing",async()=>{
  for(const unsafePath of ["../outside.js","src/../../outside.js","node_modules/pkg/index.js","/etc/passwd","C:/Windows/file.js"]){
    const writes=[];
    const builder=makeBuilder(JSON.stringify({files:[{path:unsafePath,content:"bad"}]}),writes);
    await assert.rejects(()=>builder.build({command:"build app",specification:{}}),/Unsafe generated file path|reserved directory/);
    assert.deepEqual(writes,[],`unexpected partial write for ${unsafePath}`);
  }
});


test("workspace file reads and writes reject symlink escapes",async()=>{
  const base=await fs.mkdtemp(path.join(os.tmpdir(),"jora-symlink-test-"));
  const root=path.join(base,"workspace");
  const outside=path.join(base,"outside");
  await fs.mkdir(root);
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside,"secret.txt"),"outside data");
  await fs.symlink(outside,path.join(root,"linked"),"dir");
  await assert.rejects(()=>writeWorkspaceFiles(root,[{path:"linked/overwrite.txt",content:"escape"}]),/symlink/);
  await assert.rejects(()=>readWorkspaceFile(root,"linked/secret.txt"),/symlink/);
  assert.equal(await fs.readFile(path.join(outside,"secret.txt"),"utf8"),"outside data");
  await fs.rm(base,{recursive:true,force:true});
});

test("model project builder preserves omitted files and only applies explicit deletions",async()=>{
  const writes=[];
  const deletes=[];
  const builder=new ModelProjectBuilder({
    modelGateway:{complete:async()=>({text:JSON.stringify({files:[{path:"src/app.js",content:"updated"}],deleteFiles:["old-feature.js"]}),model:"test"})},
    repository:{write:async(path,content)=>{writes.push([path,content]);return {path};},deleteFile:async(path)=>{deletes.push(path);return {deleted:true,path};}}
  });
  const result=await builder.build({command:"update app",specification:{},context:{existingProject:{files:[{path:"keep-me.js",content:"old"}]}}});
  assert.deepEqual(writes,[["src/app.js","updated"]]);
  assert.deepEqual(deletes,["old-feature.js"]);
  assert.deepEqual(result.deleted,[{deleted:true,path:"old-feature.js"}]);
});
test("model project builder rejects unsafe explicit deletion paths before writing",async()=>{
  const writes=[];
  const builder=new ModelProjectBuilder({
    modelGateway:{complete:async()=>({text:JSON.stringify({files:[{path:"safe.js",content:"ok"}],deleteFiles:["../outside.js"]}),model:"test"})},
    repository:{write:async(path,content)=>writes.push([path,content]),deleteFile:async()=>{}}
  });
  await assert.rejects(()=>builder.build({command:"update app",specification:{}}),/Unsafe deletion path/);
  assert.deepEqual(writes,[]);
});


test("model project builder receives validated autonomous architecture, traceability, and security evidence",async()=>{
  const writes=[];
  const calls=[];
  const builder=makeBuilder(JSON.stringify({files:[{path:"src/app.js",content:"export const ready=true;"}]}),writes,calls);
  const architecturePlan={
    contract:{id:"ARCH-RACING-52",objective:"Build mini racing game",components:[{id:"race-ui",name:"Race UI"}],decisions:[{id:"ADR-1",decision:"Keep gameplay state isolated"}]},
    requirements:{functional:["player controls","lap counter"],acceptanceCriteria:["Player can finish a lap"]},
    taskDAG:[{id:"race-core",title:"Implement lap tracking",dependencies:[]}],
    traceability:[{requirementId:"REQ-1",componentIds:["race-ui"]}],
    securityValidation:{passed:true,findings:[]},
    architectureRegression:{passed:true,regressions:[]}
  };
  await builder.build({
    command:"Mara mate mini racing game banavo",
    specification:{goals:["mini racing game"]},
    context:{planning:{
      specification:architecturePlan.requirements,
      architecture:architecturePlan.contract,
      dag:{nodes:architecturePlan.taskDAG},
      autonomousArchitecture:architecturePlan
    }}
  });
  const prompt=calls[0].messages.find(message=>message.role==="user").content;
  assert.match(prompt,/ARCH-RACING-52/);
  assert.match(prompt,/Implement lap tracking/);
  assert.match(prompt,/Player can finish a lap/);
  assert.match(prompt,/REQ-1/);
  assert.match(prompt,/securityValidation/);
  assert.match(prompt,/architectureRegression/);
  assert.deepEqual(writes,[["src/app.js","export const ready=true;"]]);
});
