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
