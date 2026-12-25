// @vitest-environment node
/**
 * PO decision 2026-12-02 (relayed by the coordinator): J1.b's human-spoken `open_mic_uh_detected` check is OPTIONAL for
 * MVP. Only that named observation may be left unobserved; it is then recorded "optional, not observed" and never counts
 * as a PASS. It is REPORT-ONLY: an observed PASS or FAIL is kept and stays visible, but never gates acceptance. The bot's
 * automated filler rows, coaching relevance and every other human check are unchanged and still gate.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, it, expect } from 'vitest';
import {
    finalizeReceipt, humanWorksheet, OPTIONAL_HUMAN_OBSERVATIONS, parseHumanWorksheet, receiptAcceptance, requiredAutomatedRows,
    type ReceiptRow,
} from '../live/helpers/rwtAcceptance';

const SUITE = 'open-mic-first-session';
const SHA = 'c'.repeat(40);
const J = 'journey-rec';
const STAGES = ['session_during', 'session_after_open_mic', 'share_feedback', 'analytics_inventory', 'session_pdf_export'];
const pass = (step: string): ReceiptRow => ({ step, verdict: 'PASS', detail: 'ok' });
const hold = (step: string): ReceiptRow => ({ step, verdict: 'HOLD', detail: 'pending' });
const humanRow = (id: string): ReceiptRow => ({
    step: `human: ${id}`, verdict: 'HUMAN', detail: 'named human RWT observation',
    evidence: { observationId: id, runbookRow: 'row', passCriterion: 'c', recorded: 'pending' },
});
const base: ReceiptRow[] = [
    pass('session saved'), hold('signup-stage telemetry received'), hold('base_q4 primary'), hold('journey telemetry received'),
    pass('telemetry decodable'), pass('signup-stage telemetry (user class)'), pass('journey telemetry (canary class)'), pass('receipt content-free'),
    humanRow('open_mic_coaching_relevant'), humanRow('open_mic_uh_detected'),
];
const rows: ReceiptRow[] = [
    ...base,
    ...requiredAutomatedRows(SUITE)!.product.filter((step) => !base.some((r) => r.step === step))
        .map((step) => (step === 'base_q4 primary' ? hold(step) : pass(step))),
];
const receipt = { suite: SUITE, release: SHA, meta: { fixtureKind: 'synthetic', runScope: 'full-gate' }, rows,
    readback: { journeys: [{ journeyId: J, stages: STAGES }], reportedJourneyIds: ['other'], missingBindings: [] } };
const readbackOk = { suite: SUITE, release: SHA, journeys: [{ journeyId: J, stages: STAGES, verdict: 'QUALIFIED' }], missingBindings: [] };

/** A completed worksheet: `results` maps an observation id to its Result cell; a missing id keeps the cells blank. */
const worksheet = (results: Record<string, string>) => {
    const md = humanWorksheet(SUITE, SHA, [J, 'other'], rows);
    return parseHumanWorksheet(md.split('\n').map((line) => {
        const id = Object.keys(results).find((k) => line.startsWith(`| \`${k}\``));
        return id ? line.replace(/\| {2}\| {2}\|$/, `| ${results[id]} |`) : line;
    }).join('\n'));
};
const uhRow = (r: { rows: ReceiptRow[] }) => r.rows.find((x) => x.evidence?.observationId === 'open_mic_uh_detected');

describe('optional human observations (PO 2026-12-02): only open_mic_uh_detected', () => {
    it('the list is closed and names exactly the one observation', () => {
        expect(Object.keys(OPTIONAL_HUMAN_OBSERVATIONS)).toEqual(['open_mic_uh_detected']);
        expect(Object.isFrozen(OPTIONAL_HUMAN_OBSERVATIONS)).toBe(true);
    });

    it('the nightly scorer exempts exactly that observation, by the row the journey writes', () => {
        const load = createRequire(import.meta.url);
        const { OPTIONAL_HUMAN_ROW } = load('../../tools/cloud-test/nightly/human-review-evidence.cjs') as { OPTIONAL_HUMAN_ROW: { suite: string; step: string; observationId: string } };
        expect([OPTIONAL_HUMAN_ROW.observationId]).toEqual(Object.keys(OPTIONAL_HUMAN_OBSERVATIONS));
        expect(OPTIONAL_HUMAN_ROW.suite).toBe(SUITE);
        const spec = readFileSync(new URL('../live/rwt-open-mic-first-session.live.spec.ts', import.meta.url), 'utf8');
        expect(spec).toContain(`'${OPTIONAL_HUMAN_ROW.observationId}'`);
        expect(spec).toContain(OPTIONAL_HUMAN_ROW.step.replace(/^human: /, ''));
    });

    it('unobserved: finalizes, is recorded "optional, not observed", is never PASS, and does not gate acceptance', () => {
        const r = finalizeReceipt(receipt, worksheet({ open_mic_coaching_relevant: 'PASS | PO · 2026-12-02' }), readbackOk);
        expect(r.errors).toEqual([]);
        expect(r.status).toBe('final');
        const uh = uhRow(r);
        expect(uh?.verdict).not.toBe('PASS');
        expect(uh?.detail).toContain('optional, not observed');
        expect(uh?.evidence).toMatchObject({ observationId: 'open_mic_uh_detected', recorded: 'optional_not_observed', passCriterion: 'c' });
        expect(r.humanObservations.find((h) => h.id === 'open_mic_uh_detected')?.result).toBe('optional_not_observed');
        expect(r.finalAcceptance).toBe('PASS');
    });

    it('observed PASS is kept as observed', () => {
        const r = finalizeReceipt(receipt, worksheet({
            open_mic_coaching_relevant: 'PASS | PO · 2026-12-02', open_mic_uh_detected: 'PASS | PO · 2026-12-02',
        }), readbackOk);
        expect(r.errors).toEqual([]);
        expect(uhRow(r)?.verdict).toBe('PASS');
        expect(r.finalAcceptance).toBe('PASS');
    });

    it('observed FAIL stays visible as FAIL but does not block acceptance (report-only)', () => {
        const r = finalizeReceipt(receipt, worksheet({
            open_mic_coaching_relevant: 'PASS | PO · 2026-12-02', open_mic_uh_detected: 'FAIL | PO · 2026-12-02',
        }), readbackOk);
        expect(r.errors).toEqual([]);
        expect(uhRow(r)?.verdict).toBe('FAIL');
        expect(r.humanObservations.find((h) => h.id === 'open_mic_uh_detected')?.result).toBe('FAIL');
        expect(r.finalAcceptance).toBe('PASS');
    });

    it('control: coaching relevance left blank is still refused, and the run cannot finalize PASS', () => {
        const r = finalizeReceipt(receipt, worksheet({}), readbackOk);
        expect(r.errors).toContain('observation open_mic_coaching_relevant has no PASS/FAIL result');
        expect(r.errors.some((e) => e.includes('open_mic_uh_detected'))).toBe(false);
        expect(r.finalAcceptance).not.toBe('PASS');
    });

    it('before finalization: an unobserved uh row does not gate, but the pending coaching check still does', () => {
        const onlyUhPending = rows.map((r) => (r.step === 'human: open_mic_coaching_relevant' ? { ...r, verdict: 'PASS' as const } : r))
            .map((r) => (r.step === 'journey telemetry received' ? { ...r, verdict: 'PASS' as const } : r));
        expect(receiptAcceptance(onlyUhPending).acceptance).toBe('PASS');
        expect(receiptAcceptance(rows).acceptance).toBe('INCOMPLETE');
    });

    it('control: an automated filler row FAIL still gates even when the human uh check is unobserved', () => {
        const withFillerFail: ReceiptRow[] = [...rows, { step: 'filler "uh" vs corpus', verdict: 'FAIL', detail: 'substitution: uh → ah' }];
        expect(receiptAcceptance(withFillerFail).acceptance).toBe('FAIL');
    });

    it('control: a different human row is never optional (Focus coverage stays required and gating)', () => {
        const focus = { ...humanRow('focus_coaching_covers_points') };
        expect(receiptAcceptance([pass('session saved'), focus]).acceptance).toBe('INCOMPLETE');
    });
});
