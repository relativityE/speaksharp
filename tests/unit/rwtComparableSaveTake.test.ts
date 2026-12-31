// @vitest-environment node
/**
 * AHT-01 same-target-numeric (run 43065574631 HOLD `completed-comparable-repeat-unavailable`): the Practice-again save take
 * recorded 7 s, below progress eligibility (>= 30 s, >= 75 words) by construction. Open Mic now uses a FIXED candidate
 * comparable duration (budget validation pending at integration); the numeric row reports the repeat take's stored eligibility as a bounded,
 * formula-bound, closed-code DIAGNOSTIC that never sets the verdict. Nothing here proves a historical cause.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { OPEN_MIC_COMPARABLE_SAVE_TAKE_MS, SAVE_TAKE_PERSIST_MS, saveTakeDuration } from '../live/helpers/rwtJourney';
import {
    NUMERIC_NOT_COMPARABLE, PROGRESS_EXCLUSION_REASONS, numericComparisonRow, numericHoldReason, numericNotComparable, readRepeatEligibility, repeatEligibilityEvidence, type EvalReader, type NumericResult, type RepeatEligibility,
} from '../live/helpers/rwtHarnessParity';
import { SHORT_TAKE_ROW } from '../live/helpers/repeatMetricWording';
import { J3A_NUMERIC_NOT_COMPARABLE, J3A_STOPS_BEFORE_NUMERIC, j3aNumericErrors } from '../live/helpers/rwtAcceptance';
import { takesDifferVerdict } from '../live/helpers/rwtCoachingConsistency';
import { PROGRESS_ELIGIBILITY } from '../../frontend/src/services/progress/buildProgressEvaluation';

const ROOT = path.join(__dirname, '../..');
const A = 'aaaaaaaa-1111-4222-8333-444455556666', U = 'uuuuuuuu-1111-4222-8333-444455556666', F = 'clarity_v1';

describe('candidate save-take sizing (uniform-rate arithmetic only, not a guarantee)', () => {
    it('42 s is >= the eligibility duration and shorter than the script; the arithmetic floor clears the word floor', () => {
        // open_mic_tts.wav as measured: 60.65 s loop, scripted speech ends at 45.6 s, 129 scripted words.
        const seconds = OPEN_MIC_COMPARABLE_SAVE_TAKE_MS / 1000;
        expect(seconds).toBeGreaterThanOrEqual(PROGRESS_ELIGIBILITY.MIN_DURATION_SECONDS);
        expect(seconds).toBeLessThan(45.6);
        expect(Math.floor((seconds - (60.65 - 45.6)) * (129 / 45.6))).toBeGreaterThanOrEqual(PROGRESS_ELIGIBILITY.MIN_WORD_COUNT);
    });
});

describe('save-take duration is behavioural: default, fallback and time budget', () => {
    it('the default and every invalid option fall back to the 7 s persist take', () => {
        expect(SAVE_TAKE_PERSIST_MS).toBe(7_000);
        for (const v of [undefined, null, 3_000, 6_999, 1.5, Number.NaN, Infinity, '42000', 120_001]) expect(saveTakeDuration(v)).toBe(7_000);
        for (const v of [7_000, 42_000, 120_000]) expect(saveTakeDuration(v)).toBe(v);
    });
    it('Focus passes fixture-specific comparable durations while Open Mic retains its own duration', () => {
        const callers = ['tests/live/helpers/rwtFocusPointsJourney.ts', 'tests/live/rwt-open-mic-first-session.live.spec.ts']
            .map((f) => readFileSync(path.join(ROOT, f), 'utf8'));
        const sizing = /const saveTakeMs = fixtureKey === 'focus_points_partial_tts' \? ([\d_]+) : ([\d_]+);/.exec(callers[0]);
        expect(sizing).not.toBeNull();
        const partial = Number(sizing![1].replaceAll('_', ''));
        const full = Number(sizing![2].replaceAll('_', ''));
        expect([partial, full]).toEqual([60_000, 42_000]);
        const saveCall = /again = await practiceAgainEvidence\([\s\S]*?\n\s*\{ saveTakeMs, openDetail: \(route\) => routeInJourneyDocument\(page, route, journeyDoc\), beforeCapture: async \(\) => \{([\s\S]*?)\}, beforeRepeatPress: async \(\) => \{[\s\S]*?\}, onRepeatRecording: async \(\) => \{[\s\S]*?\},\s*\.\.\.\(cueAligned \? \{ onSaveTakeRecording: async \(\) => \{([\s\S]*?)\} \} : \{\}\) \}\);/.exec(callers[0]);
        expect(saveCall).not.toBeNull();
        // J3.b: the Practice-again take plays its own repeat recording, swapped in after the reset and before the readback.
        expect(saveCall![1].trim()).toMatch(/^if \(cueAligned\) await resetFixtureAudioToStart\(page\);\s+if \(repeatFixture\) await swapFixtureAudio\(page, repeatFixture\.path\);\s+await captureGate\(\)\.confirm\(\);\s+(?:\/\/[^\n]*\n\s*)*await pressFence\('a Practice-again press'\);$/);
        const beforeCue = saveCall![2];
        const arm = beforeCue.indexOf('await page.evaluate(armJ3bFailureObserver, [...UNAVAILABLE_HEADLINES])');
        expect(arm).toBeGreaterThanOrEqual(0);
        expect(beforeCue.indexOf('await playAfterCue();')).toBeGreaterThan(arm);
        expect(beforeCue).not.toMatch(/settle\(|waitForResponse|get-ai-suggestions/);
        // Both Focus legs read the numbers: J3.b always, J3.a when both its takes are comparable and linked.
        expect(callers[0]).toContain('numericComparisonRow(receipt, result, repeatEligibility, saveTakeMs)');
        expect(callers[0]).toContain("await test.step('no repeat comparison is shown or stored without a target'");
        expect(callers[1]).toContain('numericComparisonRow(receipt, result, repeatEligibility, saveTakeMs)');
        expect(callers[0]).toContain("const sourceTakeMs = fixtureKey === 'focus_points_partial_tts' ? 60_000 : Math.round(watchSeconds * 1000);");
        // PO 2026-12-25: long enough to watch every fully made point for 20 s, and never shorter than before.
        expect(callers[0]).toContain('const watchSeconds = Math.max(fixture.entry.speechSeconds + 4, ');
        expect(callers[0]).toContain('[w[1] + LIVE_MARKER_WATCH_SECONDS]');
        // Live marks are watched until Stop is due, never closed early: a correct green at 35 s of J3.b's 60 s take must be seen.
        expect(callers[0]).toContain('const until = (firstCueOnce ? playback!.hi : startedAt) + sourceTakeMs;');
        expect(callers[0]).toContain('...(cueAligned ? { replayFromSec: fixture.entry.speechSeconds + fixture.entry.trailingSilenceSeconds } : {}),');
        const frozen = callers[0].indexOf('await freezeMarkerObserver(page, armed.token)');
        const extended = callers[0].indexOf('await page.waitForTimeout(Math.max(0, startedAt + sourceTakeMs - Date.now()))');
        const stopped = callers[0].indexOf('await stopMonitoredTake(page, firstMonitor, () => confirmBenchmarkStopped(page, suite, 180_000))', extended); // #1897: the first take's atomic Stop
        expect(frozen).toBeGreaterThan(0);
        expect(extended).toBeGreaterThan(frozen);
        expect(stopped).toBeGreaterThan(extended);
        expect(callers[0].slice(extended, stopped)).not.toMatch(/sampleFocusRail|markerWindow.record|armMarkerObserver/);
        // Minimum speech in an arbitrary-phase looping window, uniform-rate sizing only.
        // Partial needs a second loop: a 42 s window cannot provide 75 scripted words.
        const minWords = (ms: number, loop: number, speech: number, words: number) => {
            const seconds = ms / 1000;
            const heard = Math.floor(seconds / loop) * speech + Math.max(0, seconds % loop - (loop - speech));
            return Math.floor(heard * words / speech);
        };
        expect(minWords(42_000, 37.01, 21.96, 60)).toBeLessThan(PROGRESS_ELIGIBILITY.MIN_WORD_COUNT);
        for (const [ms, loop, speech, words] of [[partial, 37.01, 21.96, 60], [60_000, 37.01, 21.96, 60], [full, 61.21, 46.17, 129], [50_200, 61.21, 46.17, 129]]) {
            expect(saveTakeDuration(ms)).toBe(ms);
            expect(ms / 1000).toBeGreaterThanOrEqual(PROGRESS_ELIGIBILITY.MIN_DURATION_SECONDS);
            expect(minWords(ms, loop, speech, words)).toBeGreaterThanOrEqual(PROGRESS_ELIGIBILITY.MIN_WORD_COUNT);
        }
        expect(callers[1]).toMatch(/saveTakeMs = OPEN_MIC_COMPARABLE_SAVE_TAKE_MS;/);
        // the budget is stated as unproven, not claimed
        expect(readFileSync(path.join(ROOT, 'tests/live/helpers/rwtJourney.ts'), 'utf8')).toMatch(/Time budget: NOT proven here/);
    });
    it('the distinct-coaching comparison keeps its equal-count HOLD (a shorter take is not assumed to differ)', () => {
        const pair = { well: 'w', next: 'n' };
        expect(takesDifferVerdict(pair, { well: 'w2', next: 'n2' }, false).status).toBe('HOLD');
        expect(takesDifferVerdict(pair, { well: 'w2', next: 'n2' }, null).status).toBe('HOLD');
    });
});

/** A scripted evaluation reader: records the filters, answers per mode. */
const reader = (mode: 'row' | 'none' | 'error' | 'reject' | 'hang', row: Record<string, unknown> = {}) => {
    const filters: [string, string][] = [];
    const db: EvalReader = {
        from: () => ({
            select: () => {
                const q = {
                    eq: (k: string, v: string) => { filters.push([k, v]); return q; },
                    maybeSingle: () => (mode === 'reject' ? Promise.reject(new Error('net'))
                        : mode === 'hang' ? new Promise<never>(() => undefined)
                            : Promise.resolve(mode === 'error' ? { data: null, error: { code: 'PGRST116' } }
                                : { data: mode === 'none' ? null : { session_id: A, user_id: U, formula_version: F, eligible: false, exclusion_reasons: ['too_short'], ...row }, error: null })),
                };
                return q;
            },
        }),
    };
    return { db, filters };
};
const readOf = (r: ReturnType<typeof reader>, timeoutMs?: number) => readRepeatEligibility(r.db, { sessionId: A, userId: U, formulaVersion: F, timeoutMs });

describe('the repeat-eligibility read is bounded, fail-closed and bound to (session, owner, formula version)', () => {
    it('filters on exactly the session, owner and formula version', async () => {
        const r = reader('row');
        expect(await readOf(r)).toEqual({ state: 'observed', eligible: false, exclusionReasons: ['too_short'] });
        expect(r.filters).toEqual([['session_id', A], ['user_id', U], ['formula_version', F]]);
    });
    it('no row is `absent` (missing/pending), never ineligible; an error (e.g. multiple versions) or rejection is `unread`', async () => {
        expect(await readOf(reader('none'))).toEqual({ state: 'absent' });
        expect(await readOf(reader('error'))).toEqual({ state: 'unread' });
        expect(await readOf(reader('reject'))).toEqual({ state: 'unread' });
    });
    it('a read that never settles times out to `unread` within its bound', async () => {
        const started = Date.now();
        expect(await readOf(reader('hang'), 25)).toEqual({ state: 'unread' });
        expect(Date.now() - started).toBeLessThan(2_000);
    });
    it('a returned row for another session, owner or formula version, or with malformed fields, is `contradictory`', async () => {
        for (const row of [{ session_id: 'other' }, { user_id: 'other' }, { formula_version: 'clarity_v2' }, { eligible: 'no' }, { exclusion_reasons: 'too_short' }]) {
            expect(await readOf(reader('row', row))).toEqual({ state: 'contradictory' });
        }
    });
});

describe('eligibility evidence: closed codes only, consistency enforced', () => {
    const obs = (eligible: boolean, codes: unknown[]): RepeatEligibility => ({ state: 'observed', eligible, exclusionReasons: codes });
    it('the closed list matches the product ExclusionReason union exactly (drift control)', () => {
        const src = readFileSync(path.join(ROOT, 'frontend/src/services/progress/buildProgressEvaluation.ts'), 'utf8');
        const union = /export type ExclusionReason =([\s\S]*?);/.exec(src)![1];
        expect([...union.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort()).toEqual([...PROGRESS_EXCLUSION_REASONS].sort());
    });
    it('observed codes are reported sorted; unknown, duplicate or inconsistent values become `contradictory` and never escape', () => {
        expect(repeatEligibilityEvidence(obs(false, ['too_short', 'too_few_words']))).toEqual({ repeatEligibility: 'ineligible', repeatExclusions: 'too_few_words,too_short' });
        expect(repeatEligibilityEvidence(obs(true, []))).toEqual({ repeatEligibility: 'eligible', repeatExclusions: '' });
        for (const bad of [obs(false, ['made_up']), obs(false, ['too_short', 'too_short']), obs(true, ['too_short']), obs(false, []), obs(false, [7])]) {
            const ev = repeatEligibilityEvidence(bad);
            expect(ev).toEqual({ repeatEligibility: 'contradictory', repeatExclusions: null });
            expect(JSON.stringify(ev)).not.toContain('made_up');
        }
        for (const state of ['absent', 'unread', 'contradictory'] as const) expect(repeatEligibilityEvidence({ state })).toEqual({ repeatEligibility: state, repeatExclusions: null });
    });
});

const rowsOf = (r: Parameters<typeof numericComparisonRow>[1], e?: RepeatEligibility, ms?: number) => {
    const rows: { verdict: string; evidence?: Record<string, unknown> }[] = [];
    numericComparisonRow({ row: (_s: string, verdict: string, _d: string, evidence?: Record<string, unknown>) => { rows.push({ verdict, evidence }); } } as never, r, e, ms);
    return rows;
};

describe('the numeric row: the adapter alone sets the verdict; diagnostics cannot be overwritten', () => {
    it('the run shape (non-comparable repeat) stays HOLD and carries the observed eligibility and take duration', () => {
        expect(rowsOf({ result: 'NOT RUN', facts: { reason: 'completed-comparable-repeat-unavailable' } },
            { state: 'observed', eligible: false, exclusionReasons: ['too_short', 'too_few_words'] }, 7_000)[0])
            .toMatchObject({ verdict: 'HOLD', evidence: { reason: 'completed-comparable-repeat-unavailable', repeatEligibility: 'ineligible', repeatExclusions: 'too_few_words,too_short', saveTakeSeconds: 7 } });
    });
    it('eligibility never upgrades or downgrades: PASS/FAIL/HOLD are the adapter\'s, whatever the diagnostic says', () => {
        const eligible: RepeatEligibility = { state: 'observed', eligible: true, exclusionReasons: [] };
        expect(rowsOf({ result: 'PASS', facts: { reason: 'persisted-original-to-linked-repeat-values-match' } }, { state: 'unread' })[0].verdict).toBe('PASS');
        expect(rowsOf({ result: 'FAIL', facts: { reason: 'wrong-source-session-route' } }, eligible)[0].verdict).toBe('FAIL');
        expect(rowsOf({ result: 'NOT RUN', facts: { reason: 'x' } }, eligible)[0].verdict).toBe('HOLD');
        expect(rowsOf(null, eligible)[0]).toMatchObject({ verdict: 'HOLD', evidence: { reason: 'not-observed', repeatEligibility: 'eligible' } });
    });
    it('an adapter fact cannot overwrite a diagnostic key; callers passing no diagnostics keep the old evidence shape', () => {
        const [row] = rowsOf({ result: 'NOT RUN', facts: { reason: 'x', repeatEligibility: true, saveTakeSeconds: true, exactPersistedValues: false } }, { state: 'absent' }, 42_000);
        expect(row.evidence).toMatchObject({ repeatEligibility: 'absent', saveTakeSeconds: 42, exactPersistedValues: false });
        expect(Object.keys(rowsOf({ result: 'NOT RUN', facts: { reason: 'x' } })[0].evidence ?? {})).toEqual(['reason']);
    });
});

describe('J3.a: only a pair proven not comparable may leave the number check out', () => {
    const yes: RepeatEligibility = { state: 'observed', eligible: true, exclusionReasons: [] };
    const no: RepeatEligibility = { state: 'observed', eligible: false, exclusionReasons: ['no_clarity_evidence'] };
    const unread: RepeatEligibility[] = [{ state: 'absent' }, { state: 'unread' }, { state: 'contradictory' }, { state: 'observed', eligible: true, exclusionReasons: ['too_short'] },
        { state: 'observed', eligible: false, exclusionReasons: [] }, { state: 'observed', eligible: false, exclusionReasons: ['planted'] }];
    const differ = { result: 'NOT RUN' as const, facts: { reason: 'filler-methods-differ' } };
    it('a take saved as not comparable, or two known filler methods that differ, are the only reasons', () => {
        const cases: Array<[Parameters<typeof numericNotComparable>[0], string]> = [[{ first: no, repeat: yes }, 'first-take-not-comparable'],
            [{ first: yes, repeat: no }, 'repeat-not-comparable'], [{ first: yes, repeat: yes, result: differ }, 'filler-methods-differ']];
        for (const [o, reason] of cases) expect([o, numericNotComparable(o)]).toEqual([o, reason]);
        expect(cases.map(([, r]) => r)).toEqual([...NUMERIC_NOT_COMPARABLE]);
    });
    it('CASUALTY: an unread or contradictory evaluation, a missing or doubled link and every other answer of the check are never a reason', () => {
        for (const e of unread) for (const o of [{ first: e, repeat: yes }, { first: yes, repeat: e }, { first: e, repeat: e, result: differ }]) expect([o, numericNotComparable(o)]).toEqual([o, null]);
        for (const result of [null, { result: 'PASS' }, { result: 'FAIL', facts: { reason: 'filler-methods-differ' } }, ...['source-comparison-evidence-unavailable', 'repeat-not-linked', 'repeat-link-unread',
            'linked-attempt-unavailable', 'numeric-panel-not-settled'].map((reason) => ({ result: 'NOT RUN', facts: { reason } }))] as NumericResult[]) {
            expect([result, numericNotComparable({ first: yes, repeat: yes, result })]).toEqual([result, null]);
        }
    });
    it('each of those holds the row by name', () => {
        const hold = (over: Partial<Parameters<typeof numericHoldReason>[0]>) => numericHoldReason({ first: yes, repeat: yes, bound: 1, ...over });
        expect(hold({})).toBeNull();
        for (const e of unread) expect([e, hold({ first: e }), hold({ repeat: e })]).toEqual([e, 'first-take-evaluation-unread', 'repeat-evaluation-unread']);
        expect([null, 0, 2].map((bound) => hold({ bound }))).toEqual(['repeat-link-unread', 'repeat-not-linked', 'repeat-linked-more-than-once']);
        for (const reason of ['first-take-evaluation-unread', 'repeat-evaluation-unread', 'repeat-link-unread', 'repeat-not-linked', 'repeat-linked-more-than-once'])
            expect(rowsOf({ result: 'NOT RUN', facts: { reason } }, yes)[0]).toMatchObject({ verdict: 'HOLD', evidence: { reason } });
    });
    const NUMERIC = 'saved and displayed comparison numbers match';
    const row = (step: string) => ({ step, verdict: 'PASS' as const, detail: '' });
    const errors = (meta: Record<string, unknown>, steps: string[], suite = 'focus-points-session') => j3aNumericErrors({ suite, meta, rows: steps.map(row) }).length;
    it('a receipt that reached the check carries exactly one of the row and a listed reason', () => {
        expect([...J3A_NUMERIC_NOT_COMPARABLE]).toEqual([...NUMERIC_NOT_COMPARABLE]);
        const entered = { numericEntered: true }, reason = { ...entered, numericNotComparable: 'repeat-not-comparable' };
        expect([errors(entered, [NUMERIC]), errors(reason, [])]).toEqual([0, 0]);
        expect([errors(entered, []), errors(entered, [NUMERIC, NUMERIC]), errors(reason, [NUMERIC])]).toEqual([1, 1, 1]);
        for (const bad of ['planted', null, '', 'repeat-not-linked', 'repeat-link-unread', 'first-take-evaluation-unread', 'saved-comparison-unavailable']) expect([bad, errors({ ...entered, numericNotComparable: bad }, [])]).toEqual([bad, 1]);
        expect(errors({}, [], 'focus-points-partial')).toBe(0); // J3.b's row is a required product row
    });
    it('neither is owed only by a selected run whose receipt proves it ended before the check', () => {
        const journey = readFileSync(path.join(ROOT, 'tests/live/helpers/rwtFocusPointsJourney.ts'), 'utf8');
        const stops = [...journey.matchAll(/stopAtCheckpoint\(receipt, '((?:[^'\\]|\\.)*)'\);/g)].map((m) => m[1].replace(/\\'/g, "'")).filter((s) => !s.startsWith('J3.b'));
        expect(stops.slice(0, J3A_STOPS_BEFORE_NUMERIC.length)).toEqual([...J3A_STOPS_BEFORE_NUMERIC]);
        expect(journey.match(/receipt\.meta\.numericEntered = (\w+);/g)).toEqual(['receipt.meta.numericEntered = false;', 'receipt.meta.numericEntered = true;']);
        expect(journey.indexOf('numericEntered = false')).toBeLessThan(journey.indexOf('stopAtCheckpoint(receipt,'));
        const saved = 'saved exactly once', stopped = { numericEntered: false, checkpointStoppedBefore: J3A_STOPS_BEFORE_NUMERIC[2] };
        for (const checkpointStoppedBefore of J3A_STOPS_BEFORE_NUMERIC) expect(errors({ ...stopped, checkpointStoppedBefore }, [saved])).toBe(0);
        // The witness missing, untrue, unknown or contradicted: the row or the reason is owed again.
        for (const meta of [{}, { numericEntered: false }, { ...stopped, numericEntered: true }, { ...stopped, numericEntered: 'false' }, { checkpointStoppedBefore: stopped.checkpointStoppedBefore },
            { ...stopped, checkpointStoppedBefore: stops[3] }, { ...stopped, checkpointStoppedBefore: 'planted' }, { ...stopped, numericNotComparable: 'repeat-not-comparable' }]) expect([meta, errors(meta, [saved])]).toEqual([meta, 1]);
        for (const steps of [[], [saved, saved], [saved, 'take after switching products is clean'], [saved, 'Focus New Set'], [saved, 'Focus Edit'], [saved, SHORT_TAKE_ROW]]) expect([steps, errors(stopped, steps)]).toEqual([steps, 1]);
    });
});
