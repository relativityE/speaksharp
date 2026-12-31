// @vitest-environment node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {NATIVE_REPORTER,produceNativePhase,validateNativeReceipt,selectNativeContracts,executionBatchIdentity}
  from '../../scripts/lib/nativeTestExecutionEvidence.mjs';
import {drainOwnedPhase} from '../../scripts/run-test-efficacy.mjs';
import {testEnvironment} from '../../scripts/lib/testExecutionEvidence.mjs';
import {NATIVE_HANDOFF_KIND,TEST_HANDOFF_KINDS,buildNativeHandoff,everyBatch,verifyNativeHandoff,verifyTestHandoff,readNativeHandoff}
  from '../../scripts/lib/nativeEvidenceHandoff.mjs';
const {test}=process.env.NODE_TEST_CONTEXT?await import('node:test'):await import('vitest');

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const hash=value=>createHash('sha256').update(value).digest('hex');
const provenance={schemaVersion:1,invocation:randomUUID(),source:'github-actions',runId:'901',runAttempt:'2',
  commit:'a'.repeat(40),tree:'b'.repeat(40),snapshotSha256:'c'.repeat(64)};
const base='e'.repeat(40),inputSha256='d'.repeat(64);
const PASSING="import test from 'node:test'; import assert from 'node:assert/strict'; test('actual assertion',()=>assert.equal(2+3,5));";

// A real Node test run through the existing native producer, in a disposable directory.
function nativeFixture(source=PASSING) {
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'native-handoff-')));
  const write=(file,bytes)=>{fs.mkdirSync(path.dirname(path.join(dir,file)),{recursive:true});fs.writeFileSync(path.join(dir,file),bytes);};
  write('package.json','{"type":"module"}');write('pnpm-lock.yaml','synthetic immutable lock');
  write(NATIVE_REPORTER,fs.readFileSync(path.join(root,NATIVE_REPORTER)));
  const file='tests/db/actual.test.mjs';write(file,source);
  const contract={testFile:file,runner:'node-test',helpers:[],batch:0};
  const run=({provenance:p})=>{
    const runId=randomUUID();
    const phase=produceNativePhase({root:dir,cwd:dir,contract,provenance:p,inputSha256,runId,sourceCopyCommit:'f'.repeat(40),
      environment:testEnvironment(dir,null,''),drain:drainOwnedPhase});
    return {schemaVersion:2,runId,provenance:p,commit:p.commit,tree:p.tree,snapshotSha256:p.snapshotSha256,base,status:'executed',
      batch:executionBatchIdentity(selectNativeContracts(dir,[file]),0),
      tests:[{testFile:file,testSha256:hash(fs.readFileSync(path.join(dir,file))),phase}]};
  };
  // The same receipt check full-evidence applies, bound to this disposable directory's inputs.
  const validate=(receipts)=>validateNativeReceipt(receipts,{root:dir,provenance,inputSha256,files:[file]});
  return {dir,file,run,validate,clean:()=>fs.rmSync(dir,{recursive:true,force:true})};
}

test('a passing native test is executed once, checked early, and accepted by full-evidence without running again',()=>{
  const f=nativeFixture();
  try {
    let runs=0;
    const handoff=buildNativeHandoff({root:f.dir,provenance,base,run:a=>{runs+=1;return f.run(a);},files:[f.file],validate:f.validate});
    assert.equal(runs,1);
    assert.equal(handoff.kind,NATIVE_HANDOFF_KIND);
    const consumed=verifyNativeHandoff(structuredClone(handoff),{root:f.dir,expected:provenance,base,files:[f.file],validate:f.validate});
    assert.equal(runs,1,'full-evidence must not execute the native test again');
    assert.deepEqual(consumed,handoff.receipts);
  } finally {f.clean();}
});

for(const [name,source] of [
  ['skipped',"import test from 'node:test'; test.skip('skipped actual assertion',()=>{});"],
  ['never registered',"import test from 'node:test'; throw new Error('suite body failed before registering its tests'); test('never registered',()=>{});"],
  ['zero-test',"import 'node:test';"],
  ['failing',"import test from 'node:test'; import assert from 'node:assert/strict'; test('meaningful assertion',()=>assert.equal(2+3,6));"],
])test(`a ${name} native test fails in the early job and produces no handoff`,()=>{
  const f=nativeFixture(source);
  try {
    let handoff;
    assert.throws(()=>{handoff=buildNativeHandoff({root:f.dir,provenance,base,run:f.run,files:[f.file],validate:f.validate});});
    assert.equal(handoff,undefined);
  } finally {f.clean();}
});

test('full-evidence refuses missing, malformed or mismatched handed-over evidence',()=>{
  const f=nativeFixture();
  try {
    const handoff=buildNativeHandoff({root:f.dir,provenance,base,run:f.run,files:[f.file],validate:f.validate});
    const consume=(value,expected=provenance,b=base)=>verifyNativeHandoff(value,{root:f.dir,expected,base:b,files:[f.file],validate:f.validate});
    assert.throws(()=>consume(null),/NOT RUN: early native execution evidence missing/);
    assert.throws(()=>consume(undefined),/NOT RUN/);
    for(const [label,change,pattern] of [
      ['wrong kind',h=>{h.kind='other';},/Malformed/],
      ['wrong schema',h=>{h.schemaVersion=2;},/Malformed/],
      ['no receipts',h=>{h.receipts=[];},/Malformed/],
      ['another invocation',h=>{h.provenance.invocation=randomUUID();},/provenance/],
      ['another run attempt',h=>{h.provenance.runAttempt='3';},/provenance/],
      ['another head',h=>{h.provenance.commit='0'.repeat(40);},/provenance/],
      ['another tested tree',h=>{h.provenance.tree='0'.repeat(40);},/provenance/],
      ['another source snapshot',h=>{h.provenance.snapshotSha256='0'.repeat(64);},/provenance/],
      ['another comparison base',h=>{h.base='1'.repeat(40);},/comparison base/],
      ['receipt from another attempt',h=>{h.receipts[0].provenance={...h.receipts[0].provenance,runAttempt:'3'};},/receipt/],
      ['test source changed',h=>{h.receipts[0].tests[0].testSha256='0'.repeat(64);},/native test source/],
      ['different runtime',h=>{h.receipts[0].tests[0].phase.binding.runtime.version='v0.0.0';},/binding/],
      ['failed execution',h=>{h.receipts[0].tests[0].phase.execution.status=1;},/binding|failed/],
      ['missing batch',h=>{delete h.receipts[0].batch;},/batch/],
    ]) {
      const changed=structuredClone(handoff);change(changed);
      assert.throws(()=>consume(changed),pattern,label);
    }
    assert.throws(()=>consume(structuredClone(handoff),{...provenance,invocation:randomUUID()}),/provenance/,'consumer expects another invocation');
    assert.throws(()=>consume(structuredClone(handoff),{...provenance,tree:'0'.repeat(40)}),/provenance/,'consumer tested another tree');
    assert.throws(()=>consume(structuredClone(handoff),{...provenance,runId:'902'}),/provenance/,'consumer is another run');
    assert.throws(()=>consume(structuredClone(handoff),provenance,'1'.repeat(40)),/comparison base/,'consumer has another base');
  } finally {f.clean();}
});

test('a missing handoff file is no evidence, and an unreadable one is refused',()=>{
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'native-handoff-file-')));
  try {
    assert.equal(readNativeHandoff(path.join(dir,'absent.json')),null);
    assert.throws(()=>verifyNativeHandoff(readNativeHandoff(path.join(dir,'absent.json')),{root:dir,expected:provenance,base,files:[],validate:()=>{}}),/NOT RUN/);
    fs.writeFileSync(path.join(dir,'bad.json'),'{not json');
    assert.throws(()=>readNativeHandoff(path.join(dir,'bad.json')),/Malformed/);
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});

test('full-evidence consumes a named handoff instead of executing, and never falls back when it is named',()=>{
  const writer=fs.readFileSync(path.join(root,'scripts/write-software-quality-evidence.mjs'),'utf8');
  const block=writer.slice(writer.indexOf('const nativeHandoff=process.env.NATIVE_EXECUTION_HANDOFF;'),writer.indexOf('evidence.playwrightExecution='));
  const [named,standalone]=block.split('} else {');
  assert.match(named,/verifyNativeHandoff\(handoff,\{root:process\.cwd\(\),expected:provenance,base\}\)/);
  assert.match(named,/Object\.assign\(evidence,verifyTestHandoff\(handoff,\{expected:provenance,base\}\)\)/);
  assert.doesNotMatch(named,/run(?:TestEfficacy|VitestExecution|NativeExecution|PythonExecution)|catch/);
  for(const run of ['runTestEfficacy(','runVitestExecution,','runNativeExecution,','runPythonExecution,'])assert.ok(standalone.includes(run),run);
  assert.match(block,/!path\.isAbsolute\(nativeHandoff\)\)throw/);
});

test('the early job applies the full-evidence check itself: a receipt the producer returned but the check rejects is not handed off',()=>{
  const f=nativeFixture();
  try {
    const tampered=a=>{const receipt=f.run(a);receipt.tests[0].phase.execution.status=1;return receipt;};
    let handoff;
    assert.throws(()=>{handoff=buildNativeHandoff({root:f.dir,provenance,base,run:tampered,files:[f.file],validate:f.validate});},/failed|binding/);
    assert.equal(handoff,undefined);
  } finally {f.clean();}
});

test('the other changed tests are handed over only complete and only for this run, attempt, tree and base',()=>{
  const receipt=()=>({provenance:structuredClone(provenance)});
  const make=()=>({provenance:structuredClone(provenance),base,tests:{testEfficacy:receipt(),testExecution:[receipt(),receipt()],pythonTestExecution:[receipt()]}});
  const consume=(value,expected=provenance)=>verifyTestHandoff(value,{expected,base});
  assert.deepEqual(Object.keys(consume(make())).sort(),[...TEST_HANDOFF_KINDS].sort());
  for(const kind of TEST_HANDOFF_KINDS) {
    const absent=make();delete absent.tests[kind];assert.throws(()=>consume(absent),/NOT RUN/,kind);
    const empty=make();empty.tests[kind]=kind==='testEfficacy'?null:[];assert.throws(()=>consume(empty),/NOT RUN|provenance/,kind);
    for(const [key,value] of [['runAttempt','3'],['runId','902'],['tree','0'.repeat(40)],['snapshotSha256','0'.repeat(64)],['invocation',randomUUID()]]) {
      const stale=make(),held=stale.tests[kind];(Array.isArray(held)?held.at(-1):held).provenance[key]=value;
      assert.throws(()=>consume(stale),/provenance/,`${kind} ${key}`);
    }
  }
  const extra=make();extra.tests.other=[receipt()];assert.throws(()=>consume(extra),/NOT RUN/);
  assert.throws(()=>consume({...make(),tests:undefined}),/NOT RUN/);
  assert.throws(()=>consume({...make(),base:'1'.repeat(40)}),/comparison base/);
  assert.throws(()=>consume(make(),{...provenance,runAttempt:'3'}),/provenance/);
});

test('every batch the selection reports is executed once, in order',()=>{
  const seen=[];
  const receipts=everyBatch(({batch,provenance:p})=>{assert.equal(p,provenance);seen.push(batch);return {batch:{count:3,index:batch}};},provenance);
  assert.deepEqual(seen,[0,1,2]);assert.equal(receipts.length,3);
});
