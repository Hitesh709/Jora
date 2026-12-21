import {randomUUID,createHash,randomBytes} from "node:crypto";
import {AuthSecurityService} from "./auth-security-service.js";

const required=(v,name)=>{if(typeof v!=="string"||!v.trim())throw new TypeError(name+" is required");return v.trim();};
const json=v=>JSON.stringify(v);\nconst digest=v=>createHash("sha256").update(String(v)).digest("hex");\nconst opaque=()=>randomBytes(32).toString("base64url");

/** Neon-backed auth/session/token/audit persistence adapter. Pool must be pg-compatible. */
export class PostgresAuthStore {
  constructor({pool,namespace="jora"}={}) {if(!pool?.query)throw new Error("pool.query is required");this.pool=pool;this.namespace=required(namespace,"namespace");this.initialized=false;this.initializing=null;}
  async initialize(){
    if(this.initialized)return;if(this.initializing)return this.initializing;
    this.initializing=(async()=>{
      await this.pool.query(`CREATE TABLE IF NOT EXISTS jora_auth_sessions(namespace TEXT NOT NULL,session_id TEXT NOT NULL,user_id TEXT NOT NULL,tenant_id TEXT NOT NULL,roles JSONB NOT NULL DEFAULT '[]',permissions JSONB NOT NULL DEFAULT '[]',metadata JSONB NOT NULL DEFAULT '{}',access_hash TEXT NOT NULL,refresh_hash TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 1,created_at BIGINT NOT NULL,expires_at BIGINT NOT NULL,refresh_expires_at BIGINT NOT NULL,revoked_at BIGINT,PRIMARY KEY(namespace,session_id),UNIQUE(namespace,refresh_hash))`);
      await this.pool.query(`CREATE INDEX IF NOT EXISTS jora_auth_sessions_user_idx ON jora_auth_sessions(namespace,user_id,revoked_at)`);
      await this.pool.query(`CREATE TABLE IF NOT EXISTS jora_auth_api_tokens(namespace TEXT NOT NULL,token_id TEXT NOT NULL,user_id TEXT NOT NULL,tenant_id TEXT NOT NULL,token_hash TEXT NOT NULL,scopes JSONB NOT NULL DEFAULT '[]',label TEXT NOT NULL,created_at BIGINT NOT NULL,expires_at BIGINT NOT NULL,revoked_at BIGINT,PRIMARY KEY(namespace,token_id),UNIQUE(namespace,token_hash))`);
      await this.pool.query(`CREATE TABLE IF NOT EXISTS jora_auth_audit(namespace TEXT NOT NULL,event_id TEXT NOT NULL,event_type TEXT NOT NULL,subject TEXT NOT NULL,at BIGINT NOT NULL,details JSONB NOT NULL DEFAULT '{}',PRIMARY KEY(namespace,event_id))`);
      await this.pool.query(`CREATE TABLE IF NOT EXISTS jora_auth_login_limits(namespace TEXT NOT NULL,key_hash TEXT NOT NULL,started_at BIGINT NOT NULL,count INTEGER NOT NULL,PRIMARY KEY(namespace,key_hash))`);
      this.initialized=true;
    })();try{await this.initializing;}finally{this.initializing=null;}
  }
  async createSession(input={}) {
    await this.initialize();const {userId,tenantId="default",roles=[],permissions=[],metadata={}}=input;
    required(userId,"userId");const access=opaque(),refresh=opaque(),id=randomUUID(),now=Date.now(),sessionTtlMs=input.sessionTtlMs??30*60_000,refreshTtlMs=input.refreshTtlMs??30*24*60*60_000;
    const session={id,userId:String(userId),tenantId:String(tenantId),roles,permissions,metadata,createdAt:now,expiresAt:now+sessionTtlMs,refreshExpiresAt:now+refreshTtlMs,revokedAt:null,version:1};
    const hash=digest;
    await this.pool.query("INSERT INTO jora_auth_sessions(namespace,session_id,user_id,tenant_id,roles,permissions,metadata,access_hash,refresh_hash,created_at,expires_at,refresh_expires_at) VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7::jsonb,$8,$9,$10,$11,$12)",[this.namespace,id,session.userId,session.tenantId,json(roles),json(permissions),json(metadata),hash(access),hash(refresh),now,session.expiresAt,session.refreshExpiresAt]);
    await this.audit("SESSION_CREATED",userId,{sessionId:id,tenantId:session.tenantId});
    return {accessToken:access,refreshToken:refresh,sessionId:id,expiresAt:session.expiresAt,refreshExpiresAt:session.refreshExpiresAt};
  }
  async authenticate(accessToken,sessionId) {
    await this.initialize();const r=await this.pool.query("SELECT * FROM jora_auth_sessions WHERE namespace=$1 AND session_id=$2 AND revoked_at IS NULL AND expires_at>$3",[this.namespace,required(sessionId,"sessionId"),Date.now()]);
    const row=r.rows[0];if(!row||row.access_hash!==digest(accessToken))return null;
    return {id:row.user_id,tenantId:row.tenant_id,roles:row.roles,permissions:row.permissions,sessionId:row.session_id};
  }
  async rotateRefresh(refreshToken) {
    await this.initialize();const client=this.pool.connect?await this.pool.connect():this.pool;const release=client!==this.pool&&client.release;
    try {
      await client.query("BEGIN");
      const found=await client.query("SELECT * FROM jora_auth_sessions WHERE namespace=$1 AND refresh_hash=$2 FOR UPDATE",[this.namespace,digest(refreshToken||"")]);
      const row=found.rows[0],now=Date.now();
      if(!row||row.revoked_at||row.refresh_expires_at<=now||row.expires_at<=now){
        if(row)await client.query("UPDATE jora_auth_sessions SET revoked_at=$3 WHERE namespace=$1 AND session_id=$2",[this.namespace,row.session_id,now]);
        await client.query("COMMIT");if(row)await this.audit("REFRESH_REJECTED",row.user_id,{sessionId:row.session_id});return null;
      }
      const access=opaque(),refresh=opaque(),expiresAt=now+30*60_000;
      await client.query("UPDATE jora_auth_sessions SET access_hash=$3,refresh_hash=$4,expires_at=$5,version=version+1 WHERE namespace=$1 AND session_id=$2",[this.namespace,row.session_id,digest(access),digest(refresh),expiresAt]);
      await client.query("COMMIT");await this.audit("SESSION_REFRESHED",row.user_id,{sessionId:row.session_id});
      return {accessToken:access,refreshToken:refresh,sessionId:row.session_id,expiresAt,refreshExpiresAt:Number(row.refresh_expires_at)};
    }catch(e){await client.query("ROLLBACK").catch(()=>{});throw e;}finally{if(release)client.release();}
  }
  async revokeSession(sessionId,reason="user-request") {
    await this.initialize();const r=await this.pool.query("UPDATE jora_auth_sessions SET revoked_at=$3 WHERE namespace=$1 AND session_id=$2 AND revoked_at IS NULL RETURNING user_id",[this.namespace,required(sessionId,"sessionId"),Date.now()]);
    if(!r.rows.length)return false;await this.audit("SESSION_REVOKED",r.rows[0].user_id,{sessionId,reason});return true;
  }
  async revokeUserSessions(userId) {
    await this.initialize();const r=await this.pool.query("UPDATE jora_auth_sessions SET revoked_at=$3 WHERE namespace=$1 AND user_id=$2 AND revoked_at IS NULL RETURNING session_id",[this.namespace,required(userId,"userId"),Date.now()]);
    await this.audit("USER_SESSIONS_REVOKED",userId,{count:r.rowCount});return r.rowCount;
  }
  async issueApiToken({userId,tenantId="default",scopes=[],label="api-token",ttlMs=90*24*60*60_000}={}) {
    await this.initialize();required(userId,"userId");if(!Number.isSafeInteger(ttlMs)||ttlMs<=0||ttlMs>365*24*60*60_000)throw new RangeError("token ttl must be within 1..365 days");
    const token=opaque(),id=randomUUID(),now=Date.now(),hash=digest(token);
    await this.pool.query("INSERT INTO jora_auth_api_tokens(namespace,token_id,user_id,tenant_id,token_hash,scopes,label,created_at,expires_at) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9)",[this.namespace,id,String(userId),String(tenantId),hash,json([...new Set(scopes)]),String(label),now,now+ttlMs]);
    await this.audit("API_TOKEN_ISSUED",userId,{tokenId:id,scopes});return {token,id,expiresAt:now+ttlMs,scopes};
  }
  async authenticateApiToken(token,scope=null) {
    await this.initialize();const r=await this.pool.query("SELECT * FROM jora_auth_api_tokens WHERE namespace=$1 AND token_hash=$2 AND revoked_at IS NULL AND expires_at>$3",[this.namespace,digest(token||""),Date.now()]);
    const row=r.rows[0];if(!row||scope&&!row.scopes.includes(scope)&&!row.scopes.includes("*"))return null;
    return {id:row.user_id,tenantId:row.tenant_id,scopes:row.scopes,tokenId:row.token_id};
  }
  async revokeApiToken(tokenId,userId) {
    await this.initialize();const r=await this.pool.query("UPDATE jora_auth_api_tokens SET revoked_at=$4 WHERE namespace=$1 AND token_id=$2 AND user_id=$3 AND revoked_at IS NULL RETURNING token_id",[this.namespace,required(tokenId,"tokenId"),required(userId,"userId"),Date.now()]);
    if(!r.rows.length)return false;await this.audit("API_TOKEN_REVOKED",userId,{tokenId});return true;
  }
  async audit(eventType,subject,details={}) {
    await this.initialize();const event={id:randomUUID(),type:required(eventType,"eventType"),subject:String(subject||"unknown"),at:Date.now(),details};
    await this.pool.query("INSERT INTO jora_auth_audit(namespace,event_id,event_type,subject,at,details) VALUES($1,$2,$3,$4,$5,$6::jsonb)",[this.namespace,event.id,event.type,event.subject,event.at,json(details)]);
    return event;
  }
  async auditEvents({since=0,limit=100}={}) {
    await this.initialize();const r=await this.pool.query("SELECT event_id AS id,event_type AS type,subject,at,details FROM jora_auth_audit WHERE namespace=$1 AND at>=$2 ORDER BY at DESC LIMIT $3",[this.namespace,since,Math.max(1,Math.min(1000,limit))]);return r.rows;
  }
}
