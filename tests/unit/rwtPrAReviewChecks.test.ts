// @vitest-environment node
/**
 * Nightly audit Dec 23, J1 #2 and #6, against #2300 (merged 1dae5123). The pure verdicts over #2300's review markers, each with
 * its failing controls. #2300 renders no data-value, so the fixtures carry none unless a case says otherwise.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { requiredAutomatedRows } from '../live/helpers/rwtAcceptance';
import {
    COUNTED_FILLER_KEYS, PR_A_MARKERS, countedFillerTotal, fillerRateVerdict, markerValueVerdict, runShapeLegendVerdict, savedPauseCount,
    savedRatePerMinute, shownNumber, thisRunPausesVerdict, worstDraft, type MarkerRead,
} from '../live/helpers/rwtPrAReviewChecks';
import { savedDeliverySignals } from '../live/helpers/rwtDeliveryMarkers';
import { COUNT_MAY_BE_ABSENT, COUNTED_FILLERS_COPY, FILLER_NUMBER_COPY, OWN_WORDS_COPY, TRACKED_COUNT_ROW, trackedCountInPage, trackedCountVerdict } from '../live/helpers/rwtTrackedFillerCount';
import { COUNTED_FILLER_KEYS as APP_COUNTED_FILLER_KEYS } from '../../frontend/src/contracts/fillerCounts';
import { TRUE_FILLER_WORDS } from '../../frontend/src/config';

// #38 (#2300 COUNTED_FILLER_KEYS): um, uh, ah, you_know.
const KEYS = ['um', 'uh', 'ah', 'you_know'];
const m = (o: Partial<MarkerRead>): MarkerRead => ({ state: 'measured', value: null, reason: null, text: '6.2', ...o });

describe('markers: #2300\'s names, exactly as main renders them', () => {
    it('uses the test ids ThisRunCard.tsx and RunShape.tsx render, and the counted keys of fillerCounts.ts', () => {
        const src = (f: string) => readFileSync(resolve(__dirname, '../../frontend/src', f), 'utf8');
        const card = src('components/session/ThisRunCard.tsx');
        const shape = src('components/session/RunShape.tsx');
        for (const id of [PR_A_MARKERS.thisRunFillerRate, PR_A_MARKERS.thisRunPauses, PR_A_MARKERS.thisRunPausesUnavailable, PR_A_MARKERS.thisRunPausesReason]) {
            expect(card).toContain(`"${id}"`);
        }
        expect(shape).toContain(`"${PR_A_MARKERS.runShapeLegend}"`);
        expect(shape).toMatch(/data-filler-count=\{fillerCount \?\? undefined\}/);
        expect(shape).toMatch(/data-mark-count=\{visibleFillerBars\.length\}/);
        expect(src('contracts/fillerCounts.ts'))
            .toContain(`COUNTED_FILLER_KEYS = [${COUNTED_FILLER_KEYS.map((k) => `'${k}'`).join(', ')}]`);
        expect(PR_A_MARKERS.thisRunFillerRate).toBe('this-run-card-filler-rate');
        expect([PR_A_MARKERS.thisRunPauses, PR_A_MARKERS.thisRunPausesUnavailable, PR_A_MARKERS.thisRunPausesReason])
            .toEqual(['this-run-card-pauses', 'this-run-card-pauses-unavailable', 'this-run-card-pauses-reason']);
        expect(PR_A_MARKERS.runShapeLegend).toBe('run-shape-legend');
        expect(PR_A_MARKERS.sessionRow('pace', 's1')).toBe('session-row-pace-s1');
    });
});

describe('countedFillerTotal: the caller\'s keys from the saved per-word map; unavailable is never zero', () => {
    it('sums the given keys only', () => {
        expect(countedFillerTotal({ um: 4, uh: 0, ah: 3, you_know: 1, like: 2, so: 1 }, KEYS)).toBe(8);
        // A 0 only when the count ran and wrote its own zeros; an empty or partial map is not a zero.
        expect(countedFillerTotal({ um: 0, uh: 0, ah: 0, you_know: 0, so: 2 }, KEYS)).toBe(0);
        for (const none of [{}, { so: 2 }, { um: 0 }]) expect(countedFillerTotal(none, KEYS)).toBeNull();
    });
    it('missing, malformed, total-only, legacy or unknown-key → null (the whole map)', () => {
        for (const bad of [null, undefined, [], { total: 7 }, { um: '4' }, { um: -1 }, { um: 1.5 }, { um: 2, total: 2 }, { Um: 2 },
            { 'You Know': 1 }, { um: { count: 2 } }, { um: 2, hmm: 1 }]) expect([bad, countedFillerTotal(bad, KEYS)]).toEqual([bad, null]);
    });
    it('the default keys are the four counted ones: dropping "you know" would differ', () => {
        expect(countedFillerTotal({ um: 1, you_know: 2, like: 5 })).toBe(3);
    });
});

describe('#2 markerValueVerdict: visible = saved (and data-value = saved if a build adds one)', () => {
    it('the visible number equal to the saved value at one decimal → PASS, with or without a data-value', () => {
        expect(markerValueVerdict('filler-rate', m({ text: '6.2' }), 6.2105).verdict).toBe('PASS');
        expect(markerValueVerdict('filler-rate', m({ value: '6.2105', text: '6.2' }), 6.2105).verdict).toBe('PASS');
        expect(shownNumber('12 pauses')).toEqual({ value: 12, decimals: 0 });
    });
    it('data-value ≠ saved, visible ≠ saved, other rounding, no visible number, or measured shown unavailable → FAIL', () => {
        expect(markerValueVerdict('r', m({ value: '6.3' }), 6.2).reason).toBe('marker-differs-from-saved');
        expect(markerValueVerdict('r', m({ text: '6.4' }), 6.2).reason).toBe('visible-differs-from-saved');
        expect(markerValueVerdict('r', m({ text: '6' }), 6.2).reason).toBe('visible-rounding-differs');
        expect(markerValueVerdict('r', m({ text: 'a lot' }), 6.2).reason).toBe('visible-number-missing');
        expect(markerValueVerdict('r', m({ state: 'unavailable', value: '' }), 6.2).reason).toBe('measured-shown-as-unavailable');
    });
    it('saved unknown: unavailable with a reason and no number → PASS; a 0 or a number, or no reason → FAIL', () => {
        expect(markerValueVerdict('r', m({ state: 'unavailable', value: '', reason: 'too_short', text: 'Not enough speech' }), null).verdict).toBe('PASS');
        expect(markerValueVerdict('r', m({ value: '0', text: '0 a minute' }), null).reason).toBe('unknown-shown-as-measured');
        expect(markerValueVerdict('r', m({ state: 'unavailable', value: '0', reason: 'x', text: '—' }), null).reason).toBe('unavailable-carries-number');
        expect(markerValueVerdict('r', m({ state: 'unavailable', value: '', reason: '', text: '—' }), null).reason).toBe('unavailable-without-reason');
    });
    it('marker absent → HOLD (on main: the row HOLDs until PR-A)', () => {
        expect(markerValueVerdict('r', null, 6.2).verdict).toBe('HOLD');
    });
});

describe('#2 filler rate: shown only when known (ThisRunCard renders the row only then)', () => {
    it('known and equal → PASS; unknown and absent → PASS', () => {
        expect(fillerRateVerdict({ cardRead: true, marker: m({ text: '6.2' }), saved: 6.2 }).verdict).toBe('PASS');
        expect(fillerRateVerdict({ cardRead: true, marker: null, saved: null }).verdict).toBe('PASS');
    });
    it('known but absent, unknown but shown (even 0.0), or a different rate → FAIL; card unread → HOLD', () => {
        expect(fillerRateVerdict({ cardRead: true, marker: null, saved: 6.2 }).reason).toBe('visible-number-missing');
        expect(fillerRateVerdict({ cardRead: true, marker: m({ text: '0.0' }), saved: null }).reason).toBe('unknown-shown-as-measured');
        expect(fillerRateVerdict({ cardRead: true, marker: m({ text: '7.1' }), saved: 6.2 }).reason).toBe('visible-differs-from-saved');
        expect(fillerRateVerdict({ cardRead: false, marker: null, saved: 6.2 }).verdict).toBe('HOLD');
    });
    it('the saved rate is the review\'s own formula: count / (saved seconds / 60), one decimal; unknown inputs are null', () => {
        expect(savedRatePerMinute(5, 75)).toBe(4);
        expect(savedRatePerMinute(7, 61)).toBe(6.9);
        for (const d of [0, -1, null, undefined, Number.NaN, '60']) expect(savedRatePerMinute(5, d)).toBeNull();
        expect(savedRatePerMinute(countedFillerTotal(null), 60)).toBeNull();
    });
});

describe('#2 savedPauseCount: transition + extended pauses from a complete snapshot', () => {
    const full = { silencePercentage: 12, transitionPauses: 3, extendedPauses: 1, longestPause: 2.4 };
    it('measured, all-zero and unavailable', () => {
        expect(savedPauseCount(full)).toEqual({ kind: 'measured', count: 4 });
        expect(savedPauseCount({ silencePercentage: 0, transitionPauses: 0, extendedPauses: 0, longestPause: 0 })).toEqual({ kind: 'all_zero' });
        // The same zeros with the take's own mark are a measured 0, on the review and on Progress.
        const zeros = { silencePercentage: 0, transitionPauses: 0, extendedPauses: 0, longestPause: 0, pausesMeasured: 1 };
        expect(savedPauseCount(zeros)).toEqual({ kind: 'measured', count: 0 });
        expect(savedDeliverySignals({ duration: 60, pause_metrics: zeros }).pauses).toMatchObject({ state: 'measured' });
        expect(savedDeliverySignals({ duration: 60, pause_metrics: { ...zeros, pausesMeasured: 2 } }).pauses).toMatchObject({ state: 'unavailable' });
        for (const bad of [null, {}, [], { ...full, longestPause: null }, { ...full, transitionPauses: Number.NaN }, { transitionPauses: 3 }]) {
            expect(savedPauseCount(bad)).toEqual({ kind: 'unavailable' });
        }
    });
});

describe('#2 thisRunPausesVerdict: exactly one of measured or unavailable-with-reason', () => {
    const pauses = m({ text: '3.0' });
    const unavailable = m({ state: 'unavailable', value: null, reason: 'x', text: '—' });
    it('measured = saved → PASS; unavailable with a reason for an unknown saved value → PASS', () => {
        expect(thisRunPausesVerdict({ read: true, measured: pauses, unavailable: null, reasonText: null, saved: 3 }).verdict).toBe('PASS');
        expect(thisRunPausesVerdict({ read: true, measured: null, unavailable, reasonText: 'Too short to measure', saved: null }).verdict).toBe('PASS');
    });
    it('a complete all-zero snapshot: 0.0 measured or "not known" with a reason → PASS; any other number → FAIL', () => {
        expect(thisRunPausesVerdict({ read: true, measured: m({ text: '0.0' }), unavailable: null, reasonText: null, saved: 'all_zero' }).verdict).toBe('PASS');
        expect(thisRunPausesVerdict({ read: true, measured: null, unavailable, reasonText: 'No pauses were saved', saved: 'all_zero' }).verdict).toBe('PASS');
        expect(thisRunPausesVerdict({ read: true, measured: m({ text: '1.0' }), unavailable: null, reasonText: null, saved: 'all_zero' }).reason)
            .toBe('visible-differs-from-saved');
    });
    it('both shown, neither shown, unavailable for a known value, no reason, or a different count → FAIL; unread → HOLD', () => {
        expect(thisRunPausesVerdict({ read: true, measured: pauses, unavailable, reasonText: 'x', saved: 3 }).reason).toBe('pauses-shown-both-ways');
        expect(thisRunPausesVerdict({ read: true, measured: null, unavailable: null, reasonText: null, saved: 3 }).reason).toBe('pauses-not-shown');
        expect(thisRunPausesVerdict({ read: true, measured: null, unavailable, reasonText: 'x', saved: 3 }).reason).toBe('measured-shown-as-unavailable');
        expect(thisRunPausesVerdict({ read: true, measured: null, unavailable, reasonText: ' ', saved: null }).reason).toBe('unavailable-without-reason');
        expect(thisRunPausesVerdict({ read: true, measured: m({ text: '4.0' }), unavailable: null, reasonText: null, saved: 3 }).reason)
            .toBe('visible-differs-from-saved');
        expect(thisRunPausesVerdict({ read: false, measured: null, unavailable: null, reasonText: null, saved: 3 }).verdict).toBe('HOLD');
    });
});

describe('#6 runShapeLegendVerdict: filler count = saved counted total, one mark per filler (count only; marks carry no word or time)', () => {
    const v = (fillerCount: string | null, markCount: string | null, savedCounted: number | null, text: string | null = null, read = true) =>
        runShapeLegendVerdict({ read, fillerCount, markCount, text, savedCounted });
    it('equal counts → PASS; no counts when the saved map is unavailable → PASS', () => {
        expect(v('8', '8', 8, '8 fillers').verdict).toBe('PASS');
        expect(v(null, null, null).verdict).toBe('PASS');
        // A counted 0 is shown as 0 with no marks.
        expect(v('0', '0', 0).verdict).toBe('PASS');
    });
    it('a filler count ≠ saved, marks invented or missing, counts for an unavailable map, missing counts, or a visible mismatch → FAIL', () => {
        expect(v('7', '7', 8).reason).toBe('legend-fillers-differ-from-saved');
        expect(v('8', '9', 8).reason).toBe('marks-invented');
        expect(v('8', '7', 8).reason).toBe('marks-missing');
        expect(v('0', '0', null).reason).toBe('counts-shown-when-unavailable');
        expect(v(null, null, 0).reason).toBe('legend-counts-missing');
        expect(v('0', '1', 0).reason).toBe('marks-invented');
        expect(v(null, '8', 8).reason).toBe('legend-counts-missing');
        expect(v('8', '8', 8, '7 fillers').reason).toBe('visible-differs-from-legend');
    });
    it('legend unread → HOLD', () => {
        expect(v(null, null, 8, null, false).verdict).toBe('HOLD');
    });
});

describe('worstDraft', () => {
    it('FAIL over HOLD over PASS; nothing checked is HOLD', () => {
        const p = { verdict: 'PASS' as const, reason: 'p', evidence: {} };
        const h = { verdict: 'HOLD' as const, reason: 'h', evidence: {} };
        const f = { verdict: 'FAIL' as const, reason: 'f', evidence: {} };
        expect(worstDraft([p, h, f]).reason).toBe('f');
        expect(worstDraft([p, h]).reason).toBe('h');
        expect(worstDraft([]).verdict).toBe('HOLD');
    });
});

describe('wiring: J1 writes both rows from one marker read and the saved row, and requires them', () => {
    const spec = readFileSync(resolve(__dirname, '../../tests/live/rwt-open-mic-first-session.live.spec.ts'), 'utf8');
    it('one bounded page read after the review marks, then the rows from the saved row', () => {
        const read = spec.indexOf('prAMarkers = await withDeadline(() => page.evaluate((ids) => {');
        expect(read).toBeGreaterThan(spec.indexOf('reviewMarks = await readReviewFillerMarks(page'));
        expect(spec).toContain("select('filler_counts,transcript,total_words,duration,pause_metrics,wpm')");
        expect(spec).toContain('const savedCounted = countedFillerTotal(row?.filler_counts ?? null, COACHABLE_KEYS);');
        // #2300's markers through series 54's API: the rate only for a claimable count, pauses = transition + extended per minute.
        expect(spec).toContain('const savedRate = savedRatePerMinute(savedCounted, row?.duration);');
        expect(spec).toContain('const pauses = savedPauseCount(row?.pause_metrics ?? null);');
        // Over the part of the take they were measured over, as the review shows them (criterion 6).
        expect(spec).toContain('savedRatePerMinute(pauses.count, savedPauseSeconds(row?.pause_metrics ?? null, row?.duration)?.seconds)');
        expect(spec).toContain('fillerRateVerdict({ cardRead: mk !== null, marker: mk?.fillerRate ?? null, saved: savedRate }),');
        expect(spec).not.toContain('totalPauses');
        expect(spec).toContain("receipt.row('review measures = saved', measures.verdict,");
        expect(spec).toContain("receipt.row('run shape legend = saved fillers', legend.verdict,");
        expect(requiredAutomatedRows('open-mic-first-session')!.product).toEqual(expect.arrayContaining(['review measures = saved', 'run shape legend = saved fillers']));
    });
});

// Moved from tests/unit/rwtTrackedFillerCount.test.ts (Dec 24, Vitest execution ceiling of 12 batches of 8): rwtTrackedFillerCount.ts's helper contract runs this file, with the counted-filler review checks.
describe('rwtTrackedFillerCount.ts (M13): the Open Mic start states the fillers the app counts', () => {
    /**
     * A fake start screen: v5's markup (TrackedFillerWordsCard.tsx:26-28 at v5) is one `<p data-testid="tracked-filler-words-count">`;
     * v6b2's (TrackedFillerWordsCard.tsx:30-37) adds `tracked-own-words` only when the person has own words.
     */
    const start = (lines: string[], own: string[] = []) => trackedCountInPage({ querySelectorAll: (sel: string) => (sel === '[data-testid="tracked-filler-words-count"]'
        ? lines.map((t) => ({ textContent: t })) : sel === '[data-testid="tracked-own-words"]' ? own.map((t) => ({ textContent: t })) : []) } as unknown as Pick<Document, 'querySelectorAll'>);
    // v5: all thirteen FILLER_WORD_KEYS plus the person's own words (TrackedFillerWordsCard.tsx:15, :19).
    const v5 = (own: number) => `Tracking ${13 + own} filler words`;

    describe(`M13: ${TRACKED_COUNT_ROW}`, () => {
        it('names the row; uses the app\'s exported counted set, which is exactly um, uh, ah, you know (Sam\'s ruling)', () => {
            expect(TRACKED_COUNT_ROW).toBe('J4.a: the Open Mic start states the counted filler words');
            expect([...APP_COUNTED_FILLER_KEYS]).toEqual(['um', 'uh', 'ah', 'you_know']);
            expect(COUNT_MAY_BE_ABSENT).toBe(false);
            expect(FILLER_NUMBER_COPY.exec(v5(0))?.[1]).toBe('13');
            expect(COUNTED_FILLERS_COPY.exec(v5(0))).toBeNull();
        });
        it("FAILs v5's \"Tracking 13 filler words\" on a fresh account (four are counted), and with own words too", () => {
            expect(trackedCountVerdict(start([v5(0)]), 0)).toMatchObject({ status: 'FAIL', reason: 'overstates_counted_fillers' });
            expect(trackedCountVerdict(start([v5(2)]), 2).reason).toBe('overstates_counted_fillers');
        });
        it('PASSes the ruled fix: the counted number plus own words, or the counted words named', () => {
            expect(trackedCountVerdict(start(['Counting 4 filler words']), 0)).toMatchObject({ status: 'PASS', reason: 'states_counted_fillers' });
            expect(trackedCountVerdict(start(['Counting 6 filler words']), 2).status).toBe('PASS');
            expect(trackedCountVerdict(start(['Filler words tracked: um, uh, ah and you know']), 0)).toMatchObject({ status: 'PASS', reason: 'names_counted_fillers' });
        });
        it.each([
            ['too few', ['Counting 3 filler words'], 0, 'understates_counted_fillers'],
            ['a discourse word named as counted', ['Counting 4 filler words: um, uh, like, you know'], 0, 'discourse_named_as_counted'],
            ['two lines', [v5(0), v5(0)], 0, 'count_twice'],
        ] as const)('FAILs %s', (_n, lines, own, reason) => {
            expect(trackedCountVerdict(start([...lines]), own).reason).toBe(reason);
        });
        it('HOLDs an unread start or own words, a missing line, and a line with no number and no counted set', () => {
            expect(trackedCountVerdict(null, 0).reason).toBe('start_unread');
            expect(trackedCountVerdict(start([v5(0)]), null).reason).toBe('start_unread');
            expect(trackedCountVerdict(start([]), 0).reason).toBe('count_not_shown');
            expect(trackedCountVerdict(start(['Edit your filler words']), 0).reason).toBe('count_unread');
        });
    });

    /**
     * v6b2 (Elon, SHA256 5a564bd6…): TrackedFillerWordsCard.tsx read at test time. :18 `COUNTED_WORDS = TRUE_FILLER_WORDS.map((word) =>
     * word.toLowerCase()).join(', ')`; :30-32 `<p … data-testid="tracked-filler-words-count">Filler words tracked: {COUNTED_WORDS}</p>`; :33-37 the
     * own-words line. config.ts TRUE_FILLER_WORDS is the counted set in display form.
     */
    describe('M13 on v6b2: the Open Mic start names exactly the counted fillers', () => {
        const CARD = readFileSync('frontend/src/components/session/TrackedFillerWordsCard.tsx', 'utf8');
        const V6B2 = `Filler words tracked: ${TRUE_FILLER_WORDS.map((w) => w.toLowerCase()).join(', ')}`;
        it('PIN: the card\'s copy and ids; the counted set in display form is the exported counted keys', () => {
            expect(CARD).toContain("const COUNTED_WORDS = TRUE_FILLER_WORDS.map((word) => word.toLowerCase()).join(', ');");
            expect(CARD).toMatch(/data-testid="tracked-filler-words-count">\s*Filler words tracked: \{COUNTED_WORDS\}\s*<\/p>/);
            expect(CARD).toContain("{ownWords === 1 ? 'Your 1 own word is counted separately' : `Your ${ownWords} own words are counted separately`}");
            expect(CARD).toContain('data-testid="tracked-own-words"');
            expect(CARD).not.toMatch(/Tracking \{/);
            expect(V6B2).toBe('Filler words tracked: um, uh, ah, you know');
            expect(TRUE_FILLER_WORDS.map((w) => w.toLowerCase().replace(/ /g, '_'))).toEqual([...APP_COUNTED_FILLER_KEYS]);
            expect(OWN_WORDS_COPY.exec('Your 1 own word is counted separately')?.[1]).toBe('1');
            expect(OWN_WORDS_COPY.exec('Your 3 own words are counted separately')?.[1]).toBe('3');
        });
        it("PASSes v6b2's start on J4.a's fresh account, and with own words; FAILs v5's on the same account", () => {
            expect(trackedCountVerdict(start([V6B2]), 0)).toMatchObject({ status: 'PASS', reason: 'names_counted_fillers' });
            expect(trackedCountVerdict(start([V6B2], ['Your 2 own words are counted separately']), 2).status).toBe('PASS');
            expect(trackedCountVerdict(start([v5(0)]), 0)).toMatchObject({ status: 'FAIL', reason: 'overstates_counted_fillers' });
        });
        it.each([
            ['a listed set with a word missing', ['Filler words tracked: um, uh, ah'], [], 0, 'FAIL', 'names_other_fillers'],
            ['a listed set with an extra word', ['Filler words tracked: um, uh, ah, you know, er'], [], 0, 'FAIL', 'names_other_fillers'],
            ['an own-words line that is not the account\'s', [V6B2], ['Your 1 own word is counted separately'], 2, 'FAIL', 'own_words_miscounted'],
            ['own words the start does not state', [V6B2], [], 2, 'HOLD', 'own_words_unstated'],
        ] as const)('%s', (_n, lines, own, ownWords, status, reason) => {
            expect(trackedCountVerdict(start([...lines], [...own]), ownWords)).toMatchObject({ status, reason });
        });
    });
});
