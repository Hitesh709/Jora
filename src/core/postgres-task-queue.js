import {randomUUID} from "node:crypto";

function serializeJson(value,label){try{const json=JSON.stringify(value);if(json===undefined)throw new Error("value is not JSON serializable");return json;}catch(error){throw new Error(`${label} must be JSON serializable: ${error.message}`);}}
function validateMaxConnections(value){if(!Number.isSafeInteger(value)||value<1||value>100)throw new Error("maxConnections must be an integer from 1 to 100");}

export class PostgresTaskQueue {
  constructor({pool,namespace="jora",leaseMs=120_000,ownsPool=false}={}) {
    if(!pool?.query) throw new Error("pool with query() is required");
    if(typeof namespace!=="string"||!namespace.trim()) throw new Error("namespace must be a non-empty string");
    if(!Number.isSafeInteger(leaseMs)||leaseMs<1000||leaseMs>86400000) throw new Error("leaseMs must be an integer from 1000 to 86400000");
    this.pool=pool;
    this.ownsPool=ownsPool===true;
    this.namespace=namespace.trim();
    this.leaseMs=leaseMs;
    this.initialized=false;
  }

  async close() { if (this.ownsPool && typeof this.pool.end === "function") await this.pool.end(); }

  async initialize() {
    if(this.initialized) return;
    if(this.initializing) return this.initializing;
    this.initializing=(async()=>{
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS jora_jobs (
        id TEXT PRIMARY KEY,
        namespace TEXT NOT NULL,
        command TEXT NOT NULL,
        constraints JSONB NOT NULL DEFAULT '{}'::jsonb,
        context JSONB NOT NULL DEFAULT '{}'::jsonb,
        status TEXT NOT NULL DEFAULT 'QUEUED',
        attempts INTEGER NOT NULL DEFAULT 0,
        available_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        locked_by TEXT,
        lease_token TEXT,
        locked_until TIMESTAMPTZ,
        result JSONB,
        error TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        finished_at TIMESTAMPTZ,
        max_attempts INTEGER NOT NULL DEFAULT 3,
        backoff_ms INTEGER NOT NULL DEFAULT 1000,
        idempotency_key TEXT
      )
    `);
    await this.pool.query(`ALTER TABLE jora_jobs ADD COLUMN IF NOT EXISTS max_attempts INTEGER NOT NULL DEFAULT 3`);
    await this.pool.query(`ALTER TABLE jora_jobs ADD COLUMN IF NOT EXISTS backoff_ms INTEGER NOT NULL DEFAULT 1000`);
    await this.pool.query(`ALTER TABLE jora_jobs ADD COLUMN IF NOT EXISTS lease_token TEXT`);\n    await this.pool.query(`ALTER TABLE jora_jobs ADD COLUMN IF NOT EXISTS idempotency_key TEXT`);\n    await this.pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS jora_jobs_namespace_idempotency_idx ON jora_jobs(namespace,idempotency_key) WHERE idempotency_key IS NOT NULL`);
    await this.pool.query(`
      CREATE INDEX IF NOT EXISTS jora_jobs_claim_idx
      ON jora_jobs(namespace,status,available_at,created_at)
    `);
    this.initialized=true;
    })();
    try { await this.initializing; } finally { this.initializing=null; }
  }

  async enqueue({command,constraints={},context={},availableAt=null,maxAttempts=3,backoffMs=1000,idempotencyKey=null}={}) {
    if(typeof command!=="string"||!command.trim())throw new Error("command must be a non-empty string");
    if(availableAt!==null&&typeof availableAt!=="string"&&!(availableAt instanceof Date))throw new Error("availableAt must be a date string or Date");
    if(!constraints||typeof constraints!=="object"||Array.isArray(constraints)||!context||typeof context!=="object"||Array.isArray(context))throw new Error("constraints and context must be objects");
    if(!Number.isSafeInteger(maxAttempts)||maxAttempts<1||maxAttempts>100)throw new Error("maxAttempts must be an integer from 1 to 100");
    if(!Number.isSafeInteger(backoffMs)||backoffMs<0||backoffMs>86400000)throw new Error("backoffMs must be an integer from 0 to 86400000");
    if(availableAt!==null&&Number.isNaN(Date.parse(availableAt)))throw new Error("availableAt must be a valid date");\n    if(idempotencyKey!==null&&(typeof idempotencyKey!=="string"||!idempotencyKey.trim()||idempotencyKey.trim().length>200))throw new Error("idempotencyKey must be a non-empty string of at most 200 characters");
    await this.initialize();
    const id="job_"+randomUUID();
    const result=await this.pool.query(
      `INSERT INTO jora_jobs
       (id,namespace,command,constraints,context,status,available_at,max_attempts,backoff_ms,idempotency_key)
       VALUES($1,$2,$3,$4::jsonb,$5::jsonb,'QUEUED',COALESCE($6::timestamptz,NOW()),$7,$8,$9)
       ON CONFLICT DO NOTHING RETURNING *`,
      [id,this.namespace,command.trim(),serializeJson(constraints,"constraints"),serializeJson(context,"context"),availableAt,maxAttempts,backoffMs,idempotencyKey?.trim()??null]
    );
    if(result.rows[0]) return result.rows[0];
    if(idempotencyKey!==null){
      const existing=await this.pool.query("SELECT * FROM jora_jobs WHERE namespace=$1 AND idempotency_key=$2",[this.namespace,idempotencyKey.trim()]);
      if(existing.rows[0]) return existing.rows[0];
    }
    throw new Error("job enqueue conflict could not be resolved");
  }

  async claim({workerId}={}) {
    if(typeof workerId!=="string"||!workerId.trim())throw new Error("workerId must be a non-empty string");
    await this.initialize();
    const leaseToken=randomUUID();
    const client=this.pool.connect ? await this.pool.connect() : this.pool;
    try {
      if(client.query===this.pool.query) {
        const result=await client.query(`
          WITH candidate AS (
            SELECT id FROM jora_jobs
            WHERE namespace=$1 AND status='QUEUED' AND available_at<=NOW()
            ORDER BY created_at
            LIMIT 1
            FOR UPDATE SKIP LOCKED
          )
          UPDATE jora_jobs j
          SET status='RUNNING',attempts=j.attempts+1,locked_by=$2,lease_token=$4,
              locked_until=NOW()+($3 * INTERVAL '1 millisecond'),updated_at=NOW()
          FROM candidate
          WHERE j.id=candidate.id
          RETURNING j.*`,[this.namespace,workerId.trim(),this.leaseMs,leaseToken]);
        return result.rows[0]??null;
      }
      await client.query("BEGIN");
      const result=await client.query(`
        SELECT * FROM jora_jobs
        WHERE namespace=$1 AND status='QUEUED' AND available_at<=NOW()
        ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED`,[this.namespace]);
      if(!result.rows.length){await client.query("COMMIT");return null;}
      const row=result.rows[0];
      const updated=await client.query(
        `UPDATE jora_jobs SET status='RUNNING',attempts=attempts+1,locked_by=$2,lease_token=$4,
         locked_until=NOW()+($3 * INTERVAL '1 millisecond'),updated_at=NOW()
         WHERE id=$1 RETURNING *`,[row.id,workerId.trim(),this.leaseMs,leaseToken]);
      await client.query("COMMIT");
      return updated.rows[0]??null;
    } catch(error) {
      await client.query("ROLLBACK").catch(()=>{});
      throw error;
    } finally {
      if(client!==this.pool && client.release) client.release();
    }
  }

  async complete({id,workerId,leaseToken,result=null}={}) {
    if(typeof id!=="string"||!id.trim())throw new Error("job id is required");
    if(typeof workerId!=="string"||!workerId.trim())throw new Error("workerId must be a non-empty string");
    if(typeof leaseToken!=="string"||!leaseToken.trim())throw new Error("leaseToken is required");
    if(result!==null&&(typeof result!=="object"||Array.isArray(result)))throw new Error("result must be an object or null");
    await this.initialize();
    const r=await this.pool.query(
      `UPDATE jora_jobs SET status='SUCCEEDED',result=$3::jsonb,error=NULL,
       locked_by=NULL,lease_token=NULL,locked_until=NULL,finished_at=NOW(),updated_at=NOW()
       WHERE id=$1 AND namespace=$4 AND locked_by=$2 AND lease_token=$5 AND status='RUNNING' AND locked_until>NOW() RETURNING *`,
      [id.trim(),workerId.trim(),serializeJson(result,"result"),this.namespace,leaseToken.trim()]
    );
    if(!r.rows.length) throw new Error("job lease is not owned by worker");
    return r.rows[0];
  }

  async fail({id,workerId,leaseToken,error,retry=true}={}) {
    if(typeof id!=="string"||!id.trim())throw new Error("job id is required");
    if(typeof workerId!=="string"||!workerId.trim())throw new Error("workerId must be a non-empty string");
    if(typeof leaseToken!=="string"||!leaseToken.trim())throw new Error("leaseToken is required");
    if(typeof retry!=="boolean")throw new Error("retry must be a boolean");
    if(error!==undefined&&typeof error!=="string")throw new Error("error must be a string");
    await this.initialize();
    const r=await this.pool.query(
      `UPDATE jora_jobs SET
       status=CASE WHEN $3 AND attempts < max_attempts THEN 'QUEUED' ELSE 'DEAD_LETTER' END,
       error=$4,locked_by=NULL,lease_token=NULL,locked_until=NULL,
       available_at=CASE WHEN $3 AND attempts < max_attempts THEN NOW() + (backoff_ms * POWER(2,GREATEST(attempts-1,0)) * INTERVAL '1 millisecond') ELSE available_at END,
       finished_at=CASE WHEN $3 AND attempts < max_attempts THEN NULL ELSE NOW() END,
       updated_at=NOW()
       WHERE id=$1 AND namespace=$5 AND locked_by=$2 AND lease_token=$6 AND status='RUNNING' AND locked_until>NOW() RETURNING *`,
      [id.trim(),workerId.trim(),retry,error??"job failed",this.namespace,leaseToken.trim()]
    );
    if(!r.rows.length) throw new Error("job lease is not owned by worker");
    return r.rows[0];
  }

  async get(id) {
    if(typeof id!=="string"||!id.trim())throw new Error("job id must be a non-empty string");
    await this.initialize();
    const r=await this.pool.query("SELECT * FROM jora_jobs WHERE namespace=$1 AND id=$2",[this.namespace,id.trim()]);
    return r.rows[0]??null;
  }

  async list({limit=50,status}={}) {
    if(!Number.isSafeInteger(limit)||limit<1||limit>200)throw new Error("limit must be an integer from 1 to 200");
    if(status!==undefined&&!['QUEUED','RUNNING','SUCCEEDED','DEAD_LETTER'].includes(status))throw new Error("invalid job status");
    await this.initialize();
    const safeLimit=limit;
    const params=[this.namespace];
    let sql="SELECT * FROM jora_jobs WHERE namespace=$1";
    if(status){params.push(status);sql+=" AND status=$2";}
    params.push(safeLimit);
    sql+=" ORDER BY created_at DESC LIMIT $"+params.length;
    const r=await this.pool.query(sql,params);
    return r.rows;
  }

  async recoverExpired() {
    await this.initialize();
    // Expired workers consume an attempt too; dead-letter exhausted jobs instead
    // of allowing a crashed worker to cause an infinite retry loop.
    const r=await this.pool.query(
      `UPDATE jora_jobs SET
       status=CASE WHEN attempts >= max_attempts THEN 'DEAD_LETTER' ELSE 'QUEUED' END,
       locked_by=NULL,lease_token=NULL,locked_until=NULL,
       available_at=CASE WHEN attempts >= max_attempts THEN available_at
         ELSE NOW() + (backoff_ms * POWER(2,GREATEST(attempts-1,0)) * INTERVAL '1 millisecond') END,
       finished_at=CASE WHEN attempts >= max_attempts THEN NOW() ELSE NULL END,
       updated_at=NOW()
       WHERE namespace=$1 AND status='RUNNING' AND locked_until<NOW()
       RETURNING id,status`,[this.namespace]
    );
    return r.rowCount;
  }
}

export async function createPostgresTaskQueue({connectionString,namespace,leaseMs,maxConnections=5}={}) {
  if(!connectionString) throw new Error("connectionString is required");
  validateMaxConnections(maxConnections);
  const {Pool}=await import("pg");
  const pool=new Pool({connectionString,max:maxConnections});
  const queue=new PostgresTaskQueue({pool,namespace,leaseMs,ownsPool:true});
  await queue.initialize();
  return queue;
}
