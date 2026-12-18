import test from "node:test";
import assert from "node:assert/strict";
import {ModelProjectBuilder} from "../src/core/model-project-builder.js";

test("builder receives project state and conversation history to implement a follow-up edit",async()=>{
  let prompt="";
  const repository={async write(path,content){return {path,bytes:content.length};}};
  const gateway={async complete({messages}){
    prompt=messages.at(-1).content;
    return {text:JSON.stringify({files:[{path:"index.html",content:"<html>score added</html>"}]}),model:"jora"};
  }};
  const builder=new ModelProjectBuilder({modelGateway:gateway,repository});
  const result=await builder.build({
    command:"In this game add score",
    context:{
      conversationGoal:{action:"modify",project:"mini car racing game"},
      conversationProject:"mini car racing game",
      projectState:{project:"mini car racing game",lastAction:"modify",requirements:["car controls","track"]},
      messages:[
        {role:"user",content:"Mara mate mini car racing game banavo"},
        {role:"assistant",content:"I built a mini car racing game."},
        {role:"user",content:"Aa game ma score add karo"}
      ]
    }
  });
  assert.match(prompt,/Recent conversation/);
  assert.match(prompt,/mini car racing game/);
  assert.match(prompt,/lastAction/);
  assert.match(prompt,/add score/);
  assert.equal(result.status,"SUCCEEDED");
  assert.equal(result.files[0].path,"index.html");
});
