"use strict";
const {createHash}=require('node:crypto');
const {constants}=require('node:fs');
const fs=require('node:fs/promises');
const path=require('node:path');

/**
 * PO 12-20: the PO reads and signs two coaching results after the nightly (J1 and J3.a). The nightly deletes its evidence, so this
 * keeps exactly what that reading and the existing finalizer (scripts/rwt-finalize-receipt.mts) need, as a 1-day artifact.
 * Sam's terms: only these two synthetic suites, fixed filenames and fields, bound to the exact run and to each other, and nothing
 * at all when any file is missing or carries anything unexpected. It never changes a score, a verdict or the next-leg decision.
 */
const REVIEW_SUITES=Object.freeze({J1:'open-mic-first-session','J3.a':'focus-points-session'});
/** The one synthetic recording each suite plays (tests/live/rwt/fixtures manifest), by key and audio checksum. */
const FIXTURES=Object.freeze({
    'open-mic-first-session':{key:'open_mic_tts',sha256:'7f4d6bb6073b580acca4630fef04b74e04279098458782b87598099ae8b19867'},
    'focus-points-session':{key:'focus_points_tts',sha256:'4157ace0a6f71641fe2920cce0a29bc70d830ab1d269e30e5fd6a688012a99aa'},
});

// ── Positive allowlist (Sam, 12-20): every field is named here with its type. Anything else means nothing is kept. ──
const text=max=>v=>typeof v==='string'&&v.length<=max;
const num=v=>typeof v==='number'&&Number.isFinite(v),bool=v=>typeof v==='boolean';
const word=v=>typeof v==='string'&&/^[A-Za-z0-9][\w.:/+ =,;()-]{0,199}$/.test(v),hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const one=(...xs)=>v=>xs.includes(v),nul=f=>v=>v===null||f(v),list=(f,max)=>v=>Array.isArray(v)&&v.length<=max&&v.every(f);
const plain=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
/** Exactly these fields: each required one present and valid, each optional one (name ending in ?) valid when present. */
const shape=spec=>v=>{
    if(!plain(v))return false;
    const names=new Map(Object.entries(spec).map(([k,f])=>[k.replace(/\?$/,''),[f,k.endsWith('?')]]));
    return Object.keys(v).every(k=>names.has(k))&&[...names].every(([k,[f,optional]])=>Object.hasOwn(v,k)?f(v[k]):optional);
};
const counts=v=>plain(v)&&Object.keys(v).length<=40&&Object.entries(v).every(([k,n])=>/^[a-z_]{1,30}$/.test(k)&&(num(n)||n===null));
const PHRASES=shape({well:text(1000),next:text(1000)});
/** A closed code or a comma/semicolon list of codes: never a sentence. */
const code=v=>typeof v==='string'&&/^[\w.:,;|/=+-]{1,400}$/.test(v);
const VERDICT=one('PASS','FAIL','HOLD','HUMAN','EXTERNAL');
const seconds=nul(num);
const PACKET=shape({
    suite:word,release:word,run:word,fixture:word,points:list(text(300),10),statuses:list(nul(word),10),transcript:nul(text(8000)),transcriptStatus:nul(word),
    phrases:PHRASES,rubricVersion:word,judgement:one('pending','complete'),
    provenance:shape({requestProduct:nul(word),httpStatus:nul(num),configuredModel:nul(word),observedModel:nul(word),promptSha256:nul(hash),
        attempts:text(500),answerSource:one('fresh','cache','unknown'),provider:nul(word),requestId:word,attemptId:word,
        guardDecision:nul(word),preGuardSha256:nul(hash)}),
    output:shape({shown:one(true)}),
    review:nul(shape({promptInputsStatus:word,recomputedPromptSha256:nul(hash),preGuard:nul(PHRASES),preGuardStatus:word,providerAnswered:bool,
        promptInputs:nul(shape({transcript:text(8000),
            // readSavedPromptObservation also retains the Boolean pace eligibility; not forwarded as provider text.
            metrics:nul(shape({'wpm?':nul(num),'duration?':nul(num),'total_words?':nul(num),'clarity_score?':nul(num),'pace_action_words_verified?':bool,
                'pause_metrics?':nul(shape({'totalPauses?':seconds,'averagePauseDuration?':seconds,'longestPause?':seconds,'pausesPerMinute?':seconds,
                    'silencePercentage?':seconds,'transitionPauses?':seconds,'extendedPauses?':seconds,'fillerPass?':one(1,2,3,4,5)})),
                'filler_counts?':nul(counts),'filler_words?':nul(counts),'next_action_signal?':nul(shape({'actionCode?':nul(word),'comparator?':nul(word),
                'metric?':nul(word),'reasonCode?':nul(word),'templateVersion?':nul(v=>word(v)||num(v)),'value?':nul(num)}))})),
            promptContext:nul(shape({'transcriptState?':nul(word),'focusContext?':nul(shape({kind:word,'topic?':nul(text(300)),
                'points?':list(shape({label:text(300),verdict:nul(word),'detectedAtSeconds?':nul(num)}),10)}))}))}))})),
    // The bot's advisory opinion is not part of what is read and signed, so it is checked to be a list and left out.
    scored:list(plain,60),verdicts:list(plain,30),
});
const EXPECTED=shape({requestSha256:hash,attemptSha256:hash,product:one('open_mic','focus_points'),configuredModel:word,outcome:one('success','failure')});
const VERDICTS=shape({suite:word,release:word,journeys:list(shape({journeyId:word,stages:list(word,20),verdict:one('QUALIFIED','FAIL','HOLD'),'cause?':code}),16),
    missingBindings:list(code,20),coachingDiagnostic:shape({release:word,verdict:one('PASS','FAIL','HOLD'),expected:EXPECTED,reasons:list(code,20)})});
/** The receipt fields scripts/rwt-finalize-receipt.mts reads. Every other field is left out of the kept copy, so no free text is kept. */
const META=['runScope','diagnosticSpec','diagnosticGrepSha256','diagnosticReleaseSource','fixture','fixtureKind','fixtureSha256','samePageRecovery',
    'coachingPacketRun','coachingPacketSha256'];
const ROW_FIELDS=['httpStatus','externalOutcome','providerStatus','failureReason','takeExchangeUnique','savedTakeProven','reviewState','unavailableShown',
    'retryEnabled','savedCoachingAbsent','visibleCoachingAbsent','boundFailureOutcome','firstTakeRequestProof','firstTakeRequestCount','cleanupOutcome',
    'reasons','expectedRequestSha256','expectedAttemptSha256','expectedProduct','expectedConfiguredModel','expectedOutcome','expectedFeedbackTraceSha256',
    'receivedByStages','blindSinceStep'];
const scalar=v=>v===null||num(v)||bool(v)||code(v);
/**
 * PO 2026-12-22 (evidence only, Sam's review on 8f66a2d1): the Stop/hold fields kept for exactly J1.b's repeated-take row, each
 * with its own exact validator: booleans, a bounded whole count or null, a bounded whole duration, and the repeated take's one
 * closed code (repeat-stop-codes.cjs). A malformed one is left out of the kept copy, never kept and never a reason to refuse it:
 * the row's step and verdict are kept as they are.
 */
const {REPEAT_STOP_CODES}=require('./repeat-stop-codes.cjs');
const wholeOrNull=max=>v=>v===null||(Number.isSafeInteger(v)&&v>=0&&v<=max);
const STOP_ROWS=Object.freeze({'repeated take stopped, microphone off':Object.freeze({stopped:bool,liveTracksAfterStop:wholeOrNull(64),
    saveHeldMs:v=>Number.isSafeInteger(v)&&v>=0&&v<=600_000,saveHoldOk:bool,stopFailure:v=>REPEAT_STOP_CODES.includes(v)})});
const stopEvidence=(step,e)=>{
    const spec=Object.hasOwn(STOP_ROWS,step)?STOP_ROWS[step]:null;
    return spec?Object.fromEntries(Object.entries(spec).filter(([k,valid])=>Object.hasOwn(e,k)&&valid(e[k])).map(([k])=>[k,e[k]])):{};
};
/** The only human questions these two suites ask, word for word; "uh" carries its scripted count. */
const HUMAN=Object.freeze({
    open_mic_coaching_relevant:['open-mic-first-session','Product 1 row 5',/^coaching is about this speech$/,/^each phrase relates to what was said in this take — not generic advice$/],
    open_mic_uh_detected:['open-mic-first-session','Product 1 row 4',/^spoken "uh" detected and saved \(human speech\)$/,/^every spoken "uh" \(\d{1,2}\) is marked live and saved$/],
    focus_coaching_covers_points:['focus-points-session','Product 2 row 5',/^Focus coaching helps cover the chosen points$/,
        /^both phrases address covering THESE points \(placement, signposting or pace\) supported by this speech; no invented miss$/],
});
const pick=(from,keys)=>Object.fromEntries(keys.filter(k=>Object.hasOwn(from,k)).map(k=>[k,from[k]]));
const READBACK=shape({journeys:list(shape({journeyId:word,stages:list(word,20),'attemptIds?':list(word,20),'firstDownload?':bool}),16),missingBindings:list(code,20),
    reportedJourneyIds:list(word,60),'trafficType?':nul(word),'trafficTypes?':list(word,4),'userStageJourneyIds?':list(word,60)});
/** How the test itself ended, as Playwright recorded it (rwtJourney.ts). Kept word for word when it is one of these, and left out otherwise. */
const TEST_STATUS=one('passed','failed','timedOut','skipped','interrupted');
/**
 * The kept copy of a receipt: every row's step and verdict, and only the closed fields the finalizer reads. A step the finalizer's own
 * source does not name is kept as an unnamed row with its verdict, so a FAIL can never disappear. Null when a kept value is not closed.
 */
function projectReceipt(receipt,contract){
    const row=r=>{
        if(!plain(r)||typeof r.step!=='string'||!VERDICT(r.verdict)||(r.evidence!==undefined&&!plain(r.evidence)))return null;
        const e=r.evidence??{};
        if(Object.hasOwn(e,'observationId')){
            const h=Object.hasOwn(HUMAN,String(e.observationId))?HUMAN[e.observationId]:null;
            if(!h||h[0]!==receipt.suite||r.verdict!=='HUMAN'||e.runbookRow!==h[1]||!h[2].test(r.step.replace(/^human: /,''))||!h[3].test(String(e.passCriterion)))return null;
            return {step:r.step,verdict:r.verdict,detail:'',evidence:pick(e,['observationId','runbookRow','passCriterion'])};
        }
        const named=contract.includes("'"+r.step+"'"),evidence=named?pick(e,ROW_FIELDS):{};
        return Object.values(evidence).every(scalar)?{step:named?r.step:'(unnamed check)',verdict:r.verdict,detail:'',
            evidence:{...evidence,...(named?stopEvidence(r.step,e):{})}}:null;
    };
    if(!plain(receipt)||!plain(receipt.meta)||!Array.isArray(receipt.rows)||receipt.rows.length<1||receipt.rows.length>300||!READBACK(receipt.readback))return null;
    const meta=pick(receipt.meta,META),rows=receipt.rows.map(row);
    const asked=rows.filter(r=>r&&isHuman(r)).map(r=>r.evidence.observationId);
    if(asked.length===0||new Set(asked).size!==asked.length||rows.includes(null)||!Object.values(meta).every(scalar))return null;
    // Never filled in: a receipt without its test's own result keeps none, and the scorer (regression-run.cjs) holds it.
    return {suite:receipt.suite,release:receipt.release,meta,rows,readback:receipt.readback,...(TEST_STATUS(receipt.testStatus)?{testStatus:receipt.testStatus}:{})};
}
const projectPacket=packet=>{const {scored:_s,verdicts:_v,...kept}=packet;return kept;};
/**
 * Sam, 12-20: the packet, the receipt and the independent readback must each already name the same take of the same run. The receipt
 * recorded the packet's exact bytes and run when the test wrote it, and its own request list carries the take's request and attempt;
 * the readback was settled for that same request from received telemetry. Nothing here is inferred or filled in.
 */
function sameTake({packet,packetText,receipt,verdicts,binding}){
    const run=`${binding.runId}-${binding.attempt}`,p=packet.provenance;
    if(packet.run!==run||receipt.meta.coachingPacketRun!==run||receipt.meta.coachingPacketSha256!==sha(packetText))return false;
    const request=sha(p.requestId),attempt=sha(p.attemptId),only=step=>{const r=receipt.rows.filter(x=>x.step===step);return r.length===1?r[0].evidence??{}:{};};
    const sent=String(only('coaching request budget').exchangeTimeline??'').split(';').map(x=>x.split('|')).filter(x=>x[5]===request);
    if(p.httpStatus!==200||sent.length!==1||sent[0][0]!=='answered'||sent[0][1]!=='200'||sent[0][6]!==attempt)return false;
    const chain=only('feedback diagnostic chain'),d=verdicts.coachingDiagnostic,e=d.expected;
    if(chain.expectedRequestSha256!==request||chain.expectedAttemptSha256!==attempt||d.release!==binding.servedSha||d.verdict!=='PASS'
        ||e.requestSha256!==request||e.attemptSha256!==attempt||e.outcome!=='success'||e.product!==p.requestProduct||e.configuredModel!==p.configuredModel)return false;
    const key=j=>JSON.stringify([j.journeyId,j.stages]);
    return JSON.stringify(receipt.readback.journeys.map(key).sort())===JSON.stringify(verdicts.journeys.map(key).sort())
        &&JSON.stringify([...receipt.readback.missingBindings].sort())===JSON.stringify([...verdicts.missingBindings].sort());
}
const isHuman=r=>typeof r.evidence?.observationId==='string';
/** The one "optional" question (rwtAcceptance.ts OPTIONAL_HUMAN_OBSERVATIONS) that these suites ask. */
const OPTIONAL='open_mic_uh_detected';
/**
 * Its receipt row, named whole. Only this row may stay unanswered without holding the suite: it is then "optional, not observed", never a
 * PASS. A row under another suite, step or observation id is an ordinary question and holds.
 */
const OPTIONAL_HUMAN_ROW=Object.freeze({suite:REVIEW_SUITES.J1,step:'human: spoken "uh" detected and saved (human speech)',observationId:OPTIONAL});
/**
 * The exact unsigned worksheet `humanWorksheet` (rwtAcceptance.ts) writes for this projected receipt. The test's file must equal it byte
 * for byte, so nothing can be added to any line. A run whose coaching was unavailable has another wording and no result to sign: refused.
 */
function canonicalWorksheet(receipt,suite){
    const cell=v=>String(v).replace(/\|/g,'/'),human=receipt.rows.filter(isHuman);
    const ids=[...new Set([...receipt.readback.journeys.map(j=>j.journeyId),...receipt.readback.reportedJourneyIds])];
    return [`# RWT human-check worksheet — ${suite}`,'',`Suite: \`${suite}\``,`Deployed SHA: \`${receipt.release}\``,
        `Journey ids: ${ids.map(j=>`\`${j}\``).join(', ')}`,`Receipt: \`${suite}.receipt.json\``,'',
        'An automated PASS is not a human check. Fill in Result (PASS or FAIL) and Observer for every row, then run',
        `\`pnpm rwt:finalize -- --receipt ${suite}.receipt.json --worksheet ${suite}.human-worksheet.md\`. Until that step`,
        'passes, this run is INCOMPLETE.',
        ...(human.some(r=>r.evidence.observationId===OPTIONAL)?['',
            `Optional (PO 2026-12-02): \`${OPTIONAL}\` is report-only and may be left blank. Blank is recorded "optional, not observed" and never counts as a PASS. If you`,
            'observed it, record PASS or FAIL as usual: the result stays visible in the receipt but does not decide acceptance.']:[]),
        '','| Observation id | Runbook row | Question | Observation needed to decide (pass criterion) | Result (PASS/FAIL) | Observer · date |',
        '|---|---|---|---|---|---|',
        ...human.map(r=>`| \`${r.evidence.observationId}\` | ${cell(r.evidence.runbookRow)} | ${cell(r.step.replace(/^human: /,''))} | ${cell(r.evidence.passCriterion)} |  |  |`),
    ].join('\n')+'\n';
}
const MAX_BYTES=1024*1024;
const PRIVATE=/[^\s"'<>]+@[^\s"'<>]+\.[a-z]{2,}|eyJ[A-Za-z0-9_-]{10,}\.|\b(?:sk|pk|rk|phx|phc|sb|ghp|ghs)_[A-Za-z0-9]{12,}|sk-ant-|Bearer\s+\S|data:audio/i;
const sha=x=>createHash('sha256').update(x).digest('hex');
/** One digest over every kept file's name and digest: the manifest's, and what the run publishes in its own disposition. */
const pairDigest=digests=>sha(Object.keys(digests).sort().map(n=>`${n}:${digests[n]}\n`).join(''));
/** Where the test writes the coaching packet (never inside the checkout), or null without a usable RUNNER_TEMP. */
const reviewDir=env=>path.isAbsolute(env?.RUNNER_TEMP??'')?path.join(env.RUNNER_TEMP,'nightly-coaching-review'):null;

async function readSmall(dir,name){
    const handle=await fs.open(path.join(dir,name),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try{
        const st=await handle.stat();
        if(!st.isFile()||st.nlink!==1||st.size<1||st.size>MAX_BYTES)return null;
        return await handle.readFile('utf8');
    }finally{await handle.close();}
}
/** Returns {kept:true,pairSha256} or {kept:false,reason}, where reason is a fixed word. Never throws and never reports content. */
async function keepHumanReviewEvidence({cwd,env,dispatch,binding,files}={}){
    const refuse=reason=>({kept:false,reason});
    if(!Object.hasOwn(REVIEW_SUITES,dispatch??''))return refuse('not-a-reviewed-suite');
    const suite=REVIEW_SUITES[dispatch],packets=reviewDir(env);
    if(!packets||!(files instanceof Map)||!/^[a-f0-9]{40}$/.test(binding?.servedSha??''))return refuse('input-unverified');
    let out;
    try{
        const results=path.join(cwd,'test-results','rwt');
        const read=(dir,name)=>readSmall(dir,name).catch(()=>null);
        const kept={
            [suite+'.receipt.json']:files.get(suite+'.receipt.json'),
            [suite+'.readback-verdicts.json']:files.get(suite+'.readback-verdicts.json'),
            [suite+'.human-worksheet.md']:await read(results,suite+'.human-worksheet.md'),
            [suite+'.coaching-review.json']:await read(packets,suite+'.coaching-review.json'),
        };
        const texts=Object.values(kept);
        if(texts.some(t=>typeof t!=='string'||t.length===0))return refuse('file-missing');
        if(texts.some(t=>Buffer.byteLength(t)>MAX_BYTES))return refuse('file-too-large');
        for(const name of Object.keys(kept).filter(n=>n.endsWith('.json'))){
            const body=JSON.parse(kept[name]);
            if(body?.suite!==suite||body.release!==binding.servedSha)return refuse('file-not-bound');
        }
        if(texts.some(t=>PRIVATE.test(t)))return refuse('private-content');
        const receipt=JSON.parse(texts[0]),verdicts=JSON.parse(texts[1]),packet=JSON.parse(texts[3]),fixture=FIXTURES[suite];
        if(receipt.meta?.fixture!==fixture.key||receipt.meta.fixtureKind!=='synthetic'||receipt.meta.fixtureSha256!==fixture.sha256
            ||packet.fixture!==fixture.key)return refuse('fixture-not-synthetic');
        const contract=await fs.readFile(path.join(__dirname,'..','..','..','tests','live','helpers','rwtAcceptance.ts'),'utf8');
        const closed=projectReceipt(receipt,contract);
        // Retain nothing on any refusal. Distinguish only fixed, content-free stages so a lost packet is diagnosable.
        if(!closed)return refuse('receipt-projection-unverified');
        if(!VERDICTS(verdicts))return refuse('readback-verdicts-unverified');
        if(!PACKET(packet))return refuse('packet-schema-unverified');
        if(texts[2]!==canonicalWorksheet(closed,suite))return refuse('worksheet-mismatch');
        if(!sameTake({packet,packetText:texts[3],receipt,verdicts,binding}))return refuse('not-the-same-take');
        const sources=Object.fromEntries(Object.entries(kept).map(([name,text])=>[name,sha(text)]));
        kept[suite+'.receipt.json']=JSON.stringify(closed);
        kept[suite+'.coaching-review.json']=JSON.stringify(projectPacket(packet),null,2)+'\n';
        const digests=Object.fromEntries(Object.entries(kept).map(([name,text])=>[name,sha(text)]));
        const manifest={schema:'nightly-human-review/v1',dispatch,suite,runId:binding.runId,attempt:binding.attempt,
            orchestrationSha:binding.orchestrationSha,servedSha:binding.servedSha,sources,files:digests,
            pairSha256:pairDigest(digests)};
        out=path.join(env.RUNNER_TEMP,'nightly-human-review');
        await fs.mkdir(out,{mode:0o700}); // Never reuse a folder another step made.
        try{
            for(const [name,text] of Object.entries(kept))await fs.writeFile(path.join(out,name),text,{flag:'wx',mode:0o600});
            await fs.writeFile(path.join(out,'manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx',mode:0o600});
        }catch{
            await fs.rm(out,{recursive:true,force:true});
            return refuse('write-failed');
        }
        return {kept:true,reason:'kept',pairSha256:manifest.pairSha256};
    }catch{return refuse('unreadable');}
}
module.exports={OPTIONAL_HUMAN_ROW,REVIEW_SUITES,keepHumanReviewEvidence,pairDigest,projectReceipt,readSmall,reviewDir};
