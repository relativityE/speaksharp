// @vitest-environment node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {runInNewContext} from 'node:vm';
import {NATIVE_REPORTER,NATIVE_HELPERS,SQL_INPUTS,SQL_CONSUMER,SQL_CONTRACTS,nativeTestRoute,selectNativeContracts,executionBatchIdentity,reconcileExecutionBatches,
  nativeCommand,nativeWarmupCommand,nativeRuntime,validateWarmup,nativeChildTracker,produceNativePhase,validateNativePhase,validateNativeReceipt,
  parseDenoJunit,validateNativeCallables,nativeDenoPolicy,nativeEnvironment,validateSyntheticSource,sqlSourceBinding,validateSqlWitness,
  PROOF_CASES_TEST,REAL_BROWSER_TEST,MODEL_PRIVACY_BROWSER_TEST,NIGHTLY_BROWSER_TIMEOUT_TEST,nativeBrowserBinding,proofCasesBinding,phaseProofCasesBinding,validatePhaseProofCases,generatedProofCases,
  BILLING_DENO_PROFILE,nativeDependencyPin,COACHING_SELECTION_FILE,matchApprovedSelection} from '../../scripts/lib/nativeTestExecutionEvidence.mjs';
import {drainOwnedPhase,dependencyPaths,initializeCopyRepository,cleanupOwnedCopy,selectExecutionContracts} from '../../scripts/run-test-efficacy.mjs';
import {testEnvironment,executionContext,sourceIdentity,executionRoute,changedEvidencePaths} from '../../scripts/lib/testExecutionEvidence.mjs';
import {execFileSync} from 'node:child_process';
const {test}=process.env.NODE_TEST_CONTEXT?await import('node:test'):await import('vitest');
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const hash=value=>createHash('sha256').update(value).digest('hex');
const provenance={schemaVersion:1,invocation:randomUUID(),source:'github-actions',runId:'901',runAttempt:'2',
  commit:'a'.repeat(40),tree:'b'.repeat(40),snapshotSha256:'c'.repeat(64)};
const inputSha256='d'.repeat(64),runId=randomUUID();

// The trusted full-evidence job runs this native suite with its pinned installed Chrome.
// Require the same real-browser cleanup witness there without changing the workflow that qualifies the PR.
if(process.env.TEST_EFFICACY_DENO_REAL_RUNTIME==='1')test('hosted native evidence proves nightly timeout cleanup in the pinned browser', {
  timeout:35_000,
},()=>{
  const binding=nativeBrowserBinding({testFile:NIGHTLY_BROWSER_TIMEOUT_TEST},process.env);
  assert.ok(binding,'A pinned installed browser is required in hosted native evidence');
  // Do not inherit Node's parent test context (it silently skips nested runs) or CI credentials.
  const env=Object.fromEntries(['PATH','HOME','TMPDIR','LANG','LC_ALL'].filter(key=>typeof process.env[key]==='string')
    .map(key=>[key,process.env[key]]));
  const output=execFileSync(process.execPath,['--test','--test-reporter=tap',NIGHTLY_BROWSER_TIMEOUT_TEST],{
    cwd:root,timeout:30_000,encoding:'utf8',env:{...env,CT_CHROME:binding.path,CT_REQUIRE_BROWSER_TIMEOUT_PROOF:'1'},
  });
  assert.match(output,/^# pass 1$/m);
  assert.match(output,/^# skipped 0$/m);
});

test('local coaching PostgreSQL resolver supports the Ubuntu26 installed toolchain without widening PATH',()=>{
  const source=fs.readFileSync(path.join(root,'tests/db/account-coaching-local-fence.realpg.mjs'),'utf8');
  const start=source.indexOf("  const names = ['initdb', 'pg_ctl', 'psql'];");
  const end=source.indexOf("  const root = mkdtempSync",start);
  assert.ok(start>0&&end>start);
  // Execute the actual resolver, with filesystem observations only replaced. No SQL/process runs.
  const code=source.slice(start,end)+'\nJSON.stringify(binaries);';
  const names=['initdb','pg_ctl','psql'],pg=major=>`/usr/lib/postgresql/${major}/bin`;
  const complete=directory=>names.map(name=>path.join(directory,name));
  const resolve=(files,PATH='/usr/bin:/bin')=>JSON.parse(runInNewContext(code,{
    process:{env:{PATH}},delimiter:path.delimiter,isAbsolute:path.isAbsolute,join:path.join,assert,
    constants:fs.constants,realpathSync:file=>{assert.ok(files.includes(file));return file;},
    accessSync:(file,mode)=>{assert.equal(mode,fs.constants.X_OK);assert.ok(files.includes(file));},
  }));
  for(const major of [18,17,16]) assert.deepEqual(resolve(complete(pg(major))),
    Object.fromEntries(names.map(name=>[name,path.join(pg(major),name)])));
  const all=[...complete('/local/pg/bin'),...complete(pg(17)),...complete(pg(18))];
  assert.equal(resolve(all,'/local/pg/bin:/usr/bin:/bin').initdb,'/local/pg/bin/initdb');
  assert.equal(resolve(all).initdb,path.join(pg(17),'initdb'));
  assert.equal(resolve([...complete(pg(18)),path.join(pg(17),'initdb')]).initdb,path.join(pg(18),'initdb'));
  for(const files of [[],[path.join(pg(18),'initdb'),path.join(pg(17),'pg_ctl'),path.join(pg(16),'psql')],complete('relative')]) {
    assert.throws(()=>resolve(files,'relative:/usr/bin:/bin'),/installed local PostgreSQL.*unavailable/);
  }
});

test('bounded native routes retain explicit planner/protocol and fixture-only claims',()=>{
  const paths=[...NATIVE_HELPERS.map(item=>item.file),...NATIVE_HELPERS.map(item=>item.consumer),
    'backend/supabase/functions/account-closure/completion-execution.test.ts'];
  const contracts=selectNativeContracts(root,paths);
  // One node:test consumer per registered helper, plus the one Deno test; the inventory sets the count, not a constant.
  assert.equal(new Set(NATIVE_HELPERS.map(item=>item.consumer)).size,NATIVE_HELPERS.length);
  assert.equal(contracts.length,NATIVE_HELPERS.length+1);
  assert.equal(contracts.filter(item=>item.runner==='node-test').length,NATIVE_HELPERS.length);
  for(const item of NATIVE_HELPERS) {
    assert.equal(nativeTestRoute(item.file,root).consumer,item.consumer);
    assert.match(nativeTestRoute(item.file,root).claim,/NOT RUN/);
    assert.ok(!item.callables.includes('runMainClosureProof'));
  }
  assert.equal(nativeTestRoute('tests/db/unknown-runner.mjs',root),null);
  const sql=selectExecutionContracts(root,[...SQL_INPUTS,SQL_CONSUMER]);
  assert.equal(sql.length,1);assert.deepEqual(sql[0].sqlFiles,SQL_INPUTS);
});

test('edited-take helper maps only to its exact protocol test and refuses source/count drift',()=>{
  const helper=NATIVE_HELPERS.find(item=>item.file==='tests/db/retention-edited-take-full-chain.mjs');
  assert.deepEqual(helper.callables,['observeEditedTakeRace','finalizeEditedTakeProof','createEditedTakePeer']);
  assert.equal(helper.consumer,'tests/db/retention-edited-take-full-chain.test.mjs');
  assert.match(helper.claim,/fake-process transport controls only; native DB\/Docker replay NOT RUN/);
  assert.equal(nativeTestRoute(helper.file.replace('full-chain','other'),root),null);
  const f=fixture(`import test from 'node:test'; import assert from 'node:assert/strict';
    import {observeEditedTakeRace,finalizeEditedTakeProof,createEditedTakePeer} from './retention-edited-take-full-chain.mjs';
    test('all registered protocol callables execute',()=>{
      assert.equal(observeEditedTakeRace(),1);assert.equal(finalizeEditedTakeProof(),2);assert.equal(createEditedTakePeer(),3);
    });`);
  try {
    fs.symlinkSync(path.join(root,'node_modules'),path.join(f.dir,'node_modules'),'dir');
    f.write(helper.file,'export function observeEditedTakeRace(){return 1;}\nexport function finalizeEditedTakeProof(){return 2;}\nexport function createEditedTakePeer(){return 3;}\n');
    f.contract.helpers=[helper.file];
    const phase=f.run();
    assert.deepEqual(validateNativeCallables(phase.coverage,phase.binding,f.dir,[helper.file]),[helper.file]);
    for(const change of [
      rows=>{for(const report of rows)for(const script of report.result)for(const fn of script.functions)for(const range of fn.ranges)range.count=0;},
      rows=>{for(const report of rows)for(const script of report.result)script.url=script.url.replace('edited-take','wrong-take');},
    ]) {
      const raw=structuredClone(phase.coverage);change(raw);
      assert.throws(()=>validateNativeCallables(raw,phase.binding,f.dir,[helper.file]));
    }
    f.write(helper.file,'\n '+fs.readFileSync(path.join(f.dir,helper.file),'utf8'));
    assert.throws(()=>validateNativeCallables(phase.coverage,phase.binding,f.dir,[helper.file]));
  }finally{f.clean();}
});

test('actual typed fixture-audio helper and checked-in consumer bind stripped-TS V8 offsets',()=>{
  const helper=NATIVE_HELPERS.find(item=>item.file==='tests/live/helpers/fixtureAudioStream.ts');
  assert.equal(helper.consumer,'tests/live/helpers/fixtureAudioStream.node.test.mjs');
  assert.match(helper.claim,/fake browser objects in node:vm; browser\/audio\/model NOT RUN/);
  assert.equal(nativeTestRoute(helper.file,root).runner,'node-test-helper');
  assert.equal(nativeTestRoute('tests/live/helpers/otherAudioStream.ts',root),null);
  const selected=selectNativeContracts(root,[helper.file]);
  assert.equal(selected[0].runner,'node-test');
  assert.ok(nativeCommand({...selected[0],runtime:{runner:'node-test',execPath:process.execPath}}).includes('--experimental-strip-types'));
  assert.equal(nativeCommand({testFile:helper.consumer,helpers:[],runtime:{runner:'node-test',execPath:process.execPath}})
    .includes('--experimental-strip-types'),false);
  const names=helper.callables;
  assert.deepEqual(names,['injectAlignedFixtureAudio','resetFixtureAudioToStart','getFixtureGetUserMediaCalls']);
  const f=fixture();
  try {
    fs.symlinkSync(path.join(root,'node_modules'),path.join(f.dir,'node_modules'),'dir');
    // Use the real repository bytes: synthetic exports/consumers hid the missing route in #1762.
    for(const file of [helper.file,helper.consumer])f.write(file,fs.readFileSync(path.join(root,file)));
    f.contract.testFile=helper.consumer;
    f.contract.helpers=[helper.file];
    const phase=f.run();
    assert.ok(phase.binding.command.includes('--experimental-strip-types'),'typed helper execution must work at the supported Node 22.12 floor');
    assert.ok(validateNativePhase(phase,{root:f.dir,provenance,inputSha256,runId,contract:f.contract}).counts.assertions>0);
    assert.deepEqual(validateNativeCallables(phase.coverage,phase.binding,f.dir,[helper.file]),[helper.file]);
    // Witness of the hosted runtime's executed bytes: the module range ends exactly after Node's sourceURL suffix.
    const source=fs.readFileSync(path.join(f.dir,helper.file),'utf8'),url=pathToFileURL(path.join(phase.binding.cwd,helper.file)).href;
    const modules=phase.coverage.flatMap(report=>report.result??[]).filter(script=>script.url===url)
      .flatMap(script=>script.functions).filter(fn=>fn.functionName===''&&fn.ranges[0].startOffset===0);
    assert.deepEqual([...new Set(modules.map(fn=>fn.ranges[0].endOffset))],[`${source}\n\n//# sourceURL=${url}`.length]);
    for(const change of [
      rows=>{for(const report of rows)for(const script of report.result)for(const fn of script.functions)if(fn.functionName===names.at(-1))for(const range of fn.ranges)range.count=0;},
      rows=>{for(const report of rows)for(const script of report.result)for(const fn of script.functions)if(fn.functionName===''&&fn.ranges[0].startOffset===0)fn.ranges[0].endOffset++;},
      rows=>{for(const report of rows)for(const script of report.result)script.url=script.url.replace('fixtureAudioStream.ts','fixtureAudioStream.js');},
      rows=>{for(const report of rows)for(const script of report.result)script.functions=script.functions.filter(fn=>fn.functionName===''&&fn.ranges[0].startOffset===0);},
    ]) {
      const raw=structuredClone(phase.coverage);change(raw);
      assert.throws(()=>validateNativeCallables(raw,phase.binding,f.dir,[helper.file]),/NOT RUN|Missing|Malformed/);
    }
    const overrun=structuredClone(phase.coverage);
    for(const report of overrun)for(const script of report.result??[])for(const fn of script.functions)if(fn.functionName===''&&fn.ranges[0].startOffset===0)fn.ranges[0].endOffset++;
    assert.throws(()=>validateNativeCallables(overrun,phase.binding,f.dir,[helper.file]),error=>{
      const detail=JSON.parse(error.message.slice(error.message.indexOf('{')));
      assert.equal(detail.predicate,'beyond-executed-length');assert.equal(detail.function,'<module>');
      assert.equal(detail.sourceSha256,createHash('sha256').update(source).digest('hex'));assert.equal(detail.sourceLength,source.length);
      assert.equal(detail.node,phase.binding.runtime.version);assert.equal(detail.range[1],detail.executedLength+1);
      return true;
    });
    f.write(helper.file,'\n '+fs.readFileSync(path.join(f.dir,helper.file),'utf8'));
    assert.throws(()=>validateNativeCallables(phase.coverage,phase.binding,f.dir,[helper.file]),/callable NOT RUN/);
  }finally{f.clean();}
});

test('retention owner helper executes actual offline guards and rejects import-only coverage',()=>{
  const helper=NATIVE_HELPERS.find(item=>item.file==='tests/db/content-free-retention-evidence.realpg.mjs');
  assert.equal(helper.consumer,'tests/db/retention-owner-matrix.test.mjs');
  assert.match(helper.claim,/protocol guards only; native database NOT RUN/);
  const f=fixture(fs.readFileSync(path.join(root,helper.consumer),'utf8'));
  try {
    fs.symlinkSync(path.join(root,'node_modules'),path.join(f.dir,'node_modules'),'dir');
    for(const file of dependencyPaths(root,helper.file))f.write(file,fs.readFileSync(path.join(root,file)));
    f.contract.helpers=[helper.file];
    const phase=f.run();
    const checked=validateNativePhase(phase,{root:f.dir,provenance,inputSha256,runId,contract:f.contract});
    assert.equal(checked.counts.assertions,56);
    assert.deepEqual(checked.helpers,[helper.file]);
    for(const change of [rows=>rows.splice(0),rows=>{
      for(const report of rows)for(const script of report.result)for(const fn of script.functions)for(const range of fn.ranges)range.count=0;
    }]) {
      const raw=structuredClone(phase.coverage);change(raw);
      assert.throws(()=>validateNativeCallables(raw,phase.binding,f.dir,[helper.file]));
    }
    f.write(f.file,"import test from 'node:test';import assert from 'node:assert/strict';import './content-free-retention-evidence.realpg.mjs';test('import alone is not callable execution',()=>assert.equal(1,1));");
    assert.throws(f.run,/Native callable NOT RUN/);
  }finally{f.clean();}
});

function xml(cases='<testcase name="actual assertion" classname="./backend/supabase/functions/fixture.test.ts"/>',attrs='tests="1" failures="0" errors="0" disabled="0"') {
  return `<?xml version="1.0"?><testsuites><testsuite name="./backend/supabase/functions/fixture.test.ts" ${attrs}>${cases}</testsuite></testsuites>`;
}
const denoBinding={cwd:root,testFile:'backend/supabase/functions/fixture.test.ts'};
test('Deno parses real-shaped JUnit with the actually installed jsdom-relative saxes parser',()=>{
  const require=createRequire(path.join(root,'node_modules/jsdom/package.json'));
  assert.equal(JSON.parse(fs.readFileSync(require.resolve('saxes/package.json'))).version,'6.0.0');
  assert.deepEqual(parseDenoJunit(xml(),denoBinding,root),{collected:1,assertions:1});
});
test('Deno JUnit requires an exact named case, once, when the source contract requires it',()=>{
  const spec='actual assertion';
  assert.deepEqual(parseDenoJunit(xml(),denoBinding,root,[spec]),{collected:1,assertions:1});
  assert.throws(()=>parseDenoJunit(xml().replace(spec,'some other success'),denoBinding,root,[spec]),/required case/);
  const duplicate=xml('<testcase name="actual assertion" classname="./backend/supabase/functions/fixture.test.ts"/>'.repeat(2),
    'tests="2" failures="0" errors="0"');
  assert.throws(()=>parseDenoJunit(duplicate,denoBinding,root,[spec]),/required case/);
});
for(const [name,raw] of [
  ['absent',''],['truncated',xml().slice(0,-10)],['invalid entity',xml().replace('actual assertion','&missing;')],
  ['wrong file',xml().replaceAll('fixture.test.ts','other.test.ts')],['zero tests',xml('','tests="0" failures="0" errors="0"')],
  ['failed',xml().replace('failures="0"','failures="1"')],['error',xml().replace('errors="0"','errors="1"')],
  ['skipped element',xml('<testcase name="skipped" classname="./backend/supabase/functions/fixture.test.ts"><skipped/></testcase>')],
  ['disabled',xml().replace('disabled="0"','disabled="1"')],['mismatched count',xml().replace('tests="1"','tests="2"')],
  ['doctype','<!DOCTYPE testsuites [<!ENTITY x "fake">]>'+xml().replace('<?xml version="1.0"?>','')],
  ['sibling outside suite',xml('').replace('</testsuite></testsuites>',
    '</testsuite><testcase name="actual assertion" classname="./backend/supabase/functions/fixture.test.ts"/></testsuites>')],
  ['nested inside system-out',xml('<system-out><testcase name="actual assertion" classname="./backend/supabase/functions/fixture.test.ts"/></system-out>')],
])test(`Deno ${name} receipt is refused`,()=>assert.throws(()=>parseDenoJunit(raw,denoBinding,root),/JUnit/));

for(const failure of ['throws','unverified'])test(`warmup drain PASS cannot authorize cleanup after actual-child drain ${failure}`,()=>{
  const copy=fs.mkdtempSync(path.join(os.tmpdir(),'native-drain-retain-'));
  const evidence=path.join(copy,'owned-evidence.json');fs.writeFileSync(evidence,'retained evidence');
  let drains=0;
  const children=nativeChildTracker(()=>{
    if(++drains===1)return {status:'drained'};
    if(failure==='throws')throw new Error('second child permission denial');
    return {status:'unknown'};
  },{spawn:()=>({pid:1700001,status:0,signal:null,stdout:'actual child output',stderr:''})});
  try {
    children.run(['fixture-runtime','warmup'],{});children.assertDrained(copy);
    assert.throws(()=>children.run(['fixture-runtime','actual-test'],{}),error=>{
      assert.equal(error.diagnostics.pid,1700001);assert.match(error.diagnostics.stdout,/actual child output/);return true;
    });
    assert.throws(()=>children.assertDrained(copy),error=>error.retainedCopy===copy);
    assert.equal(fs.readFileSync(evidence,'utf8'),'retained evidence');
  }finally{fs.rmSync(copy,{recursive:true,force:true});}
});

function fixture(source="import test from 'node:test'; import assert from 'node:assert/strict'; test('actual assertion',()=>assert.equal(2+3,5));") {
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'native-evidence-control-')));
  const write=(file,bytes)=>{fs.mkdirSync(path.dirname(path.join(dir,file)),{recursive:true});fs.writeFileSync(path.join(dir,file),bytes);};
  write('package.json','{"type":"module"}');write('pnpm-lock.yaml','synthetic immutable lock');
  write(NATIVE_REPORTER,fs.readFileSync(path.join(root,NATIVE_REPORTER)));
  const file='tests/db/actual.test.mjs';write(file,source);
  const contract={testFile:file,runner:'node-test',helpers:[],batch:0};
  const run=()=>produceNativePhase({root:dir,cwd:dir,contract,provenance,inputSha256,runId,sourceCopyCommit:'e'.repeat(40),
    environment:testEnvironment(dir,null,''),drain:drainOwnedPhase});
  return {dir,file,write,contract,run,clean:()=>fs.rmSync(dir,{recursive:true,force:true})};
}

test('INSTALLED Node reporter observes actual collection/assertion/drain and rejects altered receipts',()=>{
  const f=fixture();
  try {
    const phase=f.run();
    assert.equal(validateNativePhase(phase,{root:f.dir,provenance,inputSha256,runId,contract:f.contract}).counts.assertions,1);
    assert.equal(phase.execution.processCleanup.status,'drained');
    for(const [name,change] of [
      ['absent events',p=>{p.stdout='';}],['wrong head',p=>{p.binding.provenance.commit='f'.repeat(40);}],
      ['wrong attempt',p=>{p.binding.provenance.runAttempt='3';}],['wrong input',p=>{p.binding.inputSha256='0'.repeat(64);}],
      ['wrong file',p=>{p.binding.testFile='tests/db/other.test.mjs';}],['wrong runtime',p=>{p.binding.runtime.version='wrong';}],
      ['filtered command',p=>{p.binding.command.push('--test-name-pattern=absent');}],
      ['failed exit',p=>{p.execution.status=1;}],['skipped drain',p=>{p.execution.processCleanup.status='unknown';}],
    ]) {
      const changed=structuredClone(phase);change(changed);
      assert.throws(()=>validateNativePhase(changed,{root:f.dir,provenance,inputSha256,runId,contract:f.contract}),undefined,name);
    }
    const receipt={schemaVersion:2,runId,provenance,...Object.fromEntries(['commit','tree','snapshotSha256'].map(k=>[k,provenance[k]])),
      status:'executed',batch:executionBatchIdentity(selectNativeContracts(f.dir,[f.file]),0),
      tests:[{testFile:f.file,testSha256:hash(fs.readFileSync(path.join(f.dir,f.file))),phase}]};
    assert.deepEqual([...validateNativeReceipt(receipt,{root:f.dir,provenance,inputSha256,files:[f.file]})],[f.file]);
    for(const change of [r=>{r.tests=[];},r=>{r.tests.push(r.tests[0]);},r=>{r.tests[0].testSha256='0'.repeat(64);},r=>{r.provenance.runAttempt='3';},
      r=>{delete r.batch;},r=>{r.batch.selectionSha256='0'.repeat(64);},r=>{r.batch.index=1;}]) {
      const changed=structuredClone(receipt);change(changed);
      assert.throws(()=>validateNativeReceipt(changed,{root:f.dir,provenance,inputSha256,files:[f.file]}));
    }
  }finally{f.clean();}
});

for(const testFile of [REAL_BROWSER_TEST,MODEL_PRIVACY_BROWSER_TEST,NIGHTLY_BROWSER_TIMEOUT_TEST]) test(`${testFile}: native phase binds and forwards only the exact executable identity`,()=>{
  const f=fixture(),chrome=path.join(f.dir,'installed-chrome');
  fs.writeFileSync(chrome,'synthetic reviewed browser bytes');fs.chmodSync(chrome,0o700);
  const environment={...testEnvironment(f.dir,null,''),CT_CHROME:chrome,CT_REQUIRE_BROWSER_TIMEOUT_PROOF:'untrusted'};
  const childAssertions=`assert.equal(process.env.CT_CHROME,${JSON.stringify(chrome)});`
    +`assert.equal(process.env.CT_REQUIRE_BROWSER_TIMEOUT_PROOF,${testFile===NIGHTLY_BROWSER_TIMEOUT_TEST?"'1'":'undefined'});`;
  f.contract.testFile=testFile;
  f.write(testFile,testFile.endsWith('.cjs')
    ? "const test=require('node:test'),assert=require('node:assert/strict');"
      +`test('bound browser reaches the exact consumer',()=>{${childAssertions}});`
    : "import test from 'node:test'; import assert from 'node:assert/strict';"
      +`test('bound browser reaches the exact consumer',()=>{${childAssertions}});`);
  try {
    const expected={path:chrome,sha256:hash(fs.readFileSync(chrome))};
    assert.deepEqual(nativeBrowserBinding(f.contract,environment),expected);
    assert.equal(nativeBrowserBinding({...f.contract,testFile:'tests/unit/unapproved.node.test.mjs'},environment),null);
    let phase;
    try {phase=produceNativePhase({root:f.dir,cwd:f.dir,contract:f.contract,provenance,inputSha256,runId,
      sourceCopyCommit:'e'.repeat(40),environment,drain:drainOwnedPhase});}
    catch(error){assert.fail(`${error.message}: ${JSON.stringify(error.diagnostics)}`);}
    assert.deepEqual(phase.binding.browser,expected);
    assert.equal(validateNativePhase(phase,{root:f.dir,provenance,inputSha256,runId,contract:f.contract,environment}).counts.assertions,1);
    const changed=structuredClone(phase);changed.binding.browser.sha256='0'.repeat(64);
    assert.throws(()=>validateNativePhase(changed,{root:f.dir,provenance,inputSha256,runId,contract:f.contract,environment}),/browser binding/);
    fs.writeFileSync(chrome,'changed browser bytes');
    assert.throws(()=>validateNativePhase(phase,{root:f.dir,provenance,inputSha256,runId,contract:f.contract,environment}),/browser binding/);
    assert.throws(()=>nativeBrowserBinding(f.contract,{}),/bound CT_CHROME/);
  } finally {f.clean();}
});
for(const [name,source] of [
  ['zero',"import 'node:test';"],
  ['skipped',"import test from 'node:test'; test.skip('skipped actual assertion',()=>{});"],
  ['failed',"import test from 'node:test'; import assert from 'node:assert/strict'; test('meaningful assertion',()=>assert.equal(2+3,6));"],
])test(`INSTALLED Node ${name} execution cannot produce a qualifying receipt`,()=>{
  const f=fixture(source);
  try {assert.throws(f.run,error=>{
    if(name==='failed')assert.match(error.diagnostics?.stdout??'',/meaningful assertion/);
    return true;
  });}finally{f.clean();}
});

test('native command has no filter/skip and frozen imports never grant test effect permissions',()=>{
  const command=nativeCommand({runtime:{runner:'deno',execPath:'/installed/deno'},testFile:'actual.test.ts'});
  assert.ok(command.includes('--frozen'));assert.ok(command.includes('--lock=backend/supabase/functions/deno.lock'));
  for(const flag of ['--deny-env','--deny-net','--deny-read','--deny-write','--no-prompt'])assert.ok(command.includes(flag));
  assert.ok(!command.some(arg=>/allow-|filter|permit-no-files|no-check/.test(arg)));
  assert.ok(command.includes('--cached-only'));
  const warmup=nativeWarmupCommand({runtime:{runner:'deno',execPath:'/installed/deno'},testFile:'actual.test.ts'});
  assert.ok(warmup.includes('--no-run'));assert.ok(!warmup.includes('--cached-only'));
});
test('only the exact coaching test receives the named synthetic-key permission; warmup never does',()=>{
  const selected='backend/supabase/functions/get-ai-suggestions/index.test.ts';
  for(const file of [selected,selected.replace('index.test.ts','other.test.ts'),`./${selected}`,'actual.test.ts']) {
    const binding={testFile:file,runtime:{runner:'deno',execPath:'/installed/deno'}};
    const command=nativeCommand(binding),policy=nativeDenoPolicy(file);
    assert.deepEqual(policy.environment.names,file===selected?['GEMINI_API_KEY']:[]);
    assert.equal(command.includes('--allow-env=GEMINI_API_KEY'),file===selected);
    assert.equal(command.includes('--deny-env'),file!==selected);
    for(const flag of ['--deny-net','--deny-read','--deny-write','--deny-run','--no-prompt'])assert.ok(command.includes(flag));
    assert.equal(command.some(flag=>flag==='--allow-env'||flag.includes('OTHER_SECRET')),false);
    const warmup=nativeWarmupCommand(binding);
    assert.ok(warmup.includes('--deny-env'));assert.equal(warmup.some(flag=>flag.startsWith('--allow-env')),false);
  }
});
test('native child drops inherited key/sentinels and never reinjects after the missing-key test',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'native-env-control-'));
  try {
    const environment=nativeEnvironment(dir,{GEMINI_API_KEY:'inherited-sentinel',OTHER_SECRET:'other-sentinel',
      NODE_OPTIONS:'--import=untrusted',TEST_EFFICACY_BINDING:'forged'});
    for(const name of ['GEMINI_API_KEY','OTHER_SECRET','NODE_OPTIONS','TEST_EFFICACY_BINDING'])assert.equal(name in environment,false);
    assert.equal(Object.values(environment).some(value=>value.includes('sentinel')),false);
    assert.deepEqual(nativeDenoPolicy('backend/supabase/functions/get-ai-suggestions/index.test.ts').environment,
      {names:['GEMINI_API_KEY'],initial:'absent',inherit:false,syntheticValue:'test-key',reinject:false});
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
const BILLING_RUNNER_TEST='scripts/billing-qualification/runner.test.ts';
const billingReads=()=>[...BILLING_DENO_PROFILE.sqlReads,...BILLING_DENO_PROFILE.packageReads];
test('#1937 billing qualification suite runs under its own pinned Deno profile: frozen lock, exact reads, no env/net/write/run',()=>{
  assert.deepEqual(nativeTestRoute(BILLING_RUNNER_TEST,root),{runner:'deno',consumer:BILLING_RUNNER_TEST});
  assert.equal(nativeTestRoute('scripts/billing-qualification/pglite_supabase.test.ts',root)?.runner,'deno');
  for(const other of ['scripts/billing-qualification/runner.ts','scripts/billing-qualification/nested/x.test.ts','scripts/other/runner.test.ts'])
    assert.equal(nativeTestRoute(other,root),null,other);
  const binding={testFile:BILLING_RUNNER_TEST,runtime:{runner:'deno',execPath:'/installed/deno'}};
  const command=nativeCommand(binding),reads=billingReads();
  assert.deepEqual(nativeDenoPolicy(BILLING_RUNNER_TEST).read,{allow:reads});
  assert.equal(command[command.indexOf('--config')+1],BILLING_DENO_PROFILE.config);
  for(const flag of ['--frozen','--cached-only',`--lock=${BILLING_DENO_PROFILE.lock}`,'--node-modules-dir=none','--no-prompt',
    '--deny-net','--deny-env','--deny-write','--deny-run'])assert.ok(command.includes(flag),flag);
  assert.deepEqual(command.filter(arg=>arg.startsWith('--allow-')),[`--allow-read=${reads.join(',')}`]);
  assert.equal(command.some(arg=>/filter|permit-no-files|no-check|^--allow-(?:all|net|env|write|run|ffi|sys)/.test(arg)),false);
  // The allow-list is exactly the SQL the suite applies, in order, plus the locked PGlite package data.
  const applied=[...fs.readFileSync(path.join(root,'scripts/billing-qualification/pglite_supabase.ts'),'utf8')
    .matchAll(/"((?:tests\/db|backend\/supabase\/migrations)\/[^"]+\.sql)"/g)].map(match=>match[1]);
  assert.deepEqual(applied,[...BILLING_DENO_PROFILE.sqlReads]);
  const lock=JSON.parse(fs.readFileSync(path.join(root,BILLING_DENO_PROFILE.lock),'utf8'));
  assert.deepEqual([...BILLING_DENO_PROFILE.packageReads],
    [`.native-deno-cache/npm/registry.npmjs.org/@electric-sql/pglite/${lock.specifiers['npm:@electric-sql/pglite@*']}`]);
  // The no-run warmup that prepares the locked cache gets no read, env or other effect permission.
  const warmup=nativeWarmupCommand(binding);
  assert.ok(warmup.includes('--no-run')&&warmup.includes('--deny-read')&&warmup.includes('--deny-env')&&!warmup.includes('--cached-only'));
  assert.equal(warmup.some(arg=>arg.startsWith('--allow-')),false);
  const pin=nativeDependencyPin(root,BILLING_RUNNER_TEST);
  assert.equal(pin.configSha256,hash(fs.readFileSync(path.join(root,BILLING_DENO_PROFILE.config))));
  assert.equal(pin.lockSha256,hash(fs.readFileSync(path.join(root,BILLING_DENO_PROFILE.lock))));
  assert.deepEqual(pin.reads.map(item=>item.file),[...BILLING_DENO_PROFILE.sqlReads]);
  assert.ok(pin.imports.includes('npm:stripe@16')&&pin.imports.every(item=>!item.startsWith('.')));
  // Edge functions keep their own config and deny every read.
  const edge='backend/supabase/functions/_shared/cors.test.ts';
  const edgeCommand=nativeCommand({testFile:edge,runtime:{runner:'deno',execPath:'/installed/deno'}});
  assert.ok(edgeCommand.includes('--deny-read')&&edgeCommand.includes('--lock=backend/supabase/functions/deno.lock'));
  assert.equal(nativeDenoPolicy(edge).read,'denied');assert.equal(nativeDependencyPin(root,edge),null);
});
test('#1937 billing profile refuses a changed config or lock, an unlocked import and a computed import',()=>{
  const files=[...new Set([...dependencyPaths(root,BILLING_RUNNER_TEST),'package.json',
    BILLING_DENO_PROFILE.config,BILLING_DENO_PROFILE.lock,...BILLING_DENO_PROFILE.sqlReads])];
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'billing-deno-pin-')));
  try {
    for(const file of files) {
      fs.mkdirSync(path.dirname(path.join(dir,file)),{recursive:true});fs.copyFileSync(path.join(root,file),path.join(dir,file));
    }
    fs.symlinkSync(path.join(root,'node_modules'),path.join(dir,'node_modules'),'dir');
    assert.deepEqual(nativeDependencyPin(dir,BILLING_RUNNER_TEST),nativeDependencyPin(root,BILLING_RUNNER_TEST));
    const helper='scripts/billing-qualification/runner.ts';
    for(const [entry,change,pattern] of [
      [BILLING_DENO_PROFILE.lock,text=>text.replace('"0.5.5"','"0.5.6"'),/not the pinned profile/],
      [BILLING_DENO_PROFILE.config,text=>text.replace('"./deno.lock"','"./other.lock"'),/not the pinned profile/],
      [BILLING_RUNNER_TEST,text=>`import leftPad from "npm:left-pad@1";\n${text}`,/Unpinned billing qualification import: npm:left-pad@1/],
      [BILLING_RUNNER_TEST,text=>text.replaceAll('npm:stripe@16','npm:stripe@17'),/Unpinned billing qualification import: npm:stripe@17/],
      [helper,text=>`export * from "https://deno.land/x/unlocked@1.0.0/mod.ts";\n${text}`,/Unpinned billing qualification import: https:\/\/deno\.land\/x\/unlocked/],
      [helper,text=>`${text}\nconst name="npm:"+"left-pad";\nawait import(name);\n`,/Computed billing qualification import/],
    ]) {
      const original=fs.readFileSync(path.join(dir,entry),'utf8'),changed=change(original);
      assert.notEqual(changed,original,`${entry} control did not change`);
      fs.writeFileSync(path.join(dir,entry),changed);
      assert.throws(()=>nativeDependencyPin(dir,BILLING_RUNNER_TEST),pattern);
      fs.writeFileSync(path.join(dir,entry),original);
    }
    assert.deepEqual(nativeDependencyPin(dir,BILLING_RUNNER_TEST),nativeDependencyPin(root,BILLING_RUNNER_TEST));
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('frozen source refuses global, aliased and imported setters even while all expected literal calls remain',()=>{
  const f=fixture(),entry='backend/supabase/functions/get-ai-suggestions/index.test.ts';
  const files=[...new Set([...dependencyPaths(root,entry),'package.json','pnpm-lock.yaml',
    'backend/supabase/functions/deno.json','backend/supabase/functions/deno.lock'])];
  for(const file of files)f.write(file,fs.readFileSync(path.join(root,file)));
  fs.symlinkSync(path.join(root,'node_modules'),path.join(f.dir,'node_modules'),'dir');
  try {
    const admitted=validateSyntheticSource(f.dir,entry);
    assert.equal(admitted.files[entry],hash(fs.readFileSync(path.join(root,entry))));
    const manifest=fs.readFileSync(path.join(f.dir,'package.json'));
    assert.equal(admitted.files['package.json'],hash(manifest));
    f.write('package.json',Buffer.concat([manifest,Buffer.from(' ')]));
    assert.throws(()=>validateSyntheticSource(f.dir,entry),/Synthetic-key test\/import profile is not admitted/);
    f.write('package.json',manifest);

    for(const [file,suffix] of [
      [entry,"\nglobalThis.Deno.env.set('GEMINI_API_KEY','unapproved-value');\n"],
      [entry,"\nconst setter=Deno.env.set;setter('GEMINI_API_KEY','unapproved-value');\n"],
      ['backend/supabase/functions/get-ai-suggestions/index.ts',"\nconst environment=Deno.env;environment.set('GEMINI_API_KEY','unapproved-value');\n"],
    ]) {
      const original=fs.readFileSync(path.join(root,file),'utf8');f.write(file,original+suffix);
      assert.throws(()=>validateSyntheticSource(f.dir,entry),/Synthetic-key test\/import profile/);
      f.write(file,original);
    }
    // A caller may alter its returned receipt without mutating the trusted pins.
    admitted.files[entry]='0'.repeat(64);
    assert.equal(validateSyntheticSource(f.dir,entry).files[entry],hash(fs.readFileSync(path.join(root,entry))));
  }finally{f.clean();}
});
test('historical coaching profiles do not authorize the local retirement source',async()=>{
  const f=fixture();
  try {
    const source=fs.readFileSync(path.join(root,NATIVE_REPORTER),'utf8');
    const marker='  // #1643: reviewed local retirement handler and tests; all other import/config pins remain unchanged.';
    const start=source.indexOf(marker),end=source.indexOf('\n]);',start);
    assert.ok(start>0 && end>start);
    const historical=source.slice(0,start)+source.slice(end);
    assert.ok(historical.includes("id:'coaching-llm-evaluator-parity-model-scripts-1760'"));
    assert.ok(!historical.includes("id:'coaching-local-retirement-1643'"));
    f.write('historical-profile.mjs',historical);
    const prior=await import(pathToFileURL(path.join(f.dir,'historical-profile.mjs')).href);
    assert.throws(()=>prior.validateSyntheticSource(root,'backend/supabase/functions/get-ai-suggestions/index.test.ts'),
      /Synthetic-key test\/import profile is not admitted/);
  }finally{f.clean();}
});
test('reviewed coaching source admits exactly its pinned inputs (handler, providers, evaluator prompt and set) and refuses drift in every input',()=>{
  const f=fixture(),entry='backend/supabase/functions/get-ai-suggestions/index.test.ts';
  const files=[...new Set([...dependencyPaths(root,entry),'package.json','pnpm-lock.yaml',
    'backend/supabase/functions/deno.json','backend/supabase/functions/deno.lock'])];
  for(const file of files)f.write(file,fs.readFileSync(path.join(root,file)));
  fs.symlinkSync(path.join(root,'node_modules'),path.join(f.dir,'node_modules'),'dir');
  try {
    const admitted=validateSyntheticSource(f.dir,entry);

    assert.equal(admitted.id,'coaching-focus-omission-guard');
    // Claude adapter (PO 2026-11-29): + providers/claude.ts, claudeDecode.ts, claudeModels.ts and providerSpend.ts.
    // Turn-key selection (PO 2026-12-01): + coaching-selection.json and providers/approvedSelections.ts.
    // Unsaid-detail guard (PO 2026-12-26): + transcriptDetailGuard.ts. Transcript levels (PO 2026-12-27): + transcriptPoints.ts.
    assert.equal(Object.keys(admitted.files).length,35);
    assert.deepEqual(nativeDenoPolicy(entry).environment.names,['GEMINI_API_KEY']);
    assert.equal(nativeDenoPolicy(entry).network,'denied');
    for(const added of ['evaluation/prompt.ts','evaluation/transcripts.json','evaluation/evaluator.ts','practicePrivacy.ts',
      'modelReadback.ts','modelReadiness.ts','modelReadinessStore.ts','providers/geminiQuota.ts','providers/geminiDecode.ts',
      'providers/geminiModels.ts','__golden__/coaching-wire.json','reviewEvidence.ts','focusOmissionGuard.ts','transcriptDetailGuard.ts','transcriptPoints.ts',
      'providers/claude.ts','providers/claudeDecode.ts','providers/claudeModels.ts','providerSpend.ts',
      'coaching-selection.json','providers/approvedSelections.ts'])
      assert.ok(files.includes(`backend/supabase/functions/get-ai-suggestions/${added}`),added);
    assert.deepEqual(Object.keys(admitted.files).sort(),files.sort());
    for(const file of files) {
      const original=fs.readFileSync(path.join(root,file));
      assert.equal(admitted.files[file],hash(original));
      f.write(file,Buffer.concat([original,Buffer.from('\n ')]));
      assert.throws(()=>validateSyntheticSource(f.dir,entry),/Synthetic-key test\/import profile/,file);
      f.write(file,original);
    }

    assert.equal(validateSyntheticSource(f.dir,entry).id,'coaching-focus-omission-guard');
  }finally{f.clean();}
});
test('turn-key coaching selection: the one-line file must match a digest approved at qualification for its exact pair',()=>{
  const f=fixture(),entry='backend/supabase/functions/get-ai-suggestions/index.test.ts';
  const files=[...new Set([...dependencyPaths(root,entry),'package.json','pnpm-lock.yaml',
    'backend/supabase/functions/deno.json','backend/supabase/functions/deno.lock'])];
  for(const file of files)f.write(file,fs.readFileSync(path.join(root,file)));
  fs.symlinkSync(path.join(root,'node_modules'),path.join(f.dir,'node_modules'),'dir');
  const original=fs.readFileSync(path.join(root,COACHING_SELECTION_FILE));
  const line=pair=>Buffer.from(original.toString('utf8').replace(/"selection": "[^"]+"/,`"selection": "${pair}"`));
  const refuse=(bytes,label)=>{
    f.write(COACHING_SELECTION_FILE,bytes);
    assert.throws(()=>validateSyntheticSource(f.dir,entry),/Synthetic-key test\/import profile/,label);
    f.write(COACHING_SELECTION_FILE,original);
  };
  try {
    // The receipt records the selected pair and the approved digest it matched. Coaching fallback (PO 2026-12-04): the line is
    // Auto, so the pair is the Gemini Auto serves by default (the incumbent), with the mode and the approved Claude hop.
    const admitted=validateSyntheticSource(f.dir,entry);
    assert.equal(JSON.parse(original.toString('utf8')).selection,'auto');
    assert.deepEqual(admitted.selection,{id:'google_gemini:gemini-3.6-flash',sha256:hash(original),mode:'auto',
      fallback:'anthropic_claude:claude-sonnet-5-5'});
    assert.equal(admitted.files[COACHING_SELECTION_FILE],hash(original));
    refuse(Buffer.from(JSON.stringify(JSON.parse(original.toString('utf8')))),'approved pair, unapproved bytes');
    refuse(Buffer.from('{"selection": '),'malformed selection file');
    refuse(line('google_gemini:gemini-0-never-qualified'),'one-line edit to a pair with no approved digest');
    refuse(line('anthropic_claude:claude-sonnet-5-5'),'Claude stays synthetic-pin only');
    // An Auto line with another Claude hop or cap is a new reviewed digest, never admitted by these bytes' approval.
    refuse(Buffer.from(original.toString('utf8').replace('"claude": "anthropic_claude:claude-sonnet-5-5"','"claude": "anthropic_claude:claude-haiku-5-5"')),'other Claude hop');
    refuse(Buffer.from(original.toString('utf8').replace('"claudeMonthlyCapUsd": 5','"claudeMonthlyCapUsd": 50')),'other monthly cap');
    // The one-line revert to Fixed on the incumbent is approved: the same pair, no mode.
    const fixed=line('google_gemini:gemini-3.6-flash');
    f.write(COACHING_SELECTION_FILE,fixed);
    assert.deepEqual(validateSyntheticSource(f.dir,entry).selection,{id:'google_gemini:gemini-3.6-flash',sha256:hash(fixed)});
    f.write(COACHING_SELECTION_FILE,original);
    assert.equal(validateSyntheticSource(f.dir,entry).id,'coaching-focus-omission-guard');
  }finally{f.clean();}
});
test('an approved selection digest admits exactly its own pair: no reuse for another pair, no inherited or malformed entry',()=>{
  const bytes=Buffer.from('{"selection": "google_gemini:a"}\n'),digest=hash(bytes);
  assert.deepEqual(matchApprovedSelection(bytes,{[digest]:'google_gemini:a'}),{id:'google_gemini:a',sha256:digest});
  assert.equal(matchApprovedSelection(bytes,{[digest]:'google_gemini:b'}),null);
  assert.equal(matchApprovedSelection(bytes,{}),null);
  assert.equal(matchApprovedSelection(bytes,Object.create({[digest]:'google_gemini:a'})),null);
  const malformed=Buffer.from('{"selection": ');
  assert.equal(matchApprovedSelection(malformed,{[hash(malformed)]:'google_gemini:a'}),null);
});
test('an approved Auto digest admits only an Auto line naming its exact Claude hop, and returns the Gemini it serves',()=>{
  const auto=Buffer.from('{"selection": "auto", "auto": {"claude": "anthropic_claude:c"}}\n'),digest=hash(auto);
  const entry={selection:'auto',serving:'google_gemini:a',claude:'anthropic_claude:c'};
  assert.deepEqual(matchApprovedSelection(auto,{[digest]:entry}),{id:'google_gemini:a',sha256:digest,mode:'auto',fallback:'anthropic_claude:c'});
  assert.equal(matchApprovedSelection(auto,{[digest]:{...entry,claude:'anthropic_claude:d'}}),null);
  assert.equal(matchApprovedSelection(auto,{[digest]:{...entry,selection:'google_gemini:a'}}),null);
  assert.equal(matchApprovedSelection(auto,{[digest]:{selection:'auto',claude:'anthropic_claude:c'}}),null);
  assert.equal(matchApprovedSelection(auto,{[digest]:'google_gemini:a'}),null);
  assert.equal(matchApprovedSelection(auto,Object.create({[digest]:entry})),null);
  const fixed=Buffer.from('{"selection": "google_gemini:a", "auto": {"claude": "anthropic_claude:c"}}\n');
  assert.equal(matchApprovedSelection(fixed,{[hash(fixed)]:entry}),null);
});
test('owned frozen import warmup is separate and cannot disappear, fail, drift or grant test permissions',()=>{
  const binding={cwd:'/owned/copy',cacheDirectory:'/owned/copy/.native-deno-cache',testFile:'actual.test.ts',
    runtime:{runner:'deno',execPath:'/installed/deno',configSha256:'a'.repeat(64),lockSha256:'b'.repeat(64)}};
  const warmup={command:nativeWarmupCommand(binding),cacheDirectory:binding.cacheDirectory,before:binding.runtime,after:binding.runtime,
    execution:{status:0,signal:null,error:null,processCleanup:{status:'drained'}}};
  validateWarmup(warmup,binding);
  assert.throws(()=>validateWarmup(null,binding),/warmup/);
  for(const change of [w=>{w.cacheDirectory='/shared/cache';},w=>{w.command.push('--allow-net');},w=>{w.execution.status=1;},
    w=>{w.after.lockSha256='c'.repeat(64);},w=>{w.before.configSha256='c'.repeat(64);},w=>{w.execution.processCleanup.status='unknown';}]) {
    const changed=structuredClone(warmup);change(changed);assert.throws(()=>validateWarmup(changed,binding),/warmup/);
  }
});
test('INSTALLED actual helper calls retain exact V8 ranges; import-only, wrong source and zero-count ranges fail',()=>{
  const helper=NATIVE_HELPERS[0];
  const f=fixture("import test from 'node:test'; import assert from 'node:assert/strict'; import {buildMainU1ReplayPlan,parseMainProofArguments} from './account-closure-full-chain.mjs'; test('actually calls both planner functions',()=>{assert.equal(buildMainU1ReplayPlan(),7);assert.equal(parseMainProofArguments(),8);});");
  try {
    fs.symlinkSync(path.join(root,'node_modules'),path.join(f.dir,'node_modules'),'dir');
    f.write(helper.file,'export function buildMainU1ReplayPlan(){return 7;}\nexport function parseMainProofArguments(){return 8;}\n');
    f.contract.helpers=[helper.file];
    const phase=f.run();
    assert.deepEqual(validateNativeCallables(phase.coverage,phase.binding,f.dir,[helper.file]),[helper.file]);
    for(const change of [r=>{r[0].result=[];},r=>{for(const report of r)for(const script of report.result)for(const fn of script.functions)for(const range of fn.ranges)range.count=0;},
      r=>{for(const report of r)for(const script of report.result)script.url=script.url.replace('account-closure-full-chain','unrelated');},
      r=>{for(const report of r)for(const script of report.result)for(const fn of script.functions)for(const range of fn.ranges)range.endOffset++;},
      r=>{for(const report of r)for(const script of report.result)for(const fn of script.functions)for(const range of fn.ranges)range.count=String(range.count);},
      r=>{for(const report of r)for(const script of report.result)for(const fn of script.functions)for(const range of fn.ranges)range.startOffset=-1;}]) {
      const raw=structuredClone(phase.coverage);change(raw);assert.throws(()=>validateNativeCallables(raw,phase.binding,f.dir,[helper.file]));
    }
  }finally{f.clean();}
});
test('import-only raw helper coverage cannot claim planner or observer execution',()=>{
  const binding={cwd:root};
  // The typed fixture-audio helper's import-only refusal runs against its own reviewed source below.
  for(const helper of NATIVE_HELPERS.filter(item=>item.file.endsWith('.mjs'))) {
    const raw=[{result:[{url:pathToFileURL(path.join(root,helper.file)).href,
      functions:[{functionName:'',isBlockCoverage:true,ranges:[{startOffset:0,endOffset:fs.readFileSync(path.join(root,helper.file),'utf8').length,count:1}]}]}]}];
    assert.throws(()=>validateNativeCallables(raw,binding,root,[helper.file]),/callable NOT RUN/);
    assert.throws(()=>validateNativeCallables([],binding,root,[helper.file]),/Missing/);
  }
});
test('SQL execution witness binds both actual consumed sources and both sides of execution',()=>{
  const binding={phaseId:randomUUID()};
  const raw={schemaVersion:1,phaseId:binding.phaseId,bindingSha256:hash(JSON.stringify(binding)),consumer:SQL_CONSUMER,
    consumed:sqlSourceBinding(root).map(item=>({...item,beforeSha256:item.sha256,afterSha256:item.sha256}))};
  assert.deepEqual(validateSqlWitness(raw,binding,root),SQL_INPUTS);
  for(const change of [r=>{r.phaseId=randomUUID();},r=>{r.bindingSha256='a'.repeat(64);},r=>{r.consumed=[];},
    r=>{r.consumed[0].sha256='0'.repeat(64);},r=>{r.consumed[1].afterSha256='0'.repeat(64);},r=>{r.consumed.reverse();}]) {
    const changed=structuredClone(raw);change(changed);assert.throws(()=>validateSqlWitness(changed,binding,root),/SQL consumption witness/);
  }
  assert.throws(()=>validateSqlWitness(null,binding,root),/SQL consumption witness/);
});
// The quality report credits a SQL file to one consumer; a second registration refused the whole report at the end of CI.
test('every registered SQL file has exactly one consumer',()=>{
  const files=SQL_CONTRACTS.flatMap(item=>item.files);
  assert.deepEqual(files.filter((file,n)=>files.indexOf(file)!==n),[]);
});
test('coaching SQL selects its actual consumer and cannot borrow billing consumption evidence',()=>{
  const coaching=SQL_CONTRACTS.find(item=>item.consumer.includes('account-coaching-expiry'));
  assert.equal(nativeTestRoute(coaching.files[0],root).consumer,coaching.consumer);
  const selected=selectExecutionContracts(root,[...SQL_INPUTS,...coaching.files,SQL_CONSUMER,coaching.consumer]);
  assert.equal(selected.length,2);
  assert.deepEqual(selected.find(item=>item.testFile===SQL_CONSUMER).sqlFiles,SQL_INPUTS);
  assert.deepEqual(selected.find(item=>item.testFile===coaching.consumer).sqlFiles,coaching.files);
  assert.deepEqual(selectExecutionContracts(root,coaching.files).map(item=>item.testFile),[coaching.consumer]);
  const binding={phaseId:randomUUID(),cwd:root,testFile:path.join(root,coaching.consumer)};
  const raw={schemaVersion:1,phaseId:binding.phaseId,bindingSha256:hash(JSON.stringify(binding)),consumer:coaching.consumer,
    consumed:sqlSourceBinding(root,coaching.consumer).map(item=>({...item,beforeSha256:item.sha256,afterSha256:item.sha256}))};
  assert.deepEqual(validateSqlWitness(raw,binding,root),coaching.files);
  for(const change of [r=>{r.consumer=SQL_CONSUMER;},r=>{r.consumed=sqlSourceBinding(root);},
    r=>{r.consumed[0].afterSha256='0'.repeat(64);},r=>{r.consumed=[];},r=>{r.phaseId=randomUUID();}]) {
    const changed=structuredClone(raw);change(changed);
    assert.throws(()=>validateSqlWitness(changed,binding,root),/SQL consumption witness/);
  }
  assert.throws(()=>sqlSourceBinding(root,'tests/unregistered.test.ts'),/Unregistered SQL consumer/);
  const native='tests/db/account-coaching-local-fence.realpg.mjs';
  assert.deepEqual(nativeTestRoute(native,root),{runner:'node-test',consumer:native});
  assert.equal(nativeTestRoute(native.replace('local-fence','unregistered-fence'),root),null);
  assert.deepEqual(selectNativeContracts(root,[native]).map(item=>item.testFile),[native]);
  // The coaching admission proof is executed too; another native script that uses node:test still is not credited by its name.
  const admission='tests/db/account-coaching-admission-realpg.mjs';
  assert.deepEqual(nativeTestRoute(admission,root),{runner:'node-test',consumer:admission});
  assert.deepEqual(selectNativeContracts(root,[admission]).map(item=>item.testFile),[admission]);
  assert.equal(nativeTestRoute('tests/db/account-recording-admission-realpg.mjs',root),null);
});
test('each CI job provisions Deno once before its own required tests or evidence',()=>{
  const require=createRequire(path.join(root,'package.json')),yaml=require('yaml');
  const workflow=yaml.parse(fs.readFileSync(path.join(root,'.github/workflows/ci.yml'),'utf8'));
  const draft=workflow.jobs['draft-checks'].steps;
  const draftSetup=draft.filter(step=>step.uses==='denoland/setup-deno@v2');
  assert.equal(draftSetup.length,1,'edge-changing and other drafts share one Deno setup');
  assert.equal(draftSetup[0].if,undefined);
  assert.equal(draftSetup[0].with['deno-version'],'v2.x');
  const draftEdge=draft.findIndex(step=>step.run==='pnpm test:edge');
  const draftBilling=draft.findIndex(step=>step.run==='pnpm test:billing-qualification');
  assert.ok(draftEdge>draft.indexOf(draftSetup[0])&&draftBilling>draftEdge);
  assert.equal(draft[draftEdge].if,"needs.scope.outputs.edge_changed == 'true'");
  assert.equal(draft[draftBilling].if,undefined);
  assert.equal(workflow.jobs['full-evidence']['runs-on'],'ubuntu-26.04');
  const steps=workflow.jobs['full-evidence'].steps;
  assert.equal(steps.filter(step=>step.uses==='denoland/setup-deno@v2'&&step.with?.['deno-version']==='v2.x').length,1);
  assert.ok(steps.findIndex(step=>step.uses==='denoland/setup-deno@v2')<steps.findIndex(step=>step.name==='Generate qualified software quality evidence'));
  const conformance=steps.findIndex(step=>step.name==='Prove owned cold Deno conformance');
  assert.ok(conformance>steps.findIndex(step=>step.uses==='denoland/setup-deno@v2'));
  assert.equal(steps[conformance].env.TEST_EFFICACY_DENO_REAL_RUNTIME,'1');
  assert.equal(steps[conformance].run,'node --test tests/unit/nativeTestExecutionEvidence.test.js');
});

test('ordinary full CI runs both Node evidence suites before writing the quality report',()=>{
  const require=createRequire(path.join(root,'package.json')),yaml=require('yaml');
  const workflow=yaml.parse(fs.readFileSync(path.join(root,'.github/workflows/ci.yml'),'utf8'));
  const steps=workflow.jobs['full-evidence'].steps;
  const matches=steps.filter(step=>step.name==='Run Node evidence contract tests');
  assert.equal(matches.length,1,'full-evidence needs one dedicated Node step');
  const [step]=matches;
  assert.equal(step.run.trim(),'node --test tests/unit/semanticEfficacySelection.test.mjs tests/unit/pythonTestExecutionEvidence.test.mjs');
  assert.equal(step.if,undefined,'required on every ordinary full-evidence run');
  assert.equal(step['continue-on-error'],undefined,'failed assertions must stop qualification');
  const python=steps.findIndex(entry=>entry.name==='Install pinned Python execution-evidence dependency');
  const writer=steps.findIndex(entry=>entry.name==='Generate qualified software quality evidence');
  assert.ok(python>=0 && python<steps.indexOf(step) && steps.indexOf(step)<writer,'after pinned setup, before the writer');
});

test('service caller provisions Deno before any live setup and the paired quality writer',()=>{
  const require=createRequire(path.join(root,'package.json')),yaml=require('yaml');
  const workflow=yaml.parse(fs.readFileSync(path.join(root,'.github/workflows/specialized-release-proofs.yml'),'utf8'));
  const steps=workflow.jobs['service-level-evidence'].steps;
  const deno=steps.findIndex(step=>step.uses==='denoland/setup-deno@v2');
  assert.equal(steps.filter(step=>step.uses==='denoland/setup-deno@v2').length,1);
  assert.equal(steps[deno].with['deno-version'],'v2.x');
  assert.equal(deno,steps.findIndex(step=>step.name==='Setup Environment')+1);
  assert.ok(deno<steps.findIndex(step=>step.name==='Setup test users'));
  assert.ok(deno<steps.findIndex(step=>String(step.run??'').includes('pnpm metrics:service-levels')));
  assert.equal(steps[deno].if,undefined);
  assert.notEqual(steps[deno]['continue-on-error'],true);
});

// Explicit conformance evidence is independent of changed-file inventory. Unit shards do
// not have Deno; full-evidence explicitly provisions it and selects this real test route.
if(process.env.TEST_EFFICACY_DENO_REAL_RUNTIME==='1') {
  test('INSTALLED Deno enforces synthetic key, missing key and all denied environment/effect boundaries',()=>{
    const f=fixture();
    const file='backend/supabase/functions/get-ai-suggestions/index.test.ts';
    fs.symlinkSync(path.join(root,'node_modules'),path.join(f.dir,'node_modules'),'dir');
    for(const entry of ['backend/supabase/functions/deno.json','backend/supabase/functions/deno.lock'])f.write(entry,fs.readFileSync(path.join(root,entry)));
    const source=`Deno.test('synthetic key and denied boundaries',async()=>{
      if(Deno.env.get('GEMINI_API_KEY')!==undefined)throw Error('inherited key');
      Deno.env.set('GEMINI_API_KEY','test-key');
      if(Deno.env.get('GEMINI_API_KEY')!=='test-key')throw Error('wrong synthetic key');
      Deno.env.delete('GEMINI_API_KEY');
      if(Deno.env.get('GEMINI_API_KEY')!==undefined)throw Error('missing key reinjected');
      async function denied(effect:()=>unknown){let blocked=false;try{await effect();}catch(error){blocked=error instanceof Deno.errors.NotCapable;}if(!blocked)throw Error('permission broadened');}
      await denied(()=>globalThis.Deno.env.get('OTHER_SECRET'));
      await denied(()=>globalThis.Deno.env.toObject());
      await denied(()=>fetch('https://example.invalid'));
      await denied(()=>Deno.readTextFile('/unreachable'));
      await denied(()=>Deno.writeTextFile('/unreachable','x'));
      await denied(()=>new Deno.Command(${JSON.stringify(process.execPath)}).output());
    });`;
    f.write(file,source);
    const children=nativeChildTracker(drainOwnedPhase),runtime=nativeRuntime(f.dir,'deno');
    try {
      // This deliberately synthetic file is NOT an admitted producer source. Here
      // we test the real Deno permission flags independently of product receipts.
      const binding={runtime,testFile:file,cwd:f.dir},environment=nativeEnvironment(f.dir,{GEMINI_API_KEY:'inherited-sentinel',OTHER_SECRET:'sentinel'});
      environment.DENO_DIR=path.join(f.dir,'.owned-cache');fs.mkdirSync(environment.DENO_DIR);
      for(const command of [nativeWarmupCommand(binding),nativeCommand(binding)]) {
        const {result}=children.run(command,{cwd:f.dir,env:environment,timeout:60000,killSignal:'SIGKILL',detached:true,encoding:'utf8'});
        assert.equal(result.status,0,result.stderr);
        if(!command.includes('--no-run'))assert.equal(parseDenoJunit(result.stdout,binding,f.dir).assertions,1);
      }
      assert.throws(()=>produceNativePhase({root:f.dir,cwd:f.dir,contract:{testFile:file,runner:'deno',helpers:[]},
        provenance,inputSha256,runId,sourceCopyCommit:'e'.repeat(40),environment:{},children}),/Synthetic-key test\/import profile/);
    }finally{children.assertDrained(f.dir);f.clean();}
  });
  test('INSTALLED fixed coaching closure rejects indirect/aliased/imported unapproved setters and forged profile receipts',()=>{
    const f=fixture(),file='backend/supabase/functions/get-ai-suggestions/index.test.ts';
    const files=[...new Set([...dependencyPaths(root,file),'package.json','pnpm-lock.yaml',
      'backend/supabase/functions/deno.json','backend/supabase/functions/deno.lock'])].sort();
    for(const entry of files)f.write(entry,fs.readFileSync(path.join(root,entry)));
    const provenance=executionContext(root,{...process.env,SOFTWARE_QUALITY_INVOCATION:randomUUID()});
    const sourceManifest=files.map(file=>({file,sha256:hash(fs.readFileSync(path.join(root,file)))}));
    const inputSha256=hash(JSON.stringify(sourceManifest)),runId=randomUUID();
    const sourceCopyCommit=initializeCopyRepository(f.dir,testEnvironment(f.dir,null,''));
    fs.symlinkSync(path.join(root,'node_modules'),path.join(f.dir,'node_modules'),'dir');
    const artifact=path.join(root,'artifacts/metrics/native-coaching-policy-conformance.json');
    fs.rmSync(artifact,{force:true});
    const contract={testFile:file,runner:'deno',helpers:[]},children=nativeChildTracker(drainOwnedPhase);
    const execute=()=>produceNativePhase({root:f.dir,cwd:f.dir,contract,provenance,inputSha256,runId,
      sourceCopyCommit,environment:{GEMINI_API_KEY:'inherited-sentinel'},children});
    let phase;
    try {
      phase=execute();
      assert.ok(validateNativePhase(phase,{root:f.dir,provenance,inputSha256,runId,contract}).counts.assertions>100);
      for(const change of [
        p=>{p.binding.permissionPolicy.environment.names.push('OTHER_SECRET');},
        p=>{p.binding.permissionPolicy.environment.syntheticValue='other';},
        p=>{p.binding.permissionPolicy.environment.inherit=true;},
        p=>{p.binding.permissionPolicy.environment.reinject=true;},
        p=>{p.binding.syntheticSource.files[file]='0'.repeat(64);},
        p=>{p.binding.command=p.binding.command.map(arg=>arg==='--allow-env=GEMINI_API_KEY'?'--allow-env':arg);},
        p=>{p.binding.permissionPolicy.environment.names=[];p.binding.command=p.binding.command.map(arg=>arg==='--allow-env=GEMINI_API_KEY'?'--deny-env':arg);},
        p=>{p.warmup.command=p.warmup.command.map(arg=>arg==='--deny-env'?'--allow-env=GEMINI_API_KEY':arg);},
        p=>{p.binding.testFile=file.replace('index.test.ts','other.test.ts');p.binding.permissionPolicy=nativeDenoPolicy(p.binding.testFile);p.binding.command=nativeCommand(p.binding);},
      ]) {
        const changed=structuredClone(phase);change(changed);
        assert.throws(()=>validateNativePhase(changed,{root:f.dir,provenance,inputSha256,runId,contract}));
      }
      const source=fs.readFileSync(path.join(root,file),'utf8');
      const helper='backend/supabase/functions/get-ai-suggestions/index.ts',originalHelper=fs.readFileSync(path.join(root,helper),'utf8');
      for(const [changedFile,changed] of [
        [file,source+"\nglobalThis.Deno.env.set('GEMINI_API_KEY','unapproved-value');\n"],
        [file,source+"\nconst setter=Deno.env.set;setter('GEMINI_API_KEY','unapproved-value');\n"],
        [helper,originalHelper+"\nglobalThis.Deno.env.set('GEMINI_API_KEY','unapproved-value');\n"],
      ]) {
        f.write(changedFile,changed);assert.throws(execute,/Synthetic-key test\/import profile/);
        f.write(changedFile,fs.readFileSync(path.join(root,changedFile)));
      }
      assert.deepEqual(sourceIdentity(root),{commit:provenance.commit,tree:provenance.tree,snapshotSha256:provenance.snapshotSha256});
    }finally{children.assertDrained(f.dir);f.clean();}
    fs.mkdirSync(path.dirname(artifact),{recursive:true});fs.writeFileSync(artifact,JSON.stringify({status:'PASS',phase,
      scope:'actual frozen unchanged-main coaching mocks, not provider/Production proof',provenance,sourceManifest,
      copyCleanup:'REMOVED_AFTER_VERIFIED_DRAINS'},null,2)+'\n');
  });
  test('INSTALLED cold Deno executes the unchanged main CORS suite with frozen imports and no effect permissions',()=>{
    const entry='backend/supabase/functions/_shared/cors.test.ts';
    const files=[...new Set([...dependencyPaths(root,entry),NATIVE_REPORTER,'package.json','pnpm-lock.yaml',
      'backend/supabase/functions/deno.json','backend/supabase/functions/deno.lock'])].sort();
    const output=path.join(root,'artifacts/metrics/native-deno-conformance.json');
    fs.rmSync(output,{force:true});
    const provenance=executionContext(root,{...process.env,SOFTWARE_QUALITY_INVOCATION:randomUUID()});
    const sourceManifest=files.map(file=>({file,sha256:hash(fs.readFileSync(path.join(root,file)))}));
    const copy=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'cold-deno-conformance-')));
    const children=nativeChildTracker(drainOwnedPhase);
    const result={schemaVersion:1,scope:'explicit unchanged-main Deno conformance, not changed-file/native-database/live acceptance',
      provenance,entry,sourceManifest,startedUtc:new Date().toISOString()};
    let failure;
    try {
      for(const item of sourceManifest) {
        const target=path.join(copy,item.file);fs.mkdirSync(path.dirname(target),{recursive:true});
        fs.copyFileSync(path.join(root,item.file),target);assert.equal(hash(fs.readFileSync(target)),item.sha256);
      }
      const environment=testEnvironment(copy,null,'');
      const sourceCopyCommit=initializeCopyRepository(copy,environment);
      fs.symlinkSync(path.join(root,'node_modules'),path.join(copy,'node_modules'),'dir');
      const inputSha256=hash(JSON.stringify(sourceManifest.map(item=>[item.file,item.sha256])));
      const contract={testFile:entry,runner:'deno',helpers:[]},runId=randomUUID();
      result.phase=produceNativePhase({root:copy,cwd:copy,contract,provenance,inputSha256,sourceCopyCommit,runId,environment,children});
      result.observed=validateNativePhase(result.phase,{root,provenance,inputSha256,runId,contract}).counts;
      assert.ok(result.observed.assertions>0);
      for(const item of sourceManifest) {
        assert.equal(hash(fs.readFileSync(path.join(copy,item.file))),item.sha256);
        assert.equal(hash(fs.readFileSync(path.join(root,item.file))),item.sha256);
      }
      assert.deepEqual(sourceIdentity(root),{commit:provenance.commit,tree:provenance.tree,snapshotSha256:provenance.snapshotSha256});
    }catch(error){failure=error;result.error=error.message;result.diagnostics=error.diagnostics??null;}
    try {
      children.assertDrained(copy);cleanupOwnedCopy(copy,failure);result.copyCleanup='REMOVED_AFTER_VERIFIED_DRAINS';
    }catch(error){failure=error;result.copyCleanup='RETAINED';result.retainedCopy=copy;result.error=error.message;}
    result.status=failure?'FAIL':'PASS';result.finishedUtc=new Date().toISOString();
    fs.mkdirSync(path.dirname(output),{recursive:true});fs.writeFileSync(output,JSON.stringify(result,null,2)+'\n');
    if(failure)throw failure;
  });
  test('INSTALLED #1937 billing qualification suite executes natively under its pinned profile; widened permissions are refused',()=>{
    const tests=['scripts/billing-qualification/pglite_supabase.test.ts',BILLING_RUNNER_TEST];
    const probe='scripts/billing-qualification/permission-boundary.test.ts';
    const files=[...new Set([...tests.flatMap(entry=>[...dependencyPaths(root,entry)]),NATIVE_REPORTER,'package.json','pnpm-lock.yaml',
      'backend/supabase/functions/deno.json','backend/supabase/functions/deno.lock',
      BILLING_DENO_PROFILE.config,BILLING_DENO_PROFILE.lock,...BILLING_DENO_PROFILE.sqlReads])].sort();
    const output=path.join(root,'artifacts/metrics/native-billing-qualification-conformance.json');
    fs.rmSync(output,{force:true});
    const provenance=executionContext(root,{...process.env,SOFTWARE_QUALITY_INVOCATION:randomUUID()});
    const sourceManifest=files.map(file=>({file,sha256:hash(fs.readFileSync(path.join(root,file)))}));
    const copy=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'cold-billing-conformance-')));
    const children=nativeChildTracker(drainOwnedPhase);
    const result={schemaVersion:1,scope:'real billing qualification suite under the pinned native profile (hosted CI is its first native run); not Stripe, live or production proof',
      provenance,tests,sourceManifest,startedUtc:new Date().toISOString(),phases:[]};
    let failure;
    try {
      for(const item of sourceManifest) {
        const target=path.join(copy,item.file);fs.mkdirSync(path.dirname(target),{recursive:true});
        fs.copyFileSync(path.join(root,item.file),target);assert.equal(hash(fs.readFileSync(target)),item.sha256);
      }
      // Boundary probe, executed only in this owned copy: the allow-listed SQL is readable; anything else is not.
      fs.writeFileSync(path.join(copy,probe),`Deno.test('billing profile boundaries',async()=>{
        if(!Deno.readTextFileSync(${JSON.stringify(BILLING_DENO_PROFILE.sqlReads[0])}).length)throw Error('allowed SQL unreadable');
        async function denied(effect:()=>unknown){let blocked=false;try{await effect();}catch(error){blocked=error instanceof Deno.errors.NotCapable;}if(!blocked)throw Error('permission broadened');}
        await denied(()=>Deno.readTextFile('package.json'));
        await denied(()=>Deno.readTextFile(${JSON.stringify(BILLING_DENO_PROFILE.config)}));
        await denied(()=>Deno.env.toObject());
        await denied(()=>fetch('https://example.invalid'));
        await denied(()=>Deno.writeTextFile(${JSON.stringify(BILLING_DENO_PROFILE.sqlReads[0])},'x'));
        await denied(()=>new Deno.Command(${JSON.stringify(process.execPath)}).output());
      });\n`);
      const environment=testEnvironment(copy,null,'');
      const sourceCopyCommit=initializeCopyRepository(copy,environment);
      fs.symlinkSync(path.join(root,'node_modules'),path.join(copy,'node_modules'),'dir');
      const inputSha256=hash(JSON.stringify(sourceManifest.map(item=>[item.file,item.sha256])));
      for(const testFile of [probe,...tests]) {
        const contract={testFile,runner:'deno',helpers:[]},runId=randomUUID();
        const phase=produceNativePhase({root:copy,cwd:copy,contract,provenance,inputSha256,sourceCopyCommit,runId,
          environment:{...environment,STRIPE_SECRET_KEY:'inherited-sentinel'},children});
        const validationRoot=testFile===probe?copy:root;
        const observed=validateNativePhase(phase,{root:validationRoot,provenance,inputSha256,runId,contract}).counts;
        assert.ok(observed.assertions>0);
        result.phases.push({testFile,observed,command:phase.binding.command,dependencyPin:phase.binding.dependencyPin});
        if(testFile!==BILLING_RUNNER_TEST)continue;
        for(const change of [
          p=>{p.binding.command=p.binding.command.map(arg=>arg.startsWith('--allow-read=')?'--allow-read':arg);},
          p=>{p.binding.command=p.binding.command.map(arg=>arg.startsWith('--allow-read=')?`${arg},package.json`:arg);},
          p=>{p.binding.command=p.binding.command.map(arg=>arg==='--deny-net'?'--allow-net':arg);},
          p=>{p.binding.command=p.binding.command.map(arg=>arg==='--deny-env'?'--allow-env':arg);},
          p=>{p.binding.command=p.binding.command.map(arg=>arg==='--deny-write'?'--allow-write':arg);},
          p=>{p.binding.command=p.binding.command.filter(arg=>arg!=='--cached-only');},
          p=>{p.binding.command=p.binding.command.filter(arg=>arg!=='--frozen');},
          p=>{p.binding.permissionPolicy.read.allow.push('.');},
          p=>{p.binding.permissionPolicy.network='allowed';},
          p=>{p.binding.dependencyPin.lockSha256='0'.repeat(64);},
          p=>{p.binding.dependencyPin.imports.push('npm:left-pad@1');},
          p=>{delete p.binding.dependencyPin;},
          p=>{p.warmup.command=p.warmup.command.map(arg=>arg==='--deny-read'?`--allow-read=${billingReads().join(',')}`:arg);},
        ]) {
          const changed=structuredClone(phase);change(changed);
          assert.throws(()=>validateNativePhase(changed,{root,provenance,inputSha256,runId,contract}));
        }
      }
      for(const item of sourceManifest) {
        assert.equal(hash(fs.readFileSync(path.join(copy,item.file))),item.sha256);
        assert.equal(hash(fs.readFileSync(path.join(root,item.file))),item.sha256);
      }
      assert.deepEqual(sourceIdentity(root),{commit:provenance.commit,tree:provenance.tree,snapshotSha256:provenance.snapshotSha256});
    }catch(error){failure=error;result.error=error.message;result.diagnostics=error.diagnostics??null;}
    try {
      children.assertDrained(copy);cleanupOwnedCopy(copy,failure);result.copyCleanup='REMOVED_AFTER_VERIFIED_DRAINS';
    }catch(error){failure=error;result.copyCleanup='RETAINED';result.retainedCopy=copy;result.error=error.message;}
    result.status=failure?'FAIL':'PASS';result.finishedUtc=new Date().toISOString();
    fs.mkdirSync(path.dirname(output),{recursive:true});fs.writeFileSync(output,JSON.stringify(result,null,2)+'\n');
    if(failure)throw failure;
  });
}

function packageFixture(files) {
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'native-package-route-')));
  for(const [file,source] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir,file)),{recursive:true});fs.writeFileSync(path.join(dir,file),source);
  }
  return {dir,clean:()=>fs.rmSync(dir,{recursive:true,force:true})};
}
const nodeTestCjs="const test=require('node:test');const assert=require('node:assert/strict');test('package control',()=>assert.equal(2+3,5));";

test('cloud-test package node:test .test.cjs routes to native node-test; other .cjs stays unrouted',()=>{
  const f=packageFixture({
    'tools/cloud-test/harness/bundle/selftest/guard-core.test.cjs':nodeTestCjs,
    'tools/cloud-test/harness/bundle/selftest/no-runner.test.cjs':"const assert=require('assert');assert.equal(1,1);",
    'tests/unit/outside-package.test.cjs':nodeTestCjs,
  });
  try {
    assert.equal(nativeTestRoute('tools/cloud-test/harness/bundle/selftest/guard-core.test.cjs',f.dir)?.runner,'node-test');
    assert.equal(executionRoute('tools/cloud-test/harness/bundle/selftest/guard-core.test.cjs',f.dir)?.runner,'node-test');
    // A file that never imports node:test has no actual runner: it must stay UNCOVERED, never default-pass.
    assert.equal(nativeTestRoute('tools/cloud-test/harness/bundle/selftest/no-runner.test.cjs',f.dir),null);
    assert.equal(executionRoute('tools/cloud-test/harness/bundle/selftest/no-runner.test.cjs',f.dir),null);
    // The new route is the reviewed package only, not every .cjs in the repository.
    assert.equal(nativeTestRoute('tests/unit/outside-package.test.cjs',f.dir),null);
  } finally {f.clean();}
});

test('native contracts beyond eight run as deterministic batches of eight with a fixed total ceiling',()=>{
  const files=Object.fromEntries(Array.from({length:9},(_,n)=>[`tools/cloud-test/tests/p${String(n).padStart(2,'0')}.test.cjs`,nodeTestCjs]));
  const f=packageFixture(files);
  try {
    const contracts=selectNativeContracts(f.dir,Object.keys(files).reverse());
    assert.equal(contracts.length,9);
    assert.deepEqual(contracts.map(item=>item.testFile),Object.keys(files));
    assert.deepEqual(contracts.map(item=>item.batch),[0,0,0,0,0,0,0,0,1]);
    for(let batch=0;batch<=1;batch++)assert.ok(contracts.filter(item=>item.batch===batch).length<=8);
  } finally {f.clean();}
  const many=Object.fromEntries(Array.from({length:65},(_,n)=>[`tools/cloud-test/tests/q${String(n).padStart(2,'0')}.test.cjs`,nodeTestCjs]));
  const g=packageFixture(many);
  try {
    assert.throws(()=>selectNativeContracts(g.dir,Object.keys(many)),/NOT RUN: native execution exceeds 8 batches of 8 files/);
  } finally {g.clean();}
});

test('a complete 43-contract package selection fits six batches without trimming, and 64 is the inclusive ceiling',()=>{
  for(const [count,batches] of [[43,6],[64,8]]) {
    const files=Object.fromEntries(Array.from({length:count},(_,n)=>[`tools/cloud-test/harness/bundle/selftest/s${String(n).padStart(2,'0')}.test.cjs`,nodeTestCjs]));
    const f=packageFixture(files);
    try {
      const contracts=selectNativeContracts(f.dir,Object.keys(files));
      // Every selected file is present exactly once: nothing is trimmed to fit the budget.
      assert.deepEqual(contracts.map(item=>item.testFile),Object.keys(files).sort());
      assert.equal(new Set(contracts.map(item=>item.batch)).size,batches);
      for(let batch=0;batch<batches;batch++)assert.ok(contracts.filter(item=>item.batch===batch).length<=8);
    } finally {f.clean();}
  }
});

test('a native phase bound to another batch is refused even when its execution passed',()=>{
  const f=fixture();
  try {
    const contract={...f.contract,batch:0};
    const phase=produceNativePhase({root:f.dir,cwd:f.dir,contract,provenance,inputSha256,runId,sourceCopyCommit:'e'.repeat(40),
      environment:testEnvironment(f.dir,null,''),drain:drainOwnedPhase});
    assert.doesNotThrow(()=>validateNativePhase(phase,{root:f.dir,provenance,inputSha256,runId,contract}));
    assert.throws(()=>validateNativePhase(phase,{root:f.dir,provenance,inputSha256,runId,contract:{...contract,batch:1}}),/Wrong native source/);
    const moved=structuredClone(phase);moved.binding.batch=1;
    assert.throws(()=>validateNativePhase(moved,{root:f.dir,provenance,inputSha256,runId,contract}),/Wrong native source/);
  } finally {f.clean();}
});

test('batch reconciliation requires every batch once with exactly its contracts',()=>{
  const files=Object.fromEntries(Array.from({length:17},(_,n)=>[`tools/cloud-test/tests/r${String(n).padStart(2,'0')}.test.cjs`,nodeTestCjs]));
  const f=packageFixture(files);
  try {
    const contracts=selectNativeContracts(f.dir,Object.keys(files));
    const receipts=[0,1,2].map(index=>({batch:executionBatchIdentity(contracts,index),
      tests:contracts.filter(item=>item.batch===index).map(item=>({testFile:item.testFile}))}));
    assert.deepEqual(receipts.map(item=>item.tests.length),[8,8,1]);
    assert.doesNotThrow(()=>reconcileExecutionBatches(receipts,contracts,'native'));
    for(const [name,change,pattern] of [
      ['missing batch',r=>r.pop(),/batch inventory/],
      ['extra batch',r=>r.push(structuredClone(r[2])),/batch inventory/],
      ['batches reordered',r=>r.reverse(),/batch identity/],
      ['missing contract',r=>r[1].tests.pop(),/Missing, extra or duplicate native contracts in batch 1/],
      ['duplicate contract',r=>r[2].tests.push(r[2].tests[0]),/batch 2/],
      ['contract moved between batches',r=>r[2].tests.push(r[1].tests.pop()),/batch 1/],
      ['contract absent from selection',r=>{r[0].tests[0]={testFile:'tools/cloud-test/tests/unselected.test.cjs'};},/batch 0/],
      ['wrong selection digest',r=>{r[0].batch.selectionSha256='0'.repeat(64);},/batch identity/],
      ['wrong batch size',r=>{r[0].batch.size=9;},/batch identity/],
    ]) {
      const changed=structuredClone(receipts);change(changed);
      assert.throws(()=>reconcileExecutionBatches(changed,contracts,'native'),pattern,name);
    }
    // An empty selection still needs exactly one not-applicable receipt; zero receipts are refused.
    assert.throws(()=>reconcileExecutionBatches([],[],'native'),/batch inventory/);
    assert.doesNotThrow(()=>reconcileExecutionBatches([{batch:executionBatchIdentity([],0),tests:[]}],[],'native'));
  } finally {f.clean();}
});

test('r15 proof control requires an exact phase-owned 15-case inventory',()=>{
  const directory=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'proof-cases-'))),cases=path.join(directory,'cases');
  fs.mkdirSync(cases);
  for(let n=1;n<=15;n++)fs.writeFileSync(path.join(cases,`AHT-${String(n).padStart(2,'0')}.json`),JSON.stringify({caseId:n}));
  const contract={testFile:PROOF_CASES_TEST},generator=path.join(directory,'generator.py'),request=path.join(directory,'request.json');
  fs.writeFileSync(generator,'reviewed generator v1');fs.writeFileSync(request,'reviewed request v1');
  const files=Array.from({length:15},(_,n)=>{const name=`AHT-${String(n+1).padStart(2,'0')}.json`;
    return {name,sha256:hash(fs.readFileSync(path.join(cases,name)))};});
  const generate=()=>({sources:[{file:'generator.py',sha256:hash(fs.readFileSync(generator))},
    {file:'request.json',sha256:hash(fs.readFileSync(request))}],files}),options={generate},environment={CT_PROOF_CASES_DIR:directory};
  try {
    const binding=proofCasesBinding(contract,environment,directory,options);
    assert.equal(binding.files.length,15);assert.equal(binding.directory,directory);
    const phase=phaseProofCasesBinding(contract,environment,randomUUID(),directory,options);
    assert.equal(phase.files.length,15);assert.equal(phase.sourceDirectory,directory);assert.notEqual(phase.directory,directory);
    assert.deepEqual(validatePhaseProofCases(contract,phase,directory,environment,options),phase);
    fs.writeFileSync(path.join(phase.directory,'cases','AHT-01.json'),'changed');
    assert.throws(()=>validatePhaseProofCases(contract,phase,directory,environment,options),/differ/);
    fs.writeFileSync(path.join(phase.directory,'cases','AHT-01.json'),fs.readFileSync(path.join(cases,'AHT-01.json')));
    fs.writeFileSync(generator,'stale generator');
    assert.throws(()=>validatePhaseProofCases(contract,phase,directory,environment,options),/binding/);
    fs.writeFileSync(generator,'reviewed generator v1');fs.writeFileSync(request,'substituted request');
    assert.throws(()=>validatePhaseProofCases(contract,phase,directory,environment,options),/binding/);
    fs.writeFileSync(request,'reviewed request v1');
    fs.rmSync(phase.directory,{recursive:true,force:true});
    assert.equal(proofCasesBinding({testFile:'tools/cloud-test/tests/other.test.cjs'},{}),null);
    assert.throws(()=>proofCasesBinding(contract,{}),/CT_PROOF_CASES_DIR/);
    fs.writeFileSync(path.join(cases,'unexpected.json'),'{}');
    assert.throws(()=>proofCasesBinding(contract,environment,directory,options),/inventory/);
    fs.rmSync(path.join(cases,'unexpected.json'));
    fs.writeFileSync(path.join(cases,'AHT-02.json'),'arbitrary caller source');
    assert.throws(()=>proofCasesBinding(contract,environment,directory,options),/independent generation/);
    fs.writeFileSync(path.join(cases,'AHT-02.json'),JSON.stringify({caseId:2}));
    const first=path.join(cases,'AHT-01.json'),outside=path.join(directory,'outside.json');
    fs.renameSync(first,outside);fs.symlinkSync(outside,first);
    assert.throws(()=>proofCasesBinding(contract,environment,directory,options),/Aliased proof-case/);
  } finally {fs.rmSync(directory,{recursive:true,force:true});}
});

test('default proof generation owns both children and deletes inputs only after verified drains',()=>{
  const calls=[];let retained;
  const children={
    run(command,options) {
      calls.push({command,options});
      if(calls.length===1)return {result:{status:0,signal:null,error:null,stderr:'',stdout:JSON.stringify({
        path:command[0],version:'3.12.0',sha256:hash(fs.readFileSync(command[0]))})}};
      const output=command[command.indexOf('--out')+1],cases=path.join(output,'cases');fs.mkdirSync(cases,{recursive:true});
      for(let n=1;n<=15;n++)fs.writeFileSync(path.join(cases,`AHT-${String(n).padStart(2,'0')}.json`),JSON.stringify({caseId:n}));
      return {result:{status:0,signal:null,error:null,stdout:'',stderr:''}};
    },
    assertDrained(directory){retained=directory;assert.ok(fs.existsSync(directory));},
  };
  const result=generatedProofCases(root,{CT_EXISTING_PDFJS_DIR:root},{children});
  assert.equal(result.files.length,15);assert.equal(calls.length,2);
  assert.ok(calls.every(call=>call.options.detached===true&&call.options.killSignal==='SIGKILL'));
  assert.ok(calls.every(call=>call.command.includes('-B')));
  assert.ok(result.command.includes('-B'));
  assert.ok(!fs.existsSync(retained),'verified proof-generation inputs are removed after both drains');
});

test('proof generation ignores Python bytecode churn but binds reviewed source changes',()=>{
  const copy=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'proof-generation-sources-')));
  const write=(file,bytes='reviewed source')=>{const target=path.join(copy,file);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,bytes);};
  for(const file of ['tools/cloud-test/scripts/proof_prep_cases.py','tools/cloud-test/scripts/install_pdfjs.py',
    'tools/cloud-test/scripts/_netguard.py','tools/cloud-test/scripts/run_env.py','tools/cloud-test/config/test-config.v1.json',
    'tools/cloud-test/tests/fixtures/full-request.json','tools/cloud-test/tests/fixtures/plan-facts.PLACEHOLDER.json',
    'tools/cloud-test/harness/reviewed.py','tools/cloud-test/harness-adapter/reviewed.py'])write(file);
  const generate=()=>{
    let call=0;
    const children={
      run(command) {
        if(call++===0)return {result:{status:0,signal:null,error:null,stderr:'',stdout:JSON.stringify({
          path:command[0],version:'3.12.0',sha256:hash(fs.readFileSync(command[0]))})}};
        const output=command[command.indexOf('--out')+1],cases=path.join(output,'cases');fs.mkdirSync(cases,{recursive:true});
        for(let n=1;n<=15;n++)fs.writeFileSync(path.join(cases,`AHT-${String(n).padStart(2,'0')}.json`),JSON.stringify({caseId:n}));
        return {result:{status:0,signal:null,error:null,stdout:'',stderr:''}};
      },
      assertDrained(){},
    };
    return generatedProofCases(copy,{CT_EXISTING_PDFJS_DIR:copy},{children});
  };
  try {
    write('tools/cloud-test/harness-adapter/__pycache__/reviewed.py','bound source inside cache directory');
    const initial=generate();
    write('tools/cloud-test/harness-adapter/__pycache__/reviewed.cpython-312.pyc','first cache bytes');
    const cached=generate();
    assert.deepEqual(cached.sources,initial.sources);
    assert.equal(cached.sources.some(item=>item.file.endsWith('/__pycache__/reviewed.py')),true);
    assert.equal(cached.sources.some(item=>item.file.endsWith('.pyc')),false);
    write('tools/cloud-test/harness-adapter/__pycache__/reviewed.cpython-312.pyc','changed cache bytes');
    assert.deepEqual(generate().sources,initial.sources);
    write('tools/cloud-test/harness-adapter/__pycache__/reviewed.py','changed bound source inside cache directory');
    assert.notDeepEqual(generate().sources,initial.sources);
    write('tools/cloud-test/harness-adapter/__pycache__/reviewed.py','bound source inside cache directory');
    write('tools/cloud-test/harness-adapter/reviewed.py','changed reviewed source');
    assert.notDeepEqual(generate().sources,initial.sources);
    write('tools/cloud-test/harness/new-reviewed.py','added reviewed source');
    assert.notDeepEqual(generate().sources,initial.sources);
  } finally {fs.rmSync(copy,{recursive:true,force:true});}
});

test('proof-generation timeout with an undrained descendant retains its owned inputs',()=>{
  const children=nativeChildTracker(()=>{throw new Error('controlled descendant remains');},{spawn:()=>({
    pid:987654,status:null,signal:'SIGKILL',error:Object.assign(new Error('controlled timeout'),{code:'ETIMEDOUT'}),stdout:'',stderr:''})});
  let retained;
  try {
    assert.throws(()=>generatedProofCases(root,{CT_EXISTING_PDFJS_DIR:root},{children,identityTimeoutMs:1}),error=>{
      retained=error.retainedCopy;assert.match(error.message,/cleanup unverified/);return true;
    });
    assert.ok(retained&&fs.existsSync(retained),'unverified descendant ownership must retain the generated-input directory');
  } finally {if(retained)fs.rmSync(retained,{recursive:true,force:true});}
});

test('a script-only change to a registered native helper outside tests/ selects its consumer through the real changed-evidence filter',()=>{
  // #1787: the route was registered, but changedEvidencePaths dropped tools/cloud-test/scripts/*.cjs before routing, so CI never saw it.
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'native-helper-diff-'));
  try {
    const git=(...args)=>execFileSync('git',['-C',dir,'-c','user.name=t','-c','user.email=t@example.invalid',...args],{encoding:'utf8'}).trim();
    const helper='tools/cloud-test/scripts/prerequisite_preflight.cjs',plain='tools/cloud-test/scripts/other_script.cjs';
    git('init','-q');
    for(const file of [helper,plain]){fs.mkdirSync(path.join(dir,path.dirname(file)),{recursive:true});fs.writeFileSync(path.join(dir,file),'one\n');}
    git('add','-A');git('commit','-q','-m','base');const base=git('rev-parse','HEAD');
    for(const file of [helper,plain])fs.writeFileSync(path.join(dir,file),'two\n');
    git('commit','-q','-am','script-only change');
    const files=changedEvidencePaths(dir,base);
    assert.deepEqual(files,[helper],'only the registered helper becomes evidence input');
    const [contract,...rest]=selectNativeContracts(root,files);
    assert.equal(rest.length,0);
    assert.equal(contract.testFile,'tools/cloud-test/tests/prerequisite-preflight.test.cjs');
    assert.deepEqual(contract.helpers,[helper]);
    assert.equal(executionRoute(helper,root).runner,'node-test-helper');
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
