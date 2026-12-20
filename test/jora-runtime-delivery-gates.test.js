import test from "node:test";
import assert from "node:assert/strict";
import {validatePromotionEvidence} from "../src/core/jora-runtime.js";

test("promotion evidence gate rejects a bare PROMOTED status",()=>{
  assert.deepEqual(validatePromotionEvidence({status:"PROMOTED"}),{
    passed:false,reason:"MISSING_SECURITY_OR_PROMOTION_EVIDENCE"
  });
});

test("promotion evidence gate rejects security failure and missing candidate",()=>{
  const cycle={status:"PROMOTED",security:{passed:false},promotion:{status:"PROMOTED",candidate:{id:"c1"}}};
  assert.equal(validatePromotionEvidence({status:"PROMOTED",results:[cycle]}).passed,false);
  const noCandidate={status:"PROMOTED",security:{passed:true},promotion:{status:"PROMOTED"}};
  assert.deepEqual(validatePromotionEvidence({status:"PROMOTED",results:[noCandidate]}),{
    passed:false,reason:"MISSING_PROMOTED_CANDIDATE"
  });
});

test("promotion evidence gate accepts successful security, promotion, candidate and CI evidence",()=>{
  const candidate={id:"candidate-42",version:"1.0.0"};
  const cycle={status:"PROMOTED",security:{passed:true},promotion:{status:"PROMOTED",candidate,ci:{passed:true}}};
  const result=validatePromotionEvidence({status:"PROMOTED",results:[cycle],champion:candidate});
  assert.equal(result.passed,true);
  assert.equal(result.candidate,candidate);
  assert.equal(result.ci.passed,true);
});

test("promotion evidence gate blocks failed CI evidence",()=>{
  const candidate={id:"candidate-42"};
  const cycle={status:"PROMOTED",security:{passed:true},promotion:{status:"PROMOTED",candidate,ci:{passed:false}}};
  assert.deepEqual(validatePromotionEvidence({status:"PROMOTED",results:[cycle],champion:candidate}),{
    passed:false,reason:"CI_EVIDENCE_FAILED"
  });
});


test("promotion evidence gate blocks missing CI evidence",()=>{
  const cycle={status:"PROMOTED",security:{passed:true},promotion:{status:"PROMOTED",candidate:{id:"candidate-42"}}};
  assert.deepEqual(validatePromotionEvidence({status:"PROMOTED",champion:{id:"candidate-42"},results:[cycle]}),{
    passed:false,reason:"MISSING_CI_EVIDENCE"
  });
});
