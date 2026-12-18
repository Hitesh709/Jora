import test from "node:test";
import assert from "node:assert/strict";
import {ConversationIntelligenceEngine} from "../src/core/conversation-intelligence-engine.js";

test("Roman Gujarati follow-up resolves prior game and becomes a scoped project modification",()=>{
  const engine=new ConversationIntelligenceEngine();
  const messages=[
    {role:"user",content:"Mara mate mini car racing game banavo"},
    {role:"assistant",content:"I can build a mini car racing game with a track, controls and score."}
  ];
  const result=engine.understand({
    input:"Aa game ma score add karo",
    messages,
    context:{projectId:"mini-racing"}
  });

  assert.equal(result.action,"modify");
  assert.equal(result.intent,"engineering.modify");
  assert.equal(result.scope.scope,"existing-project-change");
  assert.equal(result.scope.existingProject,true);
  assert.equal(result.conversation.project,"mini car racing game");
  assert.equal(result.context.resolvedReferences.object,"mini car racing game");
  assert.equal(result.context.responseType,"instruction");
  assert.match(result.projectState.project,/mini car racing game/i);
});

test("explicit new project wording does not convert a build request into a modification",()=>{
  const engine=new ConversationIntelligenceEngine();
  const result=engine.understand({
    input:"Build a brand new racing game",
    messages:[{role:"user",content:"Build a mini racing game"}]
  });
  assert.equal(result.action,"build");
  assert.equal(result.scope.wholeProject,true);
});
