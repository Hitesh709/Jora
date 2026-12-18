import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {WorkspaceRepository} from "../src/core/workspace-repository.js";

test("candidate preparation refuses to reset or clean a dirty workspace",async()=>{
  const calls=[];
  const git={
    branch:async()=>"main",
    status:async()=>" M src/user-edit.js\\n?? notes.txt",
    runner:{run:async(command,args)=>{calls.push([command,args]);return {ok:true,stdout:"",stderr:""};}}
  };
  const repository=new WorkspaceRepository({root:"/tmp/jora-dirty-workspace",git});
  repository.ready=true;
  repository.baseBranch="main";
  await assert.rejects(()=>repository.prepareCandidate("test"),/uncommitted or untracked changes/);
  assert.deepEqual(calls,[]);
});

test("repository write and read reject symlinks pointing outside workspace",async()=>{
  const base=await fs.mkdtemp(path.join(os.tmpdir(),"jora-repository-symlink-"));
  const root=path.join(base,"repo");
  const outside=path.join(base,"outside");
  await fs.mkdir(root);
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside,"secret.txt"),"safe");
  await fs.symlink(outside,path.join(root,"linked"),"dir");
  const repository=new WorkspaceRepository({root,git:{branch:async()=>"main",status:async()=>""}});
  repository.ready=true;
  await assert.rejects(()=>repository.write("linked/secret.txt","overwrite"),/symlink/);
  await assert.rejects(()=>repository.read("linked/secret.txt"),/symlink/);
  assert.equal(await fs.readFile(path.join(outside,"secret.txt"),"utf8"),"safe");
  await fs.rm(base,{recursive:true,force:true});
});

test("workspace lock serializes operations across competing build attempts",async()=>{
  const base=await fs.mkdtemp(path.join(os.tmpdir(),"jora-workspace-lock-"));
  const repository=new WorkspaceRepository({root:base,git:{branch:async()=>"main",status:async()=>""}});
  let release;
  const wait=new Promise(resolve=>{release=resolve;});
  let firstStarted=false;
  const first=repository.withWorkspaceLock(async()=>{firstStarted=true;await wait;return "first";});
  while(!firstStarted) await new Promise(resolve=>setTimeout(resolve,5));
  let secondStarted=false;
  const second=repository.withWorkspaceLock(async()=>{secondStarted=true;return "second";},{timeoutMs:2000,pollMs:10});
  await new Promise(resolve=>setTimeout(resolve,40));
  assert.equal(secondStarted,false);
  release();
  assert.equal(await first,"first");
  assert.equal(await second,"second");
  assert.equal(secondStarted,true);
  await fs.rm(base,{recursive:true,force:true});
});

test("candidate promotion and rollback share the workspace lock",async()=>{
  const base=await fs.mkdtemp(path.join(os.tmpdir(),"jora-promotion-rollback-lock-"));
  const repository=new WorkspaceRepository({root:base,git:{branch:async()=>"main",status:async()=>""}});
  repository.ready=true;
  repository.baseBranch="main";
  let releasePromotion;
  const promotionWait=new Promise(resolve=>{releasePromotion=resolve;});
  let promotionStarted=false;
  let rollbackStarted=false;
  repository._promoteCandidateUnlocked=async()=>{promotionStarted=true;await promotionWait;return {promoted:true};};
  repository._rollbackToUnlocked=async()=>{rollbackStarted=true;return {rolledBack:true};};
  const promotion=repository.promoteCandidate();
  while(!promotionStarted) await new Promise(resolve=>setTimeout(resolve,5));
  const rollback=repository.rollbackTo("HEAD");
  await new Promise(resolve=>setTimeout(resolve,40));
  assert.equal(rollbackStarted,false,"rollback must wait while promotion holds workspace lock");
  releasePromotion();
  assert.deepEqual(await promotion,{promoted:true});
  assert.deepEqual(await rollback,{rolledBack:true});
  assert.equal(rollbackStarted,true);
  await fs.rm(base,{recursive:true,force:true});
});

test("failed promotion restores the original candidate branch",async()=>{
  const base=await fs.mkdtemp(path.join(os.tmpdir(),"jora-promotion-restore-"));
  let activeBranch="jora/candidate-failure";
  const git={
    branch:async()=>activeBranch,
    currentCommit:async()=>activeBranch==="main"?"base-commit":"candidate-commit",
    checkout:async branch=>{activeBranch=branch;},
    mergeFastForward:async()=>{throw new Error("simulated fast-forward conflict");}
  };
  const repository=new WorkspaceRepository({root:base,git});
  repository.ready=true;
  repository.baseBranch="main";
  repository.candidateBranch="jora/candidate-failure";
  await assert.rejects(()=>repository.promoteCandidate(),/simulated fast-forward conflict/);
  assert.equal(activeBranch,"jora/candidate-failure","promotion failure must restore the branch that was active before promotion");
  await fs.rm(base,{recursive:true,force:true});
});
