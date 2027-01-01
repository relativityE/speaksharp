// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { COUNTED_FILLERS_LABEL, LEGACY_CLEAR_DELIVERY_LABEL, practiceTargetSentence } from '../../frontend/src/components/progress/repeatOutcomeCopy';
import type { ProgressEvaluation } from '../../frontend/src/services/progress/buildProgressEvaluation';
import { buildTakeaways } from '../../frontend/src/services/progress/progressPresentation';
import { fillerMapSaved, readRepeatSavedInPage, RETIRED_CLARITY_TESTID, REPEAT_ORIGIN_ROW, REPEAT_SIGNAL_TESTIDS, type RepeatObservation, repeatOriginInPage, repeatOriginVerdict,
    type RepeatSaved } from '../live/helpers/rwtRepeatOrigin';

/**
 * A fake repeat page: one `section[data-testid="repeat-origin"]` holding the given parts, each found by its own test id. Texts are
 * the component's own strings over J1.b-like stored values (J1.b repeats with a pace target, SLOW_DOWN).
 * v5 (frontend/src/components/progress/RepeatOriginSection.tsx at v5): tip :85-98, values :105-116, the clarity block
 * `repeat-clarity-comparison` :130-137 ("Progress clarity: a% → b%" + "…detected words like “like.”…"), pauses :139-144.
 * v6b2 (this tree, RepeatOriginSection.tsx): tip :89-103, target :105-107, values :118-124, `repeat-delivery-comparisons` :136-162
 * with pace :139-146 (hidden here: pace is the target shown above), fillers :147-154, pauses :155-160; pace sentence :163-165.
 */
type Id = 'repeat-origin-tip' | 'repeat-origin-target' | 'repeat-origin-values' | 'repeat-clarity-comparison' | 'repeat-pause-comparison'
    | 'repeat-pace-comparison' | 'repeat-filler-comparison' | 'repeat-origin-pace';
type Parts = Partial<Record<Id, string>>;
const page = (sections: Parts[]) => {
    const els = sections.map((p) => ({
        textContent: ['Repeat of your 24 Dec, 09:01 session', ...Object.values(p)].join(' '),
        querySelectorAll: (sel: string) => { const id = /^\[data-testid="(.+)"\]$/.exec(sel)?.[1] ?? ''; return id in p ? [{ textContent: p[id as keyof Parts] }] : []; },
    }));
    return repeatOriginInPage(REPEAT_SIGNAL_TESTIDS, { querySelectorAll: (sel: string) => (sel === '[data-testid="repeat-origin"]' ? els : []) } as unknown as Pick<Document, 'querySelectorAll'>);
};
const TIP = 'Slow down a little and let each point land.';
const TIP_LINE = `Coaching tip from the original session: “${TIP}”`;
const VALUES = 'Pace: 212 → 141 wpm (original session → this repeat).';
const V5: Parts = {
    'repeat-origin-tip': TIP_LINE,
    'repeat-origin-values': VALUES,
    'repeat-clarity-comparison': 'Progress clarity: 70% → 76% This repeat estimate includes detected words like “like.” Your session score may count fillers differently.',
    'repeat-pause-comparison': 'Long pauses: 1.4 → 1.2 per minute',
};
// v6b2's markup for the same stored repeat (practiceTargetSentence; COUNTED_FILLERS_LABEL; NOT_MEASURED_COPY :24).
const V6B2: Parts = {
    'repeat-origin-tip': TIP_LINE,
    'repeat-origin-target': 'Practice target: Pace, decrease toward 150 wpm.',
    'repeat-origin-values': VALUES,
    'repeat-filler-comparison': `${COUNTED_FILLERS_LABEL}: 2.0 → 1.0 percent of words`,
    'repeat-pause-comparison': 'Long pauses: 1.4 → 1.2 per minute',
};
const SAVED: RepeatSaved = { tip: TIP, targetMetric: 'pace', originalId: 'take-b', lifecycle: 'completed' };
const MEASURED = { pace: true, pauses: true, fillers: true };
const obs = (read: ReturnType<typeof page>, over: Partial<RepeatObservation> = {}): RepeatObservation => ({ read, saved: SAVED, measured: MEASURED, ...over });
const NOT_REPEAT = obs(page([]), { saved: 'none' });

describe(`M6: ${REPEAT_ORIGIN_ROW}`, () => {
    it('names the row and the ids matched to v6b2; reads one repeat block', () => {
        expect(REPEAT_ORIGIN_ROW).toBe('repeat-page-shows-saved-target-no-clarity');
        expect(REPEAT_SIGNAL_TESTIDS).toEqual({ pace: ['repeat-origin-pace', 'repeat-pace-comparison'], pauses: ['repeat-pause-comparison'],
            fillers: ['repeat-filler-comparison'], target: 'repeat-origin-target', values: 'repeat-origin-values', tip: 'repeat-origin-tip' });
        expect(RETIRED_CLARITY_TESTID).toBe('repeat-clarity-comparison');
        expect(repeatOriginInPage.toString()).toContain(`'[data-testid="${RETIRED_CLARITY_TESTID}"]'`);
        expect(page([V5])).toMatchObject({ sections: 1, clarityBlock: true, tip: TIP_LINE, values: VALUES, target: null, pace: null, fillers: null });
        expect(page([V6B2])).toMatchObject({ sections: 1, clarityBlock: false, target: V6B2['repeat-origin-target'], fillers: V6B2['repeat-filler-comparison'] });
        expect(page([]).sections).toBe(0);
        // The quoted tip is not part of the scanned text (a tip may say "like" without counting it).
        expect(page([{ ...V6B2, 'repeat-origin-tip': 'Coaching tip from the original session: “Drop fillers like um.”' }]).text).not.toContain('like');
    });
    it('PIN: every id v6b2 renders in RepeatOriginSection.tsx, and the retired clarity block is gone', () => {
        const src = readFileSync('frontend/src/components/progress/RepeatOriginSection.tsx', 'utf8');
        for (const id of [...REPEAT_SIGNAL_TESTIDS.pace, ...REPEAT_SIGNAL_TESTIDS.pauses, ...REPEAT_SIGNAL_TESTIDS.fillers, REPEAT_SIGNAL_TESTIDS.target,
            REPEAT_SIGNAL_TESTIDS.values, REPEAT_SIGNAL_TESTIDS.tip]) expect(src).toContain(`data-testid="${id}"`);
        expect(src).not.toContain(RETIRED_CLARITY_TESTID);
        expect(src).not.toMatch(/Progress clarity|detected words like/);
        expect(src).toContain('{result.measurement === \'counted_fillers\' ? COUNTED_FILLERS_LABEL : metric}: {before} → {after} {result.units} (original session → this repeat).');
        expect(src).toMatch(/<p data-testid="repeat-origin-target" className="text-sm text-foreground\/80">\{view\.pauseGoal\s+\? `Practice target: Pauses, \$\{SILENCE_IDEAL\[0\]\}\\u2013\$\{SILENCE_IDEAL\[1\]\}% silence\.` : practiceTargetSentence\(view\.target\)\}<\/p>/);
    });
    it("FAILs v5's repeat page: legacy clarity as progress, and \"like\" as a detected filler", () => {
        expect(repeatOriginVerdict([NOT_REPEAT, obs(page([V5]))])).toMatchObject({ status: 'FAIL', reason: 'clarity_shown_as_progress' });
        const likeOnly = { ...V6B2, 'repeat-pause-comparison': 'Long pauses: 1.4 → 1.2 per minute. Fillers detected include like.' };
        expect(repeatOriginVerdict([obs(page([likeOnly]))]).reason).toBe('discourse_counted_as_filler');
    });
    it("PASSes v6b2's repeat page: the saved target, the original tip, measured signals only, no clarity", () => {
        expect(repeatOriginVerdict([NOT_REPEAT, obs(page([V6B2]))])).toMatchObject({ status: 'PASS', reason: 'saved_target_and_evidence' });
        // Either take without a measure: v6b2 says so in words (RepeatOriginSection.tsx:24, :159), never a number.
        const notMeasured = { ...V6B2, 'repeat-filler-comparison': `${COUNTED_FILLERS_LABEL}: Not measured in both takes.`,
            'repeat-pause-comparison': 'Long pauses: Not enough measured pause data to compare.' };
        expect(repeatOriginVerdict([obs(page([notMeasured]), { measured: { pace: true, pauses: false, fillers: false } })]).status).toBe('PASS');
        // A filler target shown re-measured on the counted words; the pace comparison then shows (:139-146).
        const fillers = { ...V6B2, 'repeat-origin-target': 'Practice target: Filler rate, decrease toward 2 percent of words.',
            'repeat-origin-values': `${COUNTED_FILLERS_LABEL}: 4.0 → 2.0 percent of words (original session → this repeat).`,
            'repeat-filler-comparison': undefined, 'repeat-pace-comparison': 'Pace: 160 → 150 words per minute' };
        delete (fillers as Parts)['repeat-filler-comparison'];
        expect(repeatOriginVerdict([obs(page([fillers]), { saved: { ...SAVED, targetMetric: 'filler_rate' } })]).status).toBe('PASS');
        // A legacy clarity target is named and not compared (v6b2 :73, :105-117; repeatOutcomeCopy practiceTargetSentence).
        const legacy: Parts = { 'repeat-origin-tip': TIP_LINE, 'repeat-origin-target': `Practice target: ${LEGACY_CLEAR_DELIVERY_LABEL}. It isn’t compared here.` };
        expect(repeatOriginVerdict([obs(page([legacy]), { saved: { ...SAVED, targetMetric: 'clear_delivery' } }), obs(page([V6B2]))]).status).toBe('PASS');
        // No tip kept, and none claimed.
        expect(repeatOriginVerdict([obs(page([{ ...V6B2, 'repeat-origin-tip': 'No coaching tip is kept for this repeat.' }]), { saved: { ...SAVED, tip: null } })]).status).toBe('PASS');
    });
    it.each([
        ['another take\'s tip', { ...V6B2, 'repeat-origin-tip': 'Coaching tip from the original session: “Pause before each point.”' }, {}, 'tip_not_original'],
        ['"no tip" while one was saved', { ...V6B2, 'repeat-origin-tip': 'No coaching tip is kept for this repeat.' }, {}, 'tip_not_original'],
        ['values naming a target other than the saved one', { ...V6B2, 'repeat-origin-target': 'Practice target: Filler rate, decrease toward 2 percent of words.' },
            { saved: { ...SAVED, targetMetric: 'filler_rate' } }, 'target_not_saved'],
        ['a practice target other than the saved one', { ...V6B2, 'repeat-origin-target': 'Practice target: Filler rate, decrease toward 2 percent of words.' }, {}, 'target_not_saved'],
        ['a pause change one take did not measure', V6B2, { measured: { pace: true, pauses: false, fillers: true } }, 'signal_without_evidence'],
        ['a pace change one take did not measure', { ...V6B2, 'repeat-origin-pace': 'Your pace moved from 212 to 141 wpm.' }, { measured: { pace: false, pauses: true, fillers: true } }, 'signal_without_evidence'],
        ['a filler change one take has no map for', V6B2, { measured: { pace: true, pauses: true, fillers: false } }, 'signal_without_evidence'],
        ['a repeat block for a take with no saved attempt', V6B2, { saved: 'none' }, 'repeat_without_saved_attempt'],
    ] as const)('FAILs %s', (_n, parts, over, reason) => {
        expect(repeatOriginVerdict([obs(page([parts]), over as Partial<RepeatObservation>)])).toMatchObject({ status: 'FAIL', reason });
    });
    it('FAILs two blocks; HOLDs unread pages, unread saved attempts or evidence, no repeat shown, and no stored comparison', () => {
        expect(repeatOriginVerdict([obs(page([V6B2, V6B2]))]).reason).toBe('repeat_block_twice');
        expect(repeatOriginVerdict(null).reason).toBe('repeat_unread');
        expect(repeatOriginVerdict([obs(page([V6B2])), { read: null, saved: undefined, measured: null }]).reason).toBe('repeat_unread');
        expect(repeatOriginVerdict([obs(page([V6B2]), { saved: undefined })]).reason).toBe('saved_attempt_unread');
        expect(repeatOriginVerdict([obs(page([V6B2]), { saved: null })]).reason).toBe('saved_attempt_unread');
        expect(repeatOriginVerdict([obs(page([V6B2]), { measured: null })]).reason).toBe('evidence_unread');
        expect(repeatOriginVerdict([NOT_REPEAT, NOT_REPEAT]).reason).toBe('no_repeat_shown');
        // A repeat shown without its stored comparison ("not available"): the page was seen, the compared signals were not.
        const unavailable: Parts = { 'repeat-origin-tip': TIP_LINE, 'repeat-origin-target': V6B2['repeat-origin-target'],
            'repeat-origin-values': 'The original and repeat values for this comparison are not available.' };
        expect(repeatOriginVerdict([obs(page([unavailable]))])).toMatchObject({ status: 'HOLD', reason: 'no_stored_comparison' });
    });
    it('HOLDs one valid repeat plus another saved repeat whose block is absent (a known saved repeat is never skipped)', () => {
        const otherSaved: RepeatObservation = obs(page([]), { saved: { ...SAVED, originalId: 'other-original' } });
        expect(repeatOriginVerdict([obs(page([V6B2])), otherSaved])).toMatchObject({ status: 'HOLD', reason: 'saved_repeat_block_missing' });
        // A FAIL elsewhere still wins; a take with no saved attempt and no block is still not a repeat (PASS stays reachable).
        expect(repeatOriginVerdict([otherSaved, obs(page([V6B2, V6B2]))]).reason).toBe('repeat_block_twice');
        expect(repeatOriginVerdict([NOT_REPEAT, obs(page([V6B2]))]).status).toBe('PASS');
        // An unread saved attempt with no block is not a known repeat either: no_repeat_shown when nothing else shows one.
        expect(repeatOriginVerdict([obs(page([]), { saved: null })]).reason).toBe('no_repeat_shown');
    });
    it('fillerMapSaved: a measured map or a map with no counted filler is saved; no map, a malformed or total-only map is not', () => {
        expect(fillerMapSaved({ state: 'measured', value: 2 })).toBe(true);
        expect(fillerMapSaved({ state: 'unavailable', reason: 'no_counted_filler' })).toBe(true);
        expect(fillerMapSaved({ state: 'unavailable', reason: 'no_duration' })).toBe(true);
        for (const reason of ['no_filler_map', 'malformed_filler_map', 'total_only']) expect(fillerMapSaved({ state: 'unavailable', reason })).toBe(false);
        expect(fillerMapSaved({ state: 'unread' })).toBe(false);
        expect(fillerMapSaved(null)).toBe(false);
    });
});

describe('readRepeatSavedInPage: the owner\'s saved attempt, read with the page\'s own session', () => {
    const storage = { length: 1, key: () => 'sb-x-auth-token', getItem: () => JSON.stringify({ access_token: 'owner-jwt' }) } as unknown as Pick<Storage, 'length' | 'key' | 'getItem'>;
    const fetchOf = (attempts: unknown, recs: unknown, seen: string[] = []) => (async (url: string, init?: { headers?: Record<string, string> }) => {
        seen.push(`${url} ${init?.headers?.authorization}`);
        const body = url.includes('progress_recommendation_attempts') ? attempts : recs;
        return { ok: body !== 'error', json: async () => body };
    }) as unknown as typeof fetch;
    const args = (f: typeof fetch) => ({ origin: 'https://db.example', anon: 'anon', id: 'take-c', tokenKey: '^sb-.*-auth-token$', f, storage });
    it('an original at a good pace also has its saved measures read; unread measures leave the whole attempt unread', async () => {
        const original = { product: 'open_mic', next_action_signal: null, wpm: 145, duration: 60, pause_metrics: null };
        const reader = (sessions: unknown, seen: string[] = []) => readRepeatSavedInPage(args((async (url: string, init?: RequestInit) => url.includes('/sessions?')
            ? (seen.push(url), { ok: sessions !== 'error', json: async () => sessions })
            : fetchOf([{ recommendation_id: 'r1', practised_tip: TIP, practice_session_id: 'take-c', lifecycle: 'completed' }],
                [{ id: 'r1', source_session_id: 'take-b', target_metric: 'clear_delivery', shown_text: 'Shorten your pauses' }])(url, init)) as unknown as typeof fetch));
        const seen: string[] = [];
        await expect(reader([original], seen)).resolves.toEqual({ ...SAVED, targetMetric: 'clear_delivery', shownText: 'Shorten your pauses', original });
        expect(seen).toEqual(['https://db.example/rest/v1/sessions?select=product,next_action_signal,wpm,duration,pause_metrics&id=eq.take-b']);
        for (const unread of ['error', []]) await expect(reader(unread)).resolves.toBeNull();
    });
    it('returns the tip, target and original take, with the owner\'s bearer; none and failures are told apart', async () => {
        const seen: string[] = [];
        await expect(readRepeatSavedInPage(args(fetchOf([{ recommendation_id: 'r1', practised_tip: ` ${TIP} `, practice_session_id: 'take-c', lifecycle: 'completed' }],
            [{ id: 'r1', source_session_id: 'take-b', target_metric: 'pace' }], seen)))).resolves.toEqual(SAVED);
        expect(seen.every((s) => s.endsWith('Bearer owner-jwt'))).toBe(true);
        expect(seen[0]).toContain('practice_session_id=eq.take-c');
        await expect(readRepeatSavedInPage(args(fetchOf([], [])))).resolves.toBe('none');
        await expect(readRepeatSavedInPage(args(fetchOf('error', [])))).resolves.toBeNull();
        await expect(readRepeatSavedInPage(args(fetchOf([{ recommendation_id: 'r1', practice_session_id: 'take-c', lifecycle: 'completed' }, { recommendation_id: 'r2', practice_session_id: 'take-c', lifecycle: 'completed' }], [])))).resolves.toBeNull();
        await expect(readRepeatSavedInPage(args(fetchOf([{ recommendation_id: 'r1', practised_tip: null, practice_session_id: 'take-c', lifecycle: 'completed' }],
            [{ id: 'r1', source_session_id: 'take-b', target_metric: 'pace' }])))).resolves.toEqual({ ...SAVED, tip: null });
        expect(seen[0]).toMatch(/select=[a-z_,]*\blifecycle&/);
        const resolvedAs = (lifecycle: unknown) => readRepeatSavedInPage(args(fetchOf([{ recommendation_id: 'r1', practice_session_id: 'take-c', lifecycle }],
            [{ id: 'r1', source_session_id: 'take-b', target_metric: 'pace' }])));
        await expect(resolvedAs('not_comparable')).resolves.toMatchObject({ lifecycle: 'not_comparable' });
        for (const unknown of [undefined, null, 'pending', 'abandoned']) await expect(resolvedAs(unknown)).resolves.toBeNull();
        await expect(readRepeatSavedInPage(args(fetchOf([{ recommendation_id: 'r1', practice_session_id: 'take-c', lifecycle: 'completed' }], 'error')))).resolves.toBeNull();
    });
});

// Run 51804393186 (J1.d HOLD): the app resolves a repeat's attempt after its save without blocking it, so the journey's own
// repeat can read `none` at first. That repeat is re-read (bounded) and, still unresolved, HOLDs by name; it is never skipped.
describe('the journey\'s own repeat is never skipped as "not a repeat"', () => {
    const OWN_UNRESOLVED = obs(page([]), { saved: 'none', expectedRepeat: true });
    it('an unresolved attempt on the journey\'s own repeat HOLDs as repeat_attempt_unresolved, even beside a passing repeat', () => {
        expect(repeatOriginVerdict([OWN_UNRESOLVED])).toMatchObject({ status: 'HOLD', reason: 'repeat_attempt_unresolved' });
        expect(repeatOriginVerdict([obs(page([V6B2])), OWN_UNRESOLVED])).toMatchObject({ status: 'HOLD', reason: 'repeat_attempt_unresolved' });
    });
    it('NC: before this, the same observation was silently "not a repeat" (no_repeat_shown); other takes still read that way', () => {
        expect(repeatOriginVerdict([NOT_REPEAT])).toMatchObject({ status: 'HOLD', reason: 'no_repeat_shown' });
        expect(repeatOriginVerdict([obs(page([V6B2])), NOT_REPEAT])).toMatchObject({ status: 'PASS' });
    });
    it('NC: once resolved and shown, the journey\'s own repeat is judged exactly as any repeat', () => {
        expect(repeatOriginVerdict([obs(page([V6B2]), { expectedRepeat: true })])).toMatchObject({ status: 'PASS', reason: 'saved_target_and_evidence' });
        expect(repeatOriginVerdict([obs(page([V5]), { expectedRepeat: true })])).toMatchObject({ status: 'FAIL', reason: 'clarity_shown_as_progress' });
        expect(repeatOriginVerdict([obs(page([]), { expectedRepeat: true })])).toMatchObject({ status: 'HOLD', reason: 'saved_repeat_block_missing' });
    });
});

// Review of v1: the row rests on the journey's OWN repeat's stored comparison (J1.d: take B, the linked repeat), never on another take's.
describe('ownRepeat: J1.d requires its linked repeat\'s own resolved, stored comparison', () => {
    const OWN = (read: ReturnType<typeof page>, over: Partial<RepeatObservation> = {}) => obs(read, { expectedRepeat: true, expectedOriginalId: SAVED.originalId, ...over });
    const NOT_COMPARED: Parts = { 'repeat-origin-tip': TIP_LINE, 'repeat-origin-target': 'Practice target: Pace, decrease toward 150 wpm.',
        'repeat-origin-values': 'The original and repeat values for this target are not available.' };
    const v = (o: RepeatObservation[]) => repeatOriginVerdict(o, { ownRepeat: true });
    it('PASSes on its own stored comparison', () => {
        expect(v([NOT_REPEAT, OWN(page([V6B2]))])).toMatchObject({ status: 'PASS', reason: 'saved_target_and_evidence' });
    });
    // Nightly 51944661397: this recording is at a good pace (145 words per minute), so the app saves no pace goal and shows no target values.
    describe('an original already at a good pace: the app compares pace, fillers and pauses, and scores no target', () => {
        const target = buildTakeaways({ wpm: 145, clarityRaw: 88, fillerCount: 1 } as ProgressEvaluation, null).target;
        const ON_PACE: Parts = { 'repeat-origin-tip': TIP_LINE, 'repeat-origin-target': practiceTargetSentence(target), 'repeat-pace-comparison': 'Pace: 145 → 141 words per minute',
            'repeat-filler-comparison': `${COUNTED_FILLERS_LABEL}: 2.0 → 1.0 percent of words`, 'repeat-pause-comparison': 'Long pauses: 1.4 → 1.2 per minute' };
        const saved = { saved: { ...SAVED, targetMetric: target.metric } };
        const without = (id: Id): Parts => { const p = { ...ON_PACE }; delete p[id]; return p; };
        it('PASSes on the app\'s own target and its measured comparison', () => {
            expect(target.metric).toBe('clear_delivery');
            expect(v([NOT_REPEAT, OWN(page([ON_PACE]), saved)])).toMatchObject({ status: 'PASS', reason: 'saved_target_and_evidence' });
        });
        it.each([
            ['no comparison at all', without('repeat-pace-comparison'), 'HOLD', 'own_repeat_not_compared'],
            ['a completed attempt showing only the separate pace sentence', { ...without('repeat-pace-comparison'), 'repeat-origin-pace': 'Pace: 145 → 141 words per minute' }, 'HOLD', 'own_repeat_not_compared'],
            ['pace said to be unmeasured', { ...ON_PACE, 'repeat-pace-comparison': 'Pace: Not measured in both takes.' }, 'HOLD', 'own_repeat_not_compared'],
            ['the saved target not named', without('repeat-origin-target'), 'HOLD', 'own_repeat_not_compared'],
            ['the retired clarity target scored', { ...ON_PACE, 'repeat-origin-values': 'Clear delivery: 84 → 89 points (original session → this repeat).' }, 'FAIL', 'clarity_shown_as_progress'],
            ['a pace goal nobody was given', { ...ON_PACE, 'repeat-origin-target': 'Practice target: Pace, decrease toward 150 words per minute.' }, 'FAIL', 'target_not_saved'],
        ] as const)('NC: %s never passes', (_n, parts, status, reason) => {
            expect(v([OWN(page([parts]), saved)])).toMatchObject({ status, reason });
        });
        // PO 2027-01-01: on pace, a take with clearly too much or too little silence has its pauses as its one step.
        const measures = (silencePercentage: number) => ({ product: 'open_mic', wpm: 145, duration: 60,
            next_action_signal: { reasonCode: 'ON_TRACK', actionCode: 'MAINTAIN', metric: 'none', value: 0, comparator: 'within_target', templateVersion: 'rec_v1' },
            pause_metrics: { silencePercentage, transitionPauses: 6, extendedPauses: 1, longestPause: 2 } });
        const PAUSES: Parts = { ...ON_PACE, 'repeat-origin-target': 'Practice target: Pauses, 5–20% silence.' };
        it('the original\'s saved silence decides which target the page must name', () => {
            const judged = (parts: Parts, silence: number, shownText = 'Shorten your pauses') =>
                v([OWN(page([parts]), { saved: { ...saved.saved, shownText, original: measures(silence) } })]);
            expect(judged(PAUSES, 32)).toMatchObject({ status: 'PASS', reason: 'saved_target_and_evidence' });
            expect(judged(ON_PACE, 12)).toMatchObject({ status: 'PASS', reason: 'saved_target_and_evidence' });
            expect(judged(ON_PACE, 32)).toMatchObject({ status: 'FAIL', reason: 'target_not_saved' });
            // A repeat from before the step existed: the original was never given it, whatever its silence.
            expect(judged(ON_PACE, 32, 'Hold this clear delivery next time')).toMatchObject({ status: 'PASS', reason: 'saved_target_and_evidence' });
            expect(judged(PAUSES, 32, 'Hold this clear delivery next time')).toMatchObject({ status: 'FAIL', reason: 'target_not_saved' });
            expect(judged(PAUSES, 12)).toMatchObject({ status: 'FAIL', reason: 'target_not_saved' });
        });
        it('NC: a not-comparable attempt, or one linked to another original, never passes, whatever pace the page states', () => {
            for (const shown of [ON_PACE, { ...without('repeat-pace-comparison'), 'repeat-origin-pace': 'Pace: 145 → 141 words per minute' }]) {
                expect(v([OWN(page([shown]), { saved: { ...saved.saved, lifecycle: 'not_comparable' } })])).toMatchObject({ status: 'HOLD', reason: 'own_repeat_not_comparable' });
            }
            // Without the own-repeat flag it is still no stored comparison.
            expect(repeatOriginVerdict([obs(page([ON_PACE]), { saved: { ...saved.saved, lifecycle: 'not_comparable' } })])).toMatchObject({ status: 'HOLD', reason: 'no_stored_comparison' });
            expect(v([OWN(page([ON_PACE]), { saved: { ...saved.saved, originalId: 'take-d' } })])).toMatchObject({ status: 'FAIL', reason: 'repeat_original_differs' });
            expect(v([OWN(page([ON_PACE]), { ...saved, measured: null })])).toMatchObject({ status: 'HOLD', reason: 'evidence_unread' });
        });
        it('NC: a pace change one take did not measure, and a pace-goal repeat that shows only the general comparison, never pass', () => {
            expect(v([OWN(page([ON_PACE]), { ...saved, measured: { ...MEASURED, pace: false } })])).toMatchObject({ status: 'FAIL', reason: 'signal_without_evidence' });
            expect(v([OWN(page([{ ...NOT_COMPARED, 'repeat-pace-comparison': 'Pace: 212 → 141 words per minute' }]))])).toMatchObject({ status: 'HOLD', reason: 'own_repeat_not_compared' });
        });
    });
    it('NC: another take\'s comparison never stands in for its not-compared page', () => {
        expect(repeatOriginVerdict([obs(page([V6B2])), OWN(page([NOT_COMPARED]))])).toMatchObject({ status: 'PASS' });
        expect(v([obs(page([V6B2])), OWN(page([NOT_COMPARED]))])).toMatchObject({ status: 'HOLD', reason: 'own_repeat_not_compared' });
    });
    it('NC: the linked repeat with no block and an unread saved attempt HOLDs, whether the read failed (null) or never ran (undefined)', () => {
        expect(v([obs(page([V6B2])), OWN(page([]), { saved: null })])).toMatchObject({ status: 'HOLD', reason: 'own_repeat_attempt_unread' });
        expect(v([obs(page([V6B2])), OWN(page([]), { saved: undefined })])).toMatchObject({ status: 'HOLD', reason: 'own_repeat_attempt_unread' });
        // Without the own-repeat flag the same take was skipped and the other take's comparison passed the row.
        expect(repeatOriginVerdict([obs(page([V6B2])), obs(page([]), { saved: null })])).toMatchObject({ status: 'PASS' });
    });
    it('NC: the linked repeat unresolved HOLDs, beside another take\'s comparison', () => {
        expect(v([obs(page([V6B2])), OWN(page([]), { saved: 'none' })])).toMatchObject({ status: 'HOLD', reason: 'repeat_attempt_unresolved' });
    });
    it('NC: no observed own repeat HOLDs, even when another take passes', () => {
        expect(v([obs(page([V6B2])), NOT_REPEAT])).toMatchObject({ status: 'HOLD', reason: 'own_repeat_unobserved' });
        expect(v([OWN(page([V6B2])), OWN(page([V6B2]))])).toMatchObject({ status: 'HOLD', reason: 'own_repeat_unobserved' });
    });
    // Sam's review: B must be linked to take A, the original the journey selected, not merely to another take it owns.
    it('NC: a repeat linked to another original FAILs, whatever its page shows', () => {
        const wrong = { saved: { ...SAVED, originalId: 'take-d' } };
        expect(v([OWN(page([V6B2]), wrong)])).toMatchObject({ status: 'FAIL', reason: 'repeat_original_differs' });
        expect(v([OWN(page([]), wrong)])).toMatchObject({ status: 'FAIL', reason: 'repeat_original_differs' });
        expect(v([OWN(page([NOT_COMPARED]), wrong)])).toMatchObject({ status: 'FAIL', reason: 'repeat_original_differs' });
        expect(v([obs(page([V6B2])), OWN(page([V6B2]), wrong)])).toMatchObject({ status: 'FAIL', reason: 'repeat_original_differs' });
    });
    it('NC: with no selected original named, its comparison never passes', () => {
        for (const expectedOriginalId of [undefined, null, '']) {
            expect(v([OWN(page([V6B2]), { expectedOriginalId })])).toMatchObject({ status: 'HOLD', reason: 'repeat_original_unknown' });
        }
    });
    it('NC: a FAIL on any take still FAILs first', () => {
        expect(v([obs(page([V5])), OWN(page([V6B2]))])).toMatchObject({ status: 'FAIL', reason: 'clarity_shown_as_progress' });
    });
    it('the J1.d row passes the flag from its observations, and the leg sets it from its named own repeat', () => {
        expect(readFileSync('tests/live/helpers/rwtJ1dJourney.ts', 'utf8'))
            .toContain('repeatOriginVerdict(o.repeatOrigins, { ownRepeat: o.ownRepeatExpected === true })');
        expect(readFileSync('tests/live/helpers/rwtJ1dLeg.ts', 'utf8')).toContain('obs.ownRepeatExpected = ctx.linkedRepeatTakeId !== undefined;');
    });
});
