"use strict";
const {createHash}=require('node:crypto');
const {isDeepStrictEqual}=require('node:util');
const {readHostedOccurrence}=require('./hosted-occurrence.cjs');
const {exerciseTrialCrossing}=require('./trial-crossing-step.cjs');
const {serverRefusesVerdict}=require('./oracles/payment-wall.cjs');
const ROUTES=['start','save','coaching'];
const SHA=/^[a-f0-9]{40}$/;
const DIGEST=/^[a-f0-9]{64}$/;
const UID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const DOMAIN=/^[a-z0-9.-]+\.[a-z]{2,16}$/;
const hold=(reason,more={})=>({admitted:false,executed:false,outcome:'HOLD',reason,stop:false,...more});

/** Exact run, one created account, one expiry write and at most one coaching refusal probe; no installed transport. */
async function runHostedTrialCrossing({env,checkoutSha,servedSha,ports}={}){
    const names=['readGithub','readServedSha','isAncestor','readAuthorization','readOwnedTarget','reserve','reserveServerProbe',
        'expireSessionProbe','verifyOwnedAccount','admitRecording','now','observeExpiryReadback','stopAndObserveSameTake',
        'signOutThenSignInFresh','cleanupOnlyOwnedAccount'];
    if(!names.every(n=>typeof ports?.[n]==='function')||typeof ports?.trialEnd?.getUser!=='function'||
        typeof ports?.trialEnd?.setTrialExpiresAt!=='function')return hold('trial-hosted-runtime-not-installed');
    if(!SHA.test(servedSha??''))return hold('trial-served-build-unverified');
    const seen=await readHostedOccurrence({env,checkoutSha,readGithub:ports.readGithub});
    if(!seen.admitted)return hold(seen.reason);
    let reserved=false;
    let reached=false;
    try{
        const occurrence=seen.occurrence;
        if(await ports.readServedSha()!==servedSha||await ports.isAncestor(servedSha,checkoutSha)!==true)
            return hold('trial-served-build-unverified');
        const grant={schema:'nightly-run-owned-trial-expiry/v1',runId:occurrence.runId,attempt:1,slot:occurrence.slot,
            orchestrationSha:checkoutSha,servedSha,leg:'J1.e',maxOwnedAccounts:1,maxExpiryWrites:1,maxCoachingProbes:1};
        const a=await ports.readAuthorization(occurrence);
        if(!Buffer.isBuffer(a?.bytes)||a.bytes.length>8192||!DIGEST.test(a.pinnedDigest??'')||
            createHash('sha256').update(a.bytes).digest('hex')!==a.pinnedDigest||
            !isDeepStrictEqual(JSON.parse(a.bytes),grant))return hold('trial-same-run-grant-unverified');
        const binding={repository:occurrence.repo,workflow:occurrence.repo+'/'+occurrence.workflow+'@'+occurrence.ref,
            runId:occurrence.runId,runAttempt:'1',role:'rwt-journey'};
        const account=await ports.readOwnedTarget(binding);
        if(!UID.test(account?.uid??'')||!DOMAIN.test(env.LIVE_TEST_EMAIL_DOMAIN??'')||
            !new RegExp('^rwt-journey-[a-z0-9-]+-'+occurrence.runId+'$').test(account?.email?.split('@')[0]??'')||
            account.email.split('@').length!==2||account.email.split('@')[1]!==env.LIVE_TEST_EMAIL_DOMAIN||
            !isDeepStrictEqual(account.binding,binding))return hold('trial-test-account-binding-unverified');
        reserved=true;
        if(await ports.reserve(grant,account.uid)!==true)return hold('trial-reservation-refused');
        let denial='HOLD';
        let probed=false;
        const result=await exerciseTrialCrossing({authorized:true,expectedSha:servedSha,requireServerAdmissionTime:true,trialEnd:{
            uid:account.uid,email:account.email,runPrefix:'rwt-journey-',runBinding:binding,ackGranted:true,
        }},{
            ...ports,
            async verifyOwnedAccount(target){
                const user=await ports.trialEnd.getUser(target.uid);
                return user?.email===target.email&&user.appMetadata?.canary===true&&
                    isDeepStrictEqual(user.appMetadata.ct_run,binding)&&await ports.verifyOwnedAccount(target)===true;
            },
            async admitRecording(){reached=true;return ports.admitRecording();},
            async signOutThenSignInFresh(){
                const fresh=await ports.signOutThenSignInFresh();
                if(fresh?.authenticatedUid!==account.uid)return null;
                if(!probed&&fresh.authenticatedFresh===true&&fresh.oldSessionSignedOut===true&&
                    await ports.readServedSha()===servedSha){
                    probed=true;
                    const reads=[];
                    for(const name of ROUTES){
                        if(name==='coaching'&&await ports.reserveServerProbe({grant,uid:account.uid})!==true)continue;
                        try{
                            const observed=await ports.expireSessionProbe({name,uid:account.uid,servedSha});
                            if(Number.isInteger(observed?.status)&&observed.status>=100&&observed.status<=599)
                                reads.push({name,status:observed.status,providerWorkObserved:observed.providerWorkObserved});
                        }catch{/* Other exact probes still get a verdict. */}
                    }
                    if(reads.length===ROUTES.length)denial=serverRefusesVerdict(reads,ROUTES).outcome;
                }
                return fresh;
            },
        });
        const rows={expiryCrossing:result.crossing.outcome,freshSignIn:result.nextSignIn.outcome,serverDenied:denial};
        const proven=result.cleanupVerified===true&&result.releaseVerified===true;
        const values=Object.values(rows);
        return {admitted:true,executed:reached,stop:!proven,cleanupVerified:result.cleanupVerified===true,
            outcome:proven?(values.includes('FAIL')?'FAIL':values.every(v=>v==='PASS')?'PASS':'HOLD'):'HOLD',rows};
    }catch{return hold('trial-hosted-proof-unreadable',{admitted:reserved,executed:reached,stop:reserved});}
}
module.exports={runHostedTrialCrossing};
