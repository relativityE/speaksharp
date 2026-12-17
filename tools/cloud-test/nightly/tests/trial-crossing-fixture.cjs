"use strict";
const sha = 'a'.repeat(40), uid = '00000000-0000-4444-8888-000000000000', email = 'rwt-journey-example@example.test';
const binding = {repository:'owner/repo',workflow:'owner/repo/.github/workflows/live.yml@refs/heads/main',runId:'5',runAttempt:'1',role:'rwt-journey'};
const req = { authorized:true, expectedSha:sha, trialEnd:{ackGranted:true, runBinding:binding, runPrefix:'rwt-journey-', email, uid} };
const wall = {wallShown:true,payActionVisible:true,deleteOffered:true,deletePromoted:false,historyVisible:false,progressVisible:false,pdfVisible:false,exportVisible:false,recordStartEnabled:false};

function fixture(o = {}) {
    const calls = [];
    let reads = 0;
    const step = (name, result) => async (...args) => { calls.push([name, ...args]); return result; };
    const ports = {
        readServedSha: async () => { calls.push(['release']); return o.driftAt === ++reads ? 'b'.repeat(40) : sha; },
        verifyOwnedAccount: step('ownership', !o.notOwned),
        admitRecording: step('admit',{recording:!o.notAdmitted,takeKey:'take-inside-process',tick:1}),
        now: () => 1000000,
        trialEnd: {
            getUser: step('get-user', {email,appMetadata:{canary:true,ct_run:o.foreign ? {...binding,runId:'6'} : binding}}),
            setTrialExpiresAt: step('expire', {updatedIds:[uid]}),
        },
        observeExpiryReadback: step('readback',{exactValue:!o.missingReadback,tick:3}),
        stopAndObserveSameTake: step('stop',{stopTick:4,settledTick:5,sameTake:true,confirmed:!o.saveFailed,completedForTake:o.saveFailed ? 0 : o.duplicate ? 2 : 1,completedOthers:0}),
        signOutThenSignInFresh: o.signInThrows ? async () => { throw new Error('must not appear'); }
            : step('fresh',{tick:7,oldSessionSignedOut:true,authenticatedFresh:true,wall:o.noWall ? {...wall,wallShown:false} : wall}),
        cleanupOnlyOwnedAccount:step('cleanup',!o.noCleanup),
    };
    return {ports,calls};
}
const { generateKeyPairSync, sign } = require('node:crypto');
const keys = generateKeyPairSync('ed25519');
function disposable(o = {}) {
    const {ports, calls} = fixture(o);
    const original = ports.signOutThenSignInFresh;
    ports.signOutThenSignInFresh = async () => ({ ...await original(), authenticatedUid: o.foreignFresh ? 'foreign' : uid });
    const request = { ...req, reservedServerProbe: !o.notReserved };
    const identity = JSON.stringify(['j1e-offline/v1', sha, uid, email, req.trialEnd.runPrefix, binding, request.reservedServerProbe]);
    return { calls, args: { request, identity, fixtureKey: keys.publicKey, signature: sign(null, Buffer.from(identity), keys.privateKey),
        fixture: { kind: o.live ? 'hosted' : 'in-process-disposable', ports, async expireSessionProbe(name) {
            calls.push(['probe', name]);
            return { status: name === o.unauthorized ? 401 : 403, providerWorkObserved: name === o.providerWork };
        } } } };
}
module.exports = { fixture, disposable, uid, req };
