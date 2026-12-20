/**
 * Versioned PostgreSQL schema registry for JORA's Neon-backed stores.
 * Migration callbacks run in a transaction and are serialized by a PostgreSQL
 * advisory lock, so concurrent API instances cannot apply the same version twice.
 */
export class PostgresSchemaRegistry {
  constructor({pool,namespace="jora"}={}) {
    if(!pool?.query) throw new Error("pool with query() is required");
    if(typeof namespace!=="string"||!namespace.trim()) throw new Error("namespace must be a non-empty string");
    this.pool=pool;
    this.namespace=namespace.trim();
    this.initialized=false;
    this.initializing=null;
  }

  async initialize(){
    if(this.initialized)return;
    if(this.initializing)return this.initializing;
    this.initializing=(async()=>{
      await this.pool.query(`CREATE TABLE IF NOT EXISTS jora_schema_versions (
        namespace TEXT NOT NULL,
        version INTEGER NOT NULL CHECK(version > 0),
        migration_name TEXT NOT NULL,
        checksum TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY(namespace,version),
        UNIQUE(namespace,migration_name)
      )`);
      this.initialized=true;
    })();
    try{await this.initializing;}finally{this.initializing=null;}
  }

  async currentVersion(){
    await this.initialize();
    const r=await this.pool.query("SELECT COALESCE(MAX(version),0)::int AS version FROM jora_schema_versions WHERE namespace=$1",[this.namespace]);
    return r.rows[0].version;
  }

  async appliedMigrations(){
    await this.initialize();
    const r=await this.pool.query("SELECT version,migration_name,checksum,applied_at FROM jora_schema_versions WHERE namespace=$1 ORDER BY version",[this.namespace]);
    return r.rows;
  }

  async migrate(migrations=[]){
    if(!Array.isArray(migrations))throw new Error("migrations must be an array");
    const sorted=[...migrations].sort((a,b)=>a.version-b.version);
    for(let i=0;i<sorted.length;i++){
      const m=sorted[i];
      if(!Number.isSafeInteger(m?.version)||m.version<1||typeof m.name!=="string"||!m.name.trim()||typeof m.checksum!=="string"||!m.checksum.trim()||typeof m.up!=="function")
        throw new Error("each migration requires positive version, name, checksum and up(client)");
      if(i&&sorted[i-1].version===m.version)throw new Error("duplicate migration version: "+m.version);
    }
    await this.initialize();
    const client=this.pool.connect?await this.pool.connect():this.pool;
    const release=client!==this.pool&&typeof client.release==="function";
    try{
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))",[this.namespace+":jora-schema-migrations"]);
      const existing=await client.query("SELECT version,migration_name,checksum FROM jora_schema_versions WHERE namespace=$1 ORDER BY version",[this.namespace]);
      const applied=new Map(existing.rows.map(x=>[x.version,x]));
      for(const m of sorted){
        const prior=applied.get(m.version);
        if(prior){
          if(prior.migration_name!==m.name||prior.checksum!==m.checksum)throw new Error("migration history mismatch at version "+m.version);
          continue;
        }
        const latest=Math.max(0,...applied.keys());
        if(m.version!==latest+1)throw new Error("migration sequence gap: expected "+(latest+1)+" got "+m.version);
        await m.up(client);
        await client.query("INSERT INTO jora_schema_versions(namespace,version,migration_name,checksum) VALUES($1,$2,$3,$4)",[this.namespace,m.version,m.name,m.checksum]);
        applied.set(m.version,{version:m.version,migration_name:m.name,checksum:m.checksum});
      }
      await client.query("COMMIT");
      return {version:Math.max(0,...applied.keys()),applied:sorted.filter(m=>!existing.rows.some(x=>x.version===m.version)).map(m=>m.name)};
    }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
    finally{if(release)client.release();}
  }
  async rollbackTo(targetVersion,migrations=[]){
    if(!Number.isSafeInteger(targetVersion)||targetVersion<0)throw new Error("targetVersion must be a non-negative integer");
    if(!Array.isArray(migrations))throw new Error("migrations must be an array");
    const byVersion=new Map();
    for(const m of migrations){
      if(!Number.isSafeInteger(m?.version)||m.version<1||typeof m.name!=="string"||typeof m.checksum!=="string"||typeof m.down!=="function")
        throw new Error("rollback requires version, name, checksum and down(client)");
      if(byVersion.has(m.version))throw new Error("duplicate migration version: "+m.version);
      byVersion.set(m.version,m);
    }
    await this.initialize();
    const client=this.pool.connect?await this.pool.connect():this.pool;
    const release=client!==this.pool&&typeof client.release==="function";
    try{
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))",[this.namespace+":jora-schema-migrations"]);
      const r=await client.query("SELECT version,migration_name,checksum FROM jora_schema_versions WHERE namespace=$1 AND version>$2 ORDER BY version DESC",[this.namespace,targetVersion]);
      for(const applied of r.rows){
        const m=byVersion.get(applied.version);
        if(!m||m.name!==applied.migration_name||m.checksum!==applied.checksum)
          throw new Error("rollback migration definition mismatch at version "+applied.version);
        await m.down(client);
        await client.query("DELETE FROM jora_schema_versions WHERE namespace=$1 AND version=$2",[this.namespace,applied.version]);
      }
      const remaining=await client.query("SELECT COALESCE(MAX(version),0)::int AS version FROM jora_schema_versions WHERE namespace=$1",[this.namespace]);
      await client.query("COMMIT");
      return {version:remaining.rows[0].version,rolledBack:r.rows.map(x=>x.migration_name)};
    }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
    finally{if(release)client.release();}
  }

}
