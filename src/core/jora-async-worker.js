import {runtimeConfig} from "./runtime-config.js";
import {mkdtemp} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {MultiModelGateway} from "./multi-model-gateway.js";
import {JoraNativeProvider} from "./jora-native-provider.js";
import {createProductionJoraRuntime} from "./production-runtime.js";

function collectFilePaths(value,{paths=new Set(),depth=0,maxDepth=7}={}) {
  if(value==null || depth>maxDepth || paths.size>=8) return paths;
  if(Array.isArray(value)) {
    for(const item of value) collectFilePaths(item,{paths,depth:depth+1,maxDepth});
    return paths;
  }
  if(typeof value!=="object") return paths;
  if(typeof value.path==="string" && typeof value.hash==="string" && !value.path.startsWith(".git/")) {
    paths.add(value.path);
  }
  for(const [key,item] of Object.entries(value)) {
    if(key==="repository" || key==="git" || key==="runner") continue;
    collectFilePaths(item,{paths,depth:depth+1,maxDepth});
    if(paths.size>=8) break;
  }
  return paths;
}

function compactPlanning(planning) {
  if(!planning || typeof planning!=="object") return null;
  return {
    specification:planning.specification
      ? {
          version:planning.specification.version,
          objective:planning.specification.objective,
          requirements:planning.specification.requirements,
          acceptanceCriteria:planning.specification.acceptanceCriteria
        }
      : null,
    architecture:planning.architecture
      ? {
          id:planning.architecture.id,
          components:planning.architecture.components,
          dataFlow:planning.architecture.dataFlow,
          risks:planning.architecture.risks
        }
      : null,
    taskCount:Array.isArray(planning.dag?.nodes) ? planning.dag.nodes.length : 0,
    criticalPath:planning.dag?.criticalPath??[]
  };
}

async function compactResult(result,repository,architectPlan=null) {
  // The builder writes files to the isolated workspace. Do not depend on the
  // shape of the controller/evaluation object to discover them; the workspace
  // itself is the source of truth for the files the user should receive.
  let paths=[];
  try {
    paths=await repository.list(".");
  } catch {
    paths=[...collectFilePaths(result)];
  }
  paths=paths
    .filter(filePath=>typeof filePath==="string"&&!filePath.startsWith(".git/")&&!filePath.endsWith(".jora-tmp"))
    .slice(0,30);

  const files=[];
  for(const filePath of paths) {
    try {
      const content=await repository.read(filePath);
      const text=typeof content==="string" ? content : String(content?.content??"");
      const limit=filePath==="src/index.html"||filePath==="index.html"?30000:12000;
      const limited=text.slice(0,limit);
      files.push({
        path:filePath,
        lines:limited.split("\n").length,
        truncated:text.length>6000,
        content:limited
      });
    } catch {}
  }

  const latest=Array.isArray(result?.results) ? result.results[result.results.length-1] : null;
  const candidate=result?.champion ?? latest?.promotion?.candidate ?? latest?.project?.project ?? latest?.project ?? null;
  const evaluation=candidate?.evaluation ?? latest?.project?.evaluation ?? {};
  return {
    status:result?.status??"COMPLETED",
    benchmarkScore:result?.benchmarkScore??evaluation.benchmarkScore??null,
    qualityScore:result?.qualityScore??evaluation.qualityScore??null,
    productionReady:candidate?.productionReady??evaluation.passed??null,
    cycles:Array.isArray(result?.results) ? result.results.length : (latest?.cycle??1),
    planning:compactPlanning(result?.planning),
    autonomousArchitecture:architectPlan ? {architectureId:architectPlan.contract?.id??null,requirements:architectPlan.requirements??[],taskDAG:Array.isArray(architectPlan.taskDAG)?architectPlan.taskDAG:[],securityValidation:architectPlan.securityValidation??null,architectureRegression:architectPlan.architectureRegression??null} : null,
    files
  };
}

async function main(request){
  // Autonomous build workers must not hydrate Jora's long-lived learning,
  // observability, execution and control-plane JSON state. Those files can grow
  // independently of a single customer build and a large JSON.parse can exhaust
  // the worker heap before the requested project is even generated.
  // Give each isolated worker a fresh ephemeral state directory instead.
  const stateDir=await mkdtemp(path.join(tmpdir(),"jora-build-state-"));
  const stateFiles={
    JORA_STATE_FILE:"executions.json",
    JORA_CHAMPION_STATE_FILE:"champion.json",
    JORA_BENCHMARK_STATE_FILE:"benchmarks.json",
    JORA_LINEAGE_STATE_FILE:"lineage.json",
    JORA_LEARNING_STATE_FILE:"learning.json",
    JORA_ARCHITECTURE_STATE_FILE:"architectures.json",
    JORA_MISSION_ROADMAP_STATE_FILE:"roadmap.json",
    JORA_AGENT_MEMORY_STATE_FILE:"agent-memory.json",
    JORA_KNOWLEDGE_STATE_FILE:"knowledge.json",
    JORA_OBSERVABILITY_STATE_FILE:"observability.json",
    JORA_WORKER_STATE_FILE:"worker.json",
    JORA_LOCAL_QUEUE_FILE:"v2-queue.json",
    JORA_EXECUTION_LEDGER_FILE:"v2-execution-ledger.json",
    JORA_CHECKPOINT_FILE:"v2-checkpoints.json"
  };
  for(const [envName,fileName] of Object.entries(stateFiles)){
    process.env[envName]=path.join(stateDir,fileName);
  }
  // A build worker is an isolated request executor, not Jora's continuous
  // mission/evolution daemon. Keep those background loops off.
  process.env.JORA_MISSION_ENABLED="false";
  process.env.JORA_OPERATIONAL_HEALTH_ENABLED="false";
  process.env.JORA_SLO_ENABLED="false";
  process.env.JORA_DEPLOYMENT_ENABLED="false";

  const config=runtimeConfig();
  const progress=event=>{
    if(!process.send) return;
    // IPC messages must be structured-clone safe. Never forward functions,
    // repositories, runners, or other runtime objects from progress payloads.
    const source = event && typeof event==="object" ? event : {message:String(event??"Jora progress")};
    const safeEvent = {
      timestamp:new Date().toISOString(),
      phase:typeof source.phase==="string" ? source.phase : "RUNNING",
      status:typeof source.status==="string" ? source.status : "RUNNING",
      message:typeof source.message==="string" ? source.message : "",
    };
    if(source.file && typeof source.file==="object"){
      safeEvent.file={
        path:typeof source.file.path==="string" ? source.file.path : "",
        bytes:Number.isFinite(source.file.bytes) ? source.file.bytes : 0,
        truncated:Boolean(source.file.truncated),
              };
    }
    try {
      process.send({type:"progress",event:safeEvent});
    } catch(error) {
      // Progress is observability only; an IPC serialization problem must
      // never abort the actual engineering build.
    }
  };
  const providers=new Map();
  providers.set("jora",new JoraNativeProvider());
  const modelGateway=new MultiModelGateway({
    providers,
    defaultModel:"jora",
    fallbackModels:[]
  });
  const composed=await createProductionJoraRuntime({config,modelGateway});
  try {
    let architectPlan=null;
    if(composed.architectCore?.plan) {
      progress({phase:"ARCHITECTURE_PLANNING",status:"RUNNING",message:"Jora is creating and validating an autonomous architecture plan."});
      try {
        architectPlan=await composed.architectCore.plan({objective:request.command,context:{...(request.context??{}),intentUnderstanding:request.intentUnderstanding??null}});
        progress({phase:"ARCHITECTURE_PLANNING",status:"COMPLETED",message:"Architecture, security and regression checks completed."});
      } catch(error) {
        progress({phase:"ARCHITECTURE_PLANNING",status:"WARNING",message:"Architecture planning could not complete; continuing with the existing build pipeline: "+String(error?.message||error).slice(0,300)});
      }
    }
    const result=await composed.runtime.execute({
      command:request.command,
      constraints:request.constraints??{},
      context:{...(request.context??{}),intentUnderstanding:request.intentUnderstanding??null,architecturePlan:architectPlan,progress}
    });
    const compact=await compactResult(result,composed.repository,architectPlan);
    if(process.send) {
      await new Promise(resolve=>process.send({ok:true,result:compact},()=>resolve()));
    }
  } finally {
    try { composed.runtime.stop(); } catch {}
    // The production runtime owns timers/workers outside JoraRuntime as well.
    // This process is a single isolated execution, so never leave it alive after
    // the result has been delivered to the parent API.
    setImmediate(()=>process.exit(0));
  }
}

process.once("message",request=>{
  main(request).catch(async error=>{
    const message=error?.message||String(error);
    if(process.send) {
      try { await new Promise(resolve=>process.send({ok:false,error:message},()=>resolve())); } catch {}
    }
    process.exitCode=1;
    setImmediate(()=>process.exit(1));
  });
});
