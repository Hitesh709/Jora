/**
 * Canonical identity primitives for JORA multi-tenant request and resource scope.
 * This module validates identity context and makes tenant ownership checks explicit.
 * Callers must populate these fields from verified authentication, never client claims.
 */
const ID_PATTERN=/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;

function requiredId(value,label){
  if(typeof value!=="string"||!value.trim()||!ID_PATTERN.test(value.trim()))
    throw new Error(label+" must be a non-empty canonical identifier (1-128 safe characters)");
  return value.trim();
}

export function createIdentityContext({userId,organizationId,tenantId,roles=[]}={}){
  const user=requiredId(userId,"userId");
  const tenant=requiredId(tenantId??organizationId,"tenantId");
  if(!Array.isArray(roles)||roles.some(role=>typeof role!=="string"||!role.trim()))
    throw new Error("roles must be an array of non-empty strings");
  return Object.freeze({
    userId:user,
    organizationId:organizationId==null?tenant:requiredId(organizationId,"organizationId"),
    tenantId:tenant,
    roles:Object.freeze([...new Set(roles.map(role=>role.trim().toLowerCase()))])
  });
}

export function assertTenantScope(context,resource,label="resource"){
  if(!context||typeof context.tenantId!=="string"||!context.tenantId.trim())
    throw new Error("verified tenant identity is required");
  if(!resource||typeof resource.tenantId!=="string"||!resource.tenantId.trim())
    throw new Error(label+" tenant identity is required");
  if(resource.tenantId!==context.tenantId)
    throw new Error("cross-tenant access denied");
  return true;
}

export function assertUserOwnership(context,resource,label="resource"){
  if(!context||typeof context.userId!=="string"||!context.userId.trim())
    throw new Error("verified user identity is required");
  if(!resource||typeof resource.ownerUserId!=="string"||!resource.ownerUserId.trim())
    throw new Error(label+" owner identity is required");
  if(resource.ownerUserId!==context.userId)
    throw new Error("resource ownership denied");
  return true;
}

export function tenantStorageNamespace(context,resourceType,resourceId){
  const tenant=requiredId(context?.tenantId,"tenantId");
  const type=requiredId(resourceType,"resourceType");
  const id=requiredId(resourceId,"resourceId");
  return `tenant/${tenant}/${type}/${id}`;
}

export function assertTenantQuota({used,requested=1,limit}={}){
  for(const [name,value] of Object.entries({used,requested,limit}))
    if(!Number.isSafeInteger(value)||value<0)throw new Error(name+" must be a non-negative integer");
  if(used+requested>limit)throw new Error("tenant resource quota exceeded");
  return {used,requested,limit,remaining:limit-used-requested};
}

/**
 * Express-compatible tenant guard. resolvePrincipal must read verified auth/session
 * state; never trust tenantId/userId from request body or query parameters.
 */
export function createTenantAuthorizationMiddleware({store,resolvePrincipal,resolveResource=null}={}){
  if(!store||typeof store.authorize!=="function")throw new Error("tenant store authorize() is required");
  if(typeof resolvePrincipal!=="function")throw new Error("resolvePrincipal must be a function");
  if(resolveResource!==null&&typeof resolveResource!=="function")throw new Error("resolveResource must be a function");
  return async function tenantAuthorizationMiddleware(req,res,next){
    try{
      const principal=await resolvePrincipal(req);
      if(!principal||typeof principal.userId!=="string"||typeof principal.tenantId!=="string")
        throw new Error("verified principal is required");
      const context=await store.authorize(principal);
      if(resolveResource){
        const resource=await resolveResource(req);
        if(resource)assertTenantScope(context,resource);
      }
      req.tenantContext=context;
      return next();
    }catch(error){return next(error);}
  };
}
