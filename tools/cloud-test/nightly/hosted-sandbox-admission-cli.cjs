"use strict";
const {isDeepStrictEqual}=require('node:util');
const {hostedJ8Cli,readManifest}=require('./hosted-j8-cli.cjs');
const TEST_LANES={
    conversion:{lane:'billing',journey:'conversion'},
    paid_account_kept:{lane:'billing',journey:'paid_account_kept'},
    account_deletion:{lane:'account_deletion',journey:'conversion'},
};
/** Authentication only; cannot create a stack, charge a customer, or trigger a workflow. */
async function sandboxAdmission({env=process.env,inject={}}={}){
    const reject=reason=>({admitted:false,reason});
    const input=Object.hasOwn(TEST_LANES,env.NIGHTLY_SANDBOX_SCOPE)?TEST_LANES[env.NIGHTLY_SANDBOX_SCOPE]:null;
    if(!input||input.lane!==env.NIGHTLY_SANDBOX_LANE||input.journey!==env.NIGHTLY_SANDBOX_JOURNEY)
        return reject('nightly-sandbox-test-lane-mismatch');
    try{
        const check=await (inject.preflight??hostedJ8Cli)({env:{...env,NIGHTLY_COACHING_DISPATCH:'J8'},preflight:true});
        if(!check.admitted)return reject('nightly-sandbox-same-run-authority-missing');
        const bytes=await (inject.readManifest??readManifest)(env);
        if(!bytes)return reject('nightly-sandbox-reviewed-scope-unavailable');
        const scope=JSON.parse(bytes).sandbox;
        if(!isDeepStrictEqual(scope,{mode:'stripe-test-mode',lanes:['conversion','account_deletion','paid_account_kept','weekly-billing'],
            maxWeeklyCustomers:1,liveCharges:false}))return reject('nightly-sandbox-no-live-charges-proof-missing');
        return {admitted:true,scope:env.NIGHTLY_SANDBOX_SCOPE,binding:check.binding,
            qualification:'stripe-test-mode-sandbox',countsAsDeployedExecution:false};
    }catch{return reject('nightly-sandbox-scope-unreadable');}
}
if(require.main===module)sandboxAdmission().then(r=>{
    process.stdout.write(JSON.stringify(r)+'\n');process.exitCode=r.admitted?0:78;
});
module.exports={sandboxAdmission};
