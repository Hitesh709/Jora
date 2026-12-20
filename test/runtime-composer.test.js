import test from "node:test";
import assert from "node:assert/strict";
import {createJoraRuntime} from "../src/index.js";

const promotedResult=()=>({status:"PROMOTED",champion:{id:"candidate-1"},results:[{
  status:"PROMOTED",security:{passed:true},promotion:{status:"PROMOTED",candidate:{id:"candidate-1"},ci:{passed:true}}
}]});

test("runtime composer wires provider, persistence and execution",async()=>{
  let ran=false;
  const composed=createJoraRuntime({
    planner:{specify:async()=>({kind:"agent"})},
    factory:{create:async()=>({productionReady:true})},
    delivery:{deliver:async()=>({status:"DELIVERED"})},
    controller:{run:async()=>{ran=true;return promotedResult();},stop(){}},
    modelProvider:{complete:async()=>({text:"ok"})},
    config:{model:{},persistence:"/tmp/jora-composer.json",worker:{intervalMs:1,maxCycles:1}}
  });
  assert.deepEqual(composed.providers.list(),["default"]);
  const result=await composed.runtime.execute({command:"build"});
  assert.equal(result.status,"PROMOTED"); assert.equal(ran,true);
});
