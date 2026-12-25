// @vitest-environment node
/** #1258: saved Focus point identity is proved by point id/order/label/verdict; the reopened page shows those results only when meaning decided them. */
import { describe, expect, it } from 'vitest';
import { FOCUS_MEANING_UNVERIFIED, focusPointsEvidence } from '../../frontend/src/services/review/sessionEvidence';
import {
    REOPENED_UNVERIFIED_LINE, meaningDecidedEveryPoint, reopenedEvidenceErrors, reopenedFindingErrors,
    savedFocusIdentityVerdict, withDecidedBy,
    type SavedFocusIdentityObservation,
} from '../live/helpers/rwtSavedFocusIdentity';

const full: SavedFocusIdentityObservation = {
    expectedBriefId: 'brief-a',
    savedBriefId: 'brief-a',
    expected: [
        { label: 'Name the value', railStatus: 'covered' },
        { label: 'Explain the proof', railStatus: 'covered' },
        { label: 'Ask for the next step', railStatus: 'covered' },
    ],
    savedPoints: [
        { id: 'p1', brief_id: 'brief-a', sort_order: 0, label: 'Name the value' },
        { id: 'p2', brief_id: 'brief-a', sort_order: 1, label: 'Explain the proof' },
        { id: 'p3', brief_id: 'brief-a', sort_order: 2, label: 'Ask for the next step' },
    ],
    evidence: [
        { brief_point_id: 'p1', verdict: 'detected' },
        { brief_point_id: 'p2', verdict: 'detected' },
        { brief_point_id: 'p3', verdict: 'detected' },
    ],
    visibleEvidence: ['From this session', REOPENED_UNVERIFIED_LINE, 'Recorded for 3:24.'],
};
const evaluate = (change: Partial<SavedFocusIdentityObservation> = {}) => savedFocusIdentityVerdict({ ...full, ...change });

describe('saved Focus point identity and visible ordinal proof (#1258)', () => {
    it('PASS controls: full coverage and partial/missing coverage bind every point by identity', () => {
        expect(evaluate().verdict).toBe('PASS');
        const partial: SavedFocusIdentityObservation = {
            ...full,
            expected: [
                { label: 'Name the value', railStatus: 'partial' },
                { label: 'Explain the proof', railStatus: 'covered' },
                { label: 'Ask for the next step', railStatus: 'missing' },
            ],
            evidence: [
                { brief_point_id: 'p1', verdict: 'detected' },
                { brief_point_id: 'p2', verdict: 'detected' },
                { brief_point_id: 'p3', verdict: 'not_detected' },
            ],
        };
        expect(savedFocusIdentityVerdict(partial).verdict).toBe('PASS');
    });

    it('the reopened panel lists the same points in order, every one unverified', () => {
        const visiblePanel = full.expected.map(({ label }, index) => ({ ordinal: index + 1, label, status: 'unverified' }));
        expect(evaluate({ visiblePanel }).verdict).toBe('PASS');
        for (const status of ['covered', 'partial', 'missing', null]) {
            expect(evaluate({ visiblePanel: [{ ...visiblePanel[0], status }, ...visiblePanel.slice(1)] }).mismatchedOrdinals).toEqual([1]);
        }
        expect(evaluate({ visiblePanel: visiblePanel.slice(1) }).verdict).toBe('FAIL');
        expect(evaluate({ visiblePanel: [...visiblePanel].reverse() }).verdict).toBe('FAIL');
    });

    it('CASUALTY: equal-count swapped saved verdicts fail by point identity', () => {
        const swapped = evaluate({
            expected: [
                { label: 'Name the value', railStatus: 'covered' },
                { label: 'Explain the proof', railStatus: 'missing' },
                { label: 'Ask for the next step', railStatus: 'covered' },
            ],
            evidence: [
                { brief_point_id: 'p1', verdict: 'detected' },
                { brief_point_id: 'p2', verdict: 'detected' },
                { brief_point_id: 'p3', verdict: 'not_detected' },
            ],
        });
        expect(swapped.verdict).toBe('FAIL');
        expect(swapped.mismatchedOrdinals).toEqual([2, 3]);
    });

    it('CASUALTY: wrong saved labels or order do not pass', () => {
        expect(evaluate({ savedPoints: [
            { ...full.savedPoints[1], sort_order: 0 },
            { ...full.savedPoints[0], sort_order: 1 },
            full.savedPoints[2],
        ] }).verdict).toBe('FAIL');
        expect(evaluate({ savedPoints: [
            { ...full.savedPoints[0], label: 'Different point' }, full.savedPoints[1], full.savedPoints[2],
        ] }).verdict).toBe('FAIL');
        expect(evaluate({ savedBriefId: 'another-brief' }).verdict).toBe('FAIL');
    });

    it('CASUALTY: missing, duplicate, out-of-brief, and zero evidence rows fail', () => {
        expect(evaluate({ evidence: full.evidence.slice(0, 2) }).verdict).toBe('FAIL');
        expect(evaluate({ evidence: [...full.evidence, full.evidence[0]] }).verdict).toBe('FAIL');
        expect(evaluate({ evidence: [...full.evidence, { brief_point_id: 'outside', verdict: 'detected' }] }).verdict).toBe('FAIL');
        expect(evaluate({ evidence: [] }).verdict).toBe('FAIL');
    });

    it('CASUALTY: pending and unavailable rail/evidence states fail closed', () => {
        for (const railStatus of ['pending', 'unavailable', null] as const) {
            expect(evaluate({ expected: [{ ...full.expected[0], railStatus }, ...full.expected.slice(1)] }).verdict).toBe('FAIL');
        }
        expect(evaluate({ evidence: [
            { brief_point_id: 'p1', verdict: 'unavailable' }, ...full.evidence.slice(1),
        ] }).verdict).toBe('FAIL');
    });

    it('CASUALTY: a reopened review that claims, times, omits or repeats a point result fails', () => {
        expect(REOPENED_UNVERIFIED_LINE).toBe(FOCUS_MEANING_UNVERIFIED);
        for (const visibleEvidence of [
            ['Detected: point 1 at 0:21, point 2 at 1:04, point 3 at 2:16.'],
            [REOPENED_UNVERIFIED_LINE, 'Not detected: point 2.'],
            [REOPENED_UNVERIFIED_LINE, 'Not checked: point 2.'],
            [REOPENED_UNVERIFIED_LINE, REOPENED_UNVERIFIED_LINE],
            [REOPENED_UNVERIFIED_LINE, 'Recorded for 3:24.', 'Recorded for 3:24.'],
            [REOPENED_UNVERIFIED_LINE, 'Recorded for 3:99.'],
            [REOPENED_UNVERIFIED_LINE, 'Coverage: 2/3'],
            ['Recorded for 3:24.'], [''], [],
        ]) {
            expect(reopenedEvidenceErrors(visibleEvidence)).not.toHaveLength(0);
            expect(evaluate({ visibleEvidence }).verdict).toBe('FAIL');
        }
    });

    describe('a take whose saved rows say the meaning check decided every point', () => {
        const mixed: SavedFocusIdentityObservation = {
            ...full,
            expected: [
                { label: 'Name the value', railStatus: 'covered' },
                { label: 'Explain the proof.', railStatus: 'partial' },
                { label: 'Ask for the next step', railStatus: 'missing' },
            ],
            savedPoints: full.savedPoints.map((p, i) => (i === 1 ? { ...p, label: 'Explain the proof.' } : p)),
            evidence: [
                { brief_point_id: 'p1', verdict: 'detected', decided_by: 'nli' },
                { brief_point_id: 'p2', verdict: 'detected', decided_by: 'nli' },
                { brief_point_id: 'p3', verdict: 'not_detected', decided_by: 'nli' },
            ],
            // The product's own formatter, so the oracle and the page cannot drift apart unseen.
            visibleEvidence: ['From this session', ...focusPointsEvidence([
                { label: 'Name the value', status: 'detected', detectedAtSeconds: 21, meaningVerified: true },
                { label: 'Explain the proof.', status: 'detected', detectedAtSeconds: 64, partial: true, meaningVerified: true },
                { label: 'Ask for the next step', status: 'not_detected', detectedAtSeconds: null, meaningVerified: true },
            ], 204)],
        };
        const judged = (change: Partial<SavedFocusIdentityObservation> = {}) => savedFocusIdentityVerdict({ ...mixed, ...change });

        it('PASSES on its own results and FAILS when the page lost them', () => {
            expect(mixed.visibleEvidence).toContain('Detected: “Name the value” at 0:21.');
            expect(judged()).toEqual({ verdict: 'PASS', mismatchedOrdinals: [], errors: [] });
            expect(judged({ visibleEvidence: full.visibleEvidence }).errors).toContain('the reopened review lost results its meaning check gave');
        });

        it('FAILS on a swapped, missing, extra, renamed or repeated result', () => {
            for (const lines of [
                ['Detected: “Explain the proof” at 0:21.', 'Partly detected: “Name the value”.', 'Not detected: “Ask for the next step”.'],
                ['Detected: “Name the value” at 0:21.', 'Not detected: “Ask for the next step”.'],
                ['Detected: “Name the value”, “Explain the proof”.', 'Not detected: “Ask for the next step”.'],
                ['Detected: “Name the value” at 0:21.', 'Partly detected: “Explain the proof” at 1:04.', 'Not detected: “Ask for the next step”.'],
                [...mixed.visibleEvidence, 'Not checked: “Ask for the next step”.'],
                [...mixed.visibleEvidence, 'Recorded for 3:24.'],
                [],
            ]) expect(reopenedFindingErrors(lines, mixed.expected), lines.join(' | ')).not.toHaveLength(0);
        });

        it('the results panel must show each point as the take showed it', () => {
            const visiblePanel = mixed.expected.map(({ label, railStatus }, i) => ({ ordinal: i + 1, label, status: railStatus }));
            expect(judged({ visiblePanel }).verdict).toBe('PASS');
            expect(judged({ visiblePanel: visiblePanel.map((r) => ({ ...r, status: 'unverified' })) }).mismatchedOrdinals).toEqual([1, 2, 3]);
            expect(judged({ visiblePanel: visiblePanel.map((r, i) => (i === 1 ? { ...r, status: 'covered' } : r)) }).mismatchedOrdinals).toEqual([2]);
            // Mixed take: only the keyword point reads unverified; the page's evidence line stays neutral for the whole take.
            const evidence = mixed.evidence.map((r, i) => (i === 1 ? { ...r, decided_by: 'keyword' } : r));
            const oneUnverified = visiblePanel.map((r, i) => (i === 1 ? { ...r, status: 'unverified' } : r));
            expect(judged({ evidence, visiblePanel: oneUnverified }).verdict).toBe('PASS');
            expect(judged({ evidence, visiblePanel }).mismatchedOrdinals).toEqual([2]);
            expect(judged({ evidence, visiblePanel: visiblePanel.map((r) => ({ ...r, status: 'unverified' })) }).mismatchedOrdinals).toEqual([1, 3]);
            expect(judged({ evidence }).verdict).toBe('FAIL');
            expect(judged({ evidence, visibleEvidence: full.visibleEvidence }).verdict).toBe('PASS');
        });

        it('one keyword, unknown, older or unavailable row keeps the whole take unverified', () => {
            expect(meaningDecidedEveryPoint(mixed.evidence, 3)).toBe(true);
            for (const row of [{ decided_by: 'keyword' }, { decided_by: 'other' }, { decided_by: null }, { decided_by: undefined }, { verdict: 'unavailable' }]) {
                expect(meaningDecidedEveryPoint(mixed.evidence.map((r, i) => (i === 1 ? { ...r, ...row } : r)), 3), JSON.stringify(row)).toBe(false);
            }
            expect(meaningDecidedEveryPoint(mixed.evidence.slice(0, 2), 3)).toBe(false);
            expect(meaningDecidedEveryPoint([mixed.evidence[0], mixed.evidence[0], mixed.evidence[2]], 3)).toBe(false);
            expect(meaningDecidedEveryPoint([], 0)).toBe(false);
        });

        it('reads the deciding check, falls back only when the database has no such column, and never hides another failure', async () => {
            const asked: string[] = [];
            const answer = (code?: string, message = 'column objective_evidence.decided_by does not exist') => (columns: string) => {
                asked.push(columns);
                return Promise.resolve(code && columns.includes('decided_by') ? { data: null, error: { code, message } } : { data: ['row'], error: null });
            };
            expect(await withDecidedBy<string[] | null>('verdict', answer())).toEqual({ data: ['row'], error: null });
            expect(await withDecidedBy<string[] | null>('verdict', answer('42703'))).toEqual({ data: ['row'], error: null });
            expect(await withDecidedBy<string[] | null>('verdict', answer('42501'))).toMatchObject({ data: null, error: { code: '42501' } });
            expect(await withDecidedBy<string[] | null>('verdict', answer('42703', 'column objective_evidence.verdict does not exist'))).toMatchObject({ data: null, error: { code: '42703' } });
            expect(asked).toEqual(['verdict, decided_by', 'verdict, decided_by', 'verdict', 'verdict, decided_by', 'verdict, decided_by']);
        });
    });
});
