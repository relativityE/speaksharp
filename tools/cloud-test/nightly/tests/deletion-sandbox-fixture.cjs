"use strict";
const { createHash } = require('node:crypto');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const sha = 'a'.repeat(40);
const project = 'billing-local-stack-123456-1';
const rawName = 'test-results/account-deletion/account-deletion-receipt.json';
const combinedName = 'account-deletion-combined.json';
const checksumName = 'account-deletion-combined.sha256';
const account = (leg, route, ref, extra) => ({ leg, route, accountRef: hash(ref), closurePhase:'completed',
    authUserAbsent:true, residueVerified:true, fallbackCleanup:'NOT_RUN', entryReached:true, verificationObserved:true,
    terminalUi:'deleted', signInRefused:true, retainedData:'PASS', retainedGaps:[],
    ownerBound: true, pagesClosed: true, ...(leg === 'J7.d' ? { resignup:'PASS', resignupPath:'admin_create', resignupReasons:[] } : { resignup:'NOT_RUN', resignupPath:'none', resignupReasons:[] }), ...extra });
async function fixture({extra, stripeMode = 'test', journeys = 'success'} = {}) {
    const { finaliseDeletionReceipt } = await import('../../../../tests/billing/user-journey/deletionReceipt.mjs');
    const { stackIdentitySha256, DESTROYED_SCHEMA } = await import('../../../../tests/billing/user-journey/localStackResources.mjs');
    const identity = { schema:'billing-local-stack-identity/v1', project, database:{container:'c_db',volume:`supabase_db_${project}`,systemIdentifier:'7300000000000000001'},
        containers:['c_auth','c_db'],volumes:[`supabase_db_${project}`],networks:['n_net'] };
    const destruction = { schema:DESTROYED_SCHEMA,destroyed:true,project,containers:2,volumes:1,networks:1,
        databaseSystemIdentifier:identity.database.systemIdentifier,identitySha256:stackIdentitySha256(identity,project) };
    const raw = { schema:'account-deletion-local/v4',testedRelease:sha,stackRun:project,stripeMode,
        accounts:[account('J1.f','trial_wall','owner-a',extra),account('J7.d','account_page','owner-b')] };
    const steps = { journeys, stackStopped:'success',stackDestroyed:'success',stripeClean:'success' };
    const combined = finaliseDeletionReceipt(raw,steps,{release:sha,stackRun:project,identity,destruction});
    const files = new Map(Object.entries({ [rawName]:raw,[combinedName]:combined,
        'billing-local-stack-identity.json':identity,'billing-local-stack-destroyed.json':destruction })
        .map(([name,value])=>[name,Buffer.from(JSON.stringify(value))]));
    files.set(checksumName,Buffer.from(`${hash(files.get(combinedName))}  ${combinedName}\n`));
    return { expected:{sha, runId:123456, attempt:1}, steps, files,
        run:{ repo:'relativityE/speaksharp', path:'.github/workflows/account-deletion-local-stack.yml', event:'workflow_dispatch',
            status:'completed', branch:'main', id:123456, attempt:1, headSha:sha, artifactName:'account-deletion-local-stack-123456' } };
}
module.exports = { deletionFixture: fixture, hash, combinedName, checksumName };
