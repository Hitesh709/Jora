import {randomUUID} from "node:crypto";

function validateMaxConnections(value){if(!Number.isSafeInteger(value)||value<1||value>100)throw new Error("maxConnections must be an integer from 1 to 100");}
function serializeJson(value,label){try{const json=JSON.stringify(value);if(json===undefined)throw new Error("value is not JSON serializable");return json;}catch(error){throw new Error(`${label} must be JSON serializable: ${error.message}`);}}

export class PostgresLeaseStore {
  constructor({pool,namespace="jora-worker",ttlMs=120_000,ownsPool=false}={}) {
    if(!pool?.query) throw new Error("pool with query() is required");
    if(typeof namespace!=="string"||!namespace.trim()) throw new Error("namespace must be a non-empty string");
    if(!Number.isSafeInteger(ttlMs)||ttlMs<1000||ttlMs>86400000)throw new Error("ttlMs must be an integer from 1000 to 86400000");
    this.pool=pool;
    this.ownsPool=ownsPool===true;
    this.namespace=namespace.trim();
    this.ttlMs=ttlMs;
    this.initialized=false;
  }

  async close() { if (this.ownsPool && typeof this.pool.end === "function") await this.pool.end(); }

  async initialize() {
    if(this.initialized) return;
    if(this.initializing) return this.initializing;
    this.initializing=(async()=>{
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS jora_leases (
        namespace TEXT PRIMARY KEY,
        owner TEXT NOT NULL,
        token TEXT NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb
      )
    `);
    await this.pool.query(`
      CREATE INDEX IF NOT EXISTS jora_leases_expiry_idx
      ON jora_leases (expires_at)
    `);
    this.initialized=true;
    })();
    try { await this.initializing; } finally { this.initializing=null; }
  }

  async acquire({owner,metadata={}}={}) {
    if(typeof owner!=="string"||!owner.trim())throw new Error("owner must be a non-empty string");
    if(!metadata||typeof metadata!=="object"||Array.isArray(metadata))throw new Error("metadata must be an object");
    const metadataJson=serializeJson(metadata,"metadata");
    await this.initialize();
    const token=randomUUID();
    const result=await this.pool.query(
      `INSERT INTO jora_leases(namespace,owner,token,expires_at,updated_at,metadata)
       VALUES($1,$2,$3,NOW()+($4 * INTERVAL '1 millisecond'),NOW(),$5::jsonb)
       ON CONFLICT(namespace) DO UPDATE
       SET owner=EXCLUDED.owner,
           token=EXCLUDED.token,
           expires_at=EXCLUDED.expires_at,
           updated_at=NOW(),
           metadata=EXCLUDED.metadata
       WHERE jora_leases.expires_at<=NOW() OR jora_leases.owner=$2
       RETURNING namespace,owner,token,expires_at,updated_at,metadata`,
      [this.namespace,owner.trim(),token,this.ttlMs,metadataJson]
    );
    if(!result.rows.length) return null;
    return structuredClone(result.rows[0]);
  }

  async heartbeat({owner,token,metadata}={}) {
    if(typeof owner!=="string"||!owner.trim()||typeof token!=="string"||!token.trim()) return false;
    if(metadata!==undefined&&(!metadata||typeof metadata!=="object"||Array.isArray(metadata)))throw new Error("metadata must be an object");
    const metadataJson=metadata===undefined ? undefined : serializeJson(metadata,"metadata");
    await this.initialize();
    const params=[this.namespace,owner.trim(),token.trim(),this.ttlMs];
    const metadataSql=metadata===undefined ? "" : ", metadata=$5::jsonb";
    if(metadata!==undefined) params.push(metadataJson);
    const result=await this.pool.query(
      `UPDATE jora_leases
       SET expires_at=NOW()+($4 * INTERVAL '1 millisecond'),
           updated_at=NOW()${metadataSql}
       WHERE namespace=$1 AND owner=$2 AND token=$3 AND expires_at>NOW()`,
      params
    );
    return result.rowCount===1;
  }

  async release({owner,token}={}) {
    if(typeof owner!=="string"||!owner.trim()||typeof token!=="string"||!token.trim()) return false;
    await this.initialize();
    const result=await this.pool.query(
      "DELETE FROM jora_leases WHERE namespace=$1 AND owner=$2 AND token=$3",
      [this.namespace,owner.trim(),token.trim()]
    );
    return result.rowCount===1;
  }

  async status() {
    await this.initialize();
    const result=await this.pool.query(
      "SELECT namespace,owner,token,expires_at,updated_at,metadata FROM jora_leases WHERE namespace=$1",
      [this.namespace]
    );
    return result.rows[0]??null;
  }
}

export async function createPostgresLeaseStore({connectionString,namespace,ttlMs,maxConnections=5}={}) {
  if(!connectionString) throw new Error("connectionString is required");
  validateMaxConnections(maxConnections);
  const {Pool}=await import("pg");
  const pool=new Pool({connectionString,max:maxConnections});
  const store=new PostgresLeaseStore({pool,namespace,ttlMs,ownsPool:true});
  await store.initialize();
  return store;
}
