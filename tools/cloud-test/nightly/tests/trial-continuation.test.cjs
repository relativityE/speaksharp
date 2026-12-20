"use strict";
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {trialExitCode}=require('../hosted-trial-browser-cli.cjs');
test('verified cleanup after a drained, admitted run permits later jobs without inventing execution',()=>{
    assert.equal(trialExitCode({admitted:true,stop:false,executed:false,cleanupVerified:true}),0);
    assert.equal(trialExitCode({admitted:true,stop:false,executed:true,cleanupVerified:true}),0);
    assert.equal(trialExitCode({admitted:true,stop:false,executed:false,cleanupVerified:false}),78);
    assert.equal(trialExitCode({admitted:false,stop:false,cleanupVerified:true}),78);
    assert.equal(trialExitCode({admitted:true,stop:true,cleanupVerified:true}),78);
    assert.equal(trialExitCode({admitted:true,stop:false},true),0);
});
