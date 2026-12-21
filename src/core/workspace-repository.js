import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import {LocalGitRepository} from "./local-git.js";

export class WorkspaceRepository {
  constructor({root,git=null,remoteRepository=null}={}) {
    if (!root) throw new Error("workspace root is required");
    this.root=path.resolve(root);
    this.git=git ?? new LocalGitRepository({root:this.root});
    this.remoteRepository=remoteRepository;
    this.ready=false;
    this.candidateBranch=null;
    this.candidateBase=null;
    this.baseBranch=null;
  }
  async safePath(relativePath,{allowMissing=true}={}) {
    const raw=String(relativePath??"");
    const normalized=raw.replaceAll("\\\\","/");
    if(!normalized||normalized.startsWith("/")||/^[a-z]:/i.test(normalized)||normalized.includes("\\0")) throw new Error("relative file path is required");
    const realRoot=await fs.realpath(this.root);
    if(normalized===".") return realRoot;
    const segments=normalized.split("/");
    if(segments.some(segment=>!segment||segment==="."||segment==="..")) throw new Error("path escapes workspace");
    const target=path.resolve(realRoot,...segments);
    const rel=path.relative(realRoot,target);
    if(!rel||rel===".."||rel.startsWith(".."+path.sep)||path.isAbsolute(rel)) throw new Error("path escapes workspace");
    let current=realRoot;
    for(const segment of segments){
      current=path.join(current,segment);
      try{
        if((await fs.lstat(current)).isSymbolicLink()) throw new Error("workspace symlink paths are not allowed");
      }catch(error){
        if(error.code==="ENOENT") continue;
        throw error;
      }
    }
    return target;
  }
  async ensureReady() {
    if (this.ready) return;
    await fs.mkdir(this.root,{recursive:true});
    try { await this.git.branch(); }
    catch {
      const init=await this.git.runner.run("git",["init"],{cwd:this.root});
      if(!init.ok) throw new Error("git init failed (code="+String(init.code)+", signal="+String(init.signal)+"): "+String(init.stderr||init.stdout||"no command output"));
      await this.git.runner.run("git",["config","user.name","Jora"],{cwd:this.root});
      await this.git.runner.run("git",["config","user.email","jora@local.invalid"],{cwd:this.root});
      // A clean status in a new repository does not mean HEAD exists yet.
      // Create an initial commit so branch/currentCommit and candidate creation work.
      const head=await this.git.runner.run("git",["rev-parse","--verify","HEAD"],{cwd:this.root});
      if(!head.ok) {
        const initCommit=await this.git.runner.run("git",["commit","--allow-empty","-m","Initialize Jora workspace"],{cwd:this.root});
        if(!initCommit.ok) throw new Error(initCommit.stderr||"initial workspace commit failed");
      }
    }
    this.baseBranch=await this.git.branch();
    this.ready=true;
  }
  async withWorkspaceLock(operation,{timeoutMs=30000,pollMs=50}={}) {
    await fs.mkdir(this.root,{recursive:true});
    const lockDirectory=path.join(this.root,".git");
    await fs.mkdir(lockDirectory,{recursive:true});
    const lockPath=path.join(lockDirectory,"jora-workspace.lock");
    const started=Date.now();
    let handle;
    while(!handle){
      try { handle=await fs.open(lockPath,"wx"); }
      catch(error){
        if(error.code!=="EEXIST") throw error;
        if(Date.now()-started>=timeoutMs) throw new Error("workspace is locked by another build; timed out waiting");
        await new Promise(resolve=>setTimeout(resolve,pollMs));
      }
    }
    try {
      await handle.writeFile(JSON.stringify({pid:process.pid,createdAt:new Date().toISOString()}));
      return await operation();
    } finally {
      await handle.close();
      await fs.unlink(lockPath).catch(()=>{});
    }
  }
  async prepareCandidate(id=Date.now(),base=this.baseBranch||"HEAD") {
    return this.withWorkspaceLock(()=>this._prepareCandidateUnlocked(id,base));
  }
  async _prepareCandidateUnlocked(id=Date.now(),base=this.baseBranch||"HEAD") {
    await this.ensureReady();
    const status=await this.git.status().catch(()=> "");
    // This repository shares one working directory between candidate builds.
    // Never reset or clean a dirty tree automatically: that can destroy user edits
    // or untracked files from another run. Fail closed rather than silently discard.
    if(status) throw new Error("workspace has uncommitted or untracked changes; refusing destructive candidate cleanup");
    const branch=`jora/candidate-${String(id).replace(/[^a-zA-Z0-9._-]/g,"-")}`;
    const existing=await this.git.runner.run("git",["rev-parse","--verify",branch],{cwd:this.root});
    if(existing.ok) {
      await this.git.checkout(base);
      await this.git.deleteBranch(branch,true);
    }
    await this.git.createBranch(branch,base);
    this.candidateBranch=branch;
    this.candidateBase=await this.git.currentCommit();
    return {branch,base:this.candidateBase};
  }
  async prepareFreshCandidate(id=Date.now(),base=this.baseBranch||"HEAD") {
    return this.withWorkspaceLock(()=>this._prepareFreshCandidateUnlocked(id,base));
  }
  async _prepareFreshCandidateUnlocked(id=Date.now(),base=this.baseBranch||"HEAD") {
    const candidate=await this._prepareCandidateUnlocked(id,base);
    // A new product must not inherit the previous promoted application's files.
    // Keep Git history/branch isolation, but start the candidate filesystem empty.
    const tracked=await this.git.runner.run("git",["ls-files"],{cwd:this.root});
    if(tracked.ok) {
      const files=String(tracked.stdout||"").split("\n").map(x=>x.trim()).filter(Boolean);
      if(files.length) await this.git.runner.run("git",["rm","-r","--ignore-unmatch","--",...files],{cwd:this.root});
    }
    await this.git.runner.run("git",["clean","-fd"],{cwd:this.root});
    return {...candidate,fresh:true};
  }

  async write(relativePath,content) {
    await this.ensureReady();
    const target=await this.safePath(relativePath);
    await fs.mkdir(path.dirname(target),{recursive:true});
    const temp=target+".jora-tmp";
    await fs.writeFile(temp,content,"utf8");
    await fs.rename(temp,target);
    return {path:relativePath,hash:crypto.createHash("sha256").update(content).digest("hex")};
  }
  async deleteFile(relativePath) {
    await this.ensureReady();
    const target=await this.safePath(relativePath,{allowMissing:false});
    const stat=await fs.lstat(target);
    if(!stat.isFile()) throw new Error("only regular workspace files can be deleted");
    await fs.unlink(target);
    return {deleted:true,path:String(relativePath)};
  }
  async read(relativePath) {
    await this.ensureReady();
    return fs.readFile(await this.safePath(relativePath,{allowMissing:false}),"utf8");
  }
  async list(relativeDir=".") {
    await this.ensureReady();
    const root=await this.safePath(relativeDir);
    const result=[];
    const walk=async dir=>{
      for(const entry of await fs.readdir(dir,{withFileTypes:true})) {
        if(entry.name===".git") continue;
        const target=path.join(dir,entry.name);
        if(entry.isDirectory()) await walk(target);
        else result.push(path.relative(this.root,target).split(path.sep).join("/"));
      }
    };
    await walk(root);
    return result;
  }
  async snapshot() {
    const files=[];
    for(const filePath of await this.list(".")) {
      files.push({path:filePath,content:await this.read(filePath)});
    }
    return files;
  }
  async commit(message="Jora candidate promotion") {
    await this.ensureReady();
    const result=await this.git.commit(message);
    const local={...result,branch:this.candidateBranch??await this.git.branch(),base:this.candidateBase};
    if(!this.remoteRepository) return local;
    const remote=await this.remoteRepository.publishCandidate({
      branch:local.branch,
      targetBranch:this.remoteRepository.branch,
      files:await this.snapshot(),
      message
    });
    return {...local,remote};
  }
  async promoteCandidate(options={}) {
    return this.withWorkspaceLock(()=>this._promoteCandidateUnlocked(options));
  }
  async _promoteCandidateUnlocked({branch=this.candidateBranch,targetBranch=this.baseBranch??"main",deleteCandidate=false}={}) {
    await this.ensureReady();
    if(!branch) throw new Error("candidate branch is required");
    let remote=null;
    if(this.remoteRepository) {
      remote=await this.remoteRepository.promoteBranch(branch,targetBranch);
    }
    const current=await this.git.branch();
    const candidateCommit=await this.git.currentCommit();
    let previous=null;
    let merge=null;
    try {
      if(current!==targetBranch) await this.git.checkout(targetBranch);
      previous=await this.git.currentCommit();
      merge=await this.git.mergeFastForward(branch);
      if(deleteCandidate) await this.git.deleteBranch(branch);
      return {
        promoted:true,
        branch,
        targetBranch,
        previous,
        candidateCommit,
        commit:merge.commit,
        remote
      };
    } finally {
      // A failed checkout/merge/delete must not strand the shared workspace
      // on the target branch and confuse the next isolated candidate build.
      if(current!==targetBranch) {
        const active=await this.git.branch().catch(()=>null);
        if(active && active!==current) await this.git.checkout(current);
      }
    }
  }
  async rollbackTo(ref,options={}) {
    return this.withWorkspaceLock(()=>this._rollbackToUnlocked(ref,options));
  }
  async _rollbackToUnlocked(ref,{branch=this.baseBranch??"main"}={}) {
    await this.ensureReady();
    const local=await this.git.rollbackBranch(branch,ref);
    const remote=this.remoteRepository
      ? await this.remoteRepository.rollback(ref,branch)
      : null;
    return {...local,remote};
  }
  async rollback(ref) { return this.rollbackTo(ref,{branch:await this.git.branch()}); }
  async branch() { await this.ensureReady(); return this.git.branch(); }
}
