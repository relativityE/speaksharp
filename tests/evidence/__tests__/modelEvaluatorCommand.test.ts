// Whole retained CLI command with explicit offline adapters, no browser/model.
import { it,expect } from 'vitest';
import { createHash } from 'node:crypto';
import { copyFileSync,existsSync,mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync } from 'node:fs';
import { dirname,resolve,join,relative } from 'node:path';
import { spawn,spawnSync } from 'node:child_process';
import process from 'node:process';
import { decodeWav16kMono } from '../../../scripts/model-evaluator/wav';
import { prepareControlInput } from '../../../scripts/model-evaluator/controls';
import { measureArm } from '../../../scripts/model-evaluator/screen';

function runControl(options:Record<string,unknown>={}, degraded=false, flags:string[]=[], baselineOptions:Record<string,unknown>={}){
  return withCommand(options,degraded,flags,baselineOptions,({args,env,out,stepLog})=>{
    const result=spawnSync(process.execPath,args,{cwd:process.cwd(),encoding:'utf8',timeout:20_000,maxBuffer:1024*1024,env});
    expect(result.error).toBeUndefined();
    const report=JSON.parse(readFileSync(out,'utf8'));
    return {status:result.status,report,steps:readFileSync(stepLog,'utf8').trim().split('\n')};
  });
}
type Command={args:string[];env:NodeJS.ProcessEnv;out:string;stepLog:string;disk:string};
function withCommand<T>(options:Record<string,unknown>,degraded:boolean,flags:string[],baselineOptions:Record<string,unknown>,run:(command:Command)=>T):T{
  const outputRoot=resolve('test-results');mkdirSync(outputRoot,{recursive:true});
  const directory=mkdtempSync(join(outputRoot,'paired-command-'));
  const clean=()=>{rmSync(directory,{recursive:true,force:true});if(sourceControl)rmSync(sourceControl,{recursive:true,force:true});};
  const sourceControl=options.sourceMutation===true?mkdtempSync(resolve('tests/evidence/fixtures/model-evaluator/.source-control-')):null;
  if(sourceControl){const file=join(sourceControl,'owned-fixture.txt');writeFileSync(file,'original source control');options={...options,mutateOwnSourceFile:file};}
  try{
    const wav=Buffer.alloc(44+640);
    wav.write('RIFF',0);wav.writeUInt32LE(wav.length-8,4);wav.write('WAVE',8);
    wav.write('fmt ',12);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);
    wav.writeUInt32LE(16000,24);wav.writeUInt32LE(32000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);
    wav.write('data',36);wav.writeUInt32LE(wav.length-44,40);
    for(let i=44;i<wav.length;i+=2)wav.writeInt16LE((i%29-14)*100,i);
    writeFileSync(join(directory,'control.wav'),wav);
    const sha=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
    const pcm=decodeWav16kMono(wav);const pcmHash=sha(Buffer.from(pcm.buffer,pcm.byteOffset,pcm.byteLength));
    const mutedHash=sha(Buffer.alloc(pcm.byteLength));
    if(degraded)prepareControlInput(pcm,mutedHash,{kind:'mute',sourcePcmSha256:pcmHash});
    const identity={engine:'offline-control',modelId:'no-model',revision:null,assetDigest:'a'.repeat(64),runtime:'deterministic-test-double',backend:'wasm'};
    const adapterModule='./tests/evidence/fixtures/model-evaluator/offline-control-adapter.ts';
    const stepLog=join(directory,'steps.log');
    const files={
      baseline:{version:1,identity,adapterModule,adapterOptions:{...baselineOptions,arm:'baseline',stepLog}},
      candidate:{version:1,identity,adapterModule,adapterOptions:{...options,arm:'candidate',stepLog}},
      corpus:{version:1,trials:2,clips:['a','b'].map(id=>({id,clusterId:`synthetic-${id}`,reference:'hello world',slices:['control'],path:'control.wav',wavSha256:sha(wav),sha256:degraded?mutedHash:pcmHash,
        ...(degraded?{control:{kind:'mute',sourcePcmSha256:pcmHash}}:{})}))},
      device:{version:1,baseUrl:'http://unused.invalid',label:'offline command control',backend:'wasm'},
    };
    // Product lifecycle is run.mts's canonical default; this control exercises the explicitly selected raw-decode diagnostic.
    const args=['--import','tsx','scripts/model-evaluator/run.mts','--mode','raw-decode'];
    for(const [name,value]of Object.entries(files)){
      const path=join(directory,`${name}.json`);writeFileSync(path,JSON.stringify(value));args.push(`--${name}`,relative(process.cwd(),path));
    }
    const out=join(directory,'report.json');args.push('--out',out,...flags);
    const disk=join(directory,'free-gib');writeFileSync(disk,'100');
    const env={...process.env,EVAL_TEST_FREE_GIB_FILE:disk,EVAL_TEST_LOAD_LIMIT_MS:'400',EVAL_TEST_DECODE_LIMIT_MS:'400',EVAL_TEST_CLOSE_LIMIT_MS:'400'};
    const result=run({args,env,out,stepLog,disk});
    if(result instanceof Promise)return result.finally(clean) as T;
    clean();return result;
  }catch(error){clean();throw error;}
}
it('retained CLI consumes independent declared pairs and writes raw rows/observed identities with honest HOLD',()=>{
  const {status,report}=runControl();expect(status).toBe(2);
  expect(report.pairedEvidence).toMatchObject({status:'COMPLETE',expectedRows:4,validatedPairs:4});
  expect(report.declaredPopulation.trials).toBe(2);
  expect(report.baseline.results).toHaveLength(4);expect(report.candidate.results).toHaveLength(4);
  expect(report.candidate.observed.runtime).toBe('deterministic-test-double');
  expect(report.candidate.results[0].score).toMatchObject({ok:true,path:'corpus',row:{wer:0}});
  expect(report.adapterExecutionEvidence).toEqual({baseline:null,candidate:null});
  expect(report.source.head).toMatch(/^[a-f0-9]{40}$/);expect(report.source.tree).toMatch(/^[a-f0-9]{40}$/);
  expect(report.source.lockSha256).toMatch(/^[a-f0-9]{64}$/);expect(report.sourceAfter).toEqual(report.source);
  expect(report.acceptance.verdict).toBe('HOLD');expect(report.productPath).toBe('NOT_RUN');
},25_000);
it('CLI dispatches the same hash-bound actually muted PCM to both arms and preserves control provenance',()=>{
  const {report}=runControl({},true);
  expect(report.corpus.clips[0].control.kind).toBe('mute');
  expect(report.corpus.clips[0].sha256).not.toBe(report.corpus.clips[0].control.sourcePcmSha256);
  expect(report.baseline.results[0].inputSha256).toBe(report.corpus.clips[0].sha256);
  expect(report.candidate.results[0].inputSha256).toBe(report.baseline.results[0].inputSha256);
  // The test double says "hello world" to silence, which is an invented transcript, never a perfect score.
  expect(report.candidate.results[0].score).toEqual({path:'silence',outcome:'invented_words',ok:false});
  expect(report.acceptance.verdict).toBe('FAIL');
  expect(report.acceptance.reasons).toContain('candidate_text_on_silence:a:0');
},25_000);
it('one silent recording gets one verdict: report, paired comparison, silence group and screening table agree',()=>{
  const cases:Array<[string|null,string]>=[[' [BLANK_AUDIO]','clean'],['','clean'],['(music)','clean'],[null,'no_response'],['thank you','invented_words'],['[BLANK_AUDIO] thank you','invented_words'],['um','invented_words'],['[thank you]','invented_words']];
  const said=cases.map(([text])=>text),outcomes=cases.map(([,outcome])=>outcome);
  const {report}=runControl({transcripts:said.slice(4)},true,[],{transcripts:said.slice(0,4)});
  for(const [name,expected]of [['baseline',outcomes.slice(0,4)],['candidate',outcomes.slice(4)]]as const){
    const count=(outcome:string)=>expected.filter(item=>item===outcome).length;
    expect(report[name].results.map((row:{score:{outcome:string}})=>row.score.outcome)).toEqual(expected);
    expect(report[name].results.map((row:{score:{ok:boolean}})=>row.score.ok)).toEqual(expected.map(outcome=>outcome==='clean'));
    expect(report.comparison.silence[name]).toEqual({results:4,withText:count('invented_words')});
    expect(report.comparison.reasons.filter((reason:string)=>reason.startsWith(`${name}_no_answer_on_silence`))).toHaveLength(count('no_response'));
    expect(measureArm(report,name).silent).toEqual({withWords:count('invented_words'),noResponse:count('no_response'),of:4});
  }
  expect(report.comparison.reasons.filter((reason:string)=>reason.startsWith('candidate_text_on_silence'))).toEqual(['candidate_text_on_silence:a:0','candidate_text_on_silence:b:0','candidate_text_on_silence:a:1','candidate_text_on_silence:b:1']);
  const group=(name:string)=>report[name].measured.stages.as_used.groups.silence;
  expect([group('baseline').words.added,group('baseline').unanswered]).toEqual([0,1]);
  expect([group('candidate').words.added,group('candidate').fillers.wrong]).toEqual([6,1]);
  // The app would show nothing here. The report keeps the raw words beside that, and the screen names them.
  expect(report.candidate.results[3]).toMatchObject({transcript:'[thank you]',rawTranscript:'[thank you]',cleanedTranscript:'',hiddenByTheApp:['[thank you]']});
  expect(measureArm(report,'candidate').hidden).toEqual([{clipId:'b',phrase:'[thank you]'}]);
  expect(report.baseline.results[0]).toMatchObject({rawTranscript:' [BLANK_AUDIO]',cleanedTranscript:'',hiddenByTheApp:[]});
},25_000);
it('CLI preserves decoded rows but fails if scoped source changes during execution',()=>{
  const {status,report}=runControl({sourceMutation:true});
  expect(report.candidate.results).toHaveLength(4);
  expect(report.source.worktreeSha256).not.toBe(report.sourceAfter.worktreeSha256);
  expect(report.inputFailures.some((failure:string)=>failure.includes('source_changed_during_evaluation'))).toBe(true);
  expect(report.acceptance.verdict).toBe('FAIL');expect(status).toBe(1);
},25_000);
it('retained CLI fails when successful decoding is followed by rejected shutdown',()=>{
  const {status,report}=runControl({disposeFailure:true});
  expect(report.candidate.results.every((row:{transcript:string|null})=>row.transcript==='hello world')).toBe(true);
  expect(report.pairedEvidence.status).toBe('COMPLETE');
  expect(report.acceptance).toMatchObject({verdict:'FAIL'});
  expect(report.acceptance.reasons).toContain('adapter_execution_or_retirement_failed');
  expect(status).toBe(1);
},25_000);
it('retained CLI keeps every decode failure and rejected disposal in the immutable report',()=>{
  const {report}=runControl({decodeFailure:true,disposeFailure:true});
  expect(report.candidate.results).toHaveLength(4);
  expect(report.candidate.results.every((row:{error?:string;transcript:string|null})=>row.transcript===null&&row.error?.includes('offline_decode_failure'))).toBe(true);
  expect(report.inputFailures.some((failure:string)=>failure.includes('candidate_dispose:Error: offline_dispose_failure'))).toBe(true);
  expect(report.pairedEvidence.status).toBe('COMPLETE');
  expect(report.acceptance.verdict).not.toBe('PASS');
},25_000);
it('retained CLI preserves wrong observed runtime identity rather than replacing it with the manifest',()=>{
  const {status,report}=runControl({observedBackend:'cpu'});expect(status).toBe(1);
  expect(report.candidate.observed.backend).toBe('cpu');expect(report.candidate.manifest.backend).toBe('wasm');
  expect(report.comparison.reasons).toContain('candidate_identity_mismatch_or_fallback');
},25_000);
it('--one-at-a-time closes the first model before loading the second, and measures the same recordings',()=>{
  const {status,report,steps}=runControl({},false,['--one-at-a-time']);expect(status).toBe(2);
  const decodes=(arm:string)=>Array.from({length:4},()=>`${arm}:decode`);
  expect(steps).toEqual(['baseline:load',...decodes('baseline'),'baseline:close','candidate:load',...decodes('candidate'),'candidate:close']);
  expect(report.modelsInMemory).toBe('one_at_a_time');
  expect(report.configuration.candidate).toMatchObject({identity:{runtime:'deterministic-test-double',assetDigest:'a'.repeat(64)},adapterOptions:{arm:'candidate'}});
  expect(report.memory.candidate).toMatchObject({beforeBytes:expect.any(Number),addedBytes:expect.any(Number)});
  expect(report.pairedEvidence).toMatchObject({status:'COMPLETE',expectedRows:4,validatedPairs:4});
},25_000);
it('by default both models stay loaded and take turns, in the opposite order on the second pass',()=>{
  const {report,steps}=runControl();const [b,c]=['baseline:decode','candidate:decode'];
  expect(steps).toEqual(['baseline:load','candidate:load',b,c,b,c,c,b,c,b,'baseline:close','candidate:close']);
  expect(report.modelsInMemory).toBe('both_alternating');
},25_000);
it('--one-at-a-time still reports a model that failed to close',()=>{
  const {status,report}=runControl({disposeFailure:true},false,['--one-at-a-time']);expect(status).toBe(1);
  expect(report.inputFailures.join()).toContain('candidate_dispose:Error: offline_dispose_failure');
},25_000);
it('a model that stops answering is closed at once, takes no more recordings, and the other one is still measured',()=>{
  const {status,report,steps}=runControl({decodeHang:true});expect(status).toBe(1);
  expect(steps.filter(step=>step.startsWith('candidate'))).toEqual(['candidate:load','candidate:decode','candidate:close']);
  expect(steps.filter(step=>step==='baseline:decode')).toHaveLength(4);
  expect(report.candidate.results.map((row:{error:string})=>row.error)).toEqual([expect.stringContaining('STEP_TIMED_OUT:decode'),...Array(3).fill('stopped_after_timeout')]);
  expect(report.acceptance.verdict).toBe('FAIL');
},25_000);
it.each([['fails',{initFailure:true}],['never finishes',{initHang:true}]])('a model whose loading %s is closed before the next one loads',(_name,broken)=>{
  const {report,steps}=runControl({},false,['--one-at-a-time'],broken);
  expect(steps.slice(0,3)).toEqual(['baseline:load','baseline:close','candidate:load']);
  expect(report.memory.baseline).toBeNull();
  expect(steps.filter(step=>step==='baseline:close')).toHaveLength(1);
  expect(report.baseline.results.every((row:{transcript:string|null})=>row.transcript===null)).toBe(true);
},25_000);
it.each([['--one-at-a-time',{disposeHang:true}],['--one-at-a-time',{initHang:true,disposeHang:true}],['both loaded',{decodeHang:true,disposeHang:true}]])('%s: nothing more runs once a model cannot be confirmed closed %j',(mode,broken)=>{
  const {status,report,steps}=runControl({},false,mode==='both loaded'?[]:[mode],broken);expect(status).toBe(1);
  expect(steps).not.toContain('candidate:decode');
  expect(steps.includes('candidate:load')).toBe(mode==='both loaded');
  expect(report.inputFailures.join()).toContain('candidate_stopped_other_model_not_confirmed_closed');
  expect(report.acceptance.verdict).toBe('FAIL');
},25_000);
it.each([['SIGINT',130],['SIGTERM',143]] as const)('%s during a recording closes both models, writes no report, and says it was stopped',async(signal,code)=>{
  await withCommand({},false,[],{decodeHang:true},async({args,env,out,stepLog})=>{
    const child=spawn(process.execPath,args,{cwd:process.cwd(),env:{...env,EVAL_TEST_DECODE_LIMIT_MS:'20000'},stdio:'ignore'});
    const ended=new Promise(done=>child.once('exit',done));
    const steps=()=>existsSync(stepLog)?readFileSync(stepLog,'utf8').trim().split('\n'):[];
    await expect.poll(steps,{timeout:15_000,interval:50}).toContain('baseline:decode');
    child.kill(signal);
    expect(await ended).toBe(code);
    expect(steps().slice(-2)).toEqual(['baseline:close','candidate:close']);
    expect(existsSync(out)).toBe(false);
  });
},25_000);
it('free space that runs out during a recording closes both models and writes no report',async()=>{
  await withCommand({},false,[],{decodeHang:true},async({args,env,out,stepLog,disk})=>{
    const child=spawn(process.execPath,args,{cwd:process.cwd(),env:{...env,EVAL_TEST_DECODE_LIMIT_MS:'20000'},stdio:['ignore','ignore','pipe']});
    let said='';child.stderr!.on('data',chunk=>{said+=String(chunk);});
    const ended=new Promise(done=>child.once('close',done));
    const steps=()=>existsSync(stepLog)?readFileSync(stepLog,'utf8').trim().split('\n'):[];
    await expect.poll(steps,{timeout:15_000,interval:50}).toContain('baseline:decode');
    writeFileSync(disk,'64.9');
    expect(await ended).toBe(1);
    expect(said).toContain('PREFLIGHT_DISK_SPACE: 64.90 GiB free');
    expect(steps().slice(-2)).toEqual(['baseline:close','candidate:close']);
    expect(existsSync(out)).toBe(false);
  });
},25_000);
it.each([
  ['below the floor nothing loads','offline-control','64.9',[],'PREFLIGHT_DISK_SPACE: 64.90 GiB free'],
  // A floor no disk meets: only the real reading can refuse it, so a pass here would mean the test disk was believed.
  ['a real model never reads the test disk','another-engine','100',['--min-free-gib','99999999'],'PREFLIGHT_DISK_SPACE'],
])('%s',(_name,engine,free,extra,said)=>{
  withCommand({},false,[],{},({args,env,out,stepLog,disk})=>{
    const manifest=args[args.indexOf('--candidate')+1],value=JSON.parse(readFileSync(manifest,'utf8'));
    value.identity.engine=engine;writeFileSync(manifest,JSON.stringify(value));
    writeFileSync(disk,free);
    const result=spawnSync(process.execPath,[...args,...extra],{cwd:process.cwd(),encoding:'utf8',timeout:20_000,env});
    expect(result.status).toBe(1);expect(result.stderr).toContain(said);
    expect(result.stderr).not.toContain('100.00 GiB free');
    expect([existsSync(stepLog),existsSync(out)]).toEqual([false,false]);
  });
},45_000);
it.each([
  ['runs other code under the offline label',{module:'copy'},[]],
  ['names a browser model',{candidateId:'v2:base.en'},[]],
  ['names a browser model at the top level',{topCandidateId:'v2:base.en'},[]],
  ['names real model files',{assetDirectory:'model-files'},[]],
  ['lists real model files',{files:{}},[]],
  ['may install',{},['--install']],
  ['may download',{},['--download']],
  ['uses a served page',{},['--base-url','http://127.0.0.1:9']],
] as const)('the test disk is ignored when a model %s',(_name,real,flags)=>{
  withCommand({},false,[...flags],{},({args,env,out,stepLog})=>{
    const manifest=args[args.indexOf('--candidate')+1],value=JSON.parse(readFileSync(manifest,'utf8'));
    const {module,topCandidateId,...options}=real as Record<string,unknown>;
    if(module){
      const copy=join(dirname(manifest),'offline-control-adapter.ts');
      copyFileSync('tests/evidence/fixtures/model-evaluator/offline-control-adapter.ts',copy);value.adapterModule=`./${copy}`;
    }
    if(topCandidateId)value.candidateId=topCandidateId;
    Object.assign(value.adapterOptions,options);writeFileSync(manifest,JSON.stringify(value));
    // The test disk claims far more space than any real disk has, so only the real reading can refuse this floor.
    writeFileSync(join(dirname(manifest),'free-gib'),'999999999');
    const result=spawnSync(process.execPath,[...args,'--min-free-gib','99999999'],{cwd:process.cwd(),encoding:'utf8',timeout:20_000,env});
    expect(result.status).toBe(1);expect(result.stderr).toContain('PREFLIGHT_DISK_SPACE');
    expect([existsSync(stepLog),existsSync(out)]).toEqual([false,false]);
  });
},25_000);

it('scores by position and group, refuses a changed frozen set, and prints a table only from its own reports',()=>{
  withCommand({},false,[],{},({args,env,out})=>{
    const cli=(argv:string[])=>spawnSync(process.execPath,argv,{cwd:process.cwd(),encoding:'utf8',timeout:20_000,env});
    const corpusPath=resolve(args[args.indexOf('--corpus')+1]);const corpus=JSON.parse(readFileSync(corpusPath,'utf8'));
    corpus.clips=corpus.clips.map((clip:object)=>({...clip,reference:'um hello world',product:'open_mic',voice:'computer'}));
    writeFileSync(corpusPath,JSON.stringify({...corpus,frozenSha256:'f'.repeat(64)}));
    const refused=cli(args);expect(refused.status).toBe(1);expect(refused.stderr).toContain('frozen_corpus_changed');expect(existsSync(out)).toBe(false);
    writeFileSync(corpusPath,JSON.stringify(corpus));
    expect(cli(args).status).toBe(2);
    const report=JSON.parse(readFileSync(out,'utf8'));
    const groups=report.candidate.measured.stages.as_used.groups;
    expect(Object.keys(groups)).toEqual(['product:open_mic','voice:computer']);
    expect(groups['voice:computer'].fillers).toMatchObject({spoken:4,found:0,wrong:0});
    expect(groups['voice:computer'].words.errorRate).toBe(0);
    expect(report.scoring.fillerLabels).toEqual({timedByAListener:0,fromTheWrittenScript:2});
    const table=cli(['--import','tsx','scripts/model-evaluator/run.mts','--table',out]);
    expect(table.stdout).toContain('| voice:computer | 0 of 4 |');expect(table.status).toBe(0);
    const old=join(dirname(out),'old.json');writeFileSync(old,JSON.stringify({...report,measurementVersion:undefined}));
    const stale=cli(['--import','tsx','scripts/model-evaluator/run.mts','--table',out,old]);
    expect(stale.status).toBe(1);expect(stale.stderr).toContain('TABLE_REPORT_TOO_OLD');
  });
},60_000);
