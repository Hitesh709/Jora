import test from "node:test";
import assert from "node:assert/strict";
import {JoraRuntime} from "../src/core/jora-runtime.js";

test("runtime hydrates base project source for follow-up modifications",async()=>{
  let builderContext=null;
  const runtime=new JoraRuntime({
    repository:{
      baseBranch:"main",
      async prepareCandidate(){return {branch:"jora/candidate-test",base:"base-sha"};},
      async snapshot(){return [
        {path:"index.html",content:"<main>existing game</main>"},
        {path:"node_modules/pkg/index.js",content:"dependency code"},
        {path:"dist/bundle.js",content:"built artifact"}
      ];}
    },
    builder:{async build({context}){builderContext=context;return {status:"BUILT",files:[]};}},
    controller:{async run(){return {status:"COMPLETED"};}}
  });

  await runtime.execute({
    command:"Add score to the existing game",
    context:{
      conversationGoal:{action:"modify",project:"existing game"},
      projectState:{project:"existing game",lastAction:"modify"}
    }
  });

  assert.deepEqual(builderContext.existingProject.files,[
    {path:"index.html",content:"<main>existing game</main>"}
  ]);
});

test("runtime does not hydrate prior source files for a fresh project",async()=>{
  let builderContext=null;
  const runtime=new JoraRuntime({
    repository:{
      baseBranch:"main",
      async prepareFreshCandidate(){return {branch:"jora/candidate-fresh",base:"base-sha",fresh:true};},
      async snapshot(){throw new Error("fresh project should not snapshot old files");}
    },
    builder:{async build({context}){builderContext=context;return {status:"BUILT",files:[]};}},
    controller:{async run(){return {status:"COMPLETED"};}}
  });

  await runtime.execute({command:"Build a new game",context:{freshProject:true}});
  assert.equal(builderContext.existingProject,undefined);
});
