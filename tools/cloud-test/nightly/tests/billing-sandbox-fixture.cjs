"use strict";
const { createHash } = require('node:crypto');
const { REQUIRED_STEPS } = require('../../../../tests/billing/user-journey/journeySteps.mjs');
const { finaliseLocalStackReceipt } = require('../../../../tests/billing/user-journey/localStackReceipt.mjs');
const { stackIdentitySha256, DESTROYED_SCHEMA } = require('../../../../tests/billing/user-journey/localStackResources.mjs');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const sha = 'a'.repeat(40);
const stem = 'billing-local-stack';
function fixture(leg, { failureStage = null, stripeMode = 'test', companion, id = 123456, cleanup = 'success' } = {}) {
    const journey = companion ?? (leg === 'J2' ? 'conversion' : 'paid_account_kept');
    const project = `billing-local-stack-${id}-1`;
    const identity = { schema:'billing-local-stack-identity/v1', project, database:{container:'c_db',volume:`supabase_db_${project}`,systemIdentifier:'7300000000000000001'},
        containers:['c_auth','c_db'],volumes:[`supabase_db_${project}`],networks:['n_net'] };
    const destruction = { schema:DESTROYED_SCHEMA,destroyed:true,project,containers:2,volumes:1,networks:1,
        databaseSystemIdentifier:identity.database.systemIdentifier,identitySha256:stackIdentitySha256(identity,project) };
    const stages = REQUIRED_STEPS[journey];
    const firstUnproven = failureStage === null ? stages.length : Math.max(stages.indexOf(failureStage),1);
    const receipt = [{schema:'billing-user-journey/v1', journey, stripeMode, testedRelease:sha, stackRun:project,
        failureStage, reason:failureStage ? 'private-fixture-detail' : null, cleanup:'PENDING_STACK_DESTRUCTION',
        result:failureStage ? 'INCOMPLETE' : 'PENDING_STACK_DESTRUCTION', accountRemoval:'AUTH_DELETE_NOT_RUN_REQUIRES_STACK_DESTRUCTION',
        billingRowResidue:'NOT_READ_REQUIRES_STACK_DESTRUCTION_PROOF',
        steps:stages.map((step,i)=>({step,result:i < firstUnproven ? 'PASSED':'NOT_PROVEN'})) }];
    const steps = { journeys:failureStage ? 'failure':'success',stackStopped:'success',stackDestroyed:'success',stripeClean:cleanup };
    const files = new Map();
    const write = (tag,obj) => {
        const bytes = Buffer.from(JSON.stringify(obj));
        files.set(`${stem}-${tag}.json`,bytes);
        files.set(`${stem}-${tag}.sha256`,Buffer.from(`${hash(bytes)}  ${stem}-${tag}.json\n`));
    };
    write('receipt',receipt);
    write('identity',identity);
    write('destroyed',destruction);
    write('combined',finaliseLocalStackReceipt(receipt,steps,{journey,release:sha,stackRun:project,
        receiptSha256:hash(files.get(`${stem}-receipt.json`)),identity,destruction}));
    return {files,steps,write,expected:{leg,sha,id,attempt:1,...(companion ? {companion} : {})},
        run:{repo:'relativityE/speaksharp',path:'.github/workflows/billing-local-stack-journey.yml',branch:'main',
            jobName:'billing '+journey+' (local stack, test mode)',artifactName:`${stem}-${journey}-${id}`,event:'workflow_dispatch',status:'completed',headSha:sha,id,attempt:1}};
}
module.exports = { billingFixture: fixture, REQUIRED_STEPS };
