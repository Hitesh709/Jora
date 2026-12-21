import crypto from "node:crypto";

function serializeJson(value,label){try{const json=JSON.stringify(value);if(json===undefined)throw new Error("value is not JSON serializable");return json;}catch(error){throw new Error(`${label} must be JSON serializable: ${error.message}`);}}
function validateMaxConnections(value){if(!Number.isSafeInteger(value)||value<1||value>100)throw new Error("maxConnections must be an integer from 1 to 100");}

export class PostgresExecutionStore {
  constructor({pool,namespace="jora",maxTraceEvents=500,ownsPool=false}={}) {
    if(!pool?.query) throw new Error("pool with query() is required");
    if(typeof namespace!=="string"||!namespace.trim())throw new Error("namespace must be a non-empty string");
    if(!Number.isSafeInteger(maxTraceEvents)||maxTraceEvents<1||maxTraceEvents>10000)throw new Error("maxTraceEvents must be an integer from 1 to 10000");
    this.pool=pool; this.ownsPool=ownsPool===true; this.namespace=namespace.trim(); this.maxTraceEvents=maxTraceEvents; this.initialized=false;
  }
  async close() { if (this.ownsPool && typeof this.pool.end === "function") await this.pool.end(); }

  async initialize(){
    if(this.initialized)return;
    if(this.initializing)return this.initializing;
    this.initializing=(async()=>{
    await this.pool.query(`CREATE TABLE IF NOT EXISTS jora_executions (
      id TEXT PRIMARY KEY, namespace TEXT NOT NULL, task_id TEXT NOT NULL, agent_id TEXT NOT NULL,
      input JSONB NOT NULL DEFAULT '{}'::jsonb, status TEXT NOT NULL,
      trace JSONB NOT NULL DEFAULT '[]'::jsonb, result JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
    await this.pool.query(`CREATE INDEX IF NOT EXISTS jora_executions_namespace_created_idx
      ON jora_executions(namespace,created_at DESC)`);
    this.initialized=true;
    })();
    try{await this.initializing;}finally{this.initializing=null;}
  }
  async create({taskId="command",agentId="jora-master",input={}}={}){
    if(typeof taskId!=="string"||!taskId.trim())throw new Error("taskId must be a non-empty string");
    if(typeof agentId!=="string"||!agentId.trim())throw new Error("agentId must be a non-empty string");
    if(!input||typeof input!=="object"||Array.isArray(input))throw new Error("input must be an object");
    await this.initialize(); const id="exec_"+crypto.randomUUID();
    const r=await this.pool.query(`INSERT INTO jora_executions
      (id,namespace,task_id,agent_id,input,status,trace) VALUES($1,$2,$3,$4,$5::jsonb,'RUNNING','[]'::jsonb) RETURNING *`,
      [id,this.namespace,taskId.trim(),agentId.trim(),serializeJson(input,"input")]);
    return this._map(r.rows[0]);
  }
  async append(id,event){
    if(typeof id!=="string"||!id.trim())throw new Error("execution id is required");
    if(!event||typeof event!=="object"||Array.isArray(event))throw new Error("trace event must be an object");
    await this.initialize();
    const r=await this.pool.query(`UPDATE jora_executions
      SET trace=(SELECT COALESCE(jsonb_agg(value ORDER BY ord),'[]'::jsonb) FROM (
        SELECT value,ord FROM jsonb_array_elements(trace || $3::jsonb) WITH ORDINALITY AS x(value,ord)
        ORDER BY ord DESC LIMIT $4) kept),updated_at=NOW()
      WHERE id=$1 AND namespace=$2 RETURNING *`,
      [id.trim(),this.namespace,serializeJson([event],"trace event"),this.maxTraceEvents]);
    if(!r.rows.length)throw new Error("Unknown execution: "+id); return this._map(r.rows[0]);
  }
  async finish(id,status,result=null){
    if(typeof id!=="string"||!id.trim())throw new Error("execution id is required");
    if(typeof status!=="string"||!["SUCCEEDED","COMPLETED","FAILED","TIMEOUT","CANCELLED","PROMOTED","BLOCKED","DONE"].includes(status))throw new Error("invalid terminal execution status");
    if(result!==null&&(!result||typeof result!=="object"||Array.isArray(result)))throw new Error("result must be an object or null");
    await this.initialize();
    const r=await this.pool.query(`UPDATE jora_executions SET status=$3,result=$4::jsonb,updated_at=NOW()
      WHERE id=$1 AND namespace=$2 AND status='RUNNING' RETURNING *`,[id.trim(),this.namespace,status,serializeJson(result,"result")]);
    if(!r.rows.length)throw new Error("Unknown execution: "+id); return this._map(r.rows[0]);
  }
  async get(id){
    if(typeof id!=="string"||!id.trim())throw new Error("execution id is required");
    await this.initialize(); const r=await this.pool.query("SELECT * FROM jora_executions WHERE namespace=$1 AND id=$2",[this.namespace,id.trim()]);
    return r.rows[0]?this._map(r.rows[0]):undefined;
  }
  async list({limit=100,status}={}){
    if(!Number.isSafeInteger(limit)||limit<1||limit>500)throw new Error("limit must be an integer from 1 to 500");
    if(status!==undefined&&!['RUNNING','SUCCEEDED','COMPLETED','FAILED','TIMEOUT','CANCELLED','PROMOTED','BLOCKED','DONE'].includes(status))throw new Error("invalid execution status");
    await this.initialize(); const safe=limit;
    const params=[this.namespace]; let sql="SELECT * FROM jora_executions WHERE namespace=$1";
    if(status){params.push(status);sql+=" AND status=$2";} params.push(safe); sql+=" ORDER BY created_at DESC LIMIT $"+params.length;
    const r=await this.pool.query(sql,params); return r.rows.map(row=>this._map(row));
  }
  _map(row){return {id:row.id,taskId:row.task_id,agentId:row.agent_id,input:row.input??{},status:row.status,
    trace:row.trace??[],result:row.result??null,createdAt:new Date(row.created_at).toISOString(),updatedAt:new Date(row.updated_at).toISOString()};}
}
export async function createPostgresExecutionStore({connectionString,namespace,maxTraceEvents,maxConnections=5}={}){
  if(!connectionString)throw new Error("connectionString is required");
  validateMaxConnections(maxConnections); const {Pool}=await import("pg"); const pool=new Pool({connectionString,max:maxConnections});
  const store=new PostgresExecutionStore({pool,namespace,maxTraceEvents,ownsPool:true}); await store.initialize(); return store;
}
