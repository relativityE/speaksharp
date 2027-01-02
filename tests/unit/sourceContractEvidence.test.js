import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {BILLING_SPEC,BILLING_TARGET,BILLING_README,E2E_GUIDE,TESTING_GUIDE,NIGHTLY_JOURNEY_PLAN,CASE07_APPLY,CASE07_ROLLBACK,SOURCE_CONTRACTS,SOURCE_CONSUMER,SOURCE_ASSERTION,inspectSourceContract,sourceContractBinding,
  consumeSourceContracts,validateSourceContractWitness,TRIAL_EXPIRY_SPEC,TRIAL_REFUSAL_BROWSER} from '../../scripts/lib/sourceContractEvidence.mjs';
import {executionRoute,selectExecutionContracts} from '../../scripts/lib/testExecutionEvidence.mjs';
import {registeredHelper} from '../../scripts/lib/helperExecutionEvidence.mjs';
const {test}=process.env.NODE_TEST_CONTEXT?await import('node:test'):await import('vitest');
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
test('J1.e source evidence refuses changes to admission, probe limits, and observed outcome wiring',()=>{
  const contracts=[
    [TRIAL_EXPIRY_SPEC,[
      ['[0, 1].includes(raw.maxSaveRefusalProbes)','[0, 1, 2].includes(raw.maxSaveRefusalProbes)'],
      ['saveAuthorized: admission.saveAuthorized','saveAuthorized: true'],
      ['coachingAuthorized: raw.maxCoachingProbes === 1','coachingAuthorized: true'],
      ['coachingAuthorized: admission.coachingAuthorized','coachingAuthorized: true'],
      ['save: checks.save && { ...checks.save, ownedTakeCountBefore, ownedTakeCountAfter }','save: checks.save'],
    ]],
    [TRIAL_REFUSAL_BROWSER,[
      ['auth?.user?.id !== plan.owner','auth?.user?.id === plan.owner'],
      ["start.body.error !== 'trial_expired'","start.body.error !== 'access_denied'"],
      ['const save = saveAuthorized === true ?','const save = true ?'],
      ['coachingAuthorized === true && plan.coaching.requiresBoundProviderProbeGrant','coachingAuthorized === true'],
      ['if (!appInstance) return','if (false) return'],
    ]],
  ];
  for(const [file,mutants] of contracts) {
    const source=fs.readFileSync(path.join(root,file),'utf8');
    assert.equal(executionRoute(file,root).runner,'vitest-source-contract');
    const result=inspectSourceContract(root,file,source);
    assert.equal(result.liveExecution,'NOT RUN');
    assert.ok(result.checks>=6 && result.detectedFaults>=6);
    for(const [before,after] of mutants) {
      assert.ok(source.includes(before));
      assert.throws(()=>inspectSourceContract(root,file,source.replace(before,after)),/Source wiring contract failed/);
    }
  }
});
const canary=`import {collectCanaryStopSave,isOwnedStopSettledInPage,startOwnerId} from './canaryStopSaveOracle';
const savedId = startOutcome.sessionId;
const outcome = await collectCanaryStopSave(page, {
sessionId: savedId,
waitForSettledTake: () => page.waitForFunction(isOwnedStopSettledInPage, savedId, { timeout: remainingMs() }),
reloadSavedTake: () => page.reload({ timeout: remainingMs() })
}); const route = \`/progress/\${savedId}\`.replace(/\\/$/, ''); expect(outcome.kind).toBe('saved');`;
// R2 (journey author E-0003R): the counter cross-check is a unit test now, so the J1 spec carries no crossCheckCounts wire.
const filler=`import {corpusRows,fillerAnnotationsOf,hesitationTotals} from './helpers/rwtFillerReference';
hesitationTotals(transcript, corpus);
for(const row of corpusRows(corpus, transcript, fillerAnnotationsOf(fixture.entry), fixture.entry.kind)) receipt.row('reference', row.verdict, row.detail, {});
humanObservation(receipt, 'open_mic_uh_detected', 'human');
const returned = await back.click({ timeout: 20_000 }).then(() => page.waitForURL((url) => url.pathname === '/progress', { timeout: 30_000 }));`;
// #1548 route contracts (#1724), as each spec carries them.
const products=`const arrived = clicked && await page.waitForURL((url) => url.pathname === '/progress', { timeout: 30_000 }).then(() => true).catch(() => false);`;
const recording=`await page.goto(\`/analytics/\${persistedId}\`);
await expect(page).toHaveURL((url) => url.pathname === \`/progress/\${persistedId}\`, { timeout: 45_000 });`;
const pageContext=`expect(analytics.metadata.canonicalRoute).toBe('/progress');
expect(owned.metadata.canonicalRoute).toBe('/progress/:sessionId');
expect(owned.page_url).toBe('/progress/:sessionId');`;
// #1712 deletion-entry contract, as the spec carries it (read-only; the link is never followed).
const deleteEntry=`page.on('request', (request) => {
    if (request.url().includes('account-closure')) closureCalls.push(request.method());
});
await page.waitForURL((url) => url.pathname === '/practice', { timeout: 30_000 });
await page.goto('/account');
const link = page.getByTestId('account-delete-link');
await expect(link, 'the Delete account link is on the Account page').toBeVisible({ timeout: 20_000 });
await expect(link).toHaveText('Delete account');
await expect(link).toHaveAttribute('href', '/account/delete');
expect(closureCalls, 'opening Account issues no account-closure request').toEqual([]);`;
const ROUTES=[[SOURCE_CONTRACTS[3],products,1],[SOURCE_CONTRACTS[4],recording,2],[SOURCE_CONTRACTS[5],pageContext,3],[SOURCE_CONTRACTS[6],deleteEntry,8]];

test('billing registrations require the actual helper consumer and every registered callable body',()=>{
  const helper='tests/billing/user-journey/contract.ts';
  assert.deepEqual(registeredHelper(helper),{helperFile:helper,testFile:'tests/billing/user-journey/contract.test.ts',
    callables:['requireFact','assertTrialCheckoutRefused','safeFailureReason','receipt','assertTestPrice','assertInvoice','isCorrelatedDelivery','assertSandboxConfiguration',
      'historySeedFailure','retentionActive','retentionActivationFailure','retentionRowsFailure','retentionViewFailure','portalClickBlocker']});
  assert.equal(executionRoute(helper,root).runner,'vitest-helper');
  assert.equal(executionRoute(helper,root).applicable,true);
  assert.equal(executionRoute('tests/billing/user-journey/unregistered.ts',root),null);
});

test('billing source contract consumes genuine-delivery and cleanup wires without claiming runtime execution',()=>{
  const source=fs.readFileSync(path.join(root,BILLING_SPEC),'utf8');
  const proof=inspectSourceContract(root,BILLING_SPEC,source);
  assert.equal(proof.liveExecution,'NOT RUN');
  assert.equal(proof.checks,17);assert.equal(proof.detectedFaults,17);
  assert.equal(executionRoute(BILLING_SPEC,root).runner,'vitest-source-contract');
  for(const [from,to] of [
    ['assertSandboxConfiguration(env, committedTarget)','assertSandboxConfiguration(env, arbitraryTarget)'],
    ["env.BILLING_SANDBOX_TARGET === 'local-disposable-stack'","env.BILLING_SANDBOX_TARGET !== undefined"],
    ["balance.livemode === false","balance.livemode === true"],
    ['isCorrelatedDelivery(event, { type, objectId, customer: this.customer }, data) && extra(event)','true'],
    [".eq('event_id', event.id)",".eq('event_id', unrelated.id)"],
    ["await this.delivery('invoice.payment_failed', failedInvoice);","await this.delivery('invoice.payment_failed', anotherInvoice);"],
    ['readback.count !== 0','readback.count > 0'],
    ["result.result === 'PASSED'","result.result !== 'PASSED'"],
    ["from './contract'","from './untrusted-contract'"],
  ]) {
    const mutant=source.replace(from,to);assert.notEqual(mutant,source);
    assert.throws(()=>inspectSourceContract(root,BILLING_SPEC,mutant),/Source wiring contract failed/);
  }
  assert.throws(()=>inspectSourceContract(root,BILLING_SPEC,`/* ${source} */`),/Source wiring contract failed/);
});

test('billing target source consumer refuses any unreviewed activation, target or extra field',()=>{
  const source=fs.readFileSync(path.join(root,BILLING_TARGET),'utf8');
  const target=JSON.parse(source);
  assert.equal(inspectSourceContract(root,BILLING_TARGET,source).liveExecution,'NOT RUN');
  for(const mutant of [{...target,status:'REVIEWED_ISOLATED_SANDBOX'},
    {...target,apiOrigin:'https://unreviewed.example.invalid'}, {...target,appOrigin:'https://unreviewed.example.invalid'},
    {...target,productionApiOrigin:'https://unreviewed.example.invalid'}, {...target,allowFallback:true}]) {
    assert.throws(()=>inspectSourceContract(root,BILLING_TARGET,JSON.stringify(mutant)),/must remain explicitly unconfigured/);
  }
});

test('billing documentation consumption preserves separate practice and broader paid acceptance limits',()=>{
  const source=fs.readFileSync(path.join(root,BILLING_README),'utf8');
  const proof=inspectSourceContract(root,BILLING_README,source);
  assert.equal(proof.liveExecution,'NOT RUN');assert.equal(proof.checks,7);
  for(const [from,to] of [['(9 nightly journeys)','(8 nightly journeys)'],
    ['separate from J1–J9','included in J1–J9'],
    ['not full `PAID-01` or `PAID-04` acceptance','full `PAID-01` and `PAID-04` acceptance'],
    ['NOT PROVEN by this draft','PROVEN by this draft'],
    ['No webhook signing secret is accepted.','A webhook signing secret is accepted.']]) {
    const mutant=source.replace(from,to);assert.notEqual(mutant,source);
    assert.throws(()=>inspectSourceContract(root,BILLING_README,mutant),/documentation scope contract failed/);
  }
  assert.throws(()=>inspectSourceContract(root,BILLING_README,`<!-- ${source} -->`),/documentation scope contract failed/);
});


test('selected testing guides prove exact documented authority but receive no live credit',()=>{
  const files=[E2E_GUIDE,TESTING_GUIDE];
  const read=file=>fs.readFileSync(path.join(root,file),'utf8');
  const actual=Object.fromEntries(files.map(file=>[file,read(file)]));
  for(const [file,count] of [[E2E_GUIDE,3],[TESTING_GUIDE,4]]) {
    const route=executionRoute(file,root);
    assert.equal(route.runner,'vitest-source-contract');
    assert.equal(route.applicable,true);
    const evidence=inspectSourceContract(root,file);
    assert.equal(evidence.liveExecution,'NOT RUN');
    assert.equal(evidence.checks,count);
    assert.equal(evidence.detectedFaults,count);
    assert.throws(()=>inspectSourceContract(root,file,`<!-- ${actual[file]} -->`),/Testing guide claim contract failed/);
    assert.throws(()=>inspectSourceContract(root,file,'```md\n'+actual[file]+'\n```'),/Testing guide claim contract failed/);
  }
  for(const [file,from,to] of [[E2E_GUIDE,'per leg and continues','per leg and always stops'],
    [E2E_GUIDE,'`__e2eBridgeReady__`','`__e2eBridgeReady`'],[E2E_GUIDE,'Do not copy','Always copy'],
    [TESTING_GUIDE,'../product_release/QUALITY.md','./README.md'],[TESTING_GUIDE,'./TEST_PLAYBOOK.md','./README.md']]) {
    const mutant=actual[file].replace(from,to);
    assert.notEqual(mutant,actual[file]);
    assert.throws(()=>inspectSourceContract(root,file,mutant),/Testing guide claim contract failed/);
  }
  const sourceBinding=sourceContractBinding(root,files);
  const bound=new Set(sourceBinding.map(item=>item.file));
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ss-testing-guide-')));
  try {
    fs.symlinkSync(path.join(root,'node_modules'),path.join(dir,'node_modules'),'dir');
    const save=(file,source)=>{
      const target=path.join(dir,file);
      fs.mkdirSync(path.dirname(target),{recursive:true});
      fs.writeFileSync(target,source);
    };
    for(const file of bound) save(file,read(file));
    assert.deepEqual(sourceContractBinding(dir,files),sourceBinding);
    for(const [guide,file,from,to] of [
      [E2E_GUIDE,'tools/cloud-test/nightly/regression-run.cjs','if (scored.stop) {','if (true) { /* if (scored.stop) { */'],
      [E2E_GUIDE,'tools/cloud-test/nightly/release-binding-policy.cjs','preflight?.served === releaseSha','preflight?.served !== releaseSha'],
      [E2E_GUIDE,'tools/cloud-test/nightly/release-binding-policy.cjs','policy === NIGHTLY || preflight.main === releaseSha','true'],
      [E2E_GUIDE,'tools/cloud-test/nightly/release-binding-policy.cjs',"result.state === 'SERVED'","result.state === 'UNVERIFIED'"],
      [E2E_GUIDE,'frontend/src/hooks/useUserProfile.ts','window.__e2eProfileLoaded__ = true;','// window.__e2eProfileLoaded__ = true;'],
      [E2E_GUIDE,'frontend/src/lib/e2e-bridge.ts','e2eWindow.__e2eBridgeReady__ = true;','e2eWindow.__e2eBridgeReady__ = false;'],
      [E2E_GUIDE,'product_release/QUALITY.md','do not dump private speech, coaching or credentials.','dump private speech, coaching or credentials.'],
      [TESTING_GUIDE,'product_release/QUALITY.md','Prefer real implementations','Prefer local mocks'],
      [TESTING_GUIDE,'tests/TEST_PLAYBOOK.md','# Test command and evidence guide','# Archived playbook'],
    ]) {
      assert.ok(bound.has(file),file);
      const upstream=read(file),mutated=upstream.replace(from,to);
      assert.notEqual(upstream,mutated);
      save(file,mutated);
      assert.throws(()=>inspectSourceContract(dir,guide),/Testing guide authority contract failed/);
      assert.equal(executionRoute(guide,dir).applicable,false);
      assert.throws(()=>sourceContractBinding(dir,files),/Unsupported source contract input/);
      save(file,upstream);
    }
  } finally {
    fs.rmSync(dir,{recursive:true,force:true});
  }
});

test('billing documentation follows the selected nightly inventory without executing it',()=>{
  const fixture=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ss-billing-journeys-')));
  try {
    fs.symlinkSync(path.join(root,'node_modules'),path.join(fixture,'node_modules'),'dir');
    const target=path.join(fixture,NIGHTLY_JOURNEY_PLAN);
    fs.mkdirSync(path.dirname(target),{recursive:true});
    const original=fs.readFileSync(path.join(root,NIGHTLY_JOURNEY_PLAN),'utf8');
    const changed=original.replace(/'J9'\]\);/,"'J9', 'J10']);");
    assert.notEqual(changed,original);
    fs.writeFileSync(target,"throw new Error('do not execute the plan');\n"+changed);
    const prose=fs.readFileSync(path.join(root,BILLING_README),'utf8');
    assert.throws(()=>inspectSourceContract(fixture,BILLING_README,prose),/documentation scope contract failed/);
    const corrected=prose.replace('J1–J9 (9 nightly journeys)','J1–J10 (10 nightly journeys)');
    assert.equal(inspectSourceContract(fixture,BILLING_README,corrected).checks,7);
    fs.writeFileSync(target,changed.replace("'J10'","'J9'"));
    assert.throws(()=>inspectSourceContract(fixture,BILLING_README,prose),/Invalid nightly journey inventory/);
  } finally {
    fs.rmSync(fixture,{recursive:true,force:true});
  }
});

test('billing source witness binds all three exact inputs and rejects invented live credit',()=>{
  const files=[BILLING_SPEC,BILLING_TARGET,BILLING_README];
  const binding={phaseId:'billing-offline-control',cwd:root,testFile:path.join(root,SOURCE_CONSUMER),
    sourceContract:{files,sourceBinding:sourceContractBinding(root,files),
      witnessFile:path.join(root,'.source-contract-billing-offline-control.json')}};
  assert.ok(binding.sourceContract.sourceBinding.some(row=>row.file===NIGHTLY_JOURNEY_PLAN));
  const witness=consumeSourceContracts(root,binding);
  const report={testResults:[{assertionResults:[{fullName:SOURCE_ASSERTION,status:'passed'}]}]};
  const envelope={finished:{files:[{tasks:[{type:'test',name:SOURCE_ASSERTION,result:{state:'pass'}}]}]}};
  assert.deepEqual(validateSourceContractWitness(witness,binding,root,report,envelope),files);
  for(const proof of witness.proofs)assert.equal(proof.liveExecution,'NOT RUN');
  const forged=structuredClone(witness);forged.proofs[0].liveExecution='PASSED';
  assert.throws(()=>validateSourceContractWitness(forged,binding,root,report,envelope),/fake live credit/);
});

test('canary source rejects a negated saved matcher on the actual outcome',()=>{
  const negated=canary.replace("expect(outcome.kind).toBe('saved')","expect(outcome.kind, diagnostic).not.toBe('saved')");
  assert.notEqual(negated,canary);
  assert.throws(()=>inspectSourceContract(root,SOURCE_CONTRACTS[0],negated),/Source wiring contract failed/);
});

test('canary source rejects disconnected outcome and saved matcher calls',()=>{
  const disconnected=canary.replace("expect(outcome.kind).toBe('saved')","expect(outcome.kind, diagnostic); expect(unrelated).toBe('saved')");
  assert.notEqual(disconnected,canary);
  assert.throws(()=>inspectSourceContract(root,SOURCE_CONTRACTS[0],disconnected),/Source wiring contract failed/);
});

test('saved matcher must assert the owned collector result in the same statement scope',()=>{
  const moved=canary.replace("expect(outcome.kind).toBe('saved')","function unused() { expect(outcome.kind).toBe('saved'); }");
  assert.throws(()=>inspectSourceContract(root,SOURCE_CONTRACTS[0],moved),/Source wiring contract failed/);
  assert.equal(inspectSourceContract(root,SOURCE_CONTRACTS[0],canary.replace('expect(outcome.kind)','expect(outcome.kind, diagnostic)')).savedMatcher.expected,'saved');
});

test('source contracts reject missing wires and comments posing as execution',()=>{
  for(const [file,source] of [[SOURCE_CONTRACTS[0],canary],[SOURCE_CONTRACTS[1],filler]]) {
    const proof=inspectSourceContract(root,file,source);
    assert.equal(proof.liveExecution,'NOT RUN');assert.equal(proof.detectedFaults,file===SOURCE_CONTRACTS[0]?7:5);
    assert.throws(()=>inspectSourceContract(root,file,`/* ${source} */`),/wiring contract failed/);
  }
  for(const [from,to] of [['sessionId: savedId','sessionId: foreignId'],['await collectCanaryStopSave','collectCanaryStopSave'],
    ['reloadSavedTake:','missingReload:'],['expect(outcome.kind','expect(unrelated.kind'],
    ["'./canaryStopSaveOracle'","'./fakeOracle'"],[".toBe('saved')",".toBe('anything')"]]) {
    assert.throws(()=>inspectSourceContract(root,SOURCE_CONTRACTS[0],canary.replace(from,to)),/wiring contract failed/);
  }
  for(const [from,to] of [['row.verdict',"'PASS'"],['corpusRows','ignoredRows'],['hesitationTotals(transcript','ignoredTotals(transcript'],['humanObservation','ignoredObservation']]) {
    assert.throws(()=>inspectSourceContract(root,SOURCE_CONTRACTS[1],filler.replace(from,to)),/wiring contract failed/);
  }
  assert.throws(()=>inspectSourceContract(root,'tests/live/unregistered.live.spec.ts',canary),/Unregistered/);
});

test('route contracts accept exactly their canonical /progress wires, with no live credit',()=>{
  for(const [file,source,wires] of ROUTES) {
    const proof=inspectSourceContract(root,file,source);
    assert.equal(proof.liveExecution,'NOT RUN');assert.equal(proof.kind,'wiring-contract');
    assert.equal(proof.checks,wires);assert.equal(proof.detectedFaults,wires);
    assert.throws(()=>inspectSourceContract(root,file,`/* ${source} */`),/wiring contract failed/);
    assert.throws(()=>inspectSourceContract(root,file,`${source}\n${source}`),/wiring contract failed/,'a duplicated wire is not unique');
  }
});

test('route contracts refuse the legacy /analytics destination and near-miss paths',()=>{
  for(const [from,to] of [["url.pathname === '/progress'","url.pathname === '/analytics'"],["=== '/progress'","=== '/progressx'"],
    ["=== '/progress'","!== '/progress'"],['{ timeout: 30_000 }','{ timeout: 1 }']]) {
    assert.throws(()=>inspectSourceContract(root,SOURCE_CONTRACTS[3],products.replace(from,to)),/wiring contract failed/);
    assert.throws(()=>inspectSourceContract(root,SOURCE_CONTRACTS[1],filler.replace(from,to)),/wiring contract failed/);
  }
  for(const [from,to] of [['`/progress/${persistedId}`','`/analytics/${persistedId}`'],['`/progress/${persistedId}`','`/progress/${otherId}`'],
    ['await page.goto(`/analytics/${persistedId}`);','await page.goto(`/progress/${persistedId}`);'],['toHaveURL','not.toHaveURL']]) {
    assert.throws(()=>inspectSourceContract(root,SOURCE_CONTRACTS[4],recording.replace(from,to)),/wiring contract failed/);
  }
  for(const [from,to] of [["toBe('/progress');","toBe('/analytics');"],["canonicalRoute).toBe('/progress/:sessionId')","canonicalRoute).toBe('/analytics/:sessionId')"],
    ["page_url).toBe('/progress/:sessionId')","page_url).toBe('/progress')"],['expect(owned.page_url)','expect(other.page_url)']]) {
    assert.throws(()=>inspectSourceContract(root,SOURCE_CONTRACTS[5],pageContext.replace(from,to)),/wiring contract failed/);
  }
});

test('#1712 delete-entry contract refuses a changed lookup, text, href, visibility, closure check or a changed initial navigation target',()=>{
  for(const [from,to] of [
    ["getByTestId('account-delete-link')","getByTestId('account-delete-button')"],
    ["toHaveText('Delete account')","toHaveText('Delete')"],
    ["'href', '/account/delete'","'href', '/account/deletion'"],
    ["expect(link).toHaveAttribute","expect(link).not.toHaveAttribute"],
    [".toBeVisible({ timeout: 20_000 })",".toBeHidden({ timeout: 20_000 })"],
    [".toEqual([]);",".toEqual(closureCalls);"],
    ["includes('account-closure')","includes('account-closures')"],
    ["closureCalls.push(request.method())","closureCalls.length"],
    ["await page.goto('/account');","await page.goto('/account/delete');"],
  ]) {
    assert.throws(()=>inspectSourceContract(root,SOURCE_CONTRACTS[6],deleteEntry.replace(from,to)),/wiring contract failed/,`${from} -> ${to}`);
  }
});

test('#1712 actual entry spec settles the default post-auth route before Account; the old session wait is rejected',()=>{
  const file=SOURCE_CONTRACTS[6];
  const actual=fs.readFileSync(path.join(root,file),'utf8');
  const wire="await page.waitForURL((url) => url.pathname === '/practice', { timeout: 30_000 });";
  assert.ok(actual.includes(wire),'the real entry spec waits for the authenticated /practice landing');
  assert.equal(inspectSourceContract(root,file,actual).checks,8);
  for(const replacement of [
    'await page.waitForURL(ROUTES.SESSION, { timeout: 30_000 });',
    "await page.waitForURL((url) => url.pathname === '/session', { timeout: 30_000 });",
    "page.waitForURL((url) => url.pathname === '/practice', { timeout: 30_000 });",
    "await page.waitForURL((url) => url.pathname !== '/practice', { timeout: 30_000 });",
  ]) {
    const wrong=actual.replace(wire,replacement);
    assert.notEqual(wrong,actual);
    assert.throws(()=>inspectSourceContract(root,file,wrong),/wiring contract failed/);
  }
});

test('Case 07 grant and rollback candidates retain the exact bounded ACL contract without database credit',()=>{
  const apply=fs.readFileSync(path.join(root,CASE07_APPLY),'utf8');
  const rollback=fs.readFileSync(path.join(root,CASE07_ROLLBACK),'utf8');
  for(const [file,source,operation] of [[CASE07_APPLY,apply,'grant'],[CASE07_ROLLBACK,rollback,'revoke']]) {
    const proof=inspectSourceContract(root,file,source);
    assert.equal(proof.operation,operation);assert.equal(proof.databaseExecution,'NOT RUN');
    assert.equal(proof.productionExecution,'NOT AUTHORIZED');
    assert.equal(proof.sha256,file===CASE07_APPLY
      ?'153c3140f6b5da3f80b315fe00d5f41f566f9552603de586de5df3e6d5358ab7'
      :'0e217dcde39415b41eb947595fb2dda3a0c448c87d7f86ca7bd7d43f06344a2a');
    assert.equal('detectedFaults' in proof,false);
    const route=executionRoute(file,root);
    assert.equal(route.runner,'vitest-source-contract');assert.equal(route.applicable,true);
  }
  for(const [from,to] of [
    ["SET LOCAL lock_timeout='3s';","SET LOCAL lock_timeout='30s';"],
    ["SET LOCAL statement_timeout='10s';","SET LOCAL statement_timeout='60s';"],
    ['LOCK TABLE public.user_goals IN SHARE ROW EXCLUSIVE MODE;','LOCK TABLE public.user_goals IN ACCESS EXCLUSIVE MODE;'],
    ["relkind='r' AND relrowsecurity AND NOT relforcerowsecurity","relkind='r'"],
    ["rolname='authenticated' AND (rolsuper OR rolbypassrls)","rolname='authenticated' AND rolsuper"],
    ['TO authenticated;','TO service_role;'],
  ]) assert.throws(()=>inspectSourceContract(root,CASE07_APPLY,apply.replace(from,to)),/Case 07/);
  for(const widened of [
    apply.replace("THEN RAISE EXCEPTION 'CASE07_STOP_POLICY_DRIFT';",'THEN NULL;'),
    apply.replace('IF NOT EXISTS(SELECT 1 FROM pg_class','IF EXISTS(SELECT 1 FROM pg_class'),
    apply.replace('TO authenticated;','TO authenticated WITH GRANT OPTION;'),
    apply.replace('COMMIT;','ALTER TABLE public.user_goals DISABLE ROW LEVEL SECURITY;\nCOMMIT;'),
    apply.replace('COMMIT;','DELETE FROM public.user_goals;\nCOMMIT;'),
    apply.replace('COMMIT;','UPDATE user_goals SET weekly_goal=0;\nCOMMIT;'),
    apply.replace('GRANT SELECT (id,user_id,weekly_goal,clarity_goal,created_at,updated_at) ON public.user_goals TO authenticated;',
      '/* GRANT SELECT (id,user_id,weekly_goal,clarity_goal,created_at,updated_at) ON public.user_goals TO authenticated; */'),
  ]) assert.throws(()=>inspectSourceContract(root,CASE07_APPLY,widened),/Case 07/);
  for(const [from,to] of [
    ['CROSS JOIN LATERAL aclexplode(a.attacl) x','LEFT JOIN LATERAL aclexplode(a.attacl) x ON true'],
    [')<>12',')<>11'],
    ['FROM authenticated;','FROM service_role;'],
    ['REVOKE SELECT','GRANT SELECT'],
  ]) assert.throws(()=>inspectSourceContract(root,CASE07_ROLLBACK,rollback.replace(from,to)),/Case 07/);
});

test('route specs without their wires are not applicable; with them, applicability still grants no credit',()=>fixture(({dir,write})=>{
  for(const [file,source] of ROUTES) {
    write(file,'import {test} from "@playwright/test"; test("baseline",async()=>{});\n');
    assert.equal(executionRoute(file,dir).applicable,false);
    write(file,source);
    const route=executionRoute(file,dir);
    assert.equal(route.applicable,true);assert.equal(route.liveExecution,'NOT RUN');
    write(file,file===SOURCE_CONTRACTS[6]?source.replace("'/account/delete'","'/account/deletion'"):source.replace('/progress','/analytics'));
    assert.equal(executionRoute(file,dir).applicable,false);
  }
}));

function fixture(check) {
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'source-contract-control-')));
  const write=(file,source)=>{fs.mkdirSync(path.dirname(path.join(dir,file)),{recursive:true});fs.writeFileSync(path.join(dir,file),source);};
  try {
    write('package.json','{}');fs.symlinkSync(path.join(root,'node_modules'),path.join(dir,'node_modules'),'dir');
    for(const file of [SOURCE_CONSUMER,'scripts/lib/sourceContractEvidence.mjs','scripts/lib/workflowConsolidationSourceEvidence.mjs']) write(file,fs.readFileSync(path.join(root,file)));
    write(SOURCE_CONTRACTS[0],canary);write(SOURCE_CONTRACTS[1],filler);
    check({dir,write});
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
}

test('baseline specs and unannotated fixture keep explicit refusal rather than a live or Vitest fallback',()=>fixture(({dir,write})=>{
  for(const file of SOURCE_CONTRACTS) {
    write(file,file.endsWith('.json')?JSON.stringify({fixtures:{open_mic_tts:{kind:'synthetic',groundTruthFillers:{um:4,uh:3,'you know':1}}}})
      :'import {test} from "@playwright/test"; test("baseline",async()=>{});\n');
    const route=executionRoute(file,dir);
    assert.equal(route.runner,'vitest-source-contract');assert.equal(route.applicable,false);
    assert.equal(route.liveExecution,'NOT RUN');assert.ok(route.unavailableReason);
  }
}));

test('applicability never grants semantic credit and renamed imports remain unavailable',()=>fixture(({dir,write})=>{
  const file=SOURCE_CONTRACTS[0];
  assert.equal(executionRoute(file,dir).applicable,true);
  write(file,canary.replace(".toBe('saved')",".not.toBe('saved')"));
  assert.equal(executionRoute(file,dir).applicable,true,'known shape still needs the fault-sensitive consumer');
  assert.throws(()=>consumeSourceContracts(dir,{phaseId:'semantic-fault',cwd:dir,testFile:path.join(dir,SOURCE_CONSUMER),
    sourceContract:{files:[file],sourceBinding:sourceContractBinding(dir,[file])}}),/wiring contract failed/);
  write(file,canary.replace('collectCanaryStopSave,','collectCanaryStopSave as renamedCollector,'));
  assert.equal(executionRoute(file,dir).applicable,false);
  write(file,canary.replace('import {','import type {'));
  assert.equal(executionRoute(file,dir).applicable,false);
  write(file,canary);fs.unlinkSync(path.join(dir,SOURCE_CONSUMER));
  assert.equal(executionRoute(file,dir).applicable,false);
}));

test('source witness refuses stale bytes, missing consumer, wrong phase and fake live credit',()=>fixture(({dir,write})=>{
  const binding={phaseId:'independent-phase',cwd:dir,testFile:path.join(dir,SOURCE_CONSUMER),
    sourceContract:{files:[SOURCE_CONTRACTS[0]],sourceBinding:sourceContractBinding(dir,[SOURCE_CONTRACTS[0]]),
      witnessFile:path.join(dir,'.source-contract-independent-phase.json')}};
  const raw=consumeSourceContracts(dir,binding);
  const report={testResults:[{assertionResults:[{fullName:SOURCE_ASSERTION,status:'passed'}]}]};
  const envelope={finished:{files:[{tasks:[{type:'test',name:SOURCE_ASSERTION,result:{state:'pass'}}]}]}};
  assert.deepEqual(validateSourceContractWitness(raw,binding,dir,report,envelope),[SOURCE_CONTRACTS[0]]);
  for(const change of [r=>{r.liveExecution='EXECUTED';},r=>{r.phaseId='other';},r=>{r.proofs[0].sha256='0'.repeat(64);}]) {
    const altered=structuredClone(raw);change(altered);
    assert.throws(()=>validateSourceContractWitness(altered,binding,dir,report,envelope),/witness\/identity/);
  }
  assert.throws(()=>validateSourceContractWitness(raw,binding,dir,{testResults:[]},envelope),/did not execute/);
  write(SOURCE_CONTRACTS[0],canary+'\n// changed exact source');
  assert.throws(()=>validateSourceContractWitness(raw,binding,dir,report,envelope),/Stale/);
  fs.unlinkSync(path.join(dir,SOURCE_CONSUMER));
  assert.throws(()=>sourceContractBinding(dir,[SOURCE_CONTRACTS[0]]));
  assert.throws(()=>sourceContractBinding(dir,['tests/fixtures/unconsumed.json']),/Unknown/);
}));

test('real manifest consumes reviewed code annotations against the generator, without audio credit',()=>fixture(({dir,write})=>{
  const helper='tests/live/helpers/rwtFillerReference.ts';
  const generator='tests/fixtures/rwt/generate-rwt-tts-fixtures.sh';
  const helperSource=fs.readFileSync(path.join(root,helper),'utf8');
  const source=fs.readFileSync(path.join(root,SOURCE_CONTRACTS[2]),'utf8');
  const manifest=JSON.parse(source);
  assert.equal(Object.hasOwn(manifest.fixtures.open_mic_tts,'fillerAnnotations'),false);
  for(const file of [helper,generator,SOURCE_CONTRACTS[2]]) write(file,fs.readFileSync(path.join(root,file),'utf8'));
  assert.equal(executionRoute(SOURCE_CONTRACTS[2],dir).applicable,true);
  const proof=inspectSourceContract(dir,SOURCE_CONTRACTS[2],source);
  assert.equal(proof.annotationCount,8);assert.equal(proof.audioExecution,'NOT RUN');
  assert.equal(proof.liveExecution,'NOT RUN');assert.equal(proof.annotationSource,'reviewed code; script-derived, not audio-bound');
  assert.deepEqual(proof.counts,{um:4,uh:3,'you know':1});
  const binding=sourceContractBinding(dir,[SOURCE_CONTRACTS[2]]);
  assert.ok(binding.some(b=>b.file===helper&&b.sha256===proof.referenceSha256));
  const wrong=structuredClone(manifest);wrong.fixtures.open_mic_tts.groundTruthFillers.uh=2;
  assert.throws(()=>inspectSourceContract(dir,SOURCE_CONTRACTS[2],JSON.stringify(wrong)),/disagreement/);
  for(const [key,value] of [['sha256','0'.repeat(64)],['file','foreign.wav'],['kind','human']]) {
    const other=structuredClone(manifest);other.fixtures.open_mic_tts[key]=value;
    write(SOURCE_CONTRACTS[2],JSON.stringify(other));
    assert.equal(executionRoute(SOURCE_CONTRACTS[2],dir).applicable,false);
    assert.throws(()=>inspectSourceContract(dir,SOURCE_CONTRACTS[2]),/identity|scope/);
  }
  write(SOURCE_CONTRACTS[2],source);
  for(const [from,to,error] of [
    ["anchor: 'I propose'","anchor: 'not in generator'",/not consumed/],
    ["{ word: 'um', anchor: 'deadlines live' },",'',/Missing fixture annotations/],
    ['e.sha256 !== OPEN_MIC_TTS_IDENTITY.sha256','false',/resolver wiring/],
    ["word: 'uh'","word: computedWord()",/reference property/],
  ]) {
    assert.ok(helperSource.includes(from));write(helper,helperSource.replace(from,to));
    assert.throws(()=>inspectSourceContract(dir,SOURCE_CONTRACTS[2]),error);
  }
  write(helper,helperSource+'\n// changed reference bytes');
  assert.notDeepEqual(sourceContractBinding(dir,[SOURCE_CONTRACTS[2]]),binding);
  write(helper,helperSource);
  const duplicate=structuredClone(manifest);duplicate.fixtures.open_mic_tts.fillerAnnotations={source:'legacy',items:[]};
  assert.throws(()=>inspectSourceContract(dir,SOURCE_CONTRACTS[2],JSON.stringify(duplicate)),/identity/);
  fs.unlinkSync(path.join(dir,helper));
  assert.equal(executionRoute(SOURCE_CONTRACTS[2],dir).applicable,false);
}));


test('exact fixture generator has a bounded source-only route, including generator-only deltas',()=>fixture(({dir,write})=>{
  const generator='tests/fixtures/rwt/generate-rwt-tts-fixtures.sh';
  const helper='tests/live/helpers/rwtFillerReference.ts';
  for(const file of [generator,helper,SOURCE_CONTRACTS[2]]) write(file,fs.readFileSync(path.join(root,file),'utf8'));
  const source=fs.readFileSync(path.join(dir,generator),'utf8');
  const route=executionRoute(generator,dir);
  assert.equal(route.runner,'vitest-source-contract');assert.equal(route.applicable,true);assert.equal(route.liveExecution,'NOT RUN');
  assert.equal(executionRoute('tests/fixtures/rwt/unregistered-generator.sh',dir),null);
  const selected=selectExecutionContracts(dir,[generator]);
  assert.equal(selected.length,1);assert.deepEqual(selected[0].sourceFiles,[generator]);
  const proof=inspectSourceContract(dir,generator);
  assert.equal(proof.kind,'generator-source-consumption');assert.equal(proof.scriptExecution,'NOT RUN');
  assert.equal(proof.audioExecution,'NOT RUN');assert.equal(proof.annotationCount,8);
  const binding=sourceContractBinding(dir,[generator]);
  for(const file of [generator,helper,SOURCE_CONTRACTS[2]]) assert.ok(binding.some(b=>b.file===file));
  assert.equal(new Set(binding.map(b=>b.file)).size,binding.length);
  for(const [from,to] of [
    ['RATE=150','RATE=151'],['VOICE=Samantha','VOICE=Other'],
    ['TRAILING_SILENCE_S=15','TRAILING_SILENCE_S=0'],
    ['say -v','echo -v'],['-ar 16000','-ar 8000'],
    ['make open_mic_tts','make wrong_target'],
    ['Uh, I propose','Uh, unrelated anchor'],
    ['OPEN_MIC="','OPEN_MIC="$(malicious)'],
  ]) {
    assert.ok(source.includes(from));assert.throws(()=>inspectSourceContract(dir,generator,source.replace(from,to)));
  }
  for(const name of ['OPEN_MIC','FOCUS_POINTS','FOCUS_POINTS_PARTIAL']) {
    const changed=source.replace(new RegExp(`^${name}="[^"\\n]+"$`,'m'),`${name}="garbage"`);
    assert.notEqual(changed,source);assert.throws(()=>inspectSourceContract(dir,generator,changed),/script text differs/);
  }
  assert.throws(()=>inspectSourceContract(dir,generator,source+'\necho extra-command\n'),/command/);
  assert.throws(()=>inspectSourceContract(dir,generator,source.split('\n').map(l=>'# '+l).join('\n')),/command/);
  write(generator,source+'\n# source-only comment correction\n');
  assert.notDeepEqual(sourceContractBinding(dir,[generator]),binding);
  assert.equal(inspectSourceContract(dir,generator).scriptExecution,'NOT RUN');
  write(generator,source);
  const manifest=JSON.parse(fs.readFileSync(path.join(dir,SOURCE_CONTRACTS[2]),'utf8'));
  manifest.fixtures.focus_points_tts.file='foreign.wav';write(SOURCE_CONTRACTS[2],JSON.stringify(manifest));
  assert.equal(executionRoute(generator,dir).applicable,false);
  assert.throws(()=>inspectSourceContract(dir,generator),/target mismatch/);
}));

const MODEL='tests/evidence/fixtures/model-evaluator/';
test('#1760 model comparison inputs: every registered harness, document and data input is consumed from this checkout without live or evaluator credit',()=>{
  const files=SOURCE_CONTRACTS.filter(file=>file.startsWith('tests/model-dropin/')||file.startsWith(MODEL));
  assert.equal(files.length,17);
  for(const file of files) {
    const route=executionRoute(file,root);
    assert.equal(route.runner,'vitest-source-contract');assert.equal(route.applicable,true,file);
    const proof=inspectSourceContract(root,file);
    assert.equal(proof.liveExecution,'NOT RUN');assert.ok(proof.checks>0 && proof.detectedFaults===proof.checks,file);
    if(proof.kind==='data-contract') assert.equal(proof.evaluatorExecution,'NOT RUN');
  }
  const binding=sourceContractBinding(root,[MODEL+'corpus-fixture-001-paired.json']);
  assert.ok(binding.some(entry=>entry.file==='tests/evidence/fixtures/corpus/fixture-001.wav'),'the corpus binds the WAV it consumes');
});
test('#1760 data contracts refuse a changed pin and a WAV that no longer matches its digest',()=>fixture(({dir,write})=>{
  const arm=MODEL+'candidate-parakeet-tdt-v3.json',corpus=MODEL+'corpus-fixture-001-paired.json';
  const armSource=fs.readFileSync(path.join(root,arm),'utf8'),corpusSource=fs.readFileSync(path.join(root,corpus),'utf8');
  write(arm,armSource);assert.equal(inspectSourceContract(dir,arm).kind,'data-contract');
  const changed=JSON.parse(armSource);changed.identity.backend='webgpu';
  assert.throws(()=>inspectSourceContract(dir,arm,JSON.stringify(changed)),/Data contract failed: .*identity\.backend/);
  write(arm,JSON.stringify(changed));assert.equal(executionRoute(arm,dir).applicable,false);
  write(corpus,corpusSource);write('tests/evidence/fixtures/corpus/fixture-001.wav',fs.readFileSync(path.join(root,'tests/evidence/fixtures/corpus/fixture-001.wav')));
  assert.equal(inspectSourceContract(dir,corpus).audioDigestsChecked,1);
  write('tests/evidence/fixtures/corpus/fixture-001.wav','not the pinned audio');
  assert.throws(()=>inspectSourceContract(dir,corpus),/wav digest fixture-001/);
}));
test('#1760 operator document contract refuses a removed statement',()=>fixture(({dir,write})=>{
  const file='tests/model-dropin/EXECUTION.md',source=fs.readFileSync(path.join(root,file),'utf8');
  write(file,source);assert.equal(inspectSourceContract(dir,file).kind,'text-contract');
  const removed=source.replace('No account/session deletion or cleanup command is implemented.','Cleanup may delete sessions.');
  assert.throws(()=>inspectSourceContract(dir,file,removed),/Text contract failed/);
  write(file,removed);assert.equal(executionRoute(file,dir).applicable,false);
}));

test(SOURCE_ASSERTION,()=>{
  const binding=JSON.parse(process.env.TEST_EFFICACY_BINDING || 'null');
  if(!binding?.sourceContract) {assert.equal(binding?.sourceContract,undefined);return;}
  const witness=consumeSourceContracts(process.cwd(),binding);
  assert.equal(witness.liveExecution,'NOT RUN');
  fs.writeFileSync(binding.sourceContract.witnessFile,JSON.stringify(witness));
});

// #2187 (R3): the Practice Loop 1+1 count reads the AI step under "Coach’s note" first; qualification is the wiring only.
test('practice loop wiring rejects a fix counted from the saved action alone, or counts that never reach the verdict',()=>{
  const file='tests/live/practice-loop-journey.live.spec.ts';
  const source=fs.readFileSync(path.join(root,file),'utf8');
  const proof=inspectSourceContract(root,file,source);
  assert.equal(proof.kind,'wiring-contract');
  assert.equal(proof.liveExecution,'NOT RUN');
  assert.equal(proof.checks,4);assert.equal(proof.detectedFaults,4);
  for(const [from,to] of [
    ["(await visibleNonEmptyPhrase('Coach’s note')) || (await visibleNonEmptyPhrase('What to improve'))","await visibleNonEmptyPhrase('What to improve')"],
    ["(await visibleNonEmptyPhrase('Coach’s note')) || ","(await visibleNonEmptyPhrase('What to improve')) || "],
    ["(await visibleNonEmptyPhrase('Coach’s note')) || (await visibleNonEmptyPhrase('What to improve'))","1"],
    ["await visibleNonEmptyPhrase('What went well')","1"],
    ['renderedPhraseCounts: { whatWentWell, whatToImprove }','renderedPhraseCounts: { whatWentWell: 1, whatToImprove: 1 }'],
    ['const failures = practiceLoopJourneyFailures(evidence);','const failures: string[] = [];'],
  ]) {
    assert.notEqual(source.replace(from,to),source,from);
    assert.throws(()=>inspectSourceContract(root,file,source.replace(from,to)),/Source wiring contract failed/,from);
  }
  for(const [from,to] of [
    ['    practiceLoopJourneyFailures,\n','    type practiceLoopJourneyFailures,\n'],
    ['    practiceLoopJourneyFailures,\n',''],
  ]) {
    assert.notEqual(source.replace(from,to),source,from);
    assert.throws(()=>inspectSourceContract(root,file,source.replace(from,to)),/missing real imports or invalid syntax/,from);
  }
});

test('live test-visit label wiring rejects a label that is removed, commented out, late or renamed, with no live credit',()=>{
  const on="context.on('page', labelTestVisits);", goto="await page.goto('/auth/signup');";
  const contracts=[
    ['tests/live/helpers/deployedLiveTest.ts',[[on,''],[on,'// '+on],[`${on}\n    await use(context);`,`await use(context);\n    ${on}`]]],
    ['tests/live/helpers/rwtProductionTest.ts',[[on,''],[on,'// '+on],['labelTestVisits(page);',''],
      [/ {8}labelTestVisits\(page\);\n([\s\S]*?await use\(page\);)/,'$1\n            labelTestVisits(page);']]],
    ['tests/live/three-session-retention-proof.live.spec.ts',[['labelTestVisits(page);',''],['labelTestVisits(page);','// labelTestVisits(page);'],
      [/labelTestVisits\(page\);\s*await page\.goto\('\/auth\/signup'\);/,`${goto} labelTestVisits(page);`]]],
  ];
  for(const [file,mutants] of contracts) {
    const source=fs.readFileSync(path.join(root,file),'utf8');
    const route=executionRoute(file,root);
    assert.equal(route.runner,'vitest-source-contract');assert.equal(route.applicable,true);assert.equal(route.liveExecution,'NOT RUN');
    const proof=inspectSourceContract(root,file,source);
    assert.equal(proof.liveExecution,'NOT RUN');assert.equal(proof.detectedFaults,3);
    for(const [before,after] of [...mutants,['import { labelTestVisits }','import { labelTestVisits as other }']]) {
      const changed=source.replace(before,after);
      assert.notEqual(changed,source);
      assert.throws(()=>inspectSourceContract(root,file,changed),/Source wiring contract failed/,`${file}: ${before} -> ${after}`);
    }
  }
});
// Read-only run-wide nightly inventory: qualification is the entry point's exact wiring, never an inventory that ran.
test('nightly run inventory wiring rejects a disconnected authority, claim, credential check, report or verdict',()=>{
  const file='tests/live/nightly-run-inventory.live.spec.ts';
  const source=fs.readFileSync(path.join(root,file),'utf8');
  const proof=inspectSourceContract(root,file,source);
  assert.equal(proof.kind,'wiring-contract');
  assert.equal(proof.liveExecution,'NOT RUN');
  assert.equal(proof.checks,16);assert.equal(proof.detectedFaults,16);
  for(const [from,to] of [
    ["ack: '',","ack: process.env.RWT_WRITES_ACK ?? '',"],
    ['head: checkoutHead()','head: sha'],
    ['defaultBranch: PROTECTED_DEFAULT_BRANCH','defaultBranch: process.env.GITHUB_REF_NAME'],
    ["attempt: process.env.GITHUB_RUN_ATTEMPT ?? ''","attempt: '1'"],
    ['if (!authority.ok) throw','if (false) throw'],
    ["readRunInventoryClaim(process.env.NIGHTLY_RUN_INVENTORY_CLAIM_FILE ?? '', run, target)","readRunInventoryClaim(process.env.OTHER_FILE ?? '', run)"],
    ['if (!verified.ok) throw','if (false) throw'],
    ['runInventoryTokenVerdict(process.env)','runInventoryTokenVerdict({})'],
    ['if (!tokens.ok) throw','if (false) throw'],
    ['const claim = verified.claim;','const claim = other;'],
    ['if (!claimIsInventoryTarget(claim, target)) throw','if (false) throw'],
    ["hasUrl: SUPABASE_URL !== ''",'hasUrl: true'],
    ["hasServiceRole: SERVICE_ROLE !== ''",'hasServiceRole: true'],
    ['if (!credentials.ok) throw new Error(credentials.message);','if (!credentials.ok) test.skip(true, credentials.message);'],
    ['inventoryNightlyRun({ admin: admin as never, claim, target })','inventoryNightlyRun({ admin: admin as never, claim, surfaces: [] })'],
    ['inventoryNightlyRun({ admin: admin as never, claim, target })','inventoryNightlyRun({ admin: admin as never, claim, target: other })'],
    ['console.log(runInventoryReportLine(report,','console.log(JSON.stringify(report),'],
    ["runId: process.env.GITHUB_RUN_ID ?? ''","runId: '1'"],
    ["attempt: process.env.GITHUB_RUN_ATTEMPT ?? '', sha };","attempt: '1', sha };"],
    ["attempt: process.env.GITHUB_RUN_ATTEMPT ?? '', sha };","attempt: process.env.GITHUB_RUN_ATTEMPT ?? '', sha: 'x' };"],
    ['console.log(runInventoryReportLine(report, run));','console.log(runInventoryReportLine(report, other));'],
    ['runInventoryVerdict(report)','{ ok: true, message: \'\' }'],
    ['expect(verdict.ok, verdict.message).toBe(true)','expect(verdict.ok, verdict.message).toBeDefined()'],
    ['persistSession: false','persistSession: true'],
  ]) {
    assert.notEqual(source.replace(from,to),source,from);
    assert.throws(()=>inspectSourceContract(root,file,source.replace(from,to)),/Source wiring contract failed/,from);
  }
  // The route's real imports are required: a type-only or dropped import is not the wiring.
  for(const [from,to] of [
    ['import { inventoryNightlyRun, readRunInventoryClaim,','import type { inventoryNightlyRun, readRunInventoryClaim,'],
    ['runInventoryTokenVerdict, runInventoryVerdict }','runInventoryTokenVerdict }'],
    ['runInventoryReportLine, runInventoryTokenVerdict,','runInventoryReportLine,'],
  ]) {
    assert.notEqual(source.replace(from,to),source,from);
    assert.throws(()=>inspectSourceContract(root,file,source.replace(from,to)),/missing real imports or invalid syntax/,from);
  }
});

// Single-target nightly leg recovery: qualification is the entry point's exact wiring, never a recovery that ran.
test('nightly leg recovery wiring rejects a disconnected authority, claim, account pin or verdict',()=>{
  const file='tests/live/nightly-leg-recovery.live.spec.ts';
  const source=fs.readFileSync(path.join(root,file),'utf8');
  const proof=inspectSourceContract(root,file,source);
  assert.equal(proof.kind,'wiring-contract');
  assert.equal(proof.liveExecution,'NOT RUN');
  assert.equal(proof.checks,23);assert.equal(proof.detectedFaults,23);
  for(const [from,to] of [
    ['deleteAuthorized: authority.deleteAuthorized, hasUrl','deleteAuthorized: false, hasUrl'],
    ["hasUrl: SUPABASE_URL !== ''",'hasUrl: true'],
    ["hasServiceRole: SERVICE_ROLE !== ''",'hasServiceRole: true'],
    ["if (credentials.action === 'fail') throw new Error(credentials.message);","if (credentials.action === 'fail') test.skip(true, credentials.message);"],
    ["test.skip(credentials.action !== 'run', credentials.message);","test.skip(!SUPABASE_URL || !SERVICE_ROLE, 'HOLD');"],
    ['process.env.RWT_WRITES_ACK','process.env.OTHER_ACK'],
    ['process.env.NIGHTLY_LEG_ACCOUNT_DIGEST','process.env.OTHER_DIGEST'],
    ["process.env.NIGHTLY_LEG_ACCOUNT_DIGEST ?? ''","'0'.repeat(64)"],
    // The one J7.c pin repair: in delete mode the shared value is only the repair's `from` (never the pin), a missing one
    // refuses before any credential, and the collector is given no pin (the database derives it).
    ['j7cRepairInput({ shared: ACCOUNT_DIGEST })',"j7cRepairInput({ shared: ACCOUNT_DIGEST || '0'.repeat(64) })"],
    ['if (authority.deleteAuthorized && !repair.ok) throw','if (false) throw'],
    ['if (!repair.ok) throw new Error(repair.message);\n            const recovered','if (false) throw new Error(repair.message);\n            const recovered'],
    ['{ admin, repinFrom: repair.repinFrom, target','{ admin, pin: ACCOUNT_DIGEST, target'],
    ['{ admin, repinFrom: repair.repinFrom, target','{ admin, pin: ACCOUNT_DIGEST, repinFrom: repair.repinFrom, target'],
    ['{ admin, repinFrom: repair.repinFrom, target','{ admin, repinFrom: SERVICE_ROLE, target'],
    ['head: checkoutHead()','head: sha'],
    ['defaultBranch: PROTECTED_DEFAULT_BRANCH','defaultBranch: process.env.GITHUB_REF_NAME'],
    ["attempt: process.env.GITHUB_RUN_ATTEMPT ?? ''","attempt: '1'"],
    ['if (!authority.ok) throw','if (false) throw'],
    ['await readNightlyClaim()','await readNightlyClaim(fetch, other)'],
    ['if (!claimIsTarget(claim)) throw','if (false) throw'],
    ["ack: authority.deleteAuthorized ? ACK : ''",'ack: ACK'],
    ['domain: runOwnedDomain(process.env)',"domain: 'example.com'"],
    ['accountDigest: ACCOUNT_DIGEST || null','accountDigest: null'],
    ['console.log(legRecoveryReportLine(report))','console.log(JSON.stringify(report))'],
    ['console.log(legRecoveryReportLine(report))','console.log(legRecoveryReportLine(report), ACCOUNT_DIGEST)'],
    ['legRecoveryVerdict(report)','{ ok: true, message: \'\' }'],
    ['expect(verdict.ok, verdict.message).toBe(true)','expect(verdict.ok, verdict.message).toBeDefined()'],
    ['persistSession: false','persistSession: true'],
    // #2225 delete-mode producer.
    ["process.env.NIGHTLY_RECOVERY_REPORT_FILE ?? ''","'/tmp/report.json'"],
    ["authority.deleteAuthorized && REPORT_FILE === ''",'false'],
    ['target: NIGHTLY_LEG_RECOVERY_TARGET, occurrenceKey','target: claim, occurrenceKey'],
    ['occurrenceKey: targetKey() })',"occurrenceKey: '2026-12-16' })"],
    ['console.log(runOwnedStartRecoveryLine(recovered))','console.log(JSON.stringify(recovered))'],
    ['expect(recovered.cleared, runOwnedStartRecoveryLine(recovered)).toBe(true)','expect(recovered.cleared, runOwnedStartRecoveryLine(recovered)).toBeDefined()'],
    ['JSON.stringify(recovered.report)','JSON.stringify(recovered)'],
    ["flag: 'wx'","flag: 'w'"],
  ]) {
    assert.notEqual(source.replace(from,to),source,from);
    assert.throws(()=>inspectSourceContract(root,file,source.replace(from,to)),/Source wiring contract failed/,from);
  }
  // The route's real imports are required: a type-only or renamed import is not the wiring.
  for(const [from,to] of [
    ['import { j7cRepairInput, legCredentialVerdict, legRecoveryReportLine, legRecoveryVerdict, readNightlyClaim, recoverNightlyLeg }','import type { j7cRepairInput, legCredentialVerdict, legRecoveryReportLine, legRecoveryVerdict, readNightlyClaim, recoverNightlyLeg }'],
    ['legRecoveryVerdict, readNightlyClaim, recoverNightlyLeg }','readNightlyClaim, recoverNightlyLeg }'],
    ['import { j7cRepairInput, legCredentialVerdict, legRecoveryReportLine','import { j7cRepairInput, legRecoveryReportLine'],
    ['import { j7cRepairInput, legCredentialVerdict','import { legCredentialVerdict'],
  ]) {
    assert.notEqual(source.replace(from,to),source,from);
    assert.throws(()=>inspectSourceContract(root,file,source.replace(from,to)),/missing real imports or invalid syntax/,from);
  }
});

// #1815: qualification is exact source wiring, never a successful deployed sign-in claim.
test('sign-in release wiring rejects disconnected release, landing and artifact controls',()=>{
  const file='tests/live/auth.live.spec.ts';
  const source=fs.readFileSync(path.join(root,file),'utf8');
  const proof=inspectSourceContract(root,file,source);
  assert.equal(proof.liveExecution,'NOT RUN');
  assert.equal(proof.detectedFaults,11);
  for(const [from,to] of [
    ["trace: 'off'","trace: 'on'"],
    ['process.env.EXPECT_RELEASE_SHA','process.env.EXPECTED_RELEASE_SHA'],
    ['requiresReleaseBinding(baseURL)','false'],
    ['requiresReleaseBinding(baseURL)','requiresReleaseBinding(process.env.BASE_URL)'],
    ['async ({ page, baseURL }) =>','async ({ page }) =>'],
    ['servedReleaseVerdict(expectRelease, expectRelease)','{ ok: true }'],
    ['isExpectedAuthLanding(url.pathname, DEFAULT_AUTH_LANDING)','true'],
    ['.toBe(DEFAULT_AUTH_LANDING)','.not.toBe(DEFAULT_AUTH_LANDING)'],
    ["getByTestId('nav-account-avatar')","getByTestId('unrelated')"],
    ['.__APP_RELEASE__ ?? null','.__APP_RELEASE__ ?? expectRelease'],
    ['servedReleaseVerdict(expectRelease, observedRelease)','servedReleaseVerdict(expectRelease, expectRelease)'],
    ['if (bindRelease)','if (false)'],
  ]) assert.throws(()=>inspectSourceContract(root,file,source.replace(from,to)),/Source wiring contract failed/,from);
});

// The two live Stripe specs are never run here: this holds the mode each states and the marker that keeps their accounts off LIVE Stripe.
test('live Stripe wiring rejects a wrong event mode, an unmarked account and a weakened answer, with no live credit',()=>{
  for(const [file,faults,mutants] of [
    ['tests/live/stripe-webhook-readiness.live.spec.ts',9,[
      ['livemode: true','livemode: false'],["type: 'customer.updated'","type: 'customer.subscription.updated'"],
      ["createHmac('sha256', STRIPE_LIVE_WEBHOOK_SECRET)","createHmac('sha256', 'other')"],['.toBe(200)','.toBeLessThan(500)'],
      ['expect(body?.received, JSON.stringify(evidence)).toBe(true)','expect(body?.received, JSON.stringify(evidence)).toBeDefined()'],
      ['.toBeUndefined()','.not.toBeNull()'],['.toBe(400)','.toBe(200)']]],
    ['tests/live/stripe-paid-soft-launch-runtime.live.spec.ts',4,[
      ['app_metadata: { test_account: true }','app_metadata: {}'],['app_metadata: { test_account: true }','user_metadata: { test_account: true }'],
      ['/^sk_live_/ : /^sk_test_/','/^sk_/ : /^sk_/'],['admin.auth.admin.deleteUser(user.id)))','Promise.resolve(user.id)))']]],
  ]) {
    const source=fs.readFileSync(path.join(root,file),'utf8');
    const route=executionRoute(file,root);
    assert.equal(route.runner,'vitest-source-contract');assert.equal(route.applicable,true);assert.equal(route.liveExecution,'NOT RUN');
    const proof=inspectSourceContract(root,file,source);
    assert.equal(proof.liveExecution,'NOT RUN');assert.equal(proof.detectedFaults,faults);
    for(const [from,to] of mutants) {
      assert.notEqual(source.replace(from,to),source,from);
      assert.throws(()=>inspectSourceContract(root,file,source.replace(from,to)),/Source wiring contract failed/,from);
    }
  }
});

test('#1811 browser drivers select source-only contracts, detect verdict and binding faults, and never claim live execution',()=>{
  // Existing Private sources use the same static consumer, not a browser launch.
  const privateSources = [
    "tests/helpers/longformCredentials.ts",
    "tests/live/private-cache.live.spec.ts",
    "tests/live/private-longform-timing.live.spec.ts",
    "tests/live/helpers/zeroHuggingFaceAudit.mjs",
    "tests/live/helpers/zeroHuggingFaceAudit.d.mts",
    "tests/live/helpers/exactSiteModelAudit.mjs",
    "tests/live/helpers/exactSiteModelAudit.d.mts",
    "tests/fixtures/stt-isomorphic/washington-speeches.ts"
];
  for(const [file,required] of [
    ["tests/helpers/longformCredentials.ts","await parity.ownedPagesClosedRow("],
    ["tests/live/private-cache.live.spec.ts", "expect(warmNetwork.attemptedPaths, 'warm reload through Stop must not attempt a model fetch').toEqual([])"],
    ["tests/live/private-longform-timing.live.spec.ts", "await stopBenchmarkRecording(page, 'private-longform-washington', 90_000)"],
    ["tests/live/helpers/zeroHuggingFaceAudit.mjs", "stop: () => context.unroute(isModelAsset, block)"],
    ["tests/live/helpers/zeroHuggingFaceAudit.d.mts", "stop: () => Promise<void>"],
    ["tests/live/helpers/exactSiteModelAudit.mjs", "if (warmModelRequests) violations.push({ code: 'warm-take-refetched-model', count: warmModelRequests });"],
    ["tests/live/helpers/exactSiteModelAudit.d.mts", "export function runOffSiteModelControl(page: Page): Promise<{ pageOk: boolean; workerOk: boolean }>;"],
    ["tests/live/private-cache.live.spec.ts", "const offSiteControl = await runOffSiteModelControl(page)"],
    ["tests/live/private-cache.live.spec.ts", "exactSiteTrackers.push(coldSite);\n          await clearPrivateModelStorage(page);"],
    ["tests/live/private-cache.live.spec.ts", "for (const tracker of exactSiteTrackers) tracker.stop();"],
    ["tests/fixtures/stt-isomorphic/washington-speeches.ts", "opening.length === 1 && middle.length === 1 && tail.length === 1"],
  ]) {
    const source=fs.readFileSync(path.join(root,file),'utf8');
    assert.equal(executionRoute(file,root).runner,'vitest-source-contract');
    assert.equal(executionRoute(file,root).applicable,true);
    const proof=inspectSourceContract(root,file,source);
    assert.equal(proof.liveExecution,'NOT RUN');
    assert.ok(source.includes(required));
    assert.throws(()=>inspectSourceContract(root,file,source.replace(required,'BROKEN_WIRE')),/Source wiring contract failed/);
  }
  const bound=sourceContractBinding(root,[privateSources[0]]).map(entry=>entry.file);
  assert.ok([...privateSources,'tests/evidence/werMetric.ts','tests/release/longform-credential-pairing.test.ts']
    .every(file=>bound.includes(file)));

  const cases=[
    ['tests/live/rwt-abandon-and-two-tabs.live.spec.ts','oldOwnerFence.status',"'PASS'"],
    ['tests/live/rwt-adverse-mic-denied.live.spec.ts',"'mic-denied'","'download-fails'"],
    ['tests/live/rwt-adverse-mic-model.live.spec.ts',"'offline-mid-download'","'download-fails'"],
    ['tests/live/rwt-feedback-association-boundaries.live.spec.ts','if (!fence.writable) {','if (false) {'],
    ['tests/live/rwt-pending-start-navigation.live.spec.ts','recovered.status',"'PASS'"],
    ['tests/live/rwt-save-retry-recovery.live.spec.ts','attemptsVerdict.status',"'PASS'"],
    ['tests/live/helpers/rwtFocusPointsJourney.ts','NO_COMPARISON_ROW, verdict.verdict',"NO_COMPARISON_ROW, 'PASS'"],
    ['tests/live/helpers/rwtAdverseJourney.ts','rows: read.rows','rows: []'],
  ];
  for(const [file,from,to] of cases) {
    const source=fs.readFileSync(path.join(root,file),'utf8');
    const route=executionRoute(file,root);
    assert.equal(route.runner,'vitest-source-contract');assert.equal(route.applicable,true);
    assert.equal(route.consumer,SOURCE_CONSUMER);assert.equal(route.liveExecution,'NOT RUN');
    const witness=inspectSourceContract(root,file,source);
    assert.equal(witness.kind,'wiring-contract');assert.equal(witness.liveExecution,'NOT RUN');
    assert.ok(witness.detectedFaults>=3);
    assert.ok(source.includes(from),`${file}: mutation must change actual source`);
    assert.throws(()=>inspectSourceContract(root,file,source.replace(from,to)),/Source wiring contract failed/);
    assert.throws(()=>inspectSourceContract(root,file,`/* ${source.replaceAll('*/','* /')} */`),/Source wiring contract failed/);
    const importsRemoved=source.replace(/from (['"])(\.\/[^'"]+)\1/g,"from './foreign-helper'");
    assert.notEqual(importsRemoved,source);
    assert.throws(()=>inspectSourceContract(root,file,importsRemoved),/Source wiring contract failed/);
  }
});

 test('billing stack registrations bind paid helper bodies and source-only runner inputs without live credit',()=>{
assert.equal(executionRoute("tests/billing/user-journey/paidValueLoop.ts",root).runner,'vitest-helper');
assert.equal(executionRoute("tests/billing/user-journey/paidValueLoop.ts",root).applicable,true);
assert.equal(executionRoute("tests/billing/user-journey/localStackResources.mjs",root).runner,'vitest-helper');
assert.equal(executionRoute("tests/billing/user-journey/localStackResources.mjs",root).applicable,true);
assert.equal(executionRoute("tests/billing/user-journey/localStackReceipt.mjs",root).runner,'vitest-helper');
assert.equal(executionRoute("tests/billing/user-journey/localStackReceipt.mjs",root).applicable,true);
assert.equal(executionRoute("tests/billing/user-journey/runnerPlan.mjs",root).runner,'vitest-helper');
assert.equal(executionRoute("tests/billing/user-journey/runnerPlan.mjs",root).applicable,true);
assert.equal(executionRoute("tests/billing/user-journey/runnerPreflight.mjs",root).runner,'vitest-helper');
assert.equal(executionRoute("tests/billing/user-journey/runnerPreflight.mjs",root).applicable,true);
for(const helper of ["tests/billing/user-journey/accountDeletionJourney.ts","tests/billing/user-journey/accountDeletionLocalStack.mjs","tests/billing/user-journey/deletionReceipt.mjs"]){
  assert.equal(executionRoute(helper,root).runner,'vitest-helper');assert.equal(executionRoute(helper,root).applicable,true);}
{const file="tests/billing/user-journey/account-deletion.billing.spec.ts";const proof=inspectSourceContract(root,file);assert.equal(proof.liveExecution,'NOT RUN');assert.ok(proof.detectedFaults>0);}
{const file="tests/billing/user-journey/paid-value-loop.billing.spec.ts";const proof=inspectSourceContract(root,file);assert.equal(proof.liveExecution,'NOT RUN');assert.ok(proof.detectedFaults>0);}
{const file="tests/billing/user-journey/closed-tab-retention.billing.spec.ts";const proof=inspectSourceContract(root,file);assert.equal(proof.liveExecution,'NOT RUN');assert.ok(proof.detectedFaults>0);}
{const file="tests/billing/user-journey/journeySteps.mjs";const proof=inspectSourceContract(root,file);assert.equal(proof.liveExecution,'NOT RUN');assert.ok(proof.detectedFaults>0);}
{const file="tests/billing/user-journey/paidLoopSteps.mjs";const proof=inspectSourceContract(root,file);assert.equal(proof.liveExecution,'NOT RUN');assert.ok(proof.detectedFaults>0);}
{const file="tests/billing/user-journey/sandbox-target.local.json";const proof=inspectSourceContract(root,file);assert.equal(proof.liveExecution,'NOT RUN');assert.ok(proof.detectedFaults>0);}
{const file="tests/billing/user-journey/journeySteps.d.mts";const proof=inspectSourceContract(root,file);assert.equal(proof.liveExecution,'NOT RUN');assert.ok(proof.detectedFaults>0);}
{const file="tests/billing/user-journey/localStackReceipt.d.mts";const proof=inspectSourceContract(root,file);assert.equal(proof.liveExecution,'NOT RUN');assert.ok(proof.detectedFaults>0);}
{const file="tests/billing/user-journey/localStackResources.d.mts";const proof=inspectSourceContract(root,file);assert.equal(proof.liveExecution,'NOT RUN');assert.ok(proof.detectedFaults>0);}
{const file="tests/billing/user-journey/paidLoopSteps.d.mts";const proof=inspectSourceContract(root,file);assert.equal(proof.liveExecution,'NOT RUN');assert.ok(proof.detectedFaults>0);}
{const file="tests/billing/user-journey/runnerPlan.d.mts";const proof=inspectSourceContract(root,file);assert.equal(proof.liveExecution,'NOT RUN');assert.ok(proof.detectedFaults>0);}
{const file="tests/billing/user-journey/runnerPreflight.d.mts";const proof=inspectSourceContract(root,file);assert.equal(proof.liveExecution,'NOT RUN');assert.ok(proof.detectedFaults>0);}
{const file="tests/billing/user-journey/localPaymentsSwitch.sh";const proof=inspectSourceContract(root,file);assert.equal(proof.kind,'text-contract');assert.equal(proof.liveExecution,'NOT RUN');assert.equal(proof.detectedFaults,8);}
assert.equal(executionRoute("tests/billing/user-journey/rollbackRehearsal.ts",root).runner,'vitest-helper');
assert.equal(executionRoute("tests/billing/user-journey/rollbackRehearsal.ts",root).applicable,true);
});
