import {randomUUID} from "node:crypto";

async function storeWrite(store,value){if(store?.write) await store.write(value); else if(store?.save) await store.save(value);}

export class CustomerTenantRegistry {
  constructor({store=null}={}) { this.store=store; this.tenants=new Map(); }
  async load(){const rows=await this.store?.read?.([])||[];for(const t of rows)this.tenants.set(t.id,t);return this.list();}
  async create({name,plan="standard",metadata={}}={}) {
    if(!name?.trim()) throw new Error("tenant name is required");
    const id="tenant_"+randomUUID(); const tenant={id,name:name.trim(),plan,status:"ACTIVE",metadata,createdAt:new Date().toISOString()};
    try { if(this.store?.appendItem)await this.store.appendItem(tenant);else{this.tenants.set(id,tenant);await this.persist();}this.tenants.set(id,tenant);return tenant;} catch(error) { this.tenants.delete(id); throw error; }
  }
  async get(id){return this.tenants.get(id)||null;}
  async suspend(id,reason="operator action"){const t=await this.get(id);if(!t)return null;const previous={...t};const updated={...t,status:"SUSPENDED",reason,updatedAt:new Date().toISOString()};if(this.store?.updateItemById){const saved=await this.store.updateItemById(id,updated);if(!saved)throw new Error("durable tenant not found: "+id);}else{Object.assign(t,updated);try{await this.persist();}catch(error){Object.assign(t,previous);throw error;}}Object.assign(t,updated);return t;}
  async persist(){await storeWrite(this.store,[...this.tenants.values()]);}
  list(){return [...this.tenants.values()];}
}

export class ProjectRegistry {
  constructor({store=null}={}){this.store=store;this.projects=new Map();}
  async load(){const rows=await this.store?.read?.([])||[];for(const p of rows)this.projects.set(p.id,p);return this.list();}
  create({tenantId,name,repository=null,environment="production",workspace=null,metadata={}}={}) {
    if(!tenantId||!name?.trim()) throw new Error("tenantId and project name are required");
    const id="project_"+randomUUID(); const project={id,tenantId,name:name.trim(),repository,environment,workspace,metadata,status:"ACTIVE",createdAt:new Date().toISOString()};
    if(this.store) throw new Error("durable project storage configured; use createDurable()");
    this.projects.set(id,project); return project;
  }
  async createDurable(input={}) {
    if(!input.tenantId||!input.name?.trim()) throw new Error("tenantId and project name are required");
    const id="project_"+randomUUID(); const project={id,tenantId:input.tenantId,name:input.name.trim(),repository:input.repository??null,environment:input.environment||"production",workspace:input.workspace??null,metadata:input.metadata||{},status:"ACTIVE",createdAt:new Date().toISOString()};
    try { if(this.store?.appendItem)await this.store.appendItem(project);else{this.projects.set(id,project);await this.persist();}this.projects.set(id,project);return project;} catch(error) { this.projects.delete(id); throw error; }
  }
  get(id){return this.projects.get(id)||null;}
  async attachRepository(id,repository){const p=this.projects.get(id);if(!p)return null;const updated={...p,repository,updatedAt:new Date().toISOString()};if(this.store?.updateItemById){const saved=await this.store.updateItemById(id,updated);if(!saved)throw new Error("durable project not found: "+id);}else{const previous={...p};Object.assign(p,updated);try{await this.persist();}catch(error){Object.assign(p,previous);throw error;}}Object.assign(p,updated);return p;}
  list(tenantId){return [...this.projects.values()].filter(p=>!tenantId||p.tenantId===tenantId);}
  async persist(){await storeWrite(this.store,[...this.projects.values()]);}
}

export class UsageMeter {
  constructor({store=null}={}){this.store=store;this.events=[];}
  async load(){this.events=await this.store?.read?.([])||[];return this.events;}
  record({tenantId,projectId,metric,quantity=1,unit="unit",metadata={}}={}) {
    const event={id:"usage_"+randomUUID(),tenantId,projectId,metric,quantity:Number(quantity)||0,unit,metadata,at:new Date().toISOString()};
    if(this.store) throw new Error("durable usage storage configured; use recordDurable()");
    this.events.push(event); return event;
  }
  async recordDurable(input={}) {
    const event={id:"usage_"+randomUUID(),tenantId:input.tenantId,projectId:input.projectId,metric:input.metric,quantity:Number(input.quantity??1)||0,unit:input.unit||"unit",metadata:input.metadata||{},at:new Date().toISOString()};
    this.events.push(event);
    try { if(this.store?.appendItem)await this.store.appendItem(event);else await this.persist(); return event; } catch(error) { this.events=this.events.filter(item=>item.id!==event.id); throw error; }
  }
  async removeDurable(id) {
    const previous=this.events;
    this.events=previous.filter(item=>item.id!==id);
    try { if(this.store?.removeItemById)await this.store.removeItemById(id);else await this.persist(); } catch(error) { this.events=previous; throw error; }
  }
  summarize({tenantId,projectId}={}) {return this.events.filter(e=>(!tenantId||e.tenantId===tenantId)&&(!projectId||e.projectId===projectId)).reduce((a,e)=>(a[e.metric]=(a[e.metric]||0)+e.quantity,a),{});}
  list({tenantId,limit=100}={}){return this.events.filter(e=>!tenantId||e.tenantId===tenantId).slice(-limit).reverse();}
  async persist(){await storeWrite(this.store,this.events);}
}

export class QuotaGuard {
  constructor({limits={},plans={}}={}){this.limits=limits;this.plans=plans;}
  limitsFor({tenant,metric}={}) {
    return this.limits[metric]!==undefined ? this.limits : (this.plans[tenant?.plan]?.quotas||{});
  }
  evaluate({tenantId,tenant,metric,current=0,requested=1}={}) {
    const limits=this.limitsFor({tenant,metric}); const limit=limits[metric];
    if(limit===undefined) return {allowed:true,status:"NO_QUOTA",metric,current,requested};
    const allowed=Number(current)+Number(requested)<=Number(limit);
    return {allowed,status:allowed?"WITHIN_QUOTA":"QUOTA_EXCEEDED",metric,limit,current,requested};
  }
}

export class CustomerMissionManager {
  constructor({store=null}={}){this.store=store;this.missions=new Map();}
  async load(){const rows=await this.store?.read?.([])||[];for(const m of rows)this.missions.set(m.id,m);return this.list();}
  create({tenantId,projectId,objective,constraints={}}={}) {
    if(!tenantId||!projectId||!objective?.trim()) throw new Error("tenantId, projectId and objective are required");
    const mission={id:"mission_"+randomUUID(),tenantId,projectId,objective:objective.trim(),constraints,status:"QUEUED",createdAt:new Date().toISOString()};
    if(this.store) throw new Error("durable mission storage configured; use createDurable()");
    this.missions.set(mission.id,mission); return mission;
  }
  async createDurable(input={}) {
    if(!input.tenantId||!input.projectId||!input.objective?.trim()) throw new Error("tenantId, projectId and objective are required");
    const mission={id:"mission_"+randomUUID(),tenantId:input.tenantId,projectId:input.projectId,objective:input.objective.trim(),constraints:input.constraints||{},status:"QUEUED",createdAt:new Date().toISOString()};
    try { if(this.store?.appendItem)await this.store.appendItem(mission);else{this.missions.set(mission.id,mission);await this.persist();}this.missions.set(mission.id,mission);return mission; } catch(error) { this.missions.delete(mission.id); throw error; }
  }
  async removeDurable(id) {
    const mission=this.missions.get(id); if(!mission)return null;
    if(this.store?.removeItemById)await this.store.removeItemById(id);else{this.missions.delete(id);try{await this.persist();}catch(error){this.missions.set(id,mission);throw error;}}
    this.missions.delete(id);return mission;
  }
  async transition(id,status,result=null){const mission=this.missions.get(id);if(!mission)return null;const updated={...mission,status,result,updatedAt:new Date().toISOString()};if(this.store?.updateItemById){const saved=await this.store.updateItemById(id,updated);if(!saved)throw new Error("durable mission not found: "+id);}else{const previous={...mission};Object.assign(mission,updated);try{await this.persist();}catch(error){Object.assign(mission,previous);throw error;}}Object.assign(mission,updated);return mission;}
  get(id){return this.missions.get(id)||null;}
  list(tenantId){return [...this.missions.values()].filter(m=>!tenantId||m.tenantId===tenantId);}
  async persist(){await storeWrite(this.store,[...this.missions.values()]);}
}

export class CustomerWorkspaceRegistry {
  constructor({store=null}={}){this.store=store;this.workspaces=new Map();}
  async load(){const rows=await this.store?.read?.([])||[];for(const w of rows)this.workspaces.set(w.id,w);return this.list();}
  async ensure({tenantId,projectId,path,environment="production",repository=null}={}) {
    let workspace=this.list().find(w=>w.tenantId===tenantId&&w.projectId===projectId&&w.environment===environment);
    if(workspace)return workspace;
    workspace={id:"workspace_"+randomUUID(),tenantId,projectId,path,environment,repository,status:"READY",createdAt:new Date().toISOString()};
    try { if(this.store?.appendUniqueItem){workspace=await this.store.appendUniqueItem(workspace,["tenantId","projectId","environment"]);}else{this.workspaces.set(workspace.id,workspace);await this.persist();}this.workspaces.set(workspace.id,workspace);return workspace; } catch(error) { this.workspaces.delete(workspace.id); throw error; }
  }
  async removeDurable(id) { const workspace=this.workspaces.get(id); if(!workspace)return null; if(this.store?.removeItemById)await this.store.removeItemById(id);else{this.workspaces.delete(id);try{await this.persist();}catch(error){this.workspaces.set(id,workspace);throw error;}}this.workspaces.delete(id);return workspace; }
  list({tenantId,projectId}={}){return [...this.workspaces.values()].filter(w=>(!tenantId||w.tenantId===tenantId)&&(!projectId||w.projectId===projectId));}
  async persist(){await storeWrite(this.store,[...this.workspaces.values()]);}
}

export class CustomerVersionRegistry {
  constructor({store=null}={}){this.store=store;this.versions=[];}
  async load(){this.versions=await this.store?.read?.([])||[];return this.list();}
  record({tenantId,projectId,missionId,revision,status="CREATED",metadata={}}={}) {
    if(this.store) throw new Error("durable version storage configured; use recordDurable()");
    const version={id:"version_"+randomUUID(),tenantId,projectId,missionId,revision,status,metadata,createdAt:new Date().toISOString()};this.versions.push(version);return version;
  }
  async recordDurable(input={}) {
    const version={id:"version_"+randomUUID(),tenantId:input.tenantId,projectId:input.projectId,missionId:input.missionId,revision:input.revision,status:input.status||"CREATED",metadata:input.metadata||{},createdAt:new Date().toISOString()};
    this.versions.push(version);
    try { await this.persist(); return version; } catch(error) { this.versions=this.versions.filter(item=>item.id!==version.id); throw error; }
  }
  async persist(){await storeWrite(this.store,this.versions);}
  list({tenantId,projectId,limit=100}={}){return this.versions.filter(v=>(!tenantId||v.tenantId===tenantId)&&(!projectId||v.projectId===projectId)).slice(-limit).reverse();}
}

export class CustomerRepositoryFactory {
  constructor({github=null,organization=null,privateRepositories=true}={}) { this.github=github; this.organization=organization; this.privateRepositories=privateRepositories; }
  repositoryFor(repository) {
    if(!repository?.owner||!repository?.name||!this.github?.token) return null;
    const GitHubClass=this.github.constructor;
    return new GitHubClass({token:this.github.token,owner:repository.owner,repo:repository.name,branch:repository.defaultBranch||"main"});
  }

  async provision({tenantId,projectId,name,description="",repositoryName=null}={}) {
    if(!this.github?.provisionRepository) return {accepted:false,status:"GITHUB_REPOSITORY_PROVISIONER_NOT_CONFIGURED"};
    const cleanName=String(repositoryName||name).trim().replace(/[^a-zA-Z0-9._-]/g,"-").replace(/^-+|-+$/g,"").slice(0,100);
    const repo=await this.github.provisionRepository({name:cleanName,description,private:this.privateRepositories,organization:this.organization});
    return {accepted:true,status:"REPOSITORY_PROVISIONED",tenantId,projectId,repository:{owner:repo.owner?.login||repo.organization?.login||this.organization,name:repo.name,fullName:repo.full_name,cloneUrl:repo.clone_url,htmlUrl:repo.html_url,defaultBranch:repo.default_branch}};
  }
}

const submissionLocks=new Map();

export class CustomerExecutionRouter {
  constructor({tenantRegistry,projectRegistry,missionManager,quotaGuard,meter,executionPlatform,workspaceRegistry=null,versionRegistry=null,repositoryFactory=null,artifactLineageStore=null,billing=null,quotaReservationStore=null}={}) {Object.assign(this,{tenantRegistry,projectRegistry,missionManager,quotaGuard,meter,executionPlatform,workspaceRegistry,versionRegistry,repositoryFactory,billing,quotaReservationStore});}
  async submit(input={}) {
    const lockKey=`${input.tenantId||""}:${input.metric||"missions"}`;
    const previous=submissionLocks.get(lockKey)||Promise.resolve();let release;const current=new Promise(resolve=>{release=resolve;});submissionLocks.set(lockKey,current);await previous;
    try{return await this.submitUnlocked(input);}finally{release();if(submissionLocks.get(lockKey)===current)submissionLocks.delete(lockKey);}
  }
  async submitUnlocked({tenantId,projectId,objective,constraints={},metric="missions",quotaCurrent=null,workspacePath=null}={}) {
    const tenant=await this.tenantRegistry.get(tenantId); if(!tenant)return {accepted:false,status:"TENANT_NOT_FOUND"};
    if(tenant.status!=="ACTIVE")return {accepted:false,status:"TENANT_NOT_ACTIVE",tenantId};
    const project=this.projectRegistry.get(projectId); if(!project||project.tenantId!==tenantId)return {accepted:false,status:"PROJECT_ACCESS_DENIED"};
    const current=quotaCurrent===null?this.meter.summarize({tenantId})[metric]||0:quotaCurrent;
    const quota=this.quotaGuard.evaluate({tenantId,tenant,metric,current,requested:1}); if(!quota.allowed)return {accepted:false,status:"QUOTA_EXCEEDED",quota};
    let quotaReservation=null;
    if(this.quotaReservationStore&&quota.limit!==undefined){quotaReservation=await this.quotaReservationStore.reserveQuota({tenantId,metric,limit:Number(quota.limit),requested:1});if(!quotaReservation.allowed)return {accepted:false,status:"QUOTA_EXCEEDED",quota:{...quota,current:quotaReservation.current??current}};}
    const releaseQuota=async()=>{if(quotaReservation?.reserved)await this.quotaReservationStore.releaseQuota({tenantId,metric,quantity:1});};
    const resolvedWorkspacePath=workspacePath||project.workspace||"./.jora/customer-workspaces/"+tenantId+"/"+projectId;
    const priorWorkspace=this.workspaceRegistry?.list({tenantId,projectId}).find(w=>w.environment===project.environment)||null;
    let workspace;try{workspace=this.workspaceRegistry?await this.workspaceRegistry.ensure({tenantId,projectId,path:resolvedWorkspacePath,environment:project.environment,repository:project.repository}):null;}catch(error){await releaseQuota();throw error;}
    const workspaceCreated=Boolean(workspace&&!priorWorkspace&&this.workspaceRegistry?.removeDurable);
    let mission;try{mission=await (this.missionManager.createDurable?this.missionManager.createDurable({tenantId,projectId,objective,constraints}):this.missionManager.create({tenantId,projectId,objective,constraints}));}catch(error){if(workspaceCreated)try{await this.workspaceRegistry.removeDurable(workspace.id);}catch{}await releaseQuota();throw error;}
    let usage=null;
    try {
      usage=await (this.meter.recordDurable?this.meter.recordDurable({tenantId,projectId,metric,quantity:1,metadata:{missionId:mission.id}}):this.meter.record({tenantId,projectId,metric,quantity:1,metadata:{missionId:mission.id}}));
      const unitPrice=this.billing?.unitPriceFor?.({tenant,metric})??0;
      const billingEvent=this.billing?.record
        ? await this.billing.record({tenantId,metric,quantity:1,unitPrice,metadata:{missionId:mission.id,projectId}})
        : null;
      return {accepted:true,status:"MISSION_ACCEPTED",mission,quota,workspace,usage,billingEvent};
    } catch(error) {
      const rollbackErrors=[];
      try { if(usage?.id&&this.meter.removeDurable) await this.meter.removeDurable(usage.id); } catch(rollbackError) { rollbackErrors.push(rollbackError.message); }
      try { if(this.missionManager.removeDurable) await this.missionManager.removeDurable(mission.id); } catch(rollbackError) { rollbackErrors.push(rollbackError.message); }
      try { if(workspaceCreated) await this.workspaceRegistry.removeDurable(workspace.id); } catch(rollbackError) { rollbackErrors.push(rollbackError.message); }
      try { await releaseQuota(); } catch(rollbackError) { rollbackErrors.push(rollbackError.message); }
      return {accepted:false,status:rollbackErrors.length?"SUBMISSION_ROLLBACK_FAILED":"SUBMISSION_FAILED",error:error.message,missionId:mission.id,rollbackErrors};
    }
  }
}

export class CustomerControlPlaneV2 {
  constructor({tenantRegistry=null,projects=null,missions=null,quota=null,meter=null,router=null,workspaceRegistry=null,versionRegistry=null,repositoryFactory=null,artifactLineageStore=null,billing=null}={}) {
    this.version="3.50.0";
    this.tenants=tenantRegistry??new CustomerTenantRegistry(); this.projects=projects??new ProjectRegistry(); this.missions=missions??new CustomerMissionManager();
    this.quota=quota??new QuotaGuard(); this.meter=meter??new UsageMeter(); this.workspaces=workspaceRegistry??new CustomerWorkspaceRegistry(); this.versions=versionRegistry??new CustomerVersionRegistry(); this.repositoryFactory=repositoryFactory??null;
    this.router=router??new CustomerExecutionRouter({tenantRegistry:this.tenants,projectRegistry:this.projects,missionManager:this.missions,quotaGuard:this.quota,meter:this.meter,executionPlatform:null,workspaceRegistry:this.workspaces,versionRegistry:this.versions,repositoryFactory:this.repositoryFactory,billing});
    this.artifactLineageStore=artifactLineageStore;
  }
  async load(){await Promise.all([this.tenants.load(),this.projects.load(),this.missions.load(),this.meter.load(),this.workspaces.load(),this.versions.load()]);}
  status(){return {version:this.version,capabilities:{tenantLifecycle:true,projectIsolation:true,usageMetering:true,quotaEnforcement:true,customerMissions:true,executionRouting:true,durableCustomerState:Boolean(this.tenants.store||this.projects.store||this.missions.store||this.meter.store),workspaces:true,projectVersions:true,planQuotas:true,customerIsolation:true,repositoryProvisioning:Boolean(this.repositoryFactory)}};}
}
