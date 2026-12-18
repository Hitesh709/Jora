import test from "node:test";
import assert from "node:assert/strict";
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
