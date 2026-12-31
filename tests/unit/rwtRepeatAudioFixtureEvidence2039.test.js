import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {registeredHelper} from '../../scripts/lib/helperExecutionEvidence.mjs';
import {runVitestExecution,dependencyPaths} from '../../scripts/run-test-efficacy.mjs';
import {executionContext, validateVitestExecution, registeredFixture, fixtureSourceBinding, validateFixtureWitness} from '../../scripts/lib/testExecutionEvidence.mjs';
import {TEST_EFFICACY_CONTRACTS} from '../../scripts/lib/softwareQualityEvidenceQualification.mjs';
const {test: frameworkTest} = process.env.NODE_TEST_CONTEXT ? await import('node:test') : await import('vitest');
const test = (name, run) => process.env.NODE_TEST_CONTEXT
  ? frameworkTest(name, {timeout:120_000}, run) : frameworkTest(name, run, 120_000);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
// The INSTALLED gate run needs a registered helper in the copied tree; unrelated registry entries may move.
const contract = registeredHelper('tests/live/helpers/rwtMarkerObserver.ts');
assert.ok(contract, 'Synthetic fixture requires the registered rwtMarkerObserver helper');

function fixture() {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'helper-evidence-')));
  const write = (name, content) => {fs.mkdirSync(path.dirname(path.join(directory,name)),{recursive:true}); fs.writeFileSync(path.join(directory,name),content);};
  const files = ['scripts/lib/helperExecutionEvidence.mjs','scripts/lib/sourceContractEvidence.mjs','scripts/lib/workflowConsolidationSourceEvidence.mjs','scripts/efficacy-helper-vitest.config.mjs',
    'scripts/lib/testExecutionEvidence.mjs','scripts/j1d-smoke/ciEvidence.mjs','scripts/j1d-smoke/smokeEvidence.mjs','scripts/lib/nativeTestExecutionEvidence.mjs','scripts/lib/nativeEvidenceHandoff.mjs','scripts/lib/pythonTestExecutionEvidence.mjs','scripts/lib/python-unittest-reporter.py','scripts/lib/playwrightExecutionEvidence.mjs','scripts/lib/softwareQualityEvidenceQualification.mjs',
    'scripts/run-test-efficacy.mjs','scripts/efficacy-reporter.mjs','scripts/write-software-quality-evidence.mjs','scripts/coverage-thresholds.mjs',
    'pnpm-lock.yaml','package.json',...dependencyPaths(root,TEST_EFFICACY_CONTRACTS[0].testFile)];
  for (const file of files) write(file,fs.readFileSync(path.join(root,file)));
  write('.gitignore','node_modules\ntest-results/\nproduct_release/evidence/\n');
  write('frontend/vitest.config.mjs',`export default {test:{environment:'node',include:['tests/unit/**/*.test.ts'],pool:'forks',maxWorkers:1,minWorkers:1}};\n`);
  write(contract.helperFile,contract.callables.map(name=>`export function ${name}(a = 2, b = 3) { return a + b; }`).join('\n')+'\n');
  write(contract.testFile,`import {test,expect} from 'vitest';\nimport {${contract.callables.join(',')}} from '../live/helpers/rwtMarkerObserver';\n`
    +contract.callables.map(name=>`test('${name} computes the independently expected sum',()=>expect(${name}(2,3)).toBe(5));`).join('\n')+'\n');
  fs.symlinkSync(path.join(root,'node_modules'),path.join(directory,'node_modules'),'dir');
  const git = args => execFileSync('git',args,{cwd:directory,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  git(['init']);git(['add','.']);git(['-c','user.name=Helper fixture','-c','user.email=helper@example.invalid','commit','--no-gpg-sign','-m','fixture']);
  return {directory,write,git,clean:()=>fs.rmSync(directory,{recursive:true,force:true})};
}



{
  test('INSTALLED repeat recording fixture uses actual readers and refuses forged or stale witnesses',()=>{
    const f=fixture();
    const file='tests/fixtures/rwt/focus_points_partial_repeat_tts.wav';
    const selected=registeredFixture(file);
    try {
      // The journey helper's import graph uses the repository's @ and @shared aliases (frontend/tsconfig.json).
      f.write('frontend/vitest.config.mjs',`import path from 'node:path';\nconst root=path.resolve(import.meta.dirname,'..');\n`
        +`export default {resolve:{alias:[{find:/^@shared\\/(.*)$/,replacement:path.join(root,'backend/supabase/functions/_shared/$1')},`
        +`{find:/^@\\/(.*)$/,replacement:path.join(root,'frontend/src/$1')}]},`
        +`test:{environment:'node',include:['tests/unit/**/*.test.ts'],pool:'forks',maxWorkers:1,minWorkers:1}};\n`);
      for(const name of [...dependencyPaths(root,selected.testFile),...selected.readers.map(reader=>reader.file),
        // Read at runtime by the journey helper's coaching imports, not by import edges.
        'backend/supabase/functions/get-ai-suggestions/providerRetry.ts','tests/live/helpers/deployedCoachingContract.json','backend/supabase/functions/_shared/test-fixtures.ts','frontend/src/services/objective/meaning/meaningAssetPins.json']) f.write(name,fs.readFileSync(path.join(root,name)));
      // Only this exact recording is new relative to the baseline: no unrelated helper credit.
      f.git(['add','.']);f.git(['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--no-gpg-sign','-m','consumer']);
      f.write(file,fs.readFileSync(path.join(root,file)));
      const expected=executionContext(f.directory,{SOFTWARE_QUALITY_INVOCATION:randomUUID()});
      const receipt=runVitestExecution({root:f.directory,base:f.git(['rev-parse','HEAD']),provenance:expected});
      assert.ok(validateVitestExecution(receipt,expected,f.directory).has(file));
      const phase=receipt.tests.find(item=>item.fixtureFile===file).phase;
      const validate=raw=>validateFixtureWitness(raw,phase.binding,f.directory,phase.report,phase.envelope);
      assert.equal(validate(phase.fixtureWitness),file);
      for(const mutate of [
        r=>{r.phaseId='wrong';},r=>{r.fixtureSha256='0'.repeat(64);},r=>{r.bindingSha256='0'.repeat(64);},
        r=>{r.positive.reads.pop();},r=>{r.positive.key='focus_points_partial_tts';},
        r=>{r.positive.manifestSha256='0'.repeat(64);},r=>{r.positive.servedSha256=null;},r=>{r.changedRejected=false;},
      ]) {const bad=structuredClone(phase.fixtureWitness);mutate(bad);assert.throws(()=>validate(bad),/invalid actual repeat audio/);}
      assert.throws(()=>validate(undefined),/invalid actual repeat audio/);
      for(const reader of selected.readers.map(item=>item.file)) {
        const original=fs.readFileSync(path.join(f.directory,reader));
        f.write(reader,Buffer.concat([original,Buffer.from('\n')]));
        assert.throws(()=>fixtureSourceBinding(f.directory,file),/repeat audio consumer\/reader bytes differ/);
        f.write(reader,original);
      }
      const recording=fs.readFileSync(path.join(f.directory,file));recording[recording.length-1]^=0xff;f.write(file,recording);
      assert.throws(()=>fixtureSourceBinding(f.directory,file),/Historical fixture bytes differ/);
    } finally {f.clean();}
  });
}
