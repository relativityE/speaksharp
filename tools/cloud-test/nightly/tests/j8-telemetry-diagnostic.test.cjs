"use strict";
// PO option B (2026-12-20): the J8 per-family analytics diagnostic, runner side. Offline: no process, credential or service.
const { describe, it } = require('node:test');
const { expect } = require('./expect-lite.cjs');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const d = require('../j8-telemetry-diagnostic.cjs');
const entry = require('../j8-nightly-entry.cjs');

const RELEASE = 'a'.repeat(40);
const ATTEMPT = 'attempt-PLANTED-ID';
const counts = (envelope, transport2xx) => ({ envelope, transport2xx });
const leg = (over = {}) => ({
    families: { telemetry_positive_control: counts(1, 1), account_identified: 'boot-unbound', feedback_dialog_opened: counts(1, 1),
        feedback_field: counts(2, 2), feedback_submit: counts(2, 1) },
    feedback: { attempts: 1, stored: 1, failed: 0, unresolved: 0, observedOutcomeEvents: 1, observedOutcomeEventsUnmatched: 0 },
    ...over,
});
const file = (over = {}) => ({ suite: 'feedback-association-boundaries-j8', release: RELEASE, runnerAttempt: ATTEMPT, attempted: 'unknown',
    blindBeaconsRun: 0, legs: { 'J8.a': leg(), 'J8.b': leg(), 'J8.c': 'unbound' }, ...over });
const bind = { release: RELEASE, runnerAttempt: ATTEMPT };
const ask = { release: RELEASE, journeyId: 'journey-PLANTED', stages: ['share_feedback'], attemptIds: [] };
const line = (over = {}) => ({ gate: 'TELEMETRY-READBACK-COMPLETENESS', verdict: 'HOLD', release_sha: RELEASE, journey_id: 'journey-PLANTED',
    boot_id: 'boot-PLANTED', traffic_type: 'canary', stages_declared: ['share_feedback'], attempts_declared: [],
    observed_families: ['feedback_submit', 'telemetry_positive_control', 'PLANTED_family'], stage_reasons: [], missing: ['account_identified'], ...over });
const allLegs = (v) => ({ 'J8.a': v, 'J8.b': v, 'J8.c': v });

describe('J8 telemetry diagnostic: browser file validation', () => {
    it('a well-formed file bound to this release and create attempt is kept, without its ids or release', () => {
        const v = d.validBrowserDiagnostic(file(), bind);
        expect(v).toEqual({ attempted: 'unknown', blindBeaconsRun: 0, legs: file().legs });
        expect(JSON.stringify(v)).not.toContain('PLANTED');
        expect(JSON.stringify(v)).not.toContain(RELEASE);
    });

    it('rejects the WHOLE file on any malformed, partial, extra, unbound or inconsistent part (negative controls)', () => {
        const bad = [
            file({ extra: 1 }), file({ release: 'b'.repeat(40) }), file({ runnerAttempt: 'other' }), file({ suite: 'other' }),
            file({ attempted: 'yes' }), file({ blindBeaconsRun: -1 }), file({ blindBeaconsRun: 1.5 }), file({ blindBeaconsRun: d.COUNT_CAP + 1 }),
            file({ legs: { 'J8.a': leg(), 'J8.b': leg() } }), file({ legs: { 'J8.a': leg(), 'J8.b': leg(), 'J8.c': leg(), 'J8.d': leg() } }),
            file({ legs: { 'J8.a': leg({ extra: 1 }), 'J8.b': leg(), 'J8.c': leg() } }),
            file({ legs: { 'J8.a': leg({ families: { ...leg().families, PLANTED_family: counts(1, 1) } }), 'J8.b': leg(), 'J8.c': leg() } }),
            file({ legs: { 'J8.a': leg({ families: { ...leg().families, feedback_field: counts(1, 2) } }), 'J8.b': leg(), 'J8.c': leg() } }),
            file({ legs: { 'J8.a': leg({ families: { ...leg().families, feedback_field: 'unknown' } }), 'J8.b': leg(), 'J8.c': leg() } }),
            file({ legs: { 'J8.a': leg({ feedback: { ...leg().feedback, attempts: 2 } }), 'J8.b': leg(), 'J8.c': leg() } }),
            file({ legs: { 'J8.a': leg({ feedback: { ...leg().feedback, observedOutcomeEventsUnmatched: 1 } }), 'J8.b': leg(), 'J8.c': leg() } }),
            // Sam V2 review 3: a journey family is never boot-unbound, and attempts + outcome events cannot exceed feedback_submit.
            file({ legs: { 'J8.a': leg({ families: { ...leg().families, feedback_field: 'boot-unbound' } }), 'J8.b': leg(), 'J8.c': leg() } }),
            file({ legs: { 'J8.a': leg({ families: { ...leg().families, feedback_submit: 'boot-unbound' } }), 'J8.b': leg(), 'J8.c': leg() } }),
            file({ legs: { 'J8.a': leg({ families: { ...leg().families, feedback_submit: counts(1, 1) } }), 'J8.b': leg(), 'J8.c': leg() } }),
            file({ legs: { 'J8.a': 'other', 'J8.b': leg(), 'J8.c': leg() } }), null, [], 'x',
        ];
        for (const b of bad) expect(d.validBrowserDiagnostic(b, bind)).toBe(null);
        expect(d.validBrowserDiagnostic(file(), { ...bind, runnerAttempt: undefined })).toBe(null);
    });

    it('reads the file only when this spec run wrote it, and never throws', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'j8-diag-'));
        const f = path.join(dir, d.FILE_NAME);
        fs.writeFileSync(f, JSON.stringify(file()));
        const written = fs.statSync(f).mtimeMs;
        expect(d.readBrowserDiagnostic(fs, f, { ...bind, notBeforeMs: written - 1 })).not.toBe(null);
        expect(d.readBrowserDiagnostic(fs, f, { ...bind, notBeforeMs: written + 60_000 })).toBe(null);
        expect(d.readBrowserDiagnostic(fs, path.join(dir, 'missing.json'), { ...bind, notBeforeMs: 0 })).toBe(null);
        fs.writeFileSync(f, '{not json');
        expect(d.readBrowserDiagnostic(fs, f, { ...bind, notBeforeMs: 0 })).toBe(null);
        fs.rmSync(dir, { recursive: true, force: true });
    });
});

describe('J8 telemetry diagnostic: readback family states', () => {
    it('family-present only from the line\'s own observed_families; absence from missing is never used', () => {
        const s = d.readbackFamilyStates(line({ missing: [] }), 1, ask);
        expect(s.families).toEqual({ telemetry_positive_control: 'family-present', account_identified: 'unobserved',
            feedback_dialog_opened: 'unobserved', feedback_field: 'unobserved', feedback_submit: 'family-present' });
        expect(JSON.stringify(s)).not.toContain('PLANTED');
    });

    it('Sam\'s J8 GO: an unobserved family names where the line\'s missing_family_scope saw it, from closed labels only', () => {
        const scoped = d.readbackFamilyStates(line({ missing: ['account_identified', 'feedback_field', 'feedback_dialog_opened'],
            missing_family_scope: { account_identified: 'other-boot', feedback_field: 'other-journey-same-boot', feedback_dialog_opened: 'not-seen' } }), 1, ask);
        expect(scoped.families).toEqual({ telemetry_positive_control: 'family-present', account_identified: 'unobserved-other-boot',
            feedback_dialog_opened: 'unobserved-not-seen', feedback_field: 'unobserved-other-journey-same-boot', feedback_submit: 'family-present' });
        // Sam on 1bc7ef68: rows fetched but evidence of no place stay explicitly unclassified.
        expect(d.readbackFamilyStates(line({ missing: ['account_identified'], missing_family_scope: { account_identified: 'unclassified' } }), 1, ask)
            .families.account_identified).toBe('unobserved-unclassified');
        // The printed leg accepts the new closed states and nothing else.
        expect(d.telemetryDiagnostic(null, { 'J8.a': scoped, 'J8.b': 'not-read', 'J8.c': 'not-read' })).not.toBe(null);
        expect(d.telemetryDiagnostic(null, { 'J8.a': { ...scoped, families: { ...scoped.families, feedback_field: 'unobserved-PLANTED' } },
            'J8.b': 'not-read', 'J8.c': 'not-read' })).toBe(null);
        // Negative controls: any scope that is not closed, not missing, or names an observed family drops the whole scope.
        const plainUnobserved = (extra) => Object.values(d.readbackFamilyStates(line({ missing: ['account_identified'], ...extra }), 1, ask).families)
            .every((v) => v === 'family-present' || v === 'unobserved');
        expect(plainUnobserved({ missing_family_scope: { account_identified: 'PLANTED' } })).toBe(true);
        expect(plainUnobserved({ missing_family_scope: { feedback_field: 'not-seen' } })).toBe(true);
        expect(plainUnobserved({ missing_family_scope: { account_identified: 'other-boot', feedback_submit: 'other-boot' } })).toBe(true);
        expect(plainUnobserved({ missing_family_scope: ['other-boot'] })).toBe(true);
        expect(plainUnobserved({ missing_family_scope: null })).toBe(true);
        expect(plainUnobserved({})).toBe(true);
        expect(JSON.stringify(d.readbackFamilyStates(line({ missing: ['account_identified'], missing_family_scope: { account_identified: 'other-boot' } }), 1, ask)))
            .not.toContain('PLANTED');
    });

    it('stage: matched only for a QUALIFIED line declaring share_feedback; unmet on its own stage reason; else unknown', () => {
        expect(d.readbackFamilyStates(line({ verdict: 'QUALIFIED' }), 0, ask).stage).toBe('matched');
        expect(d.readbackFamilyStates(line({ stage_reasons: ['share_feedback: PLANTED reason'] }), 1, ask).stage).toBe('unmet');
        // A HOLD with no stage reason was not positively evaluated: unknown, never matched.
        expect(d.readbackFamilyStates(line(), 1, ask).stage).toBe('unknown');
        expect(d.readbackFamilyStates(line({ verdict: 'FAIL', stage_reasons: ['session_during: x'] }), 3, ask).stage).toBe('unknown');
        const other = { ...ask, stages: ['session_during'] };
        expect(d.readbackFamilyStates(line({ verdict: 'QUALIFIED', stages_declared: ['session_during'] }), 0, other).stage).toBe('unknown');
    });

    it('no states from a line not bound to what was asked or disagreeing with its exit (negative controls)', () => {
        for (const [o, status] of [
            [line({ verdict: 'QUALIFIED' }), 1], [line(), 0], [line(), 2], [line({ release_sha: 'b'.repeat(40) }), 1], [line({ journey_id: 'other' }), 1],
            [line({ traffic_type: 'user' }), 1], [line({ stages_declared: [] }), 1], [line({ attempts_declared: ['x'] }), 1],
            [line({ gate: 'OTHER' }), 1], [line({ observed_families: 'x' }), 1], [line({ stage_reasons: null }), 1], [null, 1],
        ]) expect(d.readbackFamilyStates(o, status, ask)).toBe(null);
    });
});

describe('J8 telemetry diagnostic: the printed object', () => {
    const states = d.readbackFamilyStates(line(), 1, ask);
    it('joins both sides per leg; a missing browser file is not-written, an unread leg not-read', () => {
        const browser = d.validBrowserDiagnostic(file(), bind);
        const out = d.telemetryDiagnostic(browser, { 'J8.a': states, 'J8.b': 'not-read', 'J8.c': states });
        expect(out.legs['J8.a']).toEqual({ browser: leg(), readback: states });
        expect(out.legs['J8.b'].readback).toBe('not-read');
        expect(out.legs['J8.c'].browser).toBe('unbound');
        const none = d.telemetryDiagnostic(null, allLegs('not-read'));
        expect(none).toEqual({ attempted: 'unknown', blindBeaconsRun: 'not-written',
            legs: { 'J8.a': { browser: 'not-written', readback: 'not-read' }, 'J8.b': { browser: 'not-written', readback: 'not-read' },
                'J8.c': { browser: 'not-written', readback: 'not-read' } } });
    });

    it('prints nothing when the readback side is partial, duplicated or malformed (negative controls)', () => {
        for (const r of [undefined, {}, { 'J8.a': states, 'J8.b': states }, { ...allLegs(states), 'J8.d': states },
            allLegs({ ...states, extra: 1 }), allLegs({ ...states, stage: 'PLANTED' }), allLegs({ stage: 'unknown', families: { feedback_submit: 'family-present' } })])
            expect(d.telemetryDiagnostic(null, r)).toBe(null);
    });

    it('content-free: no planted id, release or payload reaches the printed object', () => {
        const out = JSON.stringify(d.telemetryDiagnostic(d.validBrowserDiagnostic(file(), bind), allLegs(states)));
        for (const s of ['PLANTED', RELEASE, 'boot-PLANTED', 'journey-PLANTED']) expect(out).not.toContain(s);
    });

    it('#2262 item 5: send-to-query is a closed bucket from the runner\'s query start; neither timestamp is printed', () => {
        const T = 1_800_000_000_000;
        const timed = d.validBrowserDiagnostic(file({ lastSend2xxAt: T }), bind);
        for (const [ms, bucket] of [[0, 'under-30s'], [29_999, 'under-30s'], [30_000, '30-60s'], [60_000, '60-120s'], [120_000, '120-300s'], [300_000, '300s-plus']]) {
            const out = d.telemetryDiagnostic(timed, allLegs(states), { firstReadbackQueryAt: T + ms });
            expect(out.sendToFirstReadbackQuery).toBe(bucket);
            expect(d.SEND_TO_FIRST_READBACK_QUERY.includes(out.sendToFirstReadbackQuery)).toBe(true);
            expect(JSON.stringify(out)).not.toContain(String(T).slice(0, 6));
        }
        // Unknown: no file, a file without the field, a null send, a query before the send (clock disagreement).
        expect(d.telemetryDiagnostic(null, allLegs('not-read'), { firstReadbackQueryAt: T }).sendToFirstReadbackQuery).toBe('unknown');
        expect(d.telemetryDiagnostic(d.validBrowserDiagnostic(file(), bind), allLegs(states), { firstReadbackQueryAt: T }).sendToFirstReadbackQuery).toBe('unknown');
        expect(d.telemetryDiagnostic(d.validBrowserDiagnostic(file({ lastSend2xxAt: null }), bind), allLegs(states), { firstReadbackQueryAt: T }).sendToFirstReadbackQuery).toBe('unknown');
        expect(d.telemetryDiagnostic(timed, allLegs(states), { firstReadbackQueryAt: T - 1 }).sendToFirstReadbackQuery).toBe('unknown');
        // Without the runner's query start the key is absent (the earlier printed shape).
        expect('sendToFirstReadbackQuery' in d.telemetryDiagnostic(timed, allLegs(states))).toBe(false);
        // A malformed send time rejects the whole browser file (negative controls).
        for (const bad of [0, -1, 1.5, '1800000000000', true, {}]) expect(d.validBrowserDiagnostic(file({ lastSend2xxAt: bad }), bind)).toBe(null);
        // The report envelope keeps a valid bucket and refuses any other word (whole object dropped).
        const exp = { runId: '234', attempt: 1, release: 'c'.repeat(40) };
        const diag = d.telemetryDiagnostic(timed, allLegs(states), { firstReadbackQueryAt: T + 45_000 });
        expect(d.projectTelemetryEnvelope({ ...exp, diagnostic: diag }, exp).diagnostic.sendToFirstReadbackQuery).toBe('30-60s');
        for (const word of ['45s', 'PLANTED', null, 45]) expect(d.projectTelemetryEnvelope({ ...exp, diagnostic: { ...diag, sendToFirstReadbackQuery: word } }, exp)).toBe(null);
        const untimed = d.telemetryDiagnostic(timed, allLegs(states));
        expect('sendToFirstReadbackQuery' in d.projectTelemetryEnvelope({ ...exp, diagnostic: untimed }, exp).diagnostic).toBe(false);
    });

    it('no effect: the runner summary is identical with and without the diagnostic', () => {
        const r = { exitCode: 78, caseResult: { assertions: [{ leg: 'J8.a', result: 'HOLD', causes: [] }, { leg: 'J8.b', result: 'PASS' }] },
            cleanup: { result: 'complete' }, createJournal: 'resolved', stepDeadline: 'clear' };
        const withDiag = { ...r, telemetry: d.telemetryDiagnostic(null, allLegs('not-read')) };
        expect(entry.j8RunSummary(withDiag)).toEqual(entry.j8RunSummary(r));
        expect(JSON.stringify(entry.j8RunSummary(withDiag))).not.toContain('not-written');
    });
});
