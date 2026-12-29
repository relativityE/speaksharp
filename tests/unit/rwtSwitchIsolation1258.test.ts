// @vitest-environment node
/**
 * #1258 (Browser PM 6089889070) — a Focus take recorded right after an Open Mic take, on the deployed engine, is clean. The
 * fake microphone replays the Focus fixture from the start at each acquisition, so a short take hears only point 1; points
 * 2–4 were spoken only in the earlier Open Mic take, so any of them detected is old-take carry-over, partial or whole.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SENTENCE_HEARD_SHARE, labelHeardIn, shortSwitchTake, switchIsolationVerdict, type SwitchIsolationObservation } from '../live/helpers/rwtOracles';
import { requiredAutomatedRows } from '../live/helpers/rwtAcceptance';

const clean: SwitchIsolationObservation = {
    railPendingBefore: true, openMicId: 'om', focusId: 'fp', savedProduct: 'focus_points',
    finalStatuses: ['covered', 'missing', 'missing', 'missing'], staleCoachingBeforeStart: false, markerSupport: [true, true, true], heardPoints: [0],
    openMicBefore: { product: 'open_mic', digest: 'd1' }, openMicAfter: { product: 'open_mic', digest: 'd1' },
};
const verdict = (o: Partial<SwitchIsolationObservation>) => switchIsolationVerdict({ ...clean, ...o }).verdict;

describe('take after switching products is clean', () => {
    it('PASS: point 1 recognised, points 2–4 absent, saved as Focus, the Open Mic take untouched', () => {
        expect(verdict({})).toBe('PASS');
    });
    it('CASUALTY: partial carry-over (one old-only point detected or partial) fails', () => {
        expect([
            verdict({ finalStatuses: ['covered', 'missing', 'covered', 'missing'] }),
            verdict({ finalStatuses: ['covered', 'partial', 'missing', 'missing'] }),
            verdict({ finalStatuses: ['covered', 'covered', 'covered', 'covered'] }),
        ]).toEqual(['FAIL', 'FAIL', 'FAIL']);
    });
    it('CASUALTY: empty or missing current-take recognition is never PASS', () => {
        const none = switchIsolationVerdict({ ...clean, finalStatuses: ['missing', 'missing', 'missing', 'missing'] });
        const unread = switchIsolationVerdict({ ...clean, finalStatuses: [] });
        expect([none.verdict, unread.verdict]).toEqual(['FAIL', 'FAIL']);
        expect(none.detail).toMatch(/no current-take recognition/);
    });
    it('CASUALTY: stale state, a reused id, a wrong product, stale coaching or a changed Open Mic row each FAIL', () => {
        expect([
            verdict({ railPendingBefore: false }),
            verdict({ focusId: 'om' }),
            verdict({ focusId: null }),
            verdict({ savedProduct: 'open_mic' }),
            verdict({ staleCoachingBeforeStart: true }),
            verdict({ openMicAfter: { product: 'open_mic', digest: 'd2' } }),
            verdict({ openMicAfter: { product: 'focus_points', digest: 'd1' } }),
        ]).toEqual(['FAIL', 'FAIL', 'FAIL', 'FAIL', 'FAIL', 'FAIL', 'FAIL']);
    });
    // Browser PM 6090552875 (2): the proof needs EXACTLY four readable statuses, a real Open Mic row, and markers the
    // earlier take actually recognised. Absence of a marker it never heard proves nothing → HOLD, never PASS.
    it('CASUALTY (6090552875): truncated, extra or unread statuses, or a missing / non-Open Mic source row, FAIL', () => {
        expect([
            verdict({ finalStatuses: ['covered', 'missing'] }),
            verdict({ finalStatuses: ['covered', 'missing', 'missing', 'missing', 'missing'] }),
            verdict({ finalStatuses: ['covered', 'missing', null, 'missing'] }),
            verdict({ openMicId: null }),
            verdict({ openMicBefore: { product: 'focus_points', digest: 'd1' }, openMicAfter: { product: 'focus_points', digest: 'd1' } }),
        ]).toEqual(['FAIL', 'FAIL', 'FAIL', 'FAIL', 'FAIL']);
    });
    it('CASUALTY (6090552875): a marker the earlier Open Mic take did not recognise makes the row HOLD, not PASS', () => {
        expect([verdict({ markerSupport: [true, false, true] }), verdict({ markerSupport: [] })]).toEqual(['HOLD', 'HOLD']);
    });
    it('labelHeardIn: every content word of the point label appears in the transcript (case and punctuation ignored)', () => {
        expect([
            labelHeardIn('Name the price', 'First, I will NAME the price, clearly.'),
            labelHeardIn('Name the price', 'I will name a number'),
            labelHeardIn('State the guarantee', ''),
        ]).toEqual([true, false, false]);
    });
    // Browser PM 6090552875 (1): the card's test id is the same for valid current coaching, so stale coaching is observed
    // only at the Focus pre-Start boundary, where no current Focus review can exist yet.
    it('CASUALTY (6090552875): stale coaching is observed before the switch take starts, never after its Stop', () => {
        const helper = readFileSync(resolve(__dirname, '../live/helpers/rwtFocusPointsJourney.ts'), 'utf8');
        const step = helper.slice(helper.indexOf("'Open Mic take, then a Focus take right after the product switch'"), helper.indexOf("receipt.row('take after switching products is clean'"));
        const observed = step.indexOf('staleCoachingBeforeStart =');
        const started = step.indexOf('startBenchmarkRecording(page, `${suite}-switch-focus`, undefined, switchClick)');
        expect([observed > 0, started > observed, /staleCoachingShown/.test(step)]).toEqual([true, true, false]);
    });
    // Nightly 52581830652: the new recording says point 3 first, and the row still expected point 1.
    describe('the points the short take hears come from the recording itself', () => {
        const fixtures = (JSON.parse(readFileSync(resolve(__dirname, '../fixtures/rwt/rwt-fixtures.manifest.json'), 'utf8')) as
            { fixtures: Record<string, { pointAudioWindows: ([number, number] | null)[]; pointSentences: string[]; points: string[] }> }).fixtures;
        const entry = fixtures.focus_points_tts;
        const plan = shortSwitchTake(entry.pointAudioWindows);
        const now = { ...clean, heardPoints: plan!.heardPoints, markerSupport: [true, true] };
        it('the shipped recording: points 1 and 3 whole, points 2 and 4 never started', () => {
            expect(plan).toEqual({ heardPoints: [0, 2], seconds: 12.92 });
            const whole = entry.pointAudioWindows.map((w) => w![1] < plan!.seconds);
            const neverStarted = entry.pointAudioWindows.map((w) => w![0] > plan!.seconds + 2);
            expect({ whole, neverStarted }).toEqual({ whole: [true, false, true, false], neverStarted: [false, true, false, true] });
        });
        it('PASS only when both points it heard are detected and the others are absent', () => {
            expect(switchIsolationVerdict({ ...now, finalStatuses: ['covered', 'missing', 'covered', 'missing'] })).toMatchObject({ verdict: 'PASS' });
            expect(switchIsolationVerdict({ ...now, finalStatuses: ['covered', 'missing', 'missing', 'missing'] })).toMatchObject({ verdict: 'FAIL', reason: 'heard_point_not_detected' });
            expect(switchIsolationVerdict({ ...now, finalStatuses: ['missing', 'missing', 'covered', 'missing'] })).toMatchObject({ verdict: 'FAIL', reason: 'heard_point_not_detected' });
            for (const old of ['covered', 'partial']) for (const at of [1, 3]) {
                const finalStatuses = ['covered', 'missing', 'covered', 'missing'].map((s, i) => (i === at ? old : s));
                expect(switchIsolationVerdict({ ...now, finalStatuses })).toMatchObject({ verdict: 'FAIL', reason: 'unheard_point_detected' });
            }
        });
        it('HOLD when the earlier take did not hear both markers, or the plan names no valid points', () => {
            const finalStatuses = ['covered', 'missing', 'covered', 'missing'];
            for (const markerSupport of [[true, false], [true], [true, true, true]]) expect(switchIsolationVerdict({ ...now, finalStatuses, markerSupport })).toMatchObject({ verdict: 'HOLD', reason: 'marker_not_heard_before' });
            for (const heardPoints of [[], [0, 1, 2, 3], [0, 0], [4]]) expect(switchIsolationVerdict({ ...now, finalStatuses, heardPoints })).toMatchObject({ verdict: 'HOLD', reason: 'plan_invalid' });
        });
        it('no plan when a point would be cut part-way, or too few points are spoken', () => {
            expect(shortSwitchTake([[2, 5], [6, 9], [10, 12], null])).toBeNull();
            expect(shortSwitchTake([[2, 5], [6, 9], null, null])).toBeNull();
            expect(shortSwitchTake([])).toBeNull();
        });
        it('a marker is looked for by the sentence spoken: one misheard word still counts, another point or silence never does', () => {
            const heard = (i: number, text: string) => labelHeardIn(entry.pointSentences[i], text, SENTENCE_HEARD_SHARE);
            expect(labelHeardIn(entry.points[1], entry.pointSentences[1]), 'the typed label is not what is said').toBe(false);
            expect(heard(1, 'On the board, every task has an honor and a due date.')).toBe(true);
            entry.pointSentences.forEach((_, i) => entry.pointSentences.forEach((said, j) => expect(heard(i, said), `${i} in ${j}`).toBe(i === j)));
            expect(heard(1, '')).toBe(false);
        });
    });
    // PO 2026-10-10: the full Focus suite gains ~115 s of takes and three coaching requests; its limit is 35 min, inside the
    // 45-min gate-3-dast job so the receipt and run-owned cleanup still finish before the job is killed.
    it('the full Focus suite has a 35-min test limit, inside the 45-min gate-3-dast job', () => {
        const spec = readFileSync(resolve(__dirname, '../live/rwt-focus-points-session.live.spec.ts'), 'utf8');
        const workflow = readFileSync(resolve(__dirname, '../../.github/workflows/rc-gates.yml'), 'utf8');
        const limitMs = Number(/test\.setTimeout\(([\d_]+)\)/.exec(spec)?.[1].replace(/_/g, ''));
        const jobMinutes = Number(/gate-3-dast:[\s\S]*?timeout-minutes: (\d+)/.exec(workflow)?.[1]);
        expect([limitMs, limitMs < jobMinutes * 60_000]).toEqual([35 * 60_000, true]);
    });
    it('the full Focus suite requires the row and runs the step', () => {
        expect(requiredAutomatedRows('focus-points-session')?.product).toEqual(expect.arrayContaining(['take after switching products is clean']));
        const helper = readFileSync(resolve(__dirname, '../live/helpers/rwtFocusPointsJourney.ts'), 'utf8');
        expect(helper).toMatch(/receipt\.row\('take after switching products is clean', iso\.verdict/);
        expect(helper).toMatch(/await openProduct\('open-mic'\)[\s\S]*await openProduct\('focus-points'\)/);
        // The switch goes through the header Products menu: since #1258 (runs 38312744958 / 38313665238) the step uses the
        // shared helper, which resolves the rendered header before choosing the item.
        expect(helper).toMatch(/const openProduct = \(item: 'open-mic' \| 'focus-points'\) => openProductsItem\(page, item\);/);
        const menu = readFileSync(resolve(__dirname, '../live/helpers/productsMenu.ts'), 'utf8');
        expect(menu).toContain('getByTestId(isDesktop ? `nav-products-${item}` : `nav-mobile-products-${item}`)');
        // Every database read in the step fails closed (6089889070: no infrastructure failure becomes a verdict).
        const step = helper.slice(helper.indexOf("'Open Mic take, then a Focus take right after the product switch'"), helper.indexOf("receipt.row('take after switching products is clean'"));
        const reads = step.match(/admin!\.from\(/g)?.length ?? 0;
        expect([reads > 0, step.match(/fail closed/g)?.length ?? 0]).toEqual([true, reads]);
    });
});
