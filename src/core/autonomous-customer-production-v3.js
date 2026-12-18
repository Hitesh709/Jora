import {randomUUID} from "node:crypto";

export class CustomerMissionOrchestrator {
  constructor({missionManager,customerControl=null,executionPlatform,productUnderstanding=null,architecturePlanner=null,taskDAGGenerator=null,projectBuilder=null,repositoryFactory=null,applicationFactory=null}={}) {
    Object.assign(this,{missionManager,customer:customerControl,executionPlatform,productUnderstanding,architecturePlanner,taskDAGGenerator,projectBuilder,repositoryFactory,applicationFactory});
  }
  async execute(mission,{context={}}={}) {
    const recordCustomerVersion=async(input)=>{
      const registry=this.customer??this.executionPlatform?.customerControl;
      if(typeof registry?.versions?.recordDurable==="function") return registry.versions.recordDurable(input);
      return registry?.versions?.record(input);
    };
    if(!mission||typeof mission.id!=="string"||!mission.id.trim()||typeof mission.tenantId!=="string"||typeof mission.projectId!=="string"||typeof mission.objective!=="string"||!mission.objective.trim()) return {accepted:false,status:"INVALID_MISSION"};
    const customer=this.customer??this.executionPlatform?.customerControl;
    try {
      await this.missionManager.transition(mission.id,"RUNNING");
      const baseContext={...context,tenantId:mission.tenantId,projectId:mission.projectId,missionId:mission.id};
      const gate=await this.executionPlatform?.control?.({
        operation:"customer.mission",risk:context.risk||"medium",evidence:context.evidence||[],
        context:baseContext,phase:"customer"
      });
      if(gate && gate.ready===false) return await this.missionManager.transition(mission.id,"BLOCKED",gate);

      const specification=this.productUnderstanding
        ? await this.productUnderstanding.understand({input:mission.objective,context:baseContext})
        : null;
      const architecture=this.architecturePlanner
        ? await this.architecturePlanner.plan({specification,input:mission.objective,context:baseContext})
        : null;
      const dag=this.taskDAGGenerator
        ? await this.taskDAGGenerator.generate({specification,architecture:architecture?.plan??architecture})
        : null;

      const planning={specification,architecture:architecture?.plan??architecture,dag:dag?.dag??dag};
      await this.missionManager.transition(mission.id,"PLANNED",planning);

      let build=null;
      let deliveryContext=context.delivery?{...context.delivery}:null;
      const project=this.executionPlatform?.customerControl?.projects?.get?.(mission.projectId);
      if(this.projectBuilder && this.repositoryFactory && project?.repository) {
        const remote=this.repositoryFactory.repositoryFor(project.repository);
        if(remote) {
          const workspacePath=project.workspace?.path||context.workspacePath||customer?.workspaces?.list?.({tenantId:mission.tenantId,projectId:mission.projectId})?.[0]?.path||"./.jora/customer-workspaces/"+mission.tenantId+"/"+mission.projectId;
          if(workspacePath) {
            const workspaceModule=await import("./workspace-repository.js");
            const workspace=new workspaceModule.WorkspaceRepository({root:workspacePath,remoteRepository:remote});
            await workspace.ensureReady();
            await workspace.prepareCandidate(mission.id,workspace.baseBranch||"HEAD");
            build=await this.projectBuilder.build({
              command:mission.objective,
              specification,
              context:{...baseContext,architecture:planning.architecture,dag:planning.dag},
              repository:workspace
            });
            const files=await workspace.snapshot();
            const artifactGate=this.applicationFactory?.validateArtifacts({files});
            if(artifactGate && !artifactGate.allowed) {
              return await this.missionManager.transition(mission.id,"FAILED",{gate,planning,build,artifactGate});
            }
            const buildGate=this.applicationFactory?.validateBuild({files,specification,architecture:planning.architecture});
            if(buildGate && !buildGate.allowed) {
              return await this.missionManager.transition(mission.id,"FAILED",{gate,planning,build,artifactGate,buildGate});
            }
            const normalizedTests=this.applicationFactory?.normalizeTests(context.testCommandArgs);
            let localTests=await this.executionPlatform?.runTests?.({
              cwd:workspacePath,
              commandArgs:normalizedTests?.commandArgs||context.testCommandArgs||["test"],
              timeoutMs:normalizedTests?.timeoutMs
            });
            build={...build,localTests};
            if(localTests && localTests.ok===false) {
              let repaired=false;
              const repairHistory=[{cycle:1,tests:localTests}];
              for(let cycle=2;cycle<=3;cycle++){
                if(!this.projectBuilder) break;
                const repairFeedback={
                  diagnosis:"Customer-generated project failed its local test gate.",
                  hypothesis:"One or more generated files do not satisfy the runnable test contract.",
                  tests:localTests
                };
                const repairedBuild=await this.projectBuilder.build({
                  command:mission.objective,
                  specification,
                  context:{
                    ...baseContext,
                    architecture:planning.architecture,
                    dag:planning.dag,
                    repairFeedback,
                    repairHistory
                  },
                  repository:workspace
                });
                const repairTests=await this.executionPlatform?.runTests?.({
                  cwd:workspacePath,
                  commandArgs:normalizedTests?.commandArgs||context.testCommandArgs||["test"],
                  timeoutMs:normalizedTests?.timeoutMs
                });
                repairHistory.push({cycle,tests:repairTests,build:repairedBuild});
                build={...build,repairCycles:repairHistory,localTests:repairTests};
                if(!repairTests || repairTests.ok!==false){ repaired=true; break; }
                localTests=repairTests;
              }
              if(!repaired){
                const version=await recordCustomerVersion({
                  tenantId:mission.tenantId,projectId:mission.projectId,missionId:mission.id,
                  status:"LOCAL_TEST_FAILED",metadata:{localTests,repairHistory}
                });
                return await this.missionManager.transition(mission.id,"FAILED",{gate,planning,build,version,repairHistory});
              }
            }
            deliveryContext={
              branch:workspace.candidateBranch,
              base:remote.branch,
              files,
              message:"Jora customer mission "+mission.id,
              title:"Jora: "+mission.objective.slice(0,80),
              payload:{repository:project.repository}
            };
          }
        }
      }

      if(deliveryContext && typeof this.executionPlatform?.externalEndToEnd==="function") {
        const deliveryInput={
          ...deliveryContext,
          payload:{
            ...(deliveryContext?.payload||{}),
            tenantId:mission.tenantId,projectId:mission.projectId,missionId:mission.id,
            specification,architecture:planning.architecture,dag:planning.dag
          }
        };
        const deliveryRecord=await this.applicationFactory?.createDelivery?.({tenantId:mission.tenantId,projectId:mission.projectId,missionId:mission.id,status:"DELIVERY_STARTED",revision:null,metadata:{branch:deliveryInput.branch}});
        const delivery=await this.executionPlatform.externalEndToEnd(deliveryInput);
        const finalStatus=delivery?.status==="DELIVERED"?"DELIVERED":
          delivery?.status==="ROLLED_BACK"?"ROLLED_BACK":"FAILED";
        const revision=delivery?.mutation?.result?.commit||delivery?.mutation?.commit||delivery?.commit||null;
        const productionUrl=delivery?.productionUrl||delivery?.deploymentStatus?.url||delivery?.deployment?.result?.url||null;
        if(productionUrl) await this.applicationFactory?.recordProductionUrl?.({tenantId:mission.tenantId,projectId:mission.projectId,missionId:mission.id,url:productionUrl,status:finalStatus,revision,deploymentId:delivery?.deploymentStatus?.id||null});
        if(deliveryRecord) await this.applicationFactory?.updateDelivery?.(deliveryRecord.id,{status:finalStatus,revision,productionUrl,metadata:{deliveryStatus:delivery?.status,deploymentStatus:delivery?.deploymentStatus}});
        const version=await recordCustomerVersion({tenantId:mission.tenantId,projectId:mission.projectId,missionId:mission.id,revision,status:finalStatus,metadata:{deliveryStatus:delivery?.status,productionUrl}});
        return await this.missionManager.transition(mission.id,finalStatus,{gate,planning,build,delivery,version});
      }
      const version=await recordCustomerVersion({tenantId:mission.tenantId,projectId:mission.projectId,missionId:mission.id,status:"PLANNED",metadata:{planning}});
      return await this.missionManager.transition(mission.id,"READY_FOR_EXECUTION",{gate,planning,build,version});
    } catch(error) {
      return await this.missionManager.transition(mission.id,"FAILED",{error:error.message});
    }
  }
}

export class CustomerLifecycleEngine {
  constructor({missions,orchestrator}={}) { Object.assign(this,{missions,orchestrator}); }
  async run({missionId,context={}}={}) {
    const mission=this.missions.get(missionId);
    if(!mission) return {accepted:false,status:"MISSION_NOT_FOUND"};
    if(!["QUEUED","RETRY"].includes(mission.status)) return {accepted:false,status:"MISSION_NOT_EXECUTABLE",mission};
    return {accepted:true,status:"MISSION_EXECUTED",mission:await this.orchestrator.execute(mission,{context})};
  }
}

export class CustomerPolicyGate {
  evaluate({tenantId,projectId,objective,risk="medium",approved=false}={}) {
    if(typeof tenantId!=="string"||!tenantId.trim()||typeof projectId!=="string"||!projectId.trim()||typeof objective!=="string"||!objective.trim()) return {allowed:false,status:"INVALID_MISSION"};
    if(typeof risk!=="string") return {allowed:false,status:"INVALID_RISK_LEVEL"};
    const normalized=risk.trim().toLowerCase();
    if(!["low","medium","high"].includes(normalized)) return {allowed:false,status:"INVALID_RISK_LEVEL"};
    if(typeof approved!=="boolean") return {allowed:false,status:"INVALID_APPROVAL_VALUE"};
    if(normalized==="high"&&!approved) return {allowed:false,status:"CUSTOMER_APPROVAL_REQUIRED"};
    return {allowed:true,status:"CUSTOMER_POLICY_APPROVED"};
  }
}

export class CustomerArtifactLineage {
  constructor({store=null}={}){this.store=store;this.records=[];}
  async load(){this.records=await this.store?.read?.([])||[];return this.records;}
  async persist(records=this.records){if(this.store?.write) await this.store.write(records); else if(this.store?.save) await this.store.save(records);}
  async record({tenantId,projectId,missionId,artifact,result=null}={}) {
    const record={id:"customer_artifact_"+randomUUID(),tenantId,projectId,missionId,artifact,result,at:new Date().toISOString()};
    const nextRecords=[...this.records,record];
    await this.persist(nextRecords);
    this.records=nextRecords;
    return record;
  }
  list({tenantId,projectId}={}) { return this.records.filter(x=>(!tenantId||x.tenantId===tenantId)&&(!projectId||x.projectId===projectId)); }
}

export class CustomerProductionPipeline {
  constructor({policy,lifecycle,lineage}={}) { Object.assign(this,{policy,lifecycle,lineage}); }
  async submit(input={}) {
    const gate=this.policy.evaluate(input);
    if(!gate.allowed) return gate;
    const result=await this.lifecycle.run({missionId:input.missionId,context:input.context});
    if(result.mission) await this.lineage.record({tenantId:input.tenantId,projectId:input.projectId,missionId:input.missionId,artifact:"customer-production-pipeline",result});
    return {...result,policy:gate};
  }
}

export class AutonomousCustomerProductionPlatform {
  constructor({customerControl,executionPlatform,productUnderstanding=null,architecturePlanner=null,taskDAGGenerator=null,projectBuilder=null,repositoryFactory=null,applicationFactory=null}={}) {
    this.version="3.50.0";
    this.customer=customerControl;
    this.execution=executionPlatform;
    this.productUnderstanding=productUnderstanding;
    this.architecturePlanner=architecturePlanner;
    this.taskDAGGenerator=taskDAGGenerator;
    this.policy=new CustomerPolicyGate();
    this.orchestrator=new CustomerMissionOrchestrator({
      missionManager:customerControl.missions,customerControl,executionPlatform,applicationFactory,
      productUnderstanding,architecturePlanner,taskDAGGenerator,projectBuilder,repositoryFactory
    });
    this.lifecycle=new CustomerLifecycleEngine({missions:customerControl.missions,orchestrator:this.orchestrator});
    this.applicationFactory=applicationFactory;
    this.lineage=new CustomerArtifactLineage({store:this.customer.artifactLineageStore});
    this.pipeline=new CustomerProductionPipeline({policy:this.policy,lifecycle:this.lifecycle,lineage:this.lineage});
  }
  status() {
    return {version:this.version,capabilities:{
      customerToMission:true,missionExecution:true,policyGates:true,artifactLineage:true,
      productUnderstanding:Boolean(this.productUnderstanding),architecturePlanning:Boolean(this.architecturePlanner),
      taskDAGGeneration:Boolean(this.taskDAGGenerator),projectGeneration:Boolean(this.projectBuilder),customerRepository:Boolean(this.repositoryFactory),githubDelivery:Boolean(this.execution?.externalExecution),
      realTests:Boolean(this.execution?.testRunner),deployment:Boolean(Object.keys(this.execution?.deploymentClients||{}).length),
      healthVerification:Boolean(this.execution?.healthVerifier),rollback:Boolean(this.execution?.recovery),
      productionPipeline:true,applicationFactory:Boolean(this.applicationFactory),artifactSecurity:Boolean(this.applicationFactory?.security),deliveryRecords:Boolean(this.applicationFactory?.deliveries),productionUrlRegistry:Boolean(this.applicationFactory?.productionUrls)
    }};
  }
  async submit(input={}) {
    const accepted=await this.customer.router.submit(input);
    if(!accepted.accepted) return accepted;
    return this.pipeline.submit({...input,missionId:accepted.mission.id});
  }
}
