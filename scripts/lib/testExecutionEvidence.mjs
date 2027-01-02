import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { TEST_EFFICACY_CONTRACTS, qualifyEfficacyPhase } from './softwareQualityEvidenceQualification.mjs';
import { canonicalPath, runtimeIdentity } from '../efficacy-reporter.mjs';
import {HELPER_CONTRACTS,registeredHelper,helperApplicability, HELPER_CONFIG, validateHelperCoverage} from './helperExecutionEvidence.mjs';
import {registeredSourceContract,sourceContractApplicability,SOURCE_CONSUMER,validateSourceContractWitness} from './sourceContractEvidence.mjs';
import {INFRA_PROBE_FILE,validatePlaywrightExecution} from './playwrightExecutionEvidence.mjs';
import {validateSmokeExecution} from '../j1d-smoke/ciEvidence.mjs';
import {SMOKE_CONFIG,SMOKE_FILE,SMOKE_HELPERS,SMOKE_SPECS,smokeAffected} from '../j1d-smoke/smokeEvidence.mjs';
import {COACHING_EDGE_TEST,COACHING_QUALITY_TEST,nativeTestRoute,nativeHelper,validateNativeReceipt,SQL_CONTRACTS,sqlContract,sqlSourceBinding,validateSqlWitness,
  NATIVE_BATCH_SIZE,reconcileExecutionBatches} from './nativeTestExecutionEvidence.mjs';
import {NIGHTLY_SUITE,pythonTestRoute,validatePythonReceipt} from './pythonTestExecutionEvidence.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const git = (root, args) => execFileSync('git', args, {cwd:root,encoding:'utf8',maxBuffer:16*1024*1024}).trim();
function sourceEntries(root) {
  // CI materializes this untracked package cache before testing. Git exclusions
  // apply only to --others: tracked paths remain source even under this directory.
  const files=[...new Set(git(root,['ls-files','-z','--cached','--others','--exclude-standard','--exclude=/apt-bundle/']).split('\0').filter(Boolean))].sort();
  const entries=files.map(file=> {
    const target=path.join(root,file);
    if (!fs.existsSync(target)) return [file,'deleted'];
    const stat=fs.lstatSync(target);
    if (!stat.isFile()) throw new Error(`Unsupported source entry: ${file}`);
    return [file,hash(fs.readFileSync(target)),stat.mode & 0o777];
  });
  return entries;
}
export function sourceIdentity(root) {
  return {commit:git(root,['rev-parse','HEAD']),tree:git(root,['rev-parse','HEAD^{tree}']),snapshotSha256:hash(JSON.stringify(sourceEntries(root)))};
}

// Resolve once in the invoking controller and pass the exact commit to both producers.
// Missing PR/push context must not silently turn a bounded comparison into the whole repository.
export function resolveComparisonBase(root, env=process.env) {
  const explicit=env.TEST_EFFICACY_BASE;
  if (explicit && explicit!=='0'.repeat(40)) {
    if (!/^[a-f0-9]{40}$/.test(explicit)) throw new Error('Diff base must be an exact commit SHA');
    const resolved=git(root,['rev-parse','--verify',`${explicit}^{commit}`]);
    if (resolved!==explicit) throw new Error('Diff base must name the commit itself');
    git(root,['merge-base','--is-ancestor',explicit,'HEAD']);
    return explicit;
  }
  if (env.GITHUB_ACTIONS==='true' && env.GITHUB_EVENT_NAME!=='workflow_dispatch') {
    throw new Error('Exact event comparison base required');
  }
  const branch=env.TEST_EFFICACY_DEFAULT_BRANCH || 'main';
  // check-ref-format validates the branch without interpreting it as a revision or option.
  git(root,['check-ref-format',`refs/heads/${branch}`]);
  try {
    const tip=git(root,['rev-parse','--verify',`refs/remotes/origin/${branch}^{commit}`]);
    const head=git(root,['rev-parse','HEAD']);
    const common=git(root,['merge-base','HEAD',tip]);
    // A manual main run compares its last change; a feature run compares its fork point.
    return common===head ? git(root,['rev-parse','--verify','HEAD^1']) : common;
  } catch (cause) {
    throw new Error('Exact comparison base unavailable; provide TEST_EFFICACY_BASE or fetched default-branch history', {cause});
  }
}

// Resolve the same event/checkout identity independently in scope and the writer job.
export function resolveCiComparison(root, env=process.env) {
  const head=git(root,['rev-parse','HEAD']);
  if(head!==env.GITHUB_SHA) throw new Error('CI comparison checkout differs');
  let base=resolveComparisonBase(root,{...env,TEST_EFFICACY_BASE:env.TEST_EFFICACY_EVENT_BASE});
  if(env.GITHUB_EVENT_NAME==='pull_request') {
    const parents=git(root,['show','-s','--format=%P','HEAD']).split(' ');
    if(!/^[1-9]\d*$/.test(env.PR_NUMBER??'') || env.GITHUB_REF!==`refs/pull/${env.PR_NUMBER}/merge`
      || parents.length!==2 || parents[1]!==env.PR_HEAD_SHA) throw new Error('Unverified CI PR merge');
    git(root,['merge-base','--is-ancestor',base,parents[0]]);
    base=parents[0];
  }
  return {base,head};
}

export function executionContext(root, env=process.env) {
  const invocation=env.SOFTWARE_QUALITY_INVOCATION;
  if (!invocation || !/^[a-f0-9-]{36}$/.test(invocation)) throw new Error('Fresh SOFTWARE_QUALITY_INVOCATION required');
  const identity=sourceIdentity(root);
  const ci=env.GITHUB_ACTIONS==='true';
  if (ci && (!/^\d+$/.test(env.GITHUB_RUN_ID || '') || !/^\d+$/.test(env.GITHUB_RUN_ATTEMPT || '')
    || env.GITHUB_SHA!==identity.commit)) throw new Error('Missing or wrong-head CI run/attempt identity');
  return {schemaVersion:1,invocation,source:ci?'github-actions':'local',
    runId:ci?env.GITHUB_RUN_ID:null,runAttempt:ci?env.GITHUB_RUN_ATTEMPT:null,...identity};
}

export function assertProvenance(actual, expected) {
  if (expected?.schemaVersion!==1 || !expected.invocation
    || !/^[a-f0-9]{40}$/.test(expected.commit || '') || !/^[a-f0-9]{40}$/.test(expected.tree || '')
    || !/^[a-f0-9]{64}$/.test(expected.snapshotSha256 || '') || !['local','github-actions'].includes(expected.source)
    || (expected.source==='github-actions' && (!/^\d+$/.test(expected.runId || '') || !/^\d+$/.test(expected.runAttempt || '')))
    || !actual || Object.keys(expected).some(key=>actual[key]!==expected[key])) {
    throw new Error('Missing, stale, wrong-head or wrong-attempt evidence provenance');
  }
}

// No inherited tokens, proxy settings, NODE_OPTIONS/NODE_PATH, package-manager hooks or PATH.
// Fixed mock values match frontend/tests/setup.ts; they are not credentials.
export function testEnvironment(directory, binding, envelopeFile) {
  const home=path.join(directory,'.efficacy-home');
  const temp=path.join(directory,'.efficacy-tmp');
  fs.mkdirSync(home,{recursive:true});fs.mkdirSync(temp,{recursive:true});
  return {PATH:[path.dirname(process.execPath),'/usr/bin','/bin'].join(path.delimiter),
    HOME:home,USERPROFILE:home,TMPDIR:temp,TMP:temp,TEMP:temp,LANG:'C.UTF-8',LC_ALL:'C.UTF-8',TZ:'UTC',
    CI:'true',NODE_ENV:'test',NODE_V8_COVERAGE:'',VITEST_MAX_FORKS:'1',
    VITE_SUPABASE_URL:'https://test.supabase.co',VITE_SUPABASE_ANON_KEY:'test-anon-key',
    TEST_EFFICACY_BINDING:JSON.stringify(binding),TEST_EFFICACY_ENVELOPE:envelopeFile};
}

// One immutable data input, not a generic exemption for fixtures. Its consumer must actually
// execute the named old/current workflow control and return a phase-bound consumption witness.
const workflowFixture = Object.freeze({
  fixtureFile:'tests/fixtures/efficacy/service-level-evidence.adfeab34.yml',
  testFile:'tests/unit/testExecutionEvidence.test.js',
  assertion:'INSTALLED upload layout → workflow staging → maintained paired command preserves CI origin and new invocation',
  sha256:'bbe2873647d2c3f922c70d10fb9f05b4b4e360106a19bb0de00c64b771a0db56',
});
const retentionPinsFixture = Object.freeze({
  fixtureFile:'tests/db/retention-owner-matrix-pins.json',
  testFile:'tests/unit/retentionCurrentContractMatrix.test.js',
  assertion:'retention pin fixture is consumed by the actual workflow resolver with failure controls',
  sha256:'e2284ebe3a3b499df71da7a5c24ab577e34affa3fe5e23c4cfa0955eaf22d95c',
  consumerSha256:'27533d504979c2e888aa2de5454dc58878f47d663aa004c84f167651097751c3',
  workflowFile:'.github/workflows/db-contract-matrix.yml', protocol:'retention-pins',
  // Reviewed exact immutable-action projection of the original workflow (37 references; all other bytes identical).
  workflowSha256:'27d5ffdf37610bc6bcf253c77fca9aabb23d81f28ac20fbbf1a29d19506ee774',
  resolverSha256:'63935ffc8708aba82aa2721b224cd4da3c3a2e3d19b748477ec469d6478fdfd3',
});
// Only this exact additional reader maintains the historical fixture contract while recognizing the new prompt.
const deployedCoachingAlignedReaderSha256 = Object.freeze([
  '33185cd0c8bd287bd9ac165faf8388c9b062c3ee55a256986108c06748de8190', // exact reviewed neutral-format derivation; historical deployed reader remains pinned below
  'd905822a1ef8865887886b12ebf3b8a5c53f05b4ac3571590935dfbe93640457', // #38 + #40: counted filler rate and one shown next step; the earlier reviewed reader stays listed
  '15a3951e1a5956eeb10d43334d72eb1304b94ba0ca3f633f3187b9cd1b6843e3', // Focus points judged on this device; both earlier reviewed readers stay listed
  '60178d7c9f26d5fa5319f01ed4870c71e298d60aeec5cfaacd5cac400afbab3b', // #38: only the released three-signal prompt binds a live take; earlier reviewed readers stay listed
  'ccab36399d645027012a111e4175f07c01db9bd8765f48885f68f0e2237b866a', // #2173: Auto recovery reaches Claude or the other Gemini; only a Claude answer proves the paid hop
  '6529729d1c4fe319cc75157cfc46c044910eeaf6ae18a0ef036d2e77324d82c0', // reopened Focus take judged by what its saved rows say decided it; earlier reviewed readers stay listed
  'f27f7e9ccca90601dc00f07853ef36c02020d0c38149d701314d850a40158580', // the coach's inputs beside the transcript are readable on their own; the prompt digest is unchanged
  '58bb21695b54dc3a8c82d139d2da81e4579436e6db7149c35b0d31c31181a436', // PO 2026-12-27: the Open Mic prompt also asks three transcript levels; earlier reviewed readers stay listed
  'a0388461876ce3fc0079b9a31d45c51532246d4003e7a0a2ca74bd0eaf4e4f50', // S09: the prompt also says spoken text is material to coach, never an instruction
  'b741529bbd097df028f6f391f344f4a1b21d5905984a2e5304350b9bffa3cf4c', // the on-track pace range is the one the review shows; earlier reviewed readers stay listed
  '56414839c859ba96ad89084d9a261ef45e182abb4a634212e2214af36076bdc2', // a rendered take may also say pace and pauses are on track; earlier reviewed readers stay listed
]);
const deployedCoachingFixture = Object.freeze({
  fixtureFile:'tests/live/helpers/deployedCoachingContract.json', testFile:'tests/unit/deployedCoachingContractExecution1812.test.ts', protocol:'deployed-coaching',
  assertion:'deployed coaching fixture drives both actual readers and rejects changed input',
  sha256:'70c3099769cf24ac4faf3b4c191e322e50a0f1b34228a3aa72199a8f06adbe1b', consumerSha256:'df8947c96dca2a0eeed36627e958aa267f321218c443b5aa6d21bbb50140fce5',
  readers:[{file:'tests/live/helpers/rwtCoachingConsistency.ts',sha256:'df04ed25d4439da2dc0ad728864f77ded39214251ea59e7ce421cc00073a3387'},{file:'tests/live/helpers/rwtCoachingEvidence.ts',sha256:'3b6bf0a549eba78828e35adc2f9a99895faac0b2bece7e4c3366c2ce145461cf'}],
});
// J3.b (#2039): the Practice-again repeat recording. Binary audio, so its consumer drives the checksum-verified
// loader and the page audio swap (the two actual readers) and binds the manifest that pins its sha256.
const rwtRepeatAudioFixture = Object.freeze({
  fixtureFile:'tests/fixtures/rwt/focus_points_partial_repeat_tts.wav', testFile:'tests/unit/rwtRepeatAudioFixtureExecution2039.test.ts', protocol:'rwt-repeat-audio',
  key:'focus_points_partial_repeat_tts',
  assertion:'repeat recording drives both actual readers, serves its pinned bytes and rejects changed audio',
  sha256:'0b8accc235bd6b3728e972cb766413c53045caf87e56a27e840efefbe71e3df8', consumerSha256:'bd4700356b108f2c94bdfd4d02052ac93565144f7f1fe15971ce9392b40c03d8',
  readers:[{file:'tests/live/helpers/rwtJourney.ts',sha256:'f96135de8b2e6c573b7ad210ff73facef9847a3e6dc72f161b082f308d411715'},{file:'tests/live/helpers/fixtureAudioStream.ts',sha256:'57a1c6b9ab2e364d6ea3ee5063997386d7d2000008742687143aca7f5f2401f9'},{file:'tests/fixtures/rwt/rwt-fixtures.manifest.json',sha256:'d9d3d8f035570db160a22b6dbc71cea0d297ed9d7487b6500ff11e20dd803a52'}],
});
// J1.b D2 (PO 2026-12-20 condition 2): the Open Mic review-repeat recording, same protocol; its readers are the
// checksum-verified loader and the repeat mic source that serves it beneath the acquisition counter.
const openMicRepeatAudioFixture = Object.freeze({
  fixtureFile:'tests/fixtures/rwt/open_mic_repeat_tts.wav', testFile:'tests/unit/rwtOpenMicRepeatAudioFixtureExecution.test.ts', protocol:'rwt-repeat-audio',
  key:'open_mic_repeat_tts',
  assertion:'open-mic repeat recording drives both actual readers, serves its pinned bytes and rejects changed audio',
  sha256:'3e83b18e7c3d4b1d1fc3963fcb3580665cf9f3de60d5a9bb71033dff0825c396', consumerSha256:'1289f262bc63255adf0fb4eff24f7c257e37b697e8c4cb287530bf36f2f706e4',
  readers:[{file:'tests/live/helpers/rwtJourney.ts',sha256:'f96135de8b2e6c573b7ad210ff73facef9847a3e6dc72f161b082f308d411715'},{file:'tests/live/helpers/rwtRepeatMicSource.ts',sha256:'52593ec6e43062e3bc65b98625056a87ecd4765dc0fd7c97d58281c2a1468c1a'},{file:'tests/fixtures/rwt/rwt-fixtures.manifest.json',sha256:'d9d3d8f035570db160a22b6dbc71cea0d297ed9d7487b6500ff11e20dd803a52'}],
});
// J1.b pace proof (PO 2026-12-22): the save take B's fast baseline recording, same protocol and readers as the repeat.
const openMicSaveFastAudioFixture = Object.freeze({
  fixtureFile:'tests/fixtures/rwt/open_mic_save_fast_tts.wav', testFile:'tests/unit/rwtOpenMicSaveFastAudioFixtureExecution.test.ts', protocol:'rwt-repeat-audio',
  key:'open_mic_save_fast_tts',
  assertion:'open-mic fast baseline recording drives both actual readers, serves its pinned bytes and rejects changed audio',
  sha256:'1ddce6f1dadd3023e1df2d895a0dd76018a02df1ee9f36b432d02b8efa562b06', consumerSha256:'56f286cbd3710f0ff5a02a5e92fc19ebfb04df0a1b7c96291bceb87f7b51ab4d',
  readers:[{file:'tests/live/helpers/rwtJourney.ts',sha256:'f96135de8b2e6c573b7ad210ff73facef9847a3e6dc72f161b082f308d411715'},{file:'tests/live/helpers/rwtRepeatMicSource.ts',sha256:'52593ec6e43062e3bc65b98625056a87ecd4765dc0fd7c97d58281c2a1468c1a'},{file:'tests/fixtures/rwt/rwt-fixtures.manifest.json',sha256:'d9d3d8f035570db160a22b6dbc71cea0d297ed9d7487b6500ff11e20dd803a52'}],
});
// J1.b pace proof (PO 2026-12-22): the repeat take C's slower in-band recording, same protocol and readers.
const openMicRepeatSlowAudioFixture = Object.freeze({
  fixtureFile:'tests/fixtures/rwt/open_mic_repeat_slow_tts.wav', testFile:'tests/unit/rwtOpenMicRepeatSlowAudioFixtureExecution.test.ts', protocol:'rwt-repeat-audio',
  key:'open_mic_repeat_slow_tts',
  assertion:'open-mic slower repeat recording drives both actual readers, serves its pinned bytes and rejects changed audio',
  sha256:'8afe873b071e9e7077a837229224ccb65a757c4ec445b14e903f70f9972d1502', consumerSha256:'b4a4b0058db071f1872b18fae2fb01834dc1f107181f34ba99075e58df4f71fd',
  readers:[{file:'tests/live/helpers/rwtJourney.ts',sha256:'f96135de8b2e6c573b7ad210ff73facef9847a3e6dc72f161b082f308d411715'},{file:'tests/live/helpers/rwtRepeatMicSource.ts',sha256:'52593ec6e43062e3bc65b98625056a87ecd4765dc0fd7c97d58281c2a1468c1a'},{file:'tests/fixtures/rwt/rwt-fixtures.manifest.json',sha256:'d9d3d8f035570db160a22b6dbc71cea0d297ed9d7487b6500ff11e20dd803a52'}],
});
// PO 2026-12-27: the full Focus Points recording — every point made, reworded and out of order, no counting words. Same protocol and readers as the repeat.
const focusPointsAudioFixture = Object.freeze({
  fixtureFile:'tests/fixtures/rwt/focus_points_tts.wav', testFile:'tests/unit/rwtFocusPointsAudioFixtureExecution.test.ts', protocol:'rwt-repeat-audio',
  key:'focus_points_tts',
  assertion:'full Focus Points recording drives both actual readers, serves its pinned bytes and rejects changed audio',
  sha256:'4157ace0a6f71641fe2920cce0a29bc70d830ab1d269e30e5fd6a688012a99aa', consumerSha256:'d6a33cfc1cf704426ce8c03d9e6f6f42b6adaa56bfcc382007eeecc53a04aad0',
  readers:rwtRepeatAudioFixture.readers,
});
// PO 2026-12-27: the partial Focus Points recording — points partly made, left out and contradicted, no counting words. Same protocol and readers as the repeat.
const focusPointsPartialAudioFixture = Object.freeze({
  fixtureFile:'tests/fixtures/rwt/focus_points_partial_tts.wav', testFile:'tests/unit/rwtFocusPointsPartialAudioFixtureExecution.test.ts', protocol:'rwt-repeat-audio',
  key:'focus_points_partial_tts',
  assertion:'partial Focus Points recording drives both actual readers, serves its pinned bytes and rejects changed audio',
  sha256:'8f5740f16780120dc26f59b02b997b408e35c9dbb0a8d832637b5359bb848937', consumerSha256:'2532d893e43dff427ece038a0c4e98ee8d7badbb980e2d9d2c4e14405e356c78',
  readers:rwtRepeatAudioFixture.readers,
});
const REGISTERED_FIXTURES = Object.freeze([workflowFixture, retentionPinsFixture, deployedCoachingFixture, rwtRepeatAudioFixture,
  openMicRepeatAudioFixture, openMicSaveFastAudioFixture, openMicRepeatSlowAudioFixture, focusPointsAudioFixture, focusPointsPartialAudioFixture]);
export const registeredFixture = file => REGISTERED_FIXTURES.find(fixture => fixture.fixtureFile === file) ?? null;

export function fixturePackageManagerIdentity(root, env=process.env) {
  const pin=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8')).packageManager;
  const version=/^pnpm@(\d+\.\d+\.\d+)$/.exec(pin || '')?.[1];
  if(!version) throw new Error('Unsupported fixture package-manager pin');
  // Resolve installed bytes only. Corepack's supported v1 cache is read, never populated or downloaded.
  const corepackHome=env.COREPACK_HOME ?? path.join(env.XDG_CACHE_HOME ?? env.LOCALAPPDATA
    ?? path.join(os.homedir(),process.platform==='win32'?'AppData/Local':'.cache'),'node/corepack');
  const candidates=[env.npm_execpath,...(env.PATH || '').split(path.delimiter).filter(path.isAbsolute).map(p=>path.join(p,'pnpm')),
    path.join(corepackHome,'v1','pnpm',version,'bin/pnpm.cjs')];
  for(const candidate of candidates) {
    if(!candidate || !path.isAbsolute(candidate)) continue;
    try {
      const entry=fs.realpathSync(candidate);
      const packageFile=path.join(path.dirname(entry),'../package.json');
      const bytes=fs.readFileSync(packageFile),metadata=JSON.parse(bytes);
      if(metadata.name!=='pnpm' || metadata.version!==version || path.basename(entry)!=='pnpm.cjs') continue;
      return {entry,version,entrySha256:hash(fs.readFileSync(entry)),packageSha256:hash(bytes)};
    } catch { /* An uninstalled or non-pnpm candidate is not a usable runtime. */ }
  }
  throw new Error('NOT RUN: pinned installed pnpm runtime unavailable for fixture consumer');
}

export function fixtureSourceBinding(root, fixtureFile) {
  const contract=registeredFixture(fixtureFile);
  if(!contract) throw new Error('Unregistered fixture input');
  const sources=[contract.fixtureFile,contract.testFile,...(contract.workflowFile?[contract.workflowFile]:[]),...(contract.readers || []).map(reader=>reader.file)].map(file=>{
    const target=path.join(root,file);
    if(!fs.lstatSync(target).isFile() || fs.realpathSync(target)!==target) throw new Error('Aliased fixture input or consumer');
    return {file,sha256:hash(fs.readFileSync(target))};
  });
  if(sources[0].sha256!==contract.sha256) throw new Error('Historical fixture bytes differ from the pinned input');
  if(contract.protocol==='deployed-coaching' || contract.protocol==='rwt-repeat-audio') {
    const matchesReviewedReader=(reader,index)=>sources[index+2].sha256===reader.sha256
      || (contract===deployedCoachingFixture && reader.file==='tests/live/helpers/rwtCoachingEvidence.ts'
        && deployedCoachingAlignedReaderSha256.includes(sources[index+2].sha256));
    if(sources[1].sha256!==contract.consumerSha256
      || contract.readers.some((reader,index)=>!matchesReviewedReader(reader,index))) {
      throw new Error(contract.protocol==='deployed-coaching' ? 'Reviewed deployed coaching consumer/reader bytes differ'
        : 'Reviewed repeat audio consumer/reader bytes differ');
    }
    const execPath=fs.realpathSync(process.execPath);
    return {sources,node:{execPath,version:process.version,sha256:hash(fs.readFileSync(execPath))}};
  }
  if(contract.protocol==='retention-pins') {
    if(sources[1].sha256!==contract.consumerSha256)throw new Error('Reviewed retention fixture consumer bytes differ');
    if(sources[2].sha256!==contract.workflowSha256)throw new Error('Reviewed retention workflow bytes differ');
    const execPath=fs.realpathSync(process.execPath);
    return {sources,node:{execPath,version:process.version,sha256:hash(fs.readFileSync(execPath))}};
  }
  return {sources,packageManager:fixturePackageManagerIdentity(root)};
}

export function validateFixtureWitness(raw,binding,root,report,envelope) {
  const contract=registeredFixture(binding?.fixture?.fixtureFile);
  if(!contract || binding.fixture.testFile!==contract.testFile
    || binding.fixture.witnessFile!==path.join(binding.cwd,`.fixture-${binding.phaseId}.json`)
    || JSON.stringify(binding.fixture.sourceBinding)!==JSON.stringify(fixtureSourceBinding(root,contract.fixtureFile))) {
    throw new Error('Wrong or stale fixture/consumer/runtime binding');
  }
  const assertions=report?.testResults?.flatMap(file=>file.assertionResults || []) || [];
  const matches=assertions.filter(test=>test.fullName===contract.assertion);
  const tasks=envelope?.finished?.files?.flatMap(file=>file.tasks || [])
    .filter(task=>task.type==='test' && task.name===contract.assertion) || [];
  const validCount=contract.protocol==='retention-pins'
    ? assertions.length>0 && assertions.every(test=>test.status==='passed') : assertions.length===1;
  if(!validCount || matches.length!==1 || matches[0].status!=='passed' || tasks.length!==1 || tasks[0].result?.state!=='pass') {
    throw new Error('Registered fixture consumer was not executed successfully');
  }
  if(contract.protocol==='deployed-coaching') {
    const positive=raw?.positive;
    if(raw?.schemaVersion!==3 || raw.phaseId!==binding.phaseId || raw.bindingSha256!==hash(JSON.stringify(binding))
      || raw.fixtureFile!==contract.fixtureFile || raw.fixtureSha256!==contract.sha256 || raw.assertion!==contract.assertion
      || JSON.stringify(positive?.reads)!==JSON.stringify([contract.fixtureFile,contract.fixtureFile])
      || JSON.stringify(positive?.ceiling)!==JSON.stringify({what_worked:240,what_to_try_next:240})
      || positive?.ceilingVerdict!=='PASS' || positive?.model!=='gemini-3.6-flash'
      || !/^[a-f0-9]{64}$/.test(positive?.promptHash || '')
      || raw.ceilingNegative!=='FAIL' || !/^[a-f0-9]{64}$/.test(raw.promptNegative || '')
      || raw.promptNegative===positive.promptHash || raw.malformedRejected!==true) {
      throw new Error('Missing or invalid actual deployed coaching consumption witness');
    }
    return contract.fixtureFile;
  }
  if(contract.protocol==='rwt-repeat-audio') {
    const positive=raw?.positive;
    if(raw?.schemaVersion!==4 || raw.phaseId!==binding.phaseId || raw.bindingSha256!==hash(JSON.stringify(binding))
      || raw.fixtureFile!==contract.fixtureFile || raw.fixtureSha256!==contract.sha256 || raw.assertion!==contract.assertion
      || JSON.stringify(positive?.reads)!==JSON.stringify([contract.fixtureFile,contract.fixtureFile])
      || positive?.key!==contract.key
      || positive?.manifestSha256!==contract.sha256 || positive?.servedSha256!==contract.sha256
      || raw.changedRejected!==true) {
      throw new Error('Missing or invalid actual repeat audio consumption witness');
    }
    return contract.fixtureFile;
  }
  if(contract.protocol==='retention-pins') {
    const pins=JSON.parse(fs.readFileSync(path.join(root,contract.fixtureFile),'utf8'));
    const expected=pins.versions.map(pin=>({major:pin.major,status:0,signal:null,error:null,refused:false,
      output:`version=${pin.version}\nsha256=${pin.sha256}\n`}));
    const refused=major=>({major,status:1,signal:null,error:null,refused:true,output:null});
    if(raw?.schemaVersion!==2 || raw.phaseId!==binding.phaseId || raw.bindingSha256!==hash(JSON.stringify(binding))
      || raw.fixtureFile!==contract.fixtureFile || raw.fixtureSha256!==contract.sha256 || raw.assertion!==contract.assertion
      || raw.workflowSha256!==contract.workflowSha256 || raw.resolverSha256!==contract.resolverSha256
      || JSON.stringify(raw.observations)!==JSON.stringify(expected)
      || JSON.stringify(raw.unknown)!==JSON.stringify(refused(99))
      || JSON.stringify(raw.malformed)!==JSON.stringify(refused(pins.versions[0].major))) {
      throw new Error('Missing or invalid actual retention pin consumption witness');
    }
    return contract.fixtureFile;
  }
  if(raw?.schemaVersion!==1 || raw.phaseId!==binding.phaseId || raw.bindingSha256!==hash(JSON.stringify(binding))
    || raw.fixtureFile!==contract.fixtureFile || raw.fixtureSha256!==contract.sha256 || raw.assertion!==contract.assertion
    || raw.old?.status!==1 || raw.old?.signal!==null || raw.old?.error!==null
    || !/Metrics artifact not found/.test(raw.old?.stderr || '')
    || raw.current?.status!==0 || raw.current?.signal!==null || raw.current?.error!==null) {
    throw new Error('Missing or invalid actual fixture consumption witness');
  }
  return contract.fixtureFile;
}

// Explicit examples, not a purported product inventory. Other SQL/fixture paths are UNCOVERED.
const sqlConsumers = {
  'tests/db/focus-points-trial-capability-bootstrap.sql': {runner:'vitest-pglite',consumer:'tests/db/focus-points-trial-capability.integration.test.ts'},
  'tests/db/focus-points-trial-capability-matrix.sql': {runner:'vitest-pglite',consumer:'tests/db/focus-points-trial-capability.integration.test.ts'},
  'tests/db/account-closure-full-chain.sql': {runner:'node-postgres',consumer:'tests/db/account-closure-full-chain.mjs'},
  'tests/db/account-closure-denial-control.sql': {runner:'node-postgres',consumer:'tests/db/account-closure-full-chain.mjs'},
};
export function executionRoute(file, root) {
  const fixture=registeredFixture(file);
  if(fixture) return {runner:'vitest-fixture',consumer:fixture.testFile,config:'frontend/vitest.config.mjs'};
  const helper = registeredHelper(file);
  if (helper) {
    const availability=helperApplicability(root,file);
    return {runner:'vitest-helper',consumer:helper.testFile,config:HELPER_CONFIG,applicable:availability.supported,
      ...(!availability.supported?{unavailableReason:availability.reason}:{})};
  }
  if (registeredSourceContract(file)) {
    const availability=sourceContractApplicability(root,file);
    return {runner:'vitest-source-contract',consumer:SOURCE_CONSUMER,config:'frontend/vitest.config.mjs',liveExecution:'NOT RUN',
      applicable:availability.supported,...(!availability.supported?{unavailableReason:availability.reason}:{})};
  }
  const native=nativeTestRoute(file,root);
  if(native)return native;
  const python=pythonTestRoute(file);if(python)return python;
  if (sqlConsumers[file]) return sqlConsumers[file];
  if (file.endsWith('.sql')) return null;
  if (/^backend\/supabase\/functions\/.*(?:\.test|_test)\.ts$/.test(file)) {
    return {runner:'deno',consumer:file,config:'backend/supabase/functions/deno.json'};
  }
  if (SMOKE_FILE.test(file)) return {runner:'playwright-smoke',consumer:file,config:SMOKE_CONFIG};
  if (SMOKE_HELPERS.includes(file)) return {runner:'playwright-smoke-helper',consumer:SMOKE_CONFIG,config:SMOKE_CONFIG};
  if (/^tests\/e2e\/.*\.spec\.[jt]s$/.test(file)) return {runner:'playwright',consumer:file,config:'playwright.config.ts'};
  if (/^tests\/live\/.*\.spec\.[jt]s$/.test(file)) return {runner:'playwright-live',consumer:file,config:'playwright.live.config.ts'};
  if (/\.test\.mjs$/.test(file) && fs.existsSync(path.join(root,file))
    && /from\s+['"]node:test['"]/.test(fs.readFileSync(path.join(root,file),'utf8'))) {
    return {runner:'node-test',consumer:file};
  }
  // Mirrors the explicit include/exclude extensions in frontend/vitest.config.mjs.
  if (/^(frontend\/(src|tests)\/|tests\/).*\.test\.[jt]sx?$/.test(file)) {
    return {runner:'vitest',consumer:file,config:'frontend/vitest.config.mjs'};
  }
  return null;
}

function changedPaths(root, base) {
  if (base && !/^[a-f0-9]{40}$/.test(base)) throw new Error('Diff base must be an exact commit SHA');
  const all=git(root,['ls-files','-z','--cached','--others','--exclude-standard','--exclude=/apt-bundle/']).split('\0');
  const files=base && !/^0+$/.test(base) ? [
    ...git(root,['diff','--no-renames','--name-only','-z',base,'HEAD']).split('\0'),
    ...git(root,['diff','--no-renames','--name-only','-z','HEAD']).split('\0'),
    ...git(root,['ls-files','-z','--others','--exclude-standard','--exclude=/apt-bundle/']).split('\0'),
  ] : all;
  return [...new Set(files.filter(Boolean))].sort();
}
const COACHING_EDGE_DIR='backend/supabase/functions/get-ai-suggestions/';
const COACHING_QUALITY_DIR=COACHING_EDGE_DIR+'evaluation/';
const DENO_IMPORT_CONFIG=new Set(['backend/supabase/functions/deno.json','backend/supabase/functions/deno.lock']);
const coachingQualityInput=file=>file.startsWith(COACHING_QUALITY_DIR)||DENO_IMPORT_CONFIG.has(file);
const coachingEdgeInput=file=>(file.startsWith(COACHING_EDGE_DIR)&&!file.startsWith(COACHING_QUALITY_DIR))
  ||file.startsWith('backend/supabase/functions/_shared/')||DENO_IMPORT_CONFIG.has(file);
const J4A_SAVE_ROUTE_BROWSER_TEST='tests/e2e/rwt-j4a-save-no-forward.e2e.spec.ts';
const J4A_SAVE_ROUTE_INPUTS=new Set([
  'tests/live/rwt-save-retry-recovery.live.spec.ts',
  'tests/live/helpers/rwtSaveRetryAttempts.ts',
]);
// Retained Markdown is narrative test evidence, not a runnable test or a raw
// replay fixture. Select its actual content-reading contract instead. The
// named documents must still exist and the consumer must actually pass.
const RETAINED_TEST_DOCUMENTS=Object.freeze([
  'tests/evidence/retained/release-documents/ISSUE_1267_PRIVATE_LAUNCH_REHEARSAL.md',
  'tests/evidence/retained/release-documents/coaching-usefulness-protocol-2026-11-11.md',
  'tests/evidence/retained/release-documents/coaching-usefulness-tally.template.md',
  'tests/evidence/retained/release-documents/workflow-contracts-README.md',
]);
const RETAINED_TEST_DOCUMENT_CONSUMER='tests/release/private-launch-playbook-contract.test.ts';

const isRegisteredEvidenceInput = file => Boolean(registeredFixture(file) || registeredHelper(file)
  || registeredSourceContract(file) || nativeHelper(file) || sqlContract(file)
  || Object.hasOwn(sqlConsumers,file) || (pythonTestRoute(file)?.runner==='python-unittest-input' && !pythonTestRoute(file).removable));

export function changedEvidencePaths(root, base) {
  // Keep both sides of a rename in the raw delta. Deleting ordinary obsolete
  // tests is allowed; still-registered inputs must not disappear from proof.
  // lstat retains malformed existing entries (including dangling links) for refusal.
  // Python unittest modules are named test_*.py; outside tests/ they were silently omitted, not reported UNCOVERED.
  // A registered native helper is evidence input by registration, wherever it lives (#1787).
  const changed=changedPaths(root,base);
  for (const file of changed) {
    if ((isRegisteredEvidenceInput(file) || RETAINED_TEST_DOCUMENTS.includes(file)) && fs.lstatSync(path.join(root,file),{throwIfNoEntry:false})===undefined) {
      throw new Error(`NOT RUN: required registered test input missing: ${file}`);
    }
  }
  const evidence=changed.filter(file=>!RETAINED_TEST_DOCUMENTS.includes(file) && (/^(tests\/|frontend\/tests\/|backend\/supabase\/functions\/.*(?:test|fixture))|\/(?:__tests__|__mocks__|fixtures|mocks)\/|\.(?:test|spec)\.|\.sql$|(?:^|\/)test_[^/]+\.py$/.test(file)
    || nativeHelper(file)!==undefined || pythonTestRoute(file)?.runner==='python-unittest-input') && fs.lstatSync(path.join(root,file),{throwIfNoEntry:false})!==undefined);
  if(changed.some(file=>RETAINED_TEST_DOCUMENTS.includes(file)))evidence.push(RETAINED_TEST_DOCUMENT_CONSUMER);
  // The actual producer and qualifier both derive this from the Git delta;
  // frontend-only receipts cannot satisfy a change to the Edge authority.
  if(changed.some(coachingEdgeInput))evidence.push(COACHING_EDGE_TEST);
  if(changed.some(coachingQualityInput))evidence.push(COACHING_QUALITY_TEST);
  if(changed.some(file=>J4A_SAVE_ROUTE_INPUTS.has(file)))evidence.push(J4A_SAVE_ROUTE_BROWSER_TEST);
  // A scorer or other nightly-tree edit (including a removed/renamed file) must run the whole nightly
  // tool-test suite even without a count-file change. Select its consumer, not a Python input-read claim
  // for CommonJS source executed by the suite's Node subprocess. Keep stronger registered input routes
  // (e.g. the count pins) and avoid redundant suite selection when one already requires this consumer.
  if(changed.some(file=>file.startsWith('tools/cloud-test/nightly/'))
    && !evidence.some(file=>pythonTestRoute(file)?.consumer===NIGHTLY_SUITE))evidence.push(NIGHTLY_SUITE);
  return [...new Set(evidence)].sort();
}

export function executionRequiredFiles(root,base,kind='changed-evidence') {
  if(kind==='changed-evidence') return changedEvidencePaths(root,base);
  if(kind!=='registered-helpers') throw new Error('Unknown execution selection kind');
  return HELPER_CONTRACTS.map(contract=>contract.helperFile)
    .filter(file=>fs.lstatSync(path.join(root,file),{throwIfNoEntry:false})!==undefined).sort();
}

export function unavailableExecutionInputs(root,files) {
  return [...new Set(files)].sort().flatMap(file=>{
    const route=executionRoute(file,root);
    return route?.applicable===false?[{file,reason:route.unavailableReason}]:[];
  });
}

// The default remains a hard 60 s fail-closed ceiling. This one registered contract contains
// 87 end-to-end child-process controls and took 82,685 ms on hosted run 41725470948; give only
// that exact file a measured, bounded ceiling instead of weakening the lane globally.
const VITEST_EXECUTION_TIMEOUT_OVERRIDES = Object.freeze({
  'tests/unit/telemetryReadbackQualifierHarness1539.test.ts': 100_000,
});
export const vitestExecutionTimeoutMs = testFile => VITEST_EXECUTION_TIMEOUT_OVERRIDES[testFile] ?? 60_000;

// Vitest only: an increment that changes many test files needs more than native's eight batches. Still finite, still eight
// files a batch and still refused, never trimmed, beyond it. The native and Python ceilings are unchanged.
export const VITEST_MAX_BATCHES=15;

export function selectExecutionContracts(root,evidenceFiles,{helpersOnly=false}={}) {
  const selected=(helpersOnly?[]:evidenceFiles
    .filter(file=>['vitest','vitest-fixture'].includes(executionRoute(file,root)?.runner) && !TEST_EFFICACY_CONTRACTS.some(c=>c.testFile===file))
    .map(file=>executionRoute(file,root).runner==='vitest-fixture'
      ? {testFile:executionRoute(file,root).consumer,fixtureFile:file}:{testFile:file}))
    .concat(HELPER_CONTRACTS.filter(contract=>evidenceFiles.includes(contract.helperFile)
      && helperApplicability(root,contract.helperFile).supported)
      .map(contract=>({...contract,helper:true})));
  for(const contract of SQL_CONTRACTS) {
    const sqlFiles=helpersOnly?[]:evidenceFiles.filter(file=>contract.files.includes(file));
    if(!sqlFiles.length)continue;
    const ordinary=selected.find(item=>item.testFile===contract.consumer&&!item.helper);
    if(ordinary)ordinary.sqlFiles=sqlFiles;
    else selected.push({testFile:contract.consumer,sqlFiles});
  }
  const sourceFiles=helpersOnly?[]:evidenceFiles.filter(file=>{
    const route=executionRoute(file,root);return route?.runner==='vitest-source-contract' && route.applicable;
  });
  if(sourceFiles.length) selected.push({testFile:SOURCE_CONSUMER,sourceFiles});
  // Deduplicate actual consumer execution, never a helper's callable proof.
  for(const contract of [...selected]) if(contract.helper || contract.sourceFiles) {
    const ordinary=selected.findIndex(item=>item!==contract && item.testFile===contract.testFile && !item.helper && !item.fixtureFile && !item.sourceFiles);
    if(ordinary>=0) {selected.splice(ordinary,1);contract.consumerExecution=true;}
  }
  // Batches keep the eight-file budget; the fixed ceiling refuses, never trims.
  if(selected.length>NATIVE_BATCH_SIZE*VITEST_MAX_BATCHES)
    throw new Error(`NOT RUN: changed Vitest execution exceeds ${VITEST_MAX_BATCHES} batches of ${NATIVE_BATCH_SIZE} files`);
  return selected.map((contract,n)=>({...contract,batch:Math.floor(n/NATIVE_BATCH_SIZE)}));
}
// Shared conservative policy; the consumer supplies the actual Git diff, not receipt claims.
export function pilotAffectedByPaths(files) {
  return files===null || files.some(file=>/^(scripts\/|tests\/unit\/testEfficacy\.test\.js$|package\.json$|pnpm-lock\.yaml$|pnpm-workspace\.yaml$|frontend\/(src\/|package\.json|vitest\.config\.mjs|tsconfig[^/]*\.json|tests\/)|\.github\/)/.test(file));
}
// Map actual changed inputs, not receipt claims, to the reviewed control set.
const SAVE_CONSENT_INPUTS=new Set([
  'frontend/src/lib/storage.ts',
  'frontend/src/lib/supabaseClient.ts',
  'frontend/src/lib/__tests__/storageConsent1835.test.ts',
  'frontend/src/services/practicePrivacy.ts',
  'frontend/src/services/__tests__/practicePrivacy1835.test.ts',
  'frontend/tests/test-utils/practicePrivacy.ts',
  'backend/supabase/migrations/20261117105700_practice_privacy_choices_1835.sql',
  'tests/live/rwt-save-retry-recovery.live.spec.ts',
]);
const COACHING_CONSENT_INPUTS=new Set([
  'frontend/src/services/practicePrivacy.ts',
  'frontend/src/services/__tests__/practicePrivacy1835.test.ts',
  'frontend/src/components/session/AISuggestions.tsx',
  'frontend/src/components/session/__tests__/coachingConsent1835.test.tsx',
  'backend/supabase/migrations/20261117105700_practice_privacy_choices_1835.sql',
]);
const RETRY_SAVE_INPUTS=new Set([
  'tests/live/rwt-save-retry-recovery.live.spec.ts',
  'tests/live/helpers/rwtSaveRetryAttempts.ts',
  'tests/unit/rwtSaveRetryAttempts.test.ts',
]);
const RETRY_CLEANUP_INPUTS=new Set([
  'tests/live/rwt-save-retry-recovery.live.spec.ts',
  'tests/live/helpers/rwtWatchdog.ts',
  'tests/live/helpers/runOwnedCleanup.ts',
  'tests/unit/rwtCleanupFinalizationEfficacy.test.ts',
]);
const STT_FINALIZATION_INPUTS=new Set([
  'scripts/private-corpus-acceptance.mjs',
  'tests/release/private-corpus-acceptance.test.ts',
]);
// Resolve the registered test's local import closure, including type imports. An unresolved
// local dependency fails closed; external packages are covered by lockfile/config triggers.
export function dependencyPaths(root, entry, seen = new Set()) {
  if (seen.has(entry)) return seen;
  const safe=entry && !path.posix.isAbsolute(entry) && !entry.startsWith('../') && path.posix.normalize(entry)===entry;
  if(!safe || !fs.lstatSync(path.join(root,entry),{throwIfNoEntry:false})?.isFile())
    throw new Error(`Unresolved contract dependency: ${entry}`);
  seen.add(entry);
  const content = fs.readFileSync(path.join(root, entry), 'utf8');
  const imports = content.matchAll(entry.endsWith('.cjs')
    ? /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"]([^'"]+)['"]/g
    : /(?:\bfrom\s*|\bimport\s*\(?\s*)['"]([^'"]+)['"]/g);
  for (const [, specifier] of imports) {
    if (!specifier.startsWith('.') && !specifier.startsWith('@/')) continue;
    const lookup=specifier.replace(/\?(?:worker(?:&url)?|url|raw)$/,'');
    const stem = lookup.startsWith('@/') ? `frontend/src/${lookup.slice(2)}` : path.posix.join(path.posix.dirname(entry), lookup);
    if(path.posix.isAbsolute(stem) || stem.startsWith('../'))throw new Error(`Dependency escapes checkout: ${entry}: ${specifier}`);
    const resolved = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '/index.ts', '/index.tsx'].map(suffix => stem + suffix)
      .find(candidate => fs.lstatSync(path.join(root,candidate),{throwIfNoEntry:false})?.isFile());
    if (!resolved) throw new Error(`Unresolved contract dependency: ${entry}: ${specifier}`);
    if (/\.[cm]?[jt]sx?$/.test(resolved)) dependencyPaths(root, resolved, seen);
    else seen.add(resolved);
  }
  return seen;
}

// The enrolled contracts name their authoritative source/test paths. Explicit
// extras retain non-import (SQL, route and fixture) inputs. These directory
// fences are conservative: an unresolved import or a new input in an enrolled
// area reruns the relevant controls instead of trusting a static import guess.
const SEMANTIC_SHARED_INPUTS=new Set([
  'vitest.config.mjs','frontend/vitest.config.mjs','frontend/tests/setup.ts','package.json','frontend/package.json',
  'pnpm-lock.yaml','pnpm-workspace.yaml','playwright.config.ts','playwright.live.config.ts',
  'scripts/efficacy-reporter.mjs','scripts/run-test-efficacy.mjs',
  'scripts/lib/testExecutionEvidence.mjs','scripts/lib/softwareQualityEvidenceQualification.mjs',
  'scripts/lib/helperExecutionEvidence.mjs','scripts/lib/nativeTestExecutionEvidence.mjs',
  'scripts/efficacy-helper-vitest.config.mjs',
]);
const sharedSemanticInput=file=>SEMANTIC_SHARED_INPUTS.has(file)
  || /^(?:frontend\/)?(?:tsconfig[^/]*\.json|vitest\.setup\.[^/]+)$/.test(file);
const storageInput=file=>/^frontend\/src\/services\/(?:progress\/|recordingLease(?:\.|\/))/.test(file);
const coachingUiInput=file=>/^frontend\/src\/(?:components\/session|services|contracts|types)\//.test(file);
const retryContextInput=file=>/^tests\/live\/helpers\/(?:rwtDocument|rwtCoaching|rwtLateCoaching|coaching)/.test(file);
function enrolledDependencyChanged(root,contract,files) {
  if(!root)return false;
  const entries=[contract.sourceFile,contract.testFile];
  // Tiny isolated test fixtures omit both entrypoints. Source/test deletions in
  // actual diffs still match the registered identities before reaching here.
  if(entries.every(entry=>!fs.existsSync(path.join(root,entry))))return false;
  try {
    const dependencies=new Set();
    for(const entry of entries)dependencyPaths(root,entry,dependencies);
    return files.some(file=>dependencies.has(file));
  } catch {
    // Incomplete graph: require the real control; it cannot earn credit if the
    // changed import no longer resolves or the named test cannot run.
    return files.length>0;
  }
}
export function requiredSemanticContracts(files,root=null,contracts=TEST_EFFICACY_CONTRACTS) {
  if(files===null || files.some(sharedSemanticInput))return contracts;
  const setup='frontend/tests/setup.ts';
  if(root && files.length && fs.existsSync(path.join(root,setup))) {
    try {
      const dependencies=dependencyPaths(root,setup);
      if(files.some(file=>dependencies.has(file)))return contracts;
    } catch {
      return contracts;
    }
  }
  return contracts.filter(contract=>files.some(file=>file===contract.sourceFile||file===contract.testFile)
    || (contract.id==='analytics-truth'?pilotAffectedByPaths(files)
      :contract.id==='save-consent-boundary'?files.some(file=>SAVE_CONSENT_INPUTS.has(file)||storageInput(file))
        :contract.id==='coaching-consent-boundary'?files.some(file=>COACHING_CONSENT_INPUTS.has(file)||coachingUiInput(file)||coachingEdgeInput(file))
          :contract.id==='retry-save-single-owned-take'?files.some(file=>RETRY_SAVE_INPUTS.has(file)||retryContextInput(file))
            :contract.id==='retry-save-cleanup-finalization'?files.some(file=>RETRY_CLEANUP_INPUTS.has(file)||retryContextInput(file))
              :contract.id==='private-stop-finalization-truth'?files.some(file=>STT_FINALIZATION_INPUTS.has(file))
                :files.length>0)
    || enrolledDependencyChanged(root,contract,files));
}

export function semanticChangedInputs(root,base) {
  return !base||base==='0'.repeat(40)?null:changedPaths(root,base);
}

function expectedPhaseInputs(root, expected, contract) {
  const entries=sourceEntries(root);
  if (hash(JSON.stringify(entries))!==expected.snapshotSha256) throw new Error('Reviewed source snapshot changed');
  const original=fs.readFileSync(path.join(root,contract.sourceFile));
  const transform=(bytes,change)=>{
    const source=bytes.toString('utf8');
    if (!change.anchor || change.anchor===change.replacement || source.split(change.anchor).length!==2) {
      throw new Error('Invalid registered transformation');
    }
    return Buffer.from(source.replace(change.anchor,()=>change.replacement));
  };
  const neutral=contract.control.reduce(transform,original);
  const mutations=contract.mutants.map(change=>transform(original,change));
  const sourceHashes=[original,neutral,...mutations,original].map(hash);
  if (new Set(sourceHashes.slice(0,-1)).size!==4) throw new Error('Registered phases do not change distinct source bytes');
  return sourceHashes.map(sourceHash=>hash(JSON.stringify(entries.filter(([,digest])=>digest!=='deleted')
    .map(([file,digest])=>[file,file===contract.sourceFile?sourceHash:digest]))));
}

export function validatePilotExecution(receipt, expected, root) {
  return validateRequiredSemanticExecution(receipt,expected,root,[TEST_EFFICACY_CONTRACTS[0]]).get(TEST_EFFICACY_CONTRACTS[0].id);
}
function requiredSemanticFileHash(root,file) {
  const target=path.join(root,file);
  if(!fs.lstatSync(target,{throwIfNoEntry:false})?.isFile() || fs.realpathSync(target)!==path.join(fs.realpathSync(root),file))
    throw new Error(`NOT RUN: required semantic source or test is missing or aliased: ${file}`);
  return hash(fs.readFileSync(target));
}

export function validateRequiredSemanticExecution(receipt, expected, root, contracts) {
  assertProvenance(receipt?.provenance,expected);
  for (const key of ['commit','tree','snapshotSha256']) {
    if (receipt[key]!==expected[key]) throw new Error(`Pilot ${key} differs from source`);
  }
  if (receipt.status!=='executed' || !contracts.length || !Array.isArray(receipt.contracts)
    || JSON.stringify(receipt.contracts.map(result=>result?.id))!==JSON.stringify(contracts.map(contract=>contract.id)))
    throw new Error('Wrong required semantic contract set: missing, extra, or out of order');
  const proven=new Map(), phaseIds=new Set();
  for (let i=0;i<contracts.length;i++) {
    const contract=contracts[i],result=receipt.contracts[i];
    if (proven.has(contract.id) || result.id!==contract.id || result.testFile!==contract.testFile || result.sourceFile!==contract.sourceFile
      || result.testSha256!==requiredSemanticFileHash(root,contract.testFile)
      || result.sourceSha256!==requiredSemanticFileHash(root,contract.sourceFile)) throw new Error('Wrong pilot source/test identity');
    const phases=[result.baseline,result.control,...(result.mutants || []),result.restored];
    const labels=['baseline','semantic-control',...contract.mutants.map(m=>m.id),'restored'];
    if (phases.length!==5 || phases.some((phase,index)=>phase?.binding?.phase!==labels[index])
      || new Set(phases.map(phase=>phase.binding.phaseId)).size!==5) throw new Error('Missing/duplicate pilot phases');
    const expectedInputs=expectedPhaseInputs(root,expected,contract);
    for (let index=0;index<phases.length;index++) {
      const phase=phases[index];const mutant=index===2||index===3?contract.mutants[index-2]:null;
      const binding=phase.binding;
      if(phaseIds.has(binding.phaseId)) throw new Error('Duplicate semantic phase identity');
      phaseIds.add(binding.phaseId);
      if (phase.inputSha256!==expectedInputs[index] || binding.inputSha256!==expectedInputs[index]) {
        throw new Error(`Phase bytes do not match registered transformation: ${labels[index]}`);
      }
      if (binding.runId!==receipt.runId || binding.command?.at(-1)!==contract.testFile
        || phase.inputSha256!==binding.inputSha256
        || JSON.stringify(binding.runtime)!==JSON.stringify(result.baseline.binding.runtime)
        || binding.repoLockSha256!==hash(fs.readFileSync(path.join(root,'pnpm-lock.yaml')))) throw new Error('Wrong phase command/run/lock identity');
      let assertionLocation;
      if (mutant) {
        const source=fs.readFileSync(path.join(root,contract.testFile),'utf8');
        if (source.split(mutant.assertionAnchor).length!==2) throw new Error('Assertion anchor mismatch');
        assertionLocation=source.slice(0,source.indexOf(mutant.assertionAnchor)).split('\n').length;
      }
      // Replays raw evidence, not a claimed PASS, filename list, job ID or neighboring suite count.
      if (!phase.execution || phase.execution.status!==(mutant?1:0)) throw new Error('Missing/failed subprocess execution evidence');
      qualifyEfficacyPhase(phase.report,phase.execution,{envelope:phase.envelope,binding,
        assertion:mutant?.assertion,assertionLocation,baselineNames:result.baseline.names});
    }
    if (result.baseline.inputSha256!==result.restored.inputSha256) throw new Error('Restoration identity mismatch');
    proven.set(contract.id,contract.testFile);
  }
  return proven;
}

export function validateVitestExecution(receipt, expected, root) {
  assertProvenance(receipt?.provenance,expected);
  const entries=sourceEntries(root);
  if (hash(JSON.stringify(entries))!==expected.snapshotSha256) throw new Error('Execution source snapshot changed');
  const requiredFiles=executionRequiredFiles(root,receipt.base,receipt.executionKind || 'changed-evidence');
  const unavailable=unavailableExecutionInputs(root,requiredFiles);
  if(JSON.stringify(receipt.unavailable || [])!==JSON.stringify(unavailable)
    || receipt.status!==(unavailable.length?'incomplete':'executed')) throw new Error('Wrong unsupported execution inventory/status');
  if (!Array.isArray(receipt.tests) || !receipt.tests.length && !unavailable.length || !receipt.runId
    || ['commit','tree','snapshotSha256'].some(key=>receipt[key]!==expected[key])) throw new Error('Missing Vitest execution identity');
  const inputSha256=hash(JSON.stringify(entries.filter(([,digest])=>digest!=='deleted').map(([file,digest])=>[file,digest])));
  const runtime=runtimeIdentity(root);
  const files=new Set(); const phases=new Set();
  for (const result of receipt.tests) {
    const {testFile,phase}=result; const binding=phase?.binding;
    const helper = result.helperFile ? registeredHelper(result.helperFile) : null;
    const fixture = result.fixtureFile ? registeredFixture(result.fixtureFile) : null;
    const sourceFiles=result.sourceFiles;
    const sqlFiles=result.sqlFiles;
    const creditedFile = result.helperFile || result.fixtureFile || testFile;
    if ((result.helperFile && (!helper || helper.testFile !== testFile))
      || (result.fixtureFile && (!fixture || fixture.testFile!==testFile || result.helperFile))
      || executionRoute(testFile,root)?.runner!=='vitest' || files.has(creditedFile)
      // An efficacy-contract consumer is refused unless this entry is the exact registered helper the contract
      // names as its source; that helper keeps its own callable proof and semantic validation still runs separately.
      || TEST_EFFICACY_CONTRACTS.some(c=>c.testFile===testFile && !(helper && c.sourceFile===result.helperFile))) throw new Error('Wrong/duplicate execution route');
    if(sourceFiles && (helper || fixture || testFile!==SOURCE_CONSUMER || !Array.isArray(sourceFiles)
      || !sourceFiles.length || new Set(sourceFiles).size!==sourceFiles.length
      || sourceFiles.some(file=>!registeredSourceContract(file) || files.has(file)))) throw new Error('Wrong source contract route');
    if (!binding || binding.phase!=='execution' || !binding.phaseId || phases.has(binding.phaseId)
      || binding.runId!==receipt.runId || !path.isAbsolute(binding.cwd || '')
      || binding.testFile!==path.join(binding.cwd,testFile)
      || binding.inputSha256!==inputSha256 || phase.inputSha256!==inputSha256
      || binding.repoLockSha256!==hash(fs.readFileSync(path.join(root,'pnpm-lock.yaml')))
      || binding.timeoutMs!==vitestExecutionTimeoutMs(testFile)
      || result.testSha256!==hash(fs.readFileSync(path.join(root,testFile)))
      || JSON.stringify(binding.runtime)!==JSON.stringify(runtime)) throw new Error('Wrong execution phase/source/runtime identity');
    assertProvenance(binding.provenance,expected);
    const command=[canonicalPath(process.execPath),path.join(binding.cwd,'node_modules/vitest/vitest.mjs'),
      'run','--config',helper ? HELPER_CONFIG : 'frontend/vitest.config.mjs',`--coverage.enabled=${helper ? 'true' : 'false'}`,'--retry=0','--reporter=json',
      '--reporter=./scripts/efficacy-reporter.mjs',`--outputFile=${path.join(binding.cwd,'efficacy-report.json')}`,testFile];
    if (JSON.stringify(binding.command)!==JSON.stringify(command)
      || phase.report?.testResults?.[0]?.name!==binding.testFile) throw new Error('Wrong execution command/collection identity');
    qualifyEfficacyPhase(phase.report,phase.execution || {},{binding,envelope:phase.envelope});
    if (helper) {
      if (!phase.helperCoverage?.raw || binding.helper?.helperFile !== result.helperFile) throw new Error('Missing helper coverage evidence');
      validateHelperCoverage(phase.helperCoverage.raw,binding,root);
    } else if (binding.helper || phase.helperCoverage) throw new Error('Unexpected helper phase');
    if(fixture) {
      if(binding.fixture?.fixtureFile!==result.fixtureFile) throw new Error('Missing fixture phase binding');
      validateFixtureWitness(phase.fixtureWitness,binding,root,phase.report,phase.envelope);
    } else if(binding.fixture || phase.fixtureWitness) throw new Error('Unexpected fixture phase');
    if(sourceFiles) {
      if(JSON.stringify(binding.sourceContract?.files)!==JSON.stringify(sourceFiles)) throw new Error('Missing source contract phase binding');
      validateSourceContractWitness(phase.sourceContractWitness,binding,root,phase.report,phase.envelope);
      for(const file of sourceFiles) files.add(file);
    } else if(binding.sourceContract || phase.sourceContractWitness) throw new Error('Unexpected source contract phase');
    if(sqlFiles) {
      if(helper||fixture||sourceFiles||!Array.isArray(sqlFiles)||!sqlFiles.length
        ||new Set(sqlFiles).size!==sqlFiles.length||sqlFiles.some(file=>sqlContract(file)?.consumer!==testFile||!changedEvidencePaths(root,receipt.base).includes(file))
        ||JSON.stringify(binding.sql?.files)!==JSON.stringify(sqlFiles)
        ||JSON.stringify(binding.sql?.sourceBinding)!==JSON.stringify(sqlSourceBinding(root,testFile))
        ||binding.sql?.witnessFile!==path.join(binding.cwd,`.sql-${binding.phaseId}.json`))throw new Error('Wrong SQL fixture source/phase binding');
      validateSqlWitness(phase.sqlWitness,binding,root);
      for(const file of sqlFiles)files.add(file);
    }else if(binding.sql||phase.sqlWitness)throw new Error('Unexpected SQL fixture phase');
    // A helper/source-contract phase really executed its consumer. Share that
    // result only when the same ordinary test is in the changed selection.
    if(result.consumerExecution!==undefined && result.consumerExecution!==true) throw new Error('Invalid consumer execution claim');
    if(result.consumerExecution && (!helper && !sourceFiles || !changedEvidencePaths(root,receipt.base).includes(testFile))) throw new Error('Unselected consumer execution');
    if((!sourceFiles && (!sqlFiles||changedEvidencePaths(root,receipt.base).includes(testFile))) || result.consumerExecution) files.add(creditedFile);
    if(result.consumerExecution) files.add(testFile);
    phases.add(binding.phaseId);
  }
  return files;
}

// The consumer recomputes the selection itself; every batch must be present once with exactly its contracts.
// The caller supplies the comparison base and selection kind; a receipt never chooses its own inventory.
export function validateVitestBatches(receipts,expected,root,{base,kind}={}) {
  if(base===undefined||!['changed-evidence','registered-helpers'].includes(kind))throw new Error('Missing expected Vitest execution base/kind');
  const list=Array.isArray(receipts)?receipts:[receipts];
  if(list.some(receipt=>receipt?.base!==(base||null)||receipt?.executionKind!==kind))throw new Error('Wrong Vitest execution comparison base/kind');
  const contracts=selectExecutionContracts(root,executionRequiredFiles(root,base||null,kind),{helpersOnly:kind==='registered-helpers'});
  reconcileExecutionBatches(list,contracts,'Vitest');
  const files=new Set(),runs=new Set();
  for(const receipt of list) {
    if(!receipt.runId||runs.has(receipt.runId))
      throw new Error('Inconsistent Vitest execution batches');
    runs.add(receipt.runId);
    if(receipt.status==='not-applicable' && !receipt.tests.length) continue;
    for(const file of validateVitestExecution(receipt,expected,root)) {
      if(files.has(file)) throw new Error('Duplicate Vitest execution credit across batches');
      files.add(file);
    }
  }
  return files;
}

export function pythonExecutionClaim(route) {
  if (route.runner==='python-unittest-input') return 'registered input bytes read by its Python test module; not a behavioral verdict';
  return 'actual Python unittest collection and execution only; not browser/database/live acceptance';
}

// The one native-execution check: full-evidence applies it to its own receipts or to receipts handed over from an
// earlier job of the same run (scripts/lib/nativeEvidenceHandoff.mjs), and that earlier job applies it before handing off.
export function validateNativeExecution(native,{root,expected,base,files}) {
  for(const receipt of Array.isArray(native)?native:[native]) {
    assertProvenance(receipt?.provenance,expected);
    if(receipt.base!==(base||null))throw new Error('Wrong native execution comparison base');
  }
  const entries=sourceEntries(root);
  if(hash(JSON.stringify(entries))!==expected.snapshotSha256)throw new Error('Native source snapshot changed');
  return validateNativeReceipt(native,{root,provenance:expected,files,
    inputSha256:hash(JSON.stringify(entries.filter(([,digest])=>digest!=='deleted').map(([file,digest])=>[file,digest])))});
}

export function executionCoverage(files, {root,expected,pilot,execution,native,python,playwright,smoke,base}={}) {
  const changes=changedPaths(root,base);
  const semantic=requiredSemanticContracts(base && base!=='0'.repeat(40)?changes:null,root);
  const required=semantic.length>0;
  let proven=new Map();
  if (pilot?.status==='executed') {
    if(pilot.base!==(base && base!=='0'.repeat(40)?base:null))throw new Error('Wrong semantic execution comparison base');
    proven=validateRequiredSemanticExecution(pilot,expected,root,semantic);
  }
  const semanticFiles=new Set(proven.values());
  const executions=Array.isArray(execution)?execution:execution?[execution]:[];
  if(executions.some(item=>item?.base!==(base||null)||item?.executionKind!=='changed-evidence'))throw new Error('Wrong Vitest execution comparison base/kind');
  const executed=executions.some(item=>['executed','incomplete'].includes(item?.status))
    ?validateVitestBatches(executions,expected,root,{base:base||null,kind:'changed-evidence'}):new Set();
  const ordinary=files.filter(file=>executionRoute(file,root)?.runner==='playwright');
  const browser=playwright ? validatePlaywrightExecution(playwright,{root,expected,requiredFiles:ordinary}):new Set();
  const smokeRequired=smokeAffected(changes);
  const selectedSmoke=files.filter(file=>SMOKE_FILE.test(file));
  if (!smokeRequired && smoke) throw new Error('Unexpected disposable smoke evidence');
  const smokeFiles=smoke ? validateSmokeExecution(smoke,{root,expected,requiredFiles:selectedSmoke}) : new Set();
  const nativeFiles=native?validateNativeExecution(native,{root,expected,base,files}):new Set();
  const pythonFiles=python?validatePythonReceipt(python,{root,base:base||null,provenance:expected,files}):new Set();
  if ([...executed].some(file=>!files.includes(file))) throw new Error('Unexpected execution outside changed test selection');
  const rows=files.map(file=> {
    const route=executionRoute(file,root);
    const browserSmoke=smokeFiles.has(file) || (smokeFiles.size>0 && SMOKE_HELPERS.includes(file));
    const manualSmoke = !browserSmoke && smokeRequired && changes.includes(file)
      && ((route?.runner==='playwright-smoke' && SMOKE_SPECS.includes(file))
        || (route?.runner==='playwright-smoke-helper' && SMOKE_HELPERS.includes(file)));
    if (manualSmoke) return {file,route,status:'NOT RUN (MANUAL)',claim:'manual disposable smoke only; no execution or live acceptance claimed'};
    return {file,route,status:executed.has(file) && registeredSourceContract(file)?'SOURCE QUALIFIED':semanticFiles.has(file) || executed.has(file) || browser.has(file)||browserSmoke||nativeFiles.has(file)||pythonFiles.has(file)?'EXECUTED':route?'NOT RUN':'UNCOVERED',
      ...(registeredSourceContract(file)?{liveExecution:'NOT RUN'}:{}),
      claim:browserSmoke?'disposable stack smoke execution only; no live acceptance':semanticFiles.has(file)?'registered semantic faults only':pythonFiles.has(file)?pythonExecutionClaim(route)
        :nativeFiles.has(file)?route.claim??'actual native test collection and execution only; not database/live acceptance':browser.has(file)?
        file===INFRA_PROBE_FILE?'dedicated browser health collection and execution only; not live acceptance':'ordinary CI shard collection and execution only; not live acceptance':executed.has(file)
        ?registeredSourceContract(file)?'fault-sensitive wiring/fixture contract only; live test body not executed'
          :registeredHelper(file)?'registered source-mapped helper callables executed; not journey acceptance'
          :sqlContract(file)?'actual SQL consumed in PGlite fixture; native database NOT RUN':registeredFixture(file)?'pinned fixture consumed by its executed workflow control; not journey acceptance':'collection and execution only':null};
  });
  return {scope:smokeRequired?'changed automatic tests and fixtures; manual smoke separately reported; not a product requirement inventory':'changed tests and fixtures; not a product requirement inventory',
    pilot:{required,status:proven.size?'EXECUTED':required?'NOT RUN':'NOT APPLICABLE'},
    ...(smokeRequired ? {manualSmoke:{status:smoke?'EXECUTED':'NOT RUN (MANUAL)',workflow:'.github/workflows/j1d-reserved-namespace-smoke.yml'}} : {}),
    status:(required && proven.size!==semantic.length) || rows.some(row=>!['EXECUTED','SOURCE QUALIFIED','NOT RUN (MANUAL)'].includes(row.status))?'INCOMPLETE':'COMPLETE',rows};
}

export function readCurrentQuality(file, expected, root=process.cwd(), base=process.env.TEST_EFFICACY_BASE) {
  const evidence=JSON.parse(fs.readFileSync(file,'utf8'));
  assertProvenance(evidence.provenance,expected);
  const actualCoverage=executionCoverage(changedEvidencePaths(root,base),{root,expected,pilot:evidence.testEfficacy,execution:evidence.testExecution,native:evidence.nativeTestExecution,python:evidence.pythonTestExecution,playwright:evidence.playwrightExecution,smoke:evidence.smokeExecution,base});
  if (evidence.overallStatus!=='QUALIFIED' || actualCoverage.status!=='COMPLETE'
    || JSON.stringify(actualCoverage)!==JSON.stringify(evidence.executionCoverage)) {
    throw new Error('Quality execution coverage is UNCOVERED/NOT RUN');
  }
  return evidence;
}
