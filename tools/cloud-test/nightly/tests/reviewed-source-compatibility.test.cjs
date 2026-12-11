"use strict";
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {readReviewedSourcePair}=require('../reviewed-source-compatibility.cjs');

function fixture(t){
    const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'nightly-reviewed-source-test-'));
    t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
    const git=(...args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();
    const commit=()=>{
        git('add','.');
        git('-c','user.name=Fixture','-c','user.email=fixture@example.test','commit','-m','test fixture');
        return git('rev-parse','HEAD');
    };
    git('init');
    const add=(name,text)=>{const f=path.join(cwd,name);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,text);};
    add('runner.cjs','module.exports = 1;\n');const servedSha=commit();
    add('runner.cjs','module.exports = 2;\n');const approvedSha=commit();
    return{cwd,servedSha,approvedSha,add,commit};
}
test('a changed product release note can carry a reviewed pair without skipping exact checkout proof',t=>{
    const f=fixture(t);
    const first=readReviewedSourcePair({...f,currentSha:f.approvedSha});
    f.add('product_release/ROADMAP.md','# Evolving work\n');
    const newer=f.commit();
    assert.deepEqual(readReviewedSourcePair({...f,currentSha:newer}),first);
    assert.throws(()=>readReviewedSourcePair({...f,currentSha:f.approvedSha}),/checkout-moved/);
});
test('a runner edit or an editorial symlink requires new review',t=>{
    const f=fixture(t);
    fs.mkdirSync(path.join(f.cwd,'product_release'));
    fs.symlinkSync('../runner.cjs',path.join(f.cwd,'product_release','QUALITY.md'));
    assert.throws(()=>readReviewedSourcePair({...f,currentSha:f.commit()}),/runtime-changed/);
    f.add('runner.cjs','module.exports = 3;\n');
    assert.throws(()=>readReviewedSourcePair({...f,currentSha:f.commit()}),/runtime-changed/);
});
test('weekly docs may add a pinned release record but cannot edit that evidence',t=>{
    const f=fixture(t);
    const doc=`product_release/release-records/${f.servedSha}-candidate-run501-1.json`;
    f.add(doc,JSON.stringify({record:{schemaVersion:2,releaseSha:f.servedSha,phase:'candidate',recordRun:{runId:501,attempt:1}}}));
    const withEvidence=f.commit();
    assert.equal(readReviewedSourcePair({...f,currentSha:withEvidence}).sourceSha,f.approvedSha);
    f.add(doc,'{}');
    assert.throws(()=>readReviewedSourcePair({...f,approvedSha:withEvidence,currentSha:f.commit()}),/runtime-changed/);
});
