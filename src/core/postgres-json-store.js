export class PostgresJsonStore {
  constructor({pool,namespace="jora",key="state"}={}) {
    if(!pool?.query) throw new Error("pool with query() is required");
    if(!namespace||!key) throw new Error("namespace and key are required");
    this.pool=pool; this.namespace=namespace; this.key=key; this.initialized=false;
  }
  async initialize(){
    if(this.initialized)return;
    await this.pool.query(`CREATE TABLE IF NOT EXISTS jora_json_state (
      namespace TEXT NOT NULL,
      state_key TEXT NOT NULL,
      value JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(namespace,state_key)
    )`);
    this.initialized=true;
  }
  async read(defaultValue={}){
    await this.initialize();
    const result=await this.pool.query("SELECT value FROM jora_json_state WHERE namespace=$1 AND state_key=$2",[this.namespace,this.key]);
    return result.rows[0]?.value??defaultValue;
  }
  async appendItem(item){
    await this.initialize();
    if(!item||typeof item!=="object"||!item.id)throw new Error("array item with id is required");
    const result=await this.pool.query("INSERT INTO jora_json_state(namespace,state_key,value,updated_at) VALUES($1,$2,$3::jsonb,NOW()) ON CONFLICT(namespace,state_key) DO UPDATE SET value=COALESCE(jora_json_state.value,'[]'::jsonb)||EXCLUDED.value,updated_at=NOW() RETURNING value",[this.namespace,this.key,JSON.stringify([item])]);
    return result.rows[0].value;
  }
  async updateItemById(id,updated){
    await this.initialize();
    if(!id||!updated||typeof updated!=="object"||updated.id!==String(id))throw new Error("matching id and updated object are required");
    const result=await this.pool.query(`UPDATE jora_json_state SET value=COALESCE((SELECT jsonb_agg(CASE WHEN entry->>'id'=$3 THEN $4::jsonb ELSE entry END) FROM jsonb_array_elements(value) AS entry),'[]'::jsonb),updated_at=NOW() WHERE namespace=$1 AND state_key=$2 AND EXISTS(SELECT 1 FROM jsonb_array_elements(value) AS entry WHERE entry->>'id'=$3) RETURNING value`,[this.namespace,this.key,String(id),JSON.stringify(updated)]);
    return result.rows[0]?.value??null;
  }
  async appendUniqueItem(item,fields=[]){
    await this.initialize();
    if(!item||typeof item!=="object"||!item.id||!Array.isArray(fields)||!fields.length||fields.some(field=>typeof field!=="string"||!/^[A-Za-z_][A-Za-z0-9_]*$/.test(field)))throw new Error("item with id and valid unique fields are required");
    const result=await this.pool.query(`INSERT INTO jora_json_state(namespace,state_key,value,updated_at) VALUES($1,$2,$3::jsonb,NOW()) ON CONFLICT(namespace,state_key) DO UPDATE SET value=CASE WHEN EXISTS(SELECT 1 FROM jsonb_array_elements(COALESCE(jora_json_state.value,'[]'::jsonb)) AS entry WHERE ${fields.map(field=>`entry->>'${String(field).replace(/'/g,"''")}'= $4::jsonb->>'${String(field).replace(/'/g,"''")}'`).join(" AND ")}) THEN jora_json_state.value ELSE COALESCE(jora_json_state.value,'[]'::jsonb)||EXCLUDED.value END,updated_at=NOW() RETURNING value`,[this.namespace,this.key,JSON.stringify([item]),JSON.stringify(item)]);
    const rows=result.rows[0]?.value??[];
    return rows.find(row=>fields.every(field=>row[field]===item[field]))??item;
  }
  async removeItemById(id){
    await this.initialize();
    const result=await this.pool.query("UPDATE jora_json_state SET value=COALESCE((SELECT jsonb_agg(item) FROM jsonb_array_elements(value) AS item WHERE item->>'id'<>$3),'[]'::jsonb),updated_at=NOW() WHERE namespace=$1 AND state_key=$2 RETURNING value",[this.namespace,this.key,String(id)]);
    return result.rows[0]?.value??[];
  }
  async write(value){
    await this.initialize();
    const result=await this.pool.query(`INSERT INTO jora_json_state(namespace,state_key,value,updated_at)
      VALUES($1,$2,$3::jsonb,NOW())
      ON CONFLICT(namespace,state_key) DO UPDATE SET value=EXCLUDED.value,updated_at=NOW()
      RETURNING value,updated_at`,[this.namespace,this.key,JSON.stringify(value)]);
    return result.rows[0].value;
  }
}
const pools=new Map();
export async function createPostgresJsonStore({connectionString,namespace="jora",key="state",maxConnections=5}={}){
  if(!connectionString)throw new Error("connectionString is required");
  const poolKey=connectionString+"|"+maxConnections;
  let pool=pools.get(poolKey);
  if(!pool){const {Pool}=await import("pg");pool=new Pool({connectionString,max:maxConnections});pools.set(poolKey,pool);}
  const store=new PostgresJsonStore({pool,namespace,key});
  await store.initialize();
  return store;
}

 
/** Cross-instance quota reservation using a single conditional Postgres UPSERT. */
export class PostgresQuotaReservationStore {
  constructor({pool,namespace="jora"}={}) {if(!pool?.query)throw new Error("pool with query() is required");if(!namespace)throw new Error("namespace is required");this.pool=pool;this.namespace=namespace;this.initialized=false;}
  async initialize(){if(this.initialized)return;await this.pool.query(`CREATE TABLE IF NOT EXISTS jora_quota_reservations (namespace TEXT NOT NULL,tenant_id TEXT NOT NULL,metric TEXT NOT NULL,used BIGINT NOT NULL DEFAULT 0,quota_limit BIGINT NOT NULL,updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),PRIMARY KEY(namespace,tenant_id,metric))`);this.initialized=true;}
  async reserveQuota({tenantId,metric,limit,requested=1}={}){const quotaLimit=Number(limit),quantity=Number(requested);if(typeof tenantId!=="string"||!tenantId.trim()||typeof metric!=="string"||!metric.trim()||!Number.isSafeInteger(quotaLimit)||quotaLimit<0||!Number.isSafeInteger(quantity)||quantity<=0)throw new Error("tenantId, metric, non-negative integer limit and positive integer requested quantity are required");await this.initialize();const result=await this.pool.query(`INSERT INTO jora_quota_reservations(namespace,tenant_id,metric,used,quota_limit,updated_at) VALUES($1,$2,$3,$4,$5,NOW()) ON CONFLICT(namespace,tenant_id,metric) DO UPDATE SET used=jora_quota_reservations.used+EXCLUDED.used,quota_limit=EXCLUDED.quota_limit,updated_at=NOW() WHERE jora_quota_reservations.used+EXCLUDED.used<=EXCLUDED.quota_limit RETURNING used,quota_limit`,[this.namespace,tenantId,metric,quantity,quotaLimit]);if(result.rows.length)return {allowed:true,reserved:true,current:Number(result.rows[0].used),limit:Number(result.rows[0].quota_limit)};const current=await this.pool.query("SELECT used,quota_limit FROM jora_quota_reservations WHERE namespace=$1 AND tenant_id=$2 AND metric=$3",[this.namespace,tenantId,metric]);return {allowed:false,reserved:false,current:Number(current.rows[0]?.used||0),limit:Number(current.rows[0]?.quota_limit??limit)};}
  async releaseQuota({tenantId,metric,quantity=1}={}){const amount=Number(quantity);if(typeof tenantId!=="string"||!tenantId.trim()||typeof metric!=="string"||!metric.trim()||!Number.isSafeInteger(amount)||amount<=0)throw new Error("tenantId, metric and positive integer release quantity are required");await this.initialize();const result=await this.pool.query(`UPDATE jora_quota_reservations SET used=GREATEST(0,used-$4),updated_at=NOW() WHERE namespace=$1 AND tenant_id=$2 AND metric=$3 RETURNING used`,[this.namespace,tenantId,metric,amount]);return Number(result.rows[0]?.used??0);}
  async getQuota({tenantId,metric}={}){await this.initialize();const result=await this.pool.query("SELECT used,quota_limit FROM jora_quota_reservations WHERE namespace=$1 AND tenant_id=$2 AND metric=$3",[this.namespace,tenantId,metric]);return result.rows[0]?{used:Number(result.rows[0].used),limit:Number(result.rows[0].quota_limit)}:null;}
}
