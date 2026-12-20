/**
 * Promotion is accepted only when the controller supplies auditable evidence
 * from its own completed delivery cycle. A status string alone must never
 * trigger production deployment.
 */
export function validatePromotionEvidence(result) {
  if (result?.status !== "PROMOTED") return {passed:false,reason:"NOT_PROMOTED"};
  const cycles=Array.isArray(result.results)?result.results:[];
  const winningCycle=[...cycles].reverse().find(cycle=>
    cycle?.status==="PROMOTED" &&
    cycle?.security?.passed===true &&
    cycle?.promotion?.status==="PROMOTED"
  );
  const candidate=result.champion??winningCycle?.promotion?.candidate;
  if(!winningCycle) return {passed:false,reason:"MISSING_SECURITY_OR_PROMOTION_EVIDENCE"};
  if(!candidate) return {passed:false,reason:"MISSING_PROMOTED_CANDIDATE"};
  const ci=winningCycle.promotion.ci;
  if(!ci || ci.passed!==true) return {passed:false,reason:ci?.passed===false?"CI_EVIDENCE_FAILED":"MISSING_CI_EVIDENCE"};
  return {passed:true,candidate,cycle:winningCycle,ci};
}

export class JoraRuntime {
  constructor({builder,controller,continuousWorker=null,executionStore=null,repository=null,deploymentController=null,metrics=null,governance=null,policyEngine=null,productUnderstanding=null,architecturePlanner=null,taskDAGGenerator=null,searchProvider=null}={}) {
    if (!builder || !controller) throw new Error("builder and controller are required");
    this.builder=builder;
    this.controller=controller;
    this.continuousWorker=continuousWorker;
    this.executionStore=executionStore;
    this.repository=repository;
    this.deploymentController=deploymentController;
    this.metrics=metrics;
    this.governance=governance;
    this.policyEngine=policyEngine;
    this.productUnderstanding=productUnderstanding;
    this.architecturePlanner=architecturePlanner;
    this.taskDAGGenerator=taskDAGGenerator;
    this.searchProvider=searchProvider;
  }

  async execute({command,constraints={},context={}}={}) {
    if (!command) throw new Error("command is required");
    const execution=this.executionStore ? await this.executionStore.create({
      taskId:context.taskId??"command",
      agentId:context.agentId??"jora-master",
      input:{command,constraints,tenantId:context.tenantId??"default"}
    }) : null;
    const startedAt=Date.now();
    const executionId=execution?.id??`command-${Date.now()}`;
    const progress=typeof context.progress==="function" ? context.progress : ()=>{};
    // progress is a live function and must never enter serializable build
    // context/result objects. Keep it on the runtime call path only.
    const {progress: _progress, ...serializableContext}=context;
    progress({phase:"REQUIREMENTS",status:"RUNNING",message:"Understanding requirements and acceptance criteria"});
    const governance={transition:async(to,metadata={})=>this.governance?.transition({executionId,to,actorId:context.actorId??"system",tenantId:context.tenantId??"default",metadata})};
    await governance.transition("AUTHORIZED",{command});
    await governance.transition("PLANNED");
    await governance.transition("GENERATING");
    try {
      if(execution) await this.executionStore.append(execution.id,{type:"COMMAND_ACCEPTED",command});

      let candidateContext={...serializableContext,executionId:execution?.id};
      // Carry the validated Phase 11–50 architect plan into the actual
      // generation context; planning it without informing the builder is a
      // disconnected control-plane step.
      const autonomousArchitecture=serializableContext.architecturePlan??null;
      let planning=autonomousArchitecture ? {
        specification:autonomousArchitecture.requirements??null,
        architecture:autonomousArchitecture.contract??autonomousArchitecture.architecture??null,
        dag:{nodes:Array.isArray(autonomousArchitecture.taskDAG)?autonomousArchitecture.taskDAG:[],criticalPath:autonomousArchitecture.criticalPath??[]},
        autonomousArchitecture
      } : null;
      if(planning) candidateContext={...candidateContext,planning};
      // Native Jora planning runs before generation, so the agent remains
      // useful without an external model API key. Merge its plan with the
      // validated autonomous architecture instead of replacing it.
      if(this.productUnderstanding&&this.architecturePlanner&&this.taskDAGGenerator){
        progress({phase:"ARCHITECTURE",status:"RUNNING",message:"Planning architecture and task DAG"});
        const specification=await this.productUnderstanding.understand({input:command,context:{...serializableContext,executionId:execution?.id}});
        const architecture=await this.architecturePlanner.plan({specification,input:command,context:{...serializableContext,executionId:execution?.id}});
        const dag=this.taskDAGGenerator.generate({specification,architecture:architecture.plan});
        planning={specification,architecture:architecture.plan,dag:dag.dag,autonomousArchitecture};
        candidateContext={...candidateContext,planning};
        if(execution) await this.executionStore.append(execution.id,{
          type:"JORA_PLAN_READY",
          specificationVersion:specification.version,
          architectureId:architecture.plan.id,
          taskCount:dag.dag.nodes.length,
          criticalPath:dag.dag.criticalPath
        });
      }
      progress({phase:"TASKS",status:"COMPLETED",message:planning ? `Planned ${planning.dag.nodes.length} engineering tasks` : "Using direct engineering plan"});
      const researchRequested=Boolean(context.research)||/\b(research|search|latest|news|look up|compare sources)\b/i.test(command);
      if(researchRequested&&this.searchProvider?.search){
        try{
          const research=await this.searchProvider.search({query:command,maxResults:Math.min(8,Number(context.maxSearchResults||8)),topic:context.searchTopic||"general"});
          candidateContext={...candidateContext,research};
          if(execution) await this.executionStore.append(execution.id,{type:"RESEARCH_COMPLETE",provider:research.provider,resultCount:research.results?.length||0});
        }catch(error){
          candidateContext={...candidateContext,researchError:error.message};
          if(execution) await this.executionStore.append(execution.id,{type:"RESEARCH_FAILED",error:error.message});
        }
      }
      await governance.transition("ISOLATED");
      if(this.repository?.prepareCandidate) {
        const candidate=(serializableContext.freshProject && this.repository.prepareFreshCandidate)
          ? await this.repository.prepareFreshCandidate(
          execution?.id??`command-${Date.now()}`,
          this.repository.baseBranch??"main"
        )
          : await this.repository.prepareCandidate(
              execution?.id??`command-${Date.now()}`,
              this.repository.baseBranch??"main"
            );
        candidateContext={...candidateContext,candidate};

        // Follow-up edits need the actual source files from the selected base
        // revision, not just the conversation's project name. Only hydrate
        // existing files when the caller explicitly marks this as a
        // modification; new-project runs must remain clean and isolated.
        const isProjectModification=
          serializableContext.preserveExistingProject===true ||
          serializableContext.conversationGoal?.action==="modify" ||
          serializableContext.projectState?.lastAction==="modify";
        if(isProjectModification && !serializableContext.freshProject &&
          !candidateContext.existingProject && this.repository.snapshot){
          const excludedDirectories=new Set(["node_modules",".git",".next","dist","build","coverage","vendor"]);
          const snapshot=await this.repository.snapshot();
          const files=[];
          let totalBytes=0;
          for(const file of snapshot){
            const segments=String(file.path||"").split(/[\\/]/);
            if(segments.some(segment=>excludedDirectories.has(segment))) continue;
            const content=String(file.content??"");
            const bytes=Buffer.byteLength(content,"utf8");
            if(files.length>=100 || totalBytes+bytes>600000) break;
            files.push({path:file.path,content:content.slice(0,30000)});
            totalBytes+=bytes;
          }
          if(files.length) candidateContext={...candidateContext,existingProject:{files}};
        }
        if(execution) await this.executionStore.append(execution.id,{
          type:"CANDIDATE_CREATED",
          branch:candidate.branch,
          base:candidate.base
        });
      }

      await governance.transition("BUILDING");
      progress({phase:"CODING",status:"RUNNING",message:"Writing project files and implementing the requested product"});
      const built=await this.builder.build({command,constraints,context:candidateContext,progress});
      progress({phase:"CODING",status:"FILES_READY",message:"Project files are now available in the Jora workspace"});
      progress({phase:"CODING",status:"COMPLETED",message:`Generated ${Array.isArray(built?.files) ? built.files.length : 0} project files`});
      await governance.transition("TESTING");
      progress({phase:"TESTING",status:"RUNNING",message:"Running generated project tests"});
      if(execution) await this.executionStore.append(execution.id,{type:"BUILD_COMPLETE",status:built?.status});

      await governance.transition("SECURITY_CHECK");
      progress({phase:"SECURITY",status:"RUNNING",message:"Scanning generated files and runtime policy"});
      await governance.transition("BENCHMARKING");
      progress({phase:"BENCHMARK",status:"RUNNING",message:"Evaluating tests, quality and production readiness"});
      await governance.transition("CANDIDATE");
      let result=await this.controller.run({
        command,
        context:{...candidateContext,built}
      });
      if(planning||candidateContext.research){
        result={...result,planning:planning??null,research:candidateContext.research??null,researchError:candidateContext.researchError??null};
      }

      if(result.status==="PROMOTED") {
        const acceptance=validatePromotionEvidence(result);
        if(!acceptance.passed) {
          result={...result,status:"PROMOTION_EVIDENCE_REJECTED",acceptance};
          progress({phase:"REPAIR_OR_PROMOTION",status:"REJECTED",message:`Promotion blocked: ${acceptance.reason}`});
        } else {
          result={...result,acceptance};
        }
      }
      progress({phase:"REPAIR_OR_PROMOTION",status:"COMPLETED",message:`Evaluation result: ${result.status}`});
      await governance.transition("PROMOTION_CHECK",{status:result.status});
      if(result.status==="PROMOTED") {
        await this.policyEngine?.enforce?.({
          action:"PROMOTE",
          tenantId:context.tenantId??"default",
          actorId:context.actorId??"system",
          context:{executionId:execution?.id,result},
          metrics:{
            benchmarkScore:result.benchmarkScore??result.evaluation?.benchmarkScore??0,
            qualityScore:result.qualityScore??result.evaluation?.qualityScore??0,
            securityPassed:result.security?.passed??result.securityPassed
          }
        });
        await governance.transition("PROMOTED");
      }
      else await governance.transition("REJECTED",{status:result.status});
      if(result.status==="PROMOTED" && this.deploymentController) {
        await this.policyEngine?.enforce?.({
          action:"DEPLOY",
          tenantId:context.tenantId??"default",
          actorId:context.actorId??"system",
          context:{executionId:execution?.id,result},
          metrics:{
            benchmarkScore:result.benchmarkScore??result.evaluation?.benchmarkScore??0,
            qualityScore:result.qualityScore??result.evaluation?.qualityScore??0,
            securityPassed:result.security?.passed??result.securityPassed
          }
        });
        const deployment=await this.deploymentController.deploy({
          candidate:result.champion??result.candidate,
          version:result.champion?.version??result.version,
          context:{...candidateContext,executionId:execution?.id,result}
        });
        result={...result,deployment};
        if(execution) await this.executionStore.append(execution.id,{
          type:"DEPLOYMENT",
          status:deployment.status,
          deployment
        });
      }

      if(result.status==="PROMOTED" && this.deploymentController) await governance.transition("PRODUCTION");
      if(result.status==="PROMOTED") await governance.transition("MONITORING");
      if(execution) await this.executionStore.finish(
        execution.id,
        result.status==="PROMOTED" && (!result.deployment || result.deployment.status==="DEPLOYED")
          ?"PROMOTED"
          :"COMPLETED",
        result
      );
      await this.metrics?.recordExecution({status:result.status,durationMs:Date.now()-startedAt});
      return result;
    } catch(error) {
      await this.metrics?.recordExecution({status:"FAILED",durationMs:Date.now()-startedAt});
      if(execution) await this.executionStore.finish(execution.id,"FAILED",{message:error.message});
      throw error;
    }
  }

  async improve({command,context={}}={}) {
    if (!this.continuousWorker) throw new Error("continuousWorker is not configured");
    return this.continuousWorker.run({command,context});
  }

  stop(){this.controller.stop(); this.continuousWorker?.stop();}
}
