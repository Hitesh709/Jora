function extractJsonObject(raw) {
  const source=String(raw??"").trim();
  if(!source) throw new Error("empty model response");

  // Models sometimes wrap JSON in markdown fences or add a second JSON
  // document after the requested object. Parse the first complete object
  // instead of using lastIndexOf("}"), which can accidentally include the
  // trailing document and produce "Unexpected non-whitespace character".
  for(let start=0; start<source.length; start++){
    if(source[start]!=="{") continue;

    let depth=0;
    let inString=false;
    let escaped=false;

    for(let i=start; i<source.length; i++){
      const ch=source[i];

      if(inString){
        if(escaped) {
          escaped=false;
        } else if(ch==="\\") {
          escaped=true;
        } else if(ch==='"') {
          inString=false;
        }
        continue;
      }

      if(ch==='"'){
        inString=true;
        continue;
      }

      if(ch==="{") depth++;
      else if(ch==="}") {
        depth--;
        if(depth===0){
          const candidate=source.slice(start,i+1);
          try {
            const value=JSON.parse(candidate);
            if(value && typeof value==="object" && !Array.isArray(value)) return value;
          } catch {
            // Try the next possible opening brace.
          }
          break;
        }
      }
    }
  }

  throw new Error("no complete JSON object found");
}

function parseProjectResponse(raw) {
  const source=String(raw??"").trim();

  try {
    return JSON.parse(source);
  } catch(firstError) {
    try {
      return extractJsonObject(source);
    } catch {
      throw new Error("Model did not return valid project JSON: "+firstError.message);
    }
  }
}

export class ModelProjectBuilder {
  constructor({modelGateway,repository}={}) {
    if(!modelGateway||!repository) throw new Error("modelGateway and repository are required");
    this.modelGateway=modelGateway; this.repository=repository;
  }

  async build({command,specification,context={},repository=this.repository,progress:progressCallback=null}={}) {
    const repair=context.repairFeedback
      ? " This is a repair cycle. Diagnose the supplied failure evidence, preserve working behavior, and return corrected complete files. Failure evidence: "+JSON.stringify({
          diagnosis:context.repairFeedback.diagnosis,
          hypothesis:context.repairFeedback.hypothesis,
          history:context.repairHistory
        })
      : "";
    const existing=context.preserveExistingProject!==false && !context.freshProject && context.existingProject?.files?.length
      ? "\n\nExisting project JSON (preserve all working behavior and modify these files for the new request): "+JSON.stringify({project:context.existingProject.project||{},files:context.existingProject.files.map(file=>({path:file.path,content:String(file.content||"").slice(0,30000)}))})
      : "";
    const prompt="Build the requested product as a real implementation. Return ONLY JSON with a files array and optional deleteFiles array. Each files item must contain path and content. deleteFiles may list only files the user explicitly requested to remove; omitted existing files must never be deleted implicitly. If no deletion was requested, return an empty deleteFiles array. Implement the user requirements and workflows, not a generic placeholder. Use specification, architecture and task information to decide screens, components, data model, interactions, APIs and tests. Make sensible assumptions when needed. Treat this as a follow-up modification when conversationGoal.action is modify, context.projectState.lastAction is modify, or the command refers to the prior project. Resolve short phrases like add score, add login, fix this, or make it responsive using the recent conversation and project state; do not start a new unrelated app. Preserve existing behavior and add only the requested change. If project files are supplied, edit that project in place and return complete updated files. Command: "+command+" Recent conversation: "+JSON.stringify((context.messages||[]).slice(-12))+" Active goal: "+JSON.stringify(context.conversationGoal||{})+" Project context: "+JSON.stringify(context.projectState||{})+" Project reference: "+JSON.stringify(context.conversationProject||null)+" Specification: "+JSON.stringify(specification)+" Planning: "+JSON.stringify(context.planning||{})+repair+existing;
    const response=await this.modelGateway.complete({
      messages:[
        {role:"system",content:"You are Jora's Universal Software Factory. Turn the user's natural-language product request and the supplied product specification into a real, runnable application. Implement the requested domain workflows, screens, interactions, data behavior and APIs rather than returning a generic starter or merely changing labels. Use the architecture/task planning as constraints. Generate complete project files, tests and a README. Keep dependencies practical and make the project runnable. Do not include markdown fences. When repairing, preserve working behavior and fix the diagnosed failures rather than merely describing them."},
        {role:"user",content:prompt}
      ],
      model:context.model
    });

    const parsed=parseProjectResponse(response.text);

    if(!Array.isArray(parsed.files)||parsed.files.length===0) throw new Error("Model returned no project files");

    // Validate and normalize the complete model output before writing anything.
    // This prevents duplicate/case-colliding paths and traversal attempts from
    // partially corrupting a candidate workspace.
    const reservedDirectories=new Set([".git","node_modules"]);
    const normalizedFiles=[];
    const seenPaths=new Set();
    for(const file of parsed.files){
      if(!file?.path||typeof file.content!=="string") throw new Error("Invalid generated file");
      const rawPath=String(file.path).trim().replace(/\\\\/g,"/");
      if(!rawPath||rawPath.startsWith("/")||/^[a-zA-Z]:/.test(rawPath)||
        rawPath.split("/").some(segment=>!segment||segment==="."||segment==="..")){
        throw new Error("Unsafe generated file path: "+rawPath);
      }
      if(rawPath.split("/").some(segment=>reservedDirectories.has(segment.toLowerCase()))){
        throw new Error("Generated file path targets a reserved directory: "+rawPath);
      }
      const normalizedPath=rawPath;
      const collisionKey=normalizedPath.normalize("NFC").toLocaleLowerCase("en-US");
      if(seenPaths.has(collisionKey)) throw new Error("Duplicate generated file path: "+normalizedPath);
      seenPaths.add(collisionKey);
      normalizedFiles.push({path:normalizedPath,content:file.content});
    }

    const deleteFiles=Array.isArray(parsed.deleteFiles)?parsed.deleteFiles:[];
    const deleteKeys=new Set();
    for(const entry of deleteFiles){
      const rawPath=String(typeof entry==="string"?entry:entry?.path??"").trim().replaceAll("\\\\","/");
      const parts=rawPath.split("/");
      if(!rawPath||rawPath.startsWith("/")||/^[a-zA-Z]:/.test(rawPath)||parts.some(segment=>!segment||segment==="."||segment==="..")) throw new Error("Unsafe deletion path: "+rawPath);
      if(parts.some(segment=>reservedDirectories.has(segment.toLowerCase()))) throw new Error("Deletion path targets a reserved directory: "+rawPath);
      const key=rawPath.normalize("NFC").toLocaleLowerCase("en-US");
      if(seenPaths.has(key)) throw new Error("Cannot write and delete the same path: "+rawPath);
      if(deleteKeys.has(key)) throw new Error("Duplicate deletion path: "+rawPath);
      deleteKeys.add(key);
    }
    const written=[];
    const progress=typeof progressCallback==="function" ? progressCallback : ()=>{};
    progress({phase:"CODING",status:"RUNNING",message:`Generating ${normalizedFiles.length} project files`});
    for(const file of normalizedFiles){
      written.push(await repository.write(file.path,file.content));
      progress({phase:"CODING",status:"FILE_WRITTEN",message:`Wrote ${file.path}`,file:{path:file.path,bytes:Buffer.byteLength(file.content,"utf8"),truncated:file.content.length>20000}});
    }
    const deleted=[];
    if(deleteFiles.length){
      if(typeof repository.deleteFile!=="function") throw new Error("Repository does not support explicit file deletion");
      for(const entry of deleteFiles){
        const filePath=String(typeof entry==="string"?entry:entry.path).trim().replaceAll("\\\\","/");
        deleted.push(await repository.deleteFile(filePath));
      }
    }
    return {status:"SUCCEEDED",files:written,deleted,model:response.model,cycle:context.cycle??1,repairCycle:Boolean(context.repairFeedback),repository};
  }
}
