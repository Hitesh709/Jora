import {createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual} from "node:crypto";
import {promisify} from "node:util";

const scrypt=promisify(scryptCallback);
const digest=value=>createHash("sha256").update(String(value)).digest("hex");
const equal=(a,b)=>{const x=Buffer.from(String(a));const y=Buffer.from(String(b));return x.length===y.length&&timingSafeEqual(x,y);};
const opaque=()=>randomBytes(32).toString("base64url");

/** Baseline auth primitives. Persistence and external identity providers are adapters, not implied here. */
export class AuthSecurityService {
  constructor({clock=()=>Date.now(),sessionTtlMs=30*60_000,refreshTtlMs=30*24*60*60_000,apiTokenTtlMs=90*24*60*60_000,maxLoginAttempts=8,loginWindowMs=15*60_000}={}) {
    this.clock=clock; this.sessionTtlMs=sessionTtlMs; this.refreshTtlMs=refreshTtlMs;
    this.apiTokenTtlMs=apiTokenTtlMs; this.maxLoginAttempts=maxLoginAttempts; this.loginWindowMs=loginWindowMs;
    this.sessions=new Map(); this.refreshTokens=new Map(); this.apiTokens=new Map(); this.loginBuckets=new Map(); this.audit=[];
  }
  _event(type,subject,details={}) { this.audit.push({id:opaque(),type,subject:String(subject||"unknown"),at:this.clock(),details}); }
  _live(record){return record&&record.expiresAt>this.clock()&&!record.revokedAt;}
  createSession({userId,tenantId="default",roles=[],permissions=[],metadata={}}={}) {
    if(!userId) throw new TypeError("userId is required");
    const access=opaque(),refresh=opaque(),now=this.clock();
    const session={id:opaque(),userId:String(userId),tenantId:String(tenantId),roles:[...roles],permissions:[...permissions],metadata,createdAt:now,expiresAt:now+this.sessionTtlMs,revokedAt:null,refreshExpiresAt:now+this.refreshTtlMs,refreshHash:digest(refresh),version:1};
    this.sessions.set(session.id,session); this.refreshTokens.set(digest(refresh),session.id);
    this._event("SESSION_CREATED",userId,{sessionId:session.id,tenantId:session.tenantId});
    return {accessToken:access,sessionId:session.id,refreshToken:refresh,expiresAt:session.expiresAt,refreshExpiresAt:session.refreshExpiresAt};
  }
  authenticate(accessToken,sessionId) {
    const session=this.sessions.get(String(sessionId||""));
    if(!this._live(session)||!accessToken||!equal(session.accessHash||"",digest(accessToken))) return null;
    return {id:session.userId,tenantId:session.tenantId,roles:[...session.roles],permissions:[...session.permissions],sessionId:session.id};
  }
  // Store only a digest of the bearer credential; plaintext access token is returned once.
  rotateRefresh(refreshToken) {
    const hash=digest(refreshToken),id=this.refreshTokens.get(hash),session=this.sessions.get(id);
    if(!this._live(session)||session.refreshExpiresAt<=this.clock()||!equal(session.refreshHash,hash)) {
      if(session){this.revokeSession(session.id,"refresh-reuse-or-expired");}
      this._event("REFRESH_REJECTED",id||"unknown"); return null;
    }
    this.refreshTokens.delete(hash);
    const nextRefresh=opaque(),nextAccess=opaque(),now=this.clock();
    session.refreshHash=digest(nextRefresh); session.expiresAt=now+this.sessionTtlMs; session.version++;
    session.accessHash=digest(nextAccess); this.refreshTokens.set(session.refreshHash,session.id);
    this._event("SESSION_REFRESHED",session.userId,{sessionId:session.id,version:session.version});
    return {accessToken:nextAccess,refreshToken:nextRefresh,sessionId:session.id,expiresAt:session.expiresAt,refreshExpiresAt:session.refreshExpiresAt};
  }
  revokeSession(sessionId,reason="user-request") {
    const session=this.sessions.get(String(sessionId)); if(!session||session.revokedAt)return false;
    session.revokedAt=this.clock(); this.refreshTokens.delete(session.refreshHash);
    this._event("SESSION_REVOKED",session.userId,{sessionId:session.id,reason}); return true;
  }
  revokeUserSessions(userId){let count=0;for(const s of this.sessions.values())if(s.userId===String(userId)&&this.revokeSession(s.id,"user-wide-revocation"))count++;return count;}
  issueApiToken({userId,tenantId="default",scopes=[],ttlMs=this.apiTokenTtlMs,label="api-token"}={}) {
    if(!userId)throw new TypeError("userId is required");
    if(!Number.isFinite(ttlMs)||ttlMs<=0||ttlMs>365*24*60*60_000)throw new RangeError("API token ttl must be positive and at most 365 days");
    const token=opaque(),record={id:opaque(),userId:String(userId),tenantId:String(tenantId),scopes:[...new Set(scopes.map(String))],label:String(label),createdAt:this.clock(),expiresAt:this.clock()+ttlMs,revokedAt:null,hash:digest(token)};
    this.apiTokens.set(record.hash,record);this._event("API_TOKEN_ISSUED",userId,{tokenId:record.id,scopes:record.scopes,expiresAt:record.expiresAt});return {token,id:record.id,expiresAt:record.expiresAt,scopes:record.scopes};
  }
  authenticateApiToken(token,requiredScope=null) {
    const record=this.apiTokens.get(digest(token||""));if(!this._live(record))return null;
    if(requiredScope&&!record.scopes.includes(requiredScope)&&!record.scopes.includes("*"))return null;
    return {id:record.userId,tenantId:record.tenantId,scopes:[...record.scopes],tokenId:record.id};
  }
  revokeApiToken(tokenId,userId) {for(const r of this.apiTokens.values())if(r.id===String(tokenId)&&r.userId===String(userId)&&!r.revokedAt){r.revokedAt=this.clock();this._event("API_TOKEN_REVOKED",userId,{tokenId:r.id});return true;}return false;}
  checkLoginRateLimit(key) {
    const k=digest(key),now=this.clock(),bucket=this.loginBuckets.get(k);
    if(!bucket||now-bucket.startedAt>=this.loginWindowMs){this.loginBuckets.set(k,{startedAt:now,count:0});return {allowed:true,remaining:this.maxLoginAttempts};}
    return {allowed:bucket.count<this.maxLoginAttempts,remaining:Math.max(0,this.maxLoginAttempts-bucket.count),retryAfterMs:Math.max(0,this.loginWindowMs-(now-bucket.startedAt))};
  }
  recordLoginFailure(key){const k=digest(key),now=this.clock();let b=this.loginBuckets.get(k);if(!b||now-b.startedAt>=this.loginWindowMs)b={startedAt:now,count:0};b.count++;this.loginBuckets.set(k,b);this._event("LOGIN_FAILURE",k,{count:b.count});return this.checkLoginRateLimit(key);}
  recordLoginSuccess(key){this.loginBuckets.delete(digest(key));this._event("LOGIN_SUCCESS",key);}
  static validatePassword(password,{minLength=12,requireUpper=true,requireLower=true,requireNumber=true,requireSymbol=true}={}) {
    const p=String(password||""),issues=[];
    if(p.length<minLength)issues.push("minimum length not met");
    if(requireUpper&&!/[A-Z]/.test(p))issues.push("uppercase letter required");
    if(requireLower&&!/[a-z]/.test(p))issues.push("lowercase letter required");
    if(requireNumber&&!/[0-9]/.test(p))issues.push("number required");
    if(requireSymbol&&!/[^A-Za-z0-9]/.test(p))issues.push("symbol required");
    return {valid:issues.length===0,issues};
  }
  static async hashPassword(password,{salt=randomBytes(16).toString("hex")}={}) {
    const validation=AuthSecurityService.validatePassword(password);if(!validation.valid)throw new Error("password policy failed: "+validation.issues.join(", "));
    const key=await scrypt(String(password),salt,64);return {algorithm:"scrypt",salt,hash:Buffer.from(key).toString("hex")};
  }
  static async verifyPassword(password,stored) {
    if(!stored||stored.algorithm!=="scrypt"||!stored.salt||!stored.hash)return false;
    const actual=Buffer.from(await scrypt(String(password),stored.salt,64)),expected=Buffer.from(stored.hash,"hex");
    return actual.length===expected.length&&timingSafeEqual(actual,expected);
  }
  auditEvents({since=0,limit=100}={}) {return this.audit.filter(x=>x.at>=since).slice(-Math.max(1,Math.min(1000,limit))).map(x=>({...x,details:{...x.details}}));}
}
