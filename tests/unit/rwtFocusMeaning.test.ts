import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { computeObjectiveCoverage } from '../../frontend/src/services/objective/objectiveCoverage';
import { focusDecidedEventVerdict, type FocusDecidedFields, type FocusDecidedInput } from '../live/helpers/rwtFocusDecidedEvent';
import { armMeaningHold, armMeaningHoldInPage, briefPointsFor, focusDecidedPointReceipt, meaningReadyVerdict, readMeaningHold, readMeaningHoldInPage, readTakeEngine, settleMeaningSetup, PARAPHRASED_POINT, paraphraseVerdict, quoteContradictions, type MeaningHold, type ParaphraseObservation } from '../live/helpers/rwtFocusMeaning';

const manifest = JSON.parse(readFileSync('tests/fixtures/rwt/rwt-fixtures.manifest.json', 'utf8')).fixtures as Record<string, { points: string[]; pointAudioWindows: ([number, number] | null)[] }>;
const FULL = manifest.focus_points_tts;
/** The spoken sentences of focus_points_tts (tests/fixtures/rwt generator script). */
const SPOKEN = ['Here is our plan for a better weekly handoff.', 'First, updates get lost across scattered tools.',
    'People cannot tell which changes matter, and we sometimes discover a deadline too late.', 'Second, a shared board assigns an owner and deadline to every task.',
    'Daily reminders show what is due soon, and teammates know who to contact for help.', 'Third, we will pilot the board with one team for two weeks.',
    'During the pilot, the team will keep its existing process available and tell us where the board feels confusing.',
    'Fourth, we will measure missed deadlines and time spent on status requests.', "A Friday review will compare those measures with the team's earlier weeks.",
    'If the numbers improve and the team finds the board useful, we will invite another team.'];
const byKeywords = (label: string) => computeObjectiveCoverage([{ id: 'p', label, cue: null }] as never,
    SPOKEN.map((text, i) => ({ text, timestamp: i * 4, start: i * 4, end: i * 4 + 4 })) as never, 60).coverage[0].status;

describe('the paraphrased point (#12)', () => {
    it('rewords point 3 of the full Focus take only, and leaves the shared recording manifest alone', () => {
        const typed = briefPointsFor('focus_points_tts', FULL.points);
        expect(typed).toEqual([FULL.points[0], FULL.points[1], PARAPHRASED_POINT.label, FULL.points[3]]);
        expect(FULL.points[2]).toBe('Pilot the board with one team for two weeks.');
        for (const key of ['focus_points_partial_tts', 'focus_points_partial_repeat_tts']) expect(briefPointsFor(key, manifest[key].points)).toEqual(manifest[key].points);
    });
    it('control: the shipped keyword matcher hears the original wording and misses the paraphrase', () => {
        expect(byKeywords(FULL.points[2])).toBe('covered');
        expect(byKeywords(PARAPHRASED_POINT.label)).toBe('missing');
    });
});

describe('a finished quote contradicts a point only when it is plainly another point\'s sentence (Sam, 2026-12-25)', () => {
    const said = [SPOKEN[1], SPOKEN[3], SPOKEN[5], SPOKEN[7]];
    const PARTIAL = manifest.focus_points_partial_tts;
    it('each point quoted by its own sentence is not contradicted, also the paraphrased and the partly made one', () => {
        expect(quoteContradictions(said, FULL.points)).toEqual([]);
        expect(quoteContradictions([SPOKEN[1], SPOKEN[3], 'Third, we will pilot the board with one team.', null], PARTIAL.points)).toEqual([]);
    });
    it('names a point whose quote is another point\'s sentence', () => {
        expect(quoteContradictions([SPOKEN[3], ...said.slice(1)], FULL.points)).toEqual([1]);
        expect(quoteContradictions([said[0], SPOKEN[7], said[2], SPOKEN[1]], FULL.points)).toEqual([4]);
    });
    it.each([
        ['no quote', null], ['words that belong to no point', 'Here is our plan for a better weekly handoff.'],
        ['both sentences in one quote', `${SPOKEN[1]} ${SPOKEN[3]}`], ['part of another sentence', 'Second, a shared board'],
    ] as const)('an unclear quote never counts against a point: %s', (_n, quote) => {
        expect(quoteContradictions([quote, ...said.slice(1)], FULL.points)).toEqual([]);
    });
    it('the journey reads the page\'s own quote for every point and prints point numbers only', () => {
        const src = readFileSync('tests/live/helpers/rwtFocusPointsJourney.ts', 'utf8');
        expect(src).toContain('const contradicted = quoteContradictions(quotes, recordedPoints);');
        expect(src).toContain("receipt.row('final point verdicts', endedRight && contradicted.length === 0 ? 'PASS' : 'FAIL',");
        expect(src.match(/\bquotes\b/g)).toHaveLength(2);
        expect(readFileSync('frontend/src/components/session/FocusPointsRail.tsx', 'utf8'))
            .toMatch(/data-testid=\{`focus-point-\$\{i\}-covered-at`\}>\s*\{isAfter && row\.quote \? <span /);
    });
});

const [open, close] = FULL.pointAudioWindows[PARAPHRASED_POINT.index]!;
const good: ParaphraseObservation = { sealed: true, liveStatus: 'covered', timing: `ok@${open}..${close}`, finalStatus: 'covered', finalEngine: 'nli', fallbackShown: false,
    receipt: { status: 'PASS', reason: 'decided_by_meaning' } };
const judge = (over: Partial<ParaphraseObservation>) => paraphraseVerdict({ ...good, ...over });
describe('paraphraseVerdict', () => {
    it('passes a point verified by meaning before Stop, in its own audio window, with the same take decided by meaning', () => {
        expect(judge({})).toMatchObject({ verdict: 'PASS', reason: 'verified_live' });
    });
    it.each([
        ['keywords only during the take', { liveStatus: 'unverified' }, 'not_verified_live'],
        ['never marked during the take, then covered after Stop', { liveStatus: null, timing: 'no-live-change' }, 'not_verified_live'],
        ['still pending during the take', { liveStatus: 'pending' }, 'not_verified_live'],
        ['only partly detected live', { liveStatus: 'partial' }, 'not_verified_live'],
        ['marked before it was spoken', { timing: 'early@1.000..1.500' }, 'outside_audio_window'],
        ['the finished take was decided by keywords', { finalEngine: 'keyword' }, 'take_not_decided_by_meaning'],
        ['the finished take fell back to keywords', { fallbackShown: true }, 'take_not_decided_by_meaning'],
        ['the finished take does not cover the point', { finalStatus: 'missing' }, 'not_covered_at_the_end'],
        ['the finished take leaves the point unverified', { finalStatus: 'unverified' }, 'not_covered_at_the_end'],
        ['the take\'s own event says something else decided it', { receipt: { status: 'FAIL', reason: 'event_not_meaning' } }, 'take_event_contradicts'],
        ['the take\'s own event contradicts it and the live window was never captured', { sealed: false, receipt: { status: 'FAIL', reason: 'event_not_meaning' } }, 'take_event_contradicts'],
    ] as const)('negative control: %s fails', (_n, over, reason) => {
        expect(judge(over)).toMatchObject({ verdict: 'FAIL', reason });
    });
    it.each([
        ['the live window was not sealed', { sealed: false }, 'live_window_unread'],
        ['the marker timing is not established', { timing: 'uncertain-early@1.000..3.000' }, 'timing_unproven'],
        ['the timing was never judged', { timing: null }, 'timing_unproven'],
        ['the finished take shows no engine', { finalEngine: null }, 'take_receipt_missing'],
        ['the fallback note could not be read', { fallbackShown: null }, 'take_receipt_missing'],
        ['the final status could not be read', { finalStatus: null }, 'take_receipt_missing'],
        ['the take\'s own event was not captured', { receipt: { status: 'HOLD', reason: 'blind_beacon' } }, 'take_event_missing'],
    ] as const)('holds when %s', (_n, over, reason) => {
        expect(judge(over)).toMatchObject({ verdict: 'HOLD', reason });
    });
    it('a product failure is not hidden by a missing receipt', () => {
        expect(judge({ liveStatus: 'unverified', finalEngine: null }).verdict).toBe('FAIL');
    });
});

describe('the paraphrase row needs the first take\'s own event to agree', () => {
    const MEANING: FocusDecidedFields = { decidedBy: 'meaning', fallbackReason: 'none', pointsDecided: 4, pointVerdicts: ['covered', 'covered', 'covered', 'covered'] };
    const KEYWORD: FocusDecidedFields = { ...MEANING, decidedBy: 'keyword', fallbackReason: 'timeout' };
    const sent = (focusDecided: FocusDecidedFields | undefined, attemptId = 'a1') => ({ event: 'focus_points_decided', attemptId, journeyId: 'j1', focusDecided });
    const input = (over: Partial<FocusDecidedInput>): FocusDecidedInput => ({ events: [sent(MEANING)], take: { attemptId: 'a1', journeyId: 'j1' }, expectedPoints: 4,
        savedVerdicts: ['covered', 'covered', 'covered', 'covered'], words: 'spoken', blindInWindow: 0, ...over });
    const receiptOf = (over: Partial<FocusDecidedInput>) => focusDecidedPointReceipt(input(over), PARAPHRASED_POINT.index);

    it('passes only on this take\'s own complete event: decided by meaning, no fallback, the point covered', () => {
        expect(receiptOf({})).toEqual({ status: 'PASS', reason: 'decided_by_meaning' });
    });
    it('crossed engines: a meaning-looking review beside a valid keyword event passes the event row but FAILs this one', () => {
        const crossed = input({ events: [sent(KEYWORD)] });
        expect(focusDecidedEventVerdict(crossed)).toEqual({ status: 'PASS', reason: 'decided_by_keyword' });
        expect(judge({ receipt: focusDecidedPointReceipt(crossed, PARAPHRASED_POINT.index) })).toMatchObject({ verdict: 'FAIL', reason: 'take_event_contradicts' });
    });
    it.each([
        ['a keyword event beside a hidden body', { events: [sent(KEYWORD)], blindInWindow: 1 }, 'event_not_meaning'],
        ['a keyword event whose saved results were not read', { events: [sent(KEYWORD)], savedVerdicts: null }, 'event_not_meaning'],
        ['a keyword event beside a meaning event', { events: [sent(MEANING), sent(KEYWORD)] }, 'event_not_meaning'],
        ['a no-words event', { events: [sent({ decidedBy: 'none', fallbackReason: 'no_words', pointsDecided: 0, pointVerdicts: [] })] }, 'event_not_meaning'],
        ['a meaning event with a fallback reason', { events: [sent({ ...MEANING, fallbackReason: 'timeout' })] }, 'event_fell_back'],
        ['the point only partly covered', { events: [sent({ ...MEANING, pointVerdicts: ['covered', 'covered', 'partial', 'covered'] })] }, 'event_point_not_covered'],
        ['the point missing', { events: [sent({ ...MEANING, pointVerdicts: ['covered', 'covered', 'missing', 'covered'] })] }, 'event_point_not_covered'],
    ] as const)('negative control: %s fails', (_n, over, reason) => {
        expect(receiptOf(over)).toEqual({ status: 'FAIL', reason });
    });
    it.each([
        ['the take was not bound', { take: null }], ['no event was captured', { events: [] }], ['a hidden body could hold it', { events: [], blindInWindow: 1 }],
        ['only another take\'s event was seen', { events: [sent(KEYWORD, 'a2')] }], ['its fields were not read', { events: [sent(undefined)] }],
        ['the event was sent twice', { events: [sent(MEANING), sent(MEANING)] }], ['a hidden body could repeat it', { blindInWindow: 1 }],
        ['the saved results were not read', { savedVerdicts: null }],
    ] as const)('holds when %s', (_n, over) => {
        const receipt = receiptOf(over);
        expect(receipt.status).toBe('HOLD');
        expect(judge({ receipt })).toMatchObject({ verdict: 'HOLD', reason: 'take_event_missing' });
    });
    it('the journey judges the row at the end, from the first take\'s own event', () => {
        const journey = readFileSync('tests/live/helpers/rwtFocusPointsJourney.ts', 'utf8');
        expect(journey).toContain('receipt: focusDecidedPointReceipt(decidedInput, PARAPHRASED_POINT.index)');
        expect(journey.split("receipt.row('a point in other words is marked by meaning before Stop'")).toHaveLength(2);
    });
});

describe('meaningReadyVerdict (#10)', () => {
    /** The latch read at the end of the live window: ready was seen, and nothing after it said otherwise. */
    const HELD: MeaningHold = { readySeen: true, failedAfterReady: false, keywordAfterReady: false, failedNow: false };
    it('passes when the page said ready before the recording began and it stayed ready through the take', () => {
        expect(meaningReadyVerdict({ state: 'ready', readAtMs: 10, startedAtMs: 11, hold: HELD })).toMatchObject({ verdict: 'PASS' });
    });
    it.each([['the setup failed', 'failed', 'setup_failed'], ['the setup was still running at the limit', 'preparing', 'not_ready_in_time'], ['the page never offered it', 'absent', 'not_offered']] as const)(
        'negative control: %s fails', (_n, state, reason) => {
            expect(meaningReadyVerdict({ state, readAtMs: 10, startedAtMs: 11, hold: HELD })).toMatchObject({ verdict: 'FAIL', reason });
        });
    it.each([['the page could not be read', { state: 'unread', readAtMs: 10, startedAtMs: 11, hold: HELD }], ['ready was read only after the start', { state: 'ready', readAtMs: 12, startedAtMs: 11, hold: HELD }],
        ['the start was not timed', { state: 'ready', readAtMs: 10, startedAtMs: null, hold: HELD }]] as const)('holds when %s', (_n, o) => {
        expect(meaningReadyVerdict(o).verdict).toBe('HOLD');
    });
    // Elon, Dec 24: with more than one model thread the worker says ready, then fails within ~30 ms. The first read is "ready".
    it.each([
        ['the card failed after it said ready (worker error)', { ...HELD, failedAfterReady: true }, 'ready_then_failed'],
        ['the card shows the failure at the decision', { ...HELD, failedNow: true }, 'ready_then_failed'],
        ['the live rail fell back to keywords after the ready', { ...HELD, keywordAfterReady: true }, 'ready_then_fell_back'],
    ] as const)('"ready, then failed": %s FAILs, though the first read said ready', (_n, hold, reason) => {
        expect(meaningReadyVerdict({ state: 'ready', readAtMs: 10, startedAtMs: 11, hold })).toMatchObject({ verdict: 'FAIL', reason });
    });
    it('a latch that was not armed or not read, or never saw the ready, HOLDs, never PASS', () => {
        for (const hold of [null, { ...HELD, readySeen: false }]) {
            expect(meaningReadyVerdict({ state: 'ready', readAtMs: 10, startedAtMs: 11, hold })).toMatchObject({ verdict: 'HOLD', reason: 'ready_not_held_unread' });
        }
    });
    it('the journey arms the latch at the ready read, before anything that may press Start, and decides the row after the live window', () => {
        const journey = readFileSync('tests/live/helpers/rwtFocusPointsJourney.ts', 'utf8');
        const at = (text: string) => { const i = journey.indexOf(text); expect(i).toBeGreaterThan(-1); return i; };
        expect(at('const meaningSetup = await settleMeaningSetup(page);')).toBeLessThan(at('const meaningHoldArmed = await armMeaningHold(page);'));
        expect(at('const meaningHoldArmed = await armMeaningHold(page);')).toBeLessThan(at("const setup = await stopOnPrivateModelStartFailure(receipt, 'first take model acquisition'"));
        const decided = at('const meaningReady = meaningReadyVerdict({ state: meaningSetup, readAtMs: meaningReadAt, startedAtMs: meaningStartedAt, hold: meaningHold });');
        expect(at('const sealed: MarkerObserverSnapshot | null = armed.ok ? await freezeMarkerObserver(page, armed.token) : null;')).toBeLessThan(decided);
        expect(decided).toBeLessThan(at("receipt.row('live marker changes'"));
        expect(journey.split("receipt.row('meaning check ready before the recording starts'")).toHaveLength(2);
        // The Products → Focus Points switch counts as ready only if a fresh latch saw no failure through its take.
        expect(journey).toContain('const switchHoldArmed = meaningReadyAfterSwitch && await armMeaningHold(page, true);');
        expect(journey).toContain("modelReuse?.switched('focus-points', meaningReadyAfterSwitch && switchStop.pressed && !!switchMeaning?.readySeen && !switchMeaning.failedAfterReady && !switchMeaning.failedNow);");
    });
});

describe('the in-page "ready, then failed" latch (runs the shipped in-page functions against a stub document)', () => {
    // jsdom (the default environment here) has its own document and MutationObserver: each is swapped and put back exactly.
    const g = globalThis as Record<string, unknown>;
    const restores: Array<() => void> = [];
    const swap = (key: string, value: unknown) => {
        const before = Object.getOwnPropertyDescriptor(g, key);
        Object.defineProperty(g, key, { value, configurable: true, writable: true });
        restores.push(() => { if (before) Object.defineProperty(g, key, before); else delete g[key]; });
    };
    afterEach(() => { while (restores.length) restores.pop()!(); delete g.__rwtMeaningHold__; });
    /** A document whose shown test ids (and the rail's data-engine) change; every change fires the observers, as the browser does. */
    const stage = () => {
        let shown = new Set<string>();
        let engine: string | null = null;
        const observers: Array<() => void> = [];
        delete g.__rwtMeaningHold__;
        swap('document', { documentElement: {}, querySelector: (sel: string) => {
            const id = /data-testid="([^"]+)"/.exec(sel)?.[1] ?? '';
            const wantEngine = /data-engine="([^"]+)"/.exec(sel)?.[1];
            return shown.has(id) && (!wantEngine || engine === wantEngine) ? {} : null;
        } });
        swap('MutationObserver', class { constructor(cb: () => void) { observers.push(cb); } observe() {} disconnect() { observers.splice(0); } });
        return { show: (ids: string[], e: string | null = null) => { shown = new Set(ids); engine = e; observers.forEach((cb) => cb()); } };
    };
    it('latches a failure shown for one commit after the ready, even if the card is gone again at the read', () => {
        const page = stage();
        page.show(['focus-meaning-ready']);
        expect(armMeaningHoldInPage()).toBe(true);
        page.show(['focus-meaning-failed']);
        page.show([]);
        expect(readMeaningHoldInPage()).toEqual({ readySeen: true, failedAfterReady: true, keywordAfterReady: false, failedNow: false });
    });
    it('latches the live rail falling back to keywords while recording (the card is not shown then)', () => {
        const page = stage();
        page.show(['focus-meaning-ready']);
        armMeaningHoldInPage();
        page.show(['focus-points-detection-note'], 'nli');
        expect(readMeaningHoldInPage()).toMatchObject({ keywordAfterReady: false });
        page.show(['focus-points-detection-note'], 'keyword');
        expect(readMeaningHoldInPage()).toMatchObject({ keywordAfterReady: true, failedAfterReady: false });
    });
    it('a failure before any ready is the setup state, not a ready that failed; a reset starts a new latch', () => {
        const page = stage();
        page.show(['focus-meaning-failed']);
        armMeaningHoldInPage();
        expect(readMeaningHoldInPage()).toEqual({ readySeen: false, failedAfterReady: false, keywordAfterReady: false, failedNow: true });
        page.show(['focus-meaning-ready']);
        page.show(['focus-meaning-failed']);
        expect(readMeaningHoldInPage()).toMatchObject({ failedAfterReady: true });
        page.show(['focus-meaning-ready']);
        armMeaningHoldInPage(true);
        expect(readMeaningHoldInPage()).toEqual({ readySeen: true, failedAfterReady: false, keywordAfterReady: false, failedNow: false });
    });
    it('never armed on this document: null (HOLD); a page that cannot be read: false / null', async () => {
        stage();
        expect(readMeaningHoldInPage()).toBeNull();
        const closed = { evaluate: async () => { throw new Error('closed'); } };
        await expect(armMeaningHold(closed)).resolves.toBe(false);
        await expect(readMeaningHold(closed)).resolves.toBeNull();
    });
});

/** A page whose document is this test's own, so the shipped in-page readers run unchanged. */
const pageShowing = (html: string) => {
    document.body.innerHTML = html;
    const waited: { state?: string; timeout?: number }[] = [];
    const page = { evaluate: async (fn: () => unknown) => fn(),
        locator: (sel: string) => ({ first: () => ({ waitFor: async (o: { state: string; timeout: number }) => { waited.push(o); if (!document.querySelector(sel)) throw new Error('timeout'); } }) }) };
    return { page: page as never, waited };
};
describe('reading the page', () => {
    it.each([
        ['ready', '<section data-testid="focus-meaning-opt-in"><p data-testid="focus-meaning-ready"></p></section>'],
        ['failed', '<section data-testid="focus-meaning-opt-in"><div data-testid="focus-meaning-failed"></div></section>'],
        ['preparing', '<section data-testid="focus-meaning-opt-in"><div data-testid="focus-meaning-progress"></div></section>'],
        ['absent', '<main></main>'],
    ])('settles as %s, with one bounded wait', async (state, html) => {
        const { page, waited } = pageShowing(html);
        await expect(settleMeaningSetup(page, 5)).resolves.toBe(state);
        expect(waited).toEqual([{ state: 'visible', timeout: 5 }]);
    });
    it('a page that cannot be read is unread', async () => {
        const page = { locator: () => ({ first: () => ({ waitFor: async () => { throw new Error('closed'); } }) }), evaluate: async () => { throw new Error('closed'); } } as never;
        await expect(settleMeaningSetup(page, 5)).resolves.toBe('unread');
        await expect(readTakeEngine(page)).resolves.toEqual({ engine: null, fallbackShown: null });
    });
    it.each([
        ['meaning', '<p data-testid="focus-points-detection-note" data-engine="nli"></p>', { engine: 'nli', fallbackShown: false }],
        ['a keyword fallback', '<p data-testid="focus-points-detection-note" data-engine="keyword"></p><p data-testid="focus-points-detection-fallback"></p>', { engine: 'keyword', fallbackShown: true }],
        ['nothing shown', '<main></main>', { engine: null, fallbackShown: null }],
    ])('reads what decided the take: %s', async (_n, html, expected) => {
        await expect(readTakeEngine(pageShowing(html).page)).resolves.toEqual(expected);
    });
});
