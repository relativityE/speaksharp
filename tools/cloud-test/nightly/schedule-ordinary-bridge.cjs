"use strict";
const { ALL_LEGS, JOURNEY_IDS } = require('./journey-plan.cjs');
const { DISPATCHES } = require('./regression-sequence.cjs');
const { ordinaryBrowserCommand } = require('./ordinary-browser-command.cjs');
const { scoreDispatch } = require('./regression-run.cjs');

const ORDINARY = new Map(DISPATCHES.flatMap(d => Object.values(d.suites).flat().map(id => [id, d])));
const SPECIAL = Object.freeze({
    'J1.e': ['trial-crossing-step.cjs / j1e-disposable.cjs', 'exact approved hosted browser, fresh auth, expiry, cleanup and reserved server probe'],
    'J1.f': ['billing-local-stack-journey.yml: account_deletion / j1f-j7d-sandbox-receipt.cjs', 'approved TEST dispatch and trusted run/attempt/step and artifact reader; deployed account deletion remains distinct'],
    J2: ['billing-local-stack-journey.yml: conversion / billing-sandbox-receipt.cjs', 'approved Stripe TEST dispatch and trusted run/attempt/step and artifact reader'],
    'J7.d': ['billing-local-stack-journey.yml: account_deletion / j1f-j7d-sandbox-receipt.cjs', 'approved TEST dispatch and trusted run/attempt/step and artifact reader; deployed account deletion remains distinct'],
    'J9.a': ['billing-local-stack-journey.yml: paid_account_kept / billing-sandbox-receipt.cjs', 'approved Stripe TEST dispatch and trusted run/attempt/step and artifact reader'],
    'J9.b': ['none', 'post-MVP paid-live exclusion; never pass from TEST evidence'],
});
const DEAD = Object.freeze({ outcome: 'HOLD', reason: 'ordinary-artifact-unbound', cleanupVerified: false });

/** Canonical wiring, not evidence that the legs ran or that credentials/standing scope are available. */
function wiringManifest() {
    return JOURNEY_IDS.map(journey => ({ journey, subtests: ALL_LEGS.filter(l => l.id.split('.')[0] === journey).map(({ id }) => {
        const d = ORDINARY.get(id);
        if (!d) {
            const [entrypoint, missing] = SPECIAL[id] ?? ['none', 'unmapped'];
            return { id, entrypoint, missing, scope: id === 'J9.b' ? 'excluded' : 'special', route: id === 'J9.b' ? 'excluded' : 'missing-hosted-route' };
        }
        const staged = ordinaryBrowserCommand(d.id) !== null;
        const missing = [staged
            ? 'staged same-run browser route is disabled; protected admission and hosted telemetry are not installed'
            : 'scheduled exact-child dispatch and trusted run/attempt/artifact reader'];
        if (d.claudeGrantFor) missing.push(`existing shared ${d.id} invocation needs approved ${d.claudeGrantFor} Claude grant or reviewed no-spend split`);
        if (d.id === 'J1') missing.push('receipts do not yet attribute all shared J1.a/b/c observations per leg');
        return { id, dispatch: d.id, entrypoint: d.parentRunner ? `${d.parentRunner} / ${d.spec}` : d.spec, missing: missing.join('; '), scope: 'ordinary', route: staged ? 'staged-disabled-browser' : 'missing-hosted-route' };
    }) }));
}

/** Connect existing dispatch descriptors and their real scorer to synthetic artifact bytes; no dispatch can occur here. */
function bindOrdinaryReplay(readArtifact) {
    if (typeof readArtifact !== 'function') return {};
    const cache = new Map();
    return Object.fromEntries([...ORDINARY].map(([id, d]) => [id, async context => {
        const key = `${context.slot}/${context.attempt}/${context.releaseSha}/${d.id}`;
        if (!cache.has(key)) cache.set(key, (async () => {
            const envelope = await readArtifact(context, d.id);
            const c = envelope?.context;
            if (c?.slot !== context.slot || c?.attempt !== context.attempt || c?.releaseSha !== context.releaseSha ||
                envelope?.dispatchId !== d.id || !(envelope?.files instanceof Map)) return null;
            return scoreDispatch(d, envelope.files, context.releaseSha);
        })());
        const scored = await cache.get(key);
        if (!scored?.legs?.has(id)) return { context, data: DEAD };
        const v = scored.legs.get(id);
        const assertions = scored.suites.flatMap(s =>
            (s.assertions ?? []).filter(row => row.leg === id || (d.suites[s.suite] ?? []).length === 1 && d.suites[s.suite][0] === id)
                .map(row => ({ id: row.assertion.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 96),
                    outcome: row.verdict, reason: row.verdict === 'FAIL' ? 'ordinary-receipt-assertion-failed' : 'ordinary-receipt-assertion' })));
        return { context, data: { outcome: v.outcome, reason: v.outcome === 'FAIL' ? 'ordinary-product-verdict-failed' : 'ordinary-receipt-verdict',
            cleanupVerified: !scored.stop, assertions } };
    }]));
}

module.exports = { bindOrdinaryReplay, wiringManifest };
