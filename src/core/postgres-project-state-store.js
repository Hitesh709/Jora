import {createHash} from "node:crypto";
import {normalizeProjectState} from "./project-state-engine.js";

function serializeJson(value,label){try{const json=JSON.stringify(value);if(json===undefined)throw new Error("value is not JSON serializable");return json;}catch(error){throw new Error(`${label} must be JSON serializable: ${error.message}`);}}
function validateMaxConnections(value){if(!Number.isSafeInteger(value)||value<1||value>100)throw new Error("maxConnections must be an integer from 1 to 100");}
const legacyKeyOf=(value="")=>String(value??"").trim().toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-+|-+$/g,"").slice(0,120);
const keyOf=(value="")=>{const raw=String(value??"").trim().toLowerCase();if(!raw)return "";const slug=legacyKeyOf(raw).slice(0,103)||"project";const digest=createHash("sha256").update(raw).digest("hex").slice(0,16);return `${digest}-${slug}`;};

export class PostgresProjectStateStore {
  constructor({pool,namespace="jora",maxRecords=500}={}) {
    if(!pool?.query) throw new Error("pool with query() is required");
    this.pool=pool;
    if(typeof namespace!=="string"||!namespace.trim())throw new Error("namespace must be a non-empty string");
    if(!Number.isSafeInteger(maxRecords)||maxRecords<20||maxRecords>10000)throw new Error("maxRecords must be an integer from 20 to 10000");
    this.namespace=namespace.trim();
    this.maxRecords=maxRecords;
    this.initialized=false;
  }

  async close() { if (typeof this.pool.end === "function") await this.pool.end(); }

  async initialize() {
    if(this.initialized) return;
    if(this.initializing) return this.initializing;
    this.initializing=(async()=>{
    await this.pool.query(`CREATE TABLE IF NOT EXISTS jora_project_states (
      namespace TEXT NOT NULL,
      project_id TEXT NOT NULL,
      state JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(namespace, project_id)
    )`);
    await this.pool.query("CREATE INDEX IF NOT EXISTS jora_project_states_updated_idx ON jora_project_states(namespace, updated_at DESC)");
    this.initialized=true;
    })();
    try { await this.initializing; } finally { this.initializing=null; }
  }

  async get(projectId) {
    if(typeof projectId!=="string")throw new Error("projectId must be a string");
    const key=keyOf(projectId.trim());
    if(!key) return undefined;
    await this.initialize();
    const result=await this.pool.query("SELECT project_id,state,updated_at FROM jora_project_states WHERE namespace=$1 AND project_id=$2",[this.namespace,key]);
    const row=result.rows[0];
    return row?{projectId:row.project_id,state:row.state,updatedAt:new Date(row.updated_at).toISOString()}:undefined;
  }

  async save(projectId,state) {
    if(projectId!==undefined&&projectId!==null&&typeof projectId!=="string")throw new Error("projectId must be a string");
    if(!state||typeof state!=="object"||Array.isArray(state))throw new Error("project state must be an object");
    const key=keyOf(projectId?.trim()||state?.project);
    if(!key) return undefined;
    await this.initialize();
    const normalized=normalizeProjectState(state);
    const client=this.pool.connect?await this.pool.connect():this.pool;
    const release=client!==this.pool&&typeof client.release==="function";
    try{
      await client.query("BEGIN");
      const result=await client.query(`INSERT INTO jora_project_states(namespace,project_id,state,updated_at)
        VALUES($1,$2,$3::jsonb,NOW())
        ON CONFLICT(namespace,project_id) DO UPDATE SET state=EXCLUDED.state,updated_at=NOW()
        RETURNING project_id,state,updated_at`,[this.namespace,key,serializeJson(normalized,"project state")]);
      await client.query(`DELETE FROM jora_project_states WHERE namespace=$1 AND project_id IN (
        SELECT project_id FROM jora_project_states WHERE namespace=$1 ORDER BY updated_at DESC OFFSET $2
      )`,[this.namespace,this.maxRecords]);
      await client.query("COMMIT");
      const row=result.rows[0];
      return {projectId:row.project_id,state:row.state,updatedAt:new Date(row.updated_at).toISOString()};
    }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
    finally{if(release)client.release();}
  }

  async list({limit=50}={}) {
    await this.initialize();
    if(!Number.isSafeInteger(limit)||limit<1||limit>500)throw new Error("limit must be an integer from 1 to 500");
    const safe=limit;
    const result=await this.pool.query("SELECT project_id,state,updated_at FROM jora_project_states WHERE namespace=$1 ORDER BY updated_at DESC LIMIT $2",[this.namespace,safe]);
    return result.rows.map(row=>({projectId:row.project_id,state:row.state,updatedAt:new Date(row.updated_at).toISOString()}));
  }
}

export async function createPostgresProjectStateStore({connectionString,namespace="jora",maxRecords=500,maxConnections=5}={}) {
  if(!connectionString) throw new Error("connectionString is required");
  validateMaxConnections(maxConnections);
  const {Pool}=await import("pg");
  const pool=new Pool({connectionString,max:maxConnections});
  const store=new PostgresProjectStateStore({pool,namespace,maxRecords});
  await store.initialize();
  return store;
}

export const projectStateKey=keyOf;
