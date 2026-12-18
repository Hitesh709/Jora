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
