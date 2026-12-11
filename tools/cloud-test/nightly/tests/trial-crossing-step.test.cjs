"use strict";
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { exerciseTrialCrossing } = require('../trial-crossing-step.cjs');

const { fixture, disposable, uid, req } = require('./trial-crossing-fixture.cjs');
const outcomes = r => [r.crossing.outcome,r.nextSignIn.outcome,r.cleanupVerified];
test('exact ordering; report contains no IDs or tokens', async () => {
    const {ports,calls}=fixture();
    const r = await exerciseTrialCrossing(req,ports);
    assert.deepEqual(outcomes(r),['PASS','PASS',true]);
    assert.deepEqual(calls.map(x=>x[0]),['release','ownership','admit','release','get-user','expire','readback','stop','fresh','release','cleanup']);
    assert.equal(calls.find(x=>x[0]==='expire')[1], uid);
    assert.equal(calls.find(x=>x[0]==='stop')[1], 'take-inside-process');
    assert.ok(!JSON.stringify(r).includes(uid));
    assert.ok(!JSON.stringify(r).includes('take-inside-process'));
});
test('without explicit authority no port is invoked', async () => {
    const {ports,calls}=fixture(); assert.deepEqual(outcomes(await exerciseTrialCrossing({...req,authorized:false},ports)),['HOLD','HOLD',null]);
    assert.deepEqual(calls,[]);
});
for(const [name,input,expected,skip] of [
    ['foreign account on preflight',{notOwned:true},['HOLD','HOLD',null],['admit','expire','cleanup']],
    ['no admitted take',{notAdmitted:true},['HOLD','HOLD',true],['expire','stop']],
    ['drift before expiry',{driftAt:2},['HOLD','HOLD',true],['expire','stop']],
    ['foreign binding found by existing trial helper',{foreign:true},['HOLD','HOLD',true],['expire','stop']],
    ['no exact expiry readback',{missingReadback:true},['HOLD','HOLD',true],['stop','fresh']],
    ['duplicate save fails independently of a good fresh wall',{duplicate:true},['FAIL','PASS',true],[]],
    ['wall absent fails independently of a confirmed crossed take',{noWall:true},['PASS','FAIL',true],[]],
    ['failed save does not suppress fresh login',{saveFailed:true},['FAIL','PASS',true],[]],
    ['fresh login missing does not erase confirmed save',{signInThrows:true},['PASS','HOLD',true],[]],
    ['drift on final readback',{driftAt:3},['HOLD','HOLD',true],[]],
    ['cleanup missing cannot score either PASS',{noCleanup:true},['HOLD','HOLD',false],[]],
    ['cleanup failure preserves observed product failure',{noCleanup:true,saveFailed:true},['FAIL','HOLD',false],[]],
]) test(name, async () => {
    const {ports,calls}=fixture(input);
    const result=await exerciseTrialCrossing(req,ports);
    assert.deepEqual(outcomes(result),expected);
    for(const op of skip) assert.ok(!calls.some(x=>x[0]===op));
    assert.ok(!JSON.stringify(result).includes('must not appear'));
});

test('unverified cleanup holds qualification without erasing product observations', async () => {
    const {ports} = fixture({ noCleanup: true, noWall: true });
    const r = await exerciseTrialCrossing(req, ports);
    assert.deepEqual(outcomes(r), ['HOLD', 'FAIL', false]);
    assert.deepEqual([r.observed.crossing.outcome, r.observed.nextSignIn.outcome], ['PASS', 'FAIL']);
});

const { exerciseDisposableJ1e } = require('../j1e-disposable.cjs');
test('signed local account exercises each refusal route once; output excludes its identity', async () => {
    const { args, calls } = disposable();
    const r = await exerciseDisposableJ1e(args);
    assert.deepEqual(outcomes(r), ['PASS', 'PASS', true]);
    assert.equal(r.serverDenial.outcome, 'PASS');
    assert.deepEqual(calls.filter(([k]) => k === 'probe').map(([,v]) => v), ['start','save','coaching']);
    assert.ok(!JSON.stringify(r).includes(uid));
});
for (const [name, o, outcome, count] of [
    ['cannot invoke a hosted adapter', {live:true}, 'HOLD', 0],
    ['does not probe without exact reservation', {notReserved:true}, 'HOLD', 0],
    ['does not probe with a foreign fresh session', {foreignFresh:true}, 'HOLD', 0],
    ['cannot age or remove an account from another run', {foreign:true}, 'HOLD', 0],
    ['does not confuse invalid authentication with refused entitlement', {unauthorized:'coaching'}, 'FAIL', 3],
    ['does not pass when provider work is observed', {providerWork:'coaching'}, 'FAIL', 3],
    ['cannot qualify during final exact-release drift', {driftAt:4}, 'HOLD', 3],
]) test(name, async () => {
    const {args,calls} = disposable(o);
    assert.equal((await exerciseDisposableJ1e(args)).serverDenial.outcome, outcome);
    assert.equal(calls.filter(([k])=>k==='probe').length, count);
    if (o.foreign || o.live) assert.ok(!calls.some(([k]) => ['expire', 'cleanup', 'admit'].includes(k)));
});
test('tampered signed identity touches no ports', async () => {
    const {args, calls} = disposable();
    args.request = { ...req, trialEnd: { ...req.trialEnd, uid: 'changed' } };
    assert.equal((await exerciseDisposableJ1e(args)).serverDenial.outcome, 'HOLD');
    assert.deepEqual(calls, []);
});

test('reservation changed after signing touches no ports', async () => {
    const {args, calls} = disposable({notReserved:true});
    args.request = {...args.request, reservedServerProbe:true};
    assert.equal((await exerciseDisposableJ1e(args)).serverDenial.outcome, 'HOLD');
    assert.deepEqual(calls, []);
});
