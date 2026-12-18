import test from "node:test";
import assert from "node:assert/strict";
import {JoraRuntime} from "../src/core/jora-runtime.js";

test("autonomous architect plan reaches project builder and is returned as execution planning",async()=>{
  const architecturePlan={
    contract:{id:"arch-racing-1",objective:"Build a mini car racing game"},
    requirements:{functional:["player car","race track","score"]},
    taskDAG:[
      {id:"task-ui",title:"Build racing game interface"},
      {id:"task-gameplay",title:"Implement driving and scoring"}
    ],
    securityValidation:{passed:true},
    architectureRegression:{passed:true}
  };
  let builderContext=null;
  const runtime=new JoraRuntime({
    builder:{async build({context}){builderContext=context;return {status:"BUILT",files:[]};}},
    controller:{async run({context}){return {status:"COMPLETED",built:context.built};}}
  });
  const result=await runtime.execute({
    command:"Mara mate mini car racing game banavo",
    context:{architecturePlan}
  });
  assert.equal(builderContext.planning.autonomousArchitecture.contract.id,"arch-racing-1");
  assert.deepEqual(builderContext.planning.specification,architecturePlan.requirements);
  assert.equal(builderContext.planning.dag.nodes.length,2);
  assert.equal(result.planning.autonomousArchitecture.securityValidation.passed,true);
});
