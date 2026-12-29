import { describe, expect, it } from 'vitest';
import {
    calculateCoreSessionMetrics,
    getWpmLabel,
    getSessionAnalysisMetrics,
    getFillerExplanation,
    getClarityExplanation,
    isUsableFillerCounts,
    validatedFillerTotal,
    normalizeFillerCounts,
    FILLER_TRANSCRIPT_DISCLOSURE,
    selectReviewFillerSnapshot,
} from '../sessionAnalysis';
import { countFillerWords } from '@/utils/fillerWordUtils';
import { fillerEvidenceKind } from '@/contracts/fillerEvidence';
import type { PracticeSession } from '@/types/session';
import type { FillerCounts } from '@/utils/fillerWordUtils';

describe('sessionAnalysis metric truth', () => {
    it('counts the TRUE-filler tier as the headline; the per-word breakdown still shows every tracked word (#1231)', () => {
        const metrics = calculateCoreSessionMetrics({
            transcript: 'Um I think uh this is like a useful test',
            durationSeconds: 30,
        });

        expect(metrics.wordCount).toBe(10);
        // Headline = true fillers only: um(1) + uh(1) = 2. "like" is a discourse marker, excluded by default.
        expect(metrics.fillerCount).toBe(2);
        // CONTRACT CORRECTED: the canonical scalar now EQUALS the coachable total the user is shown (2).
        // It previously carried the comprehensive all-tier count (3), so the canonical object and the
        // rendered review disagreed and internal consumers reported a number the user never saw.
        expect(metrics.fillerData.total.count).toBe(2);
        expect(metrics.fillerData.total.count).toBe(metrics.fillerCount);
        // The per-key breakdown is still COMPREHENSIVE — chips and re-tiering depend on it.
        expect(metrics.fillerData.like.count).toBe(1);
        expect(metrics.fillerExplanation).toContain('This is likely noticeable; pause before restarting a thought');
        expect(metrics.clarityExplanation).toContain('Replace the next one with a brief pause');
    });

    it('opting in counts discourse markers toward the headline too (#1231)', () => {
        const metrics = calculateCoreSessionMetrics({
            transcript: 'Um I think uh this is like a useful test',
            durationSeconds: 30,
            includeDiscourseMarkers: true,
        });
        // um(1) + uh(1) + like(1) = 3 with discourse markers opted in.
        expect(metrics.fillerCount).toBe(3);
    });

    // #894: every count-bearing filler explanation carries the transcript-derived disclosure, so the metric
    // is presented as an honest lower bound (STT engines can omit a spoken filler upstream). It is NOT added
    // to the "no transcript captured" / "too little speech" cases, where no count is presented.
    describe('#894: transcript-derived disclosure on count-bearing explanations', () => {
        it('appends the disclosure when a count IS presented (fillers detected)', () => {
            expect(getFillerExplanation(3, 100)).toContain(FILLER_TRANSCRIPT_DISCLOSURE);
        });
        it('appends the disclosure to the honest zero ("none detected" may still be an under-count)', () => {
            expect(getFillerExplanation(0, 100)).toContain(FILLER_TRANSCRIPT_DISCLOSURE);
        });
        it('does NOT append the disclosure when no transcript was captured', () => {
            expect(getFillerExplanation(0, 0)).not.toContain(FILLER_TRANSCRIPT_DISCLOSURE);
        });
        it('does NOT append the disclosure when there is too little speech to verify', () => {
            // wordCount < MIN_RELIABLE_SCORING_WORDS (3) → the "too little speech" branch, which presents no count.
            expect(getFillerExplanation(0, 2)).not.toContain(FILLER_TRANSCRIPT_DISCLOSURE);
        });

        // The adjacent Clear Delivery card renders getClarityExplanation, which ALSO cites the filler count in
        // its filler-dependent branches. Those must carry the same disclosure so the count is never presented
        // as exact on one card while caveated on the other.
        it('clarity: appends the disclosure when the explanation cites a non-zero filler count', () => {
            expect(getClarityExplanation({ wordCount: 100, fillerCount: 3, errorCount: 0, wpm: 130 }))
                .toContain(FILLER_TRANSCRIPT_DISCLOSURE);
        });
        it('clarity: appends the disclosure to the "no filler words detected" branch', () => {
            expect(getClarityExplanation({ wordCount: 100, fillerCount: 0, errorCount: 0, wpm: 130 }))
                .toContain(FILLER_TRANSCRIPT_DISCLOSURE);
        });
        it('clarity: does NOT append the disclosure to non-filler branches (inaudible speech)', () => {
            expect(getClarityExplanation({ wordCount: 100, fillerCount: 0, errorCount: 2, wpm: 130 }))
                .not.toContain(FILLER_TRANSCRIPT_DISCLOSURE);
        });
    });

    it('STT-P1: re-counts respelled fillers ("Umm") from the final transcript when no live fillerData is supplied', () => {
        // The save/score path (SpeechRuntimeController) now omits the live store.fillerData so the
        // persisted count is derived from the authoritative final transcript. A saved "Umm" must
        // therefore count as a user-perceived "um" (regex normalizes umm/ummm/uhm -> um), not um:0.
        const metrics = calculateCoreSessionMetrics({
            transcript: 'Umm, basically we should ship it.',
            durationSeconds: 20,
        });

        expect(metrics.fillerData.um.count).toBe(1);
        expect(metrics.fillerCount).toBeGreaterThanOrEqual(1);
    });

    it('does not report perfect clarity for missing speech', () => {
        const metrics = calculateCoreSessionMetrics({
            transcript: '',
            durationSeconds: 60,
        });

        expect(metrics.clarityScore).toBe(0);
        expect(metrics.isClarityScorable).toBe(false);
        expect(metrics.clarityLabel).toBe('Not enough reliable speech to score');
        expect(metrics.clarityExplanation).toBe('No transcript was captured, so clarity cannot be scored yet.');
        expect(metrics.fillerExplanation).toBe('No transcript was captured, so filler words cannot be verified yet.');
    });

    it('does not score a one-word partial transcript as great clarity for a saved session', () => {
        const metrics = calculateCoreSessionMetrics({
            transcript: 'Well',
            durationSeconds: 15,
        });

        expect(metrics.wordCount).toBe(1);
        expect(metrics.isClarityScorable).toBe(false);
        expect(metrics.clarityLabel).toBe('Not enough reliable speech to score');
        expect(metrics.clarityExplanation).toMatch(/too little captured speech/i);
        expect(metrics.fillerExplanation).toMatch(/too little captured speech/i);
    });

    it('never reports low or missing WPM as optimal', () => {
        expect(getWpmLabel(0)).toBe('Not Measured');
        expect(getWpmLabel(20)).toBe('Too Slow');
        expect(getWpmLabel(124)).toBe('Too Slow');
        expect(getWpmLabel(128)).toBe('Near Target');
        expect(getWpmLabel(156)).toBe('Too Fast');
        expect(getWpmLabel(140)).toBe('Optimal Range');
    });

    it('uses supplied live filler counts when they exceed final transcript text', () => {
        const metrics = calculateCoreSessionMetrics({
            transcript: 'This final transcript dropped the filler words',
            durationSeconds: 30,
            fillerData: { um: 2 },
        });

        expect(metrics.fillerCount).toBe(2);
        expect(metrics.fillerData.total.count).toBe(2);
        expect(metrics.clarityScore).toBeLessThan(100);
    });

    it('#1306: a MEASURED zero ({}) filler map reads as 0 (never inflated — there is no transcript to recount)', () => {
        // A measured `{}` is a genuine zero. There is no transcript, so it can never be "repaired up" from text.
        const session = {
            id: 'session-1', user_id: 'user-1', created_at: '2026-05-21T12:00:00.000Z',
            title: 'Truth check', duration: 60, total_words: 8,
            filler_counts: {}, // measured zero
            clarity_score: null, wpm: null,
        } as unknown as PracticeSession;

        const metrics = getSessionAnalysisMetrics(session);

        expect(metrics.fillerCount).toBeNull();        // #1472: an empty map over saved words is unobservable — never a "0 fillers" headline
        expect(metrics.fillerData.total.count).toBe(0);
        expect(metrics.wpm).toBe(8);                   // wpm from stored total_words (8 words / 1 min)
    });

    it('#1306: NO transcript recount — an absent (NULL) filler map is UNAVAILABLE (null), never re-derived or shown as 0', () => {
        // There is no transcript to recount. An unmeasured (null) filler map yields an UNAVAILABLE headline —
        // never a fabricated "0 fillers".
        const session = {
            id: 'session-2', user_id: 'user-1', created_at: '2026-05-21T12:00:00.000Z',
            title: 'No recount', duration: 60,
            filler_counts: undefined, // not measured
            clarity_score: null, wpm: null,
        } as unknown as PracticeSession;

        expect(getSessionAnalysisMetrics(session).fillerCount).toBeNull();
    });

    it('turns Cloud-quality transcript evidence into plain-language coaching (#1231: discourse-only is not penalised by default)', () => {
        // This sentence's only "fillers" are discourse markers ("like", "basically") — legitimate speech.
        const metrics = calculateCoreSessionMetrics({
            transcript: 'The stale smell of old beer, like, lingers, basically, a dash of pepper spoils beef stew. Well, the swan dive was far short of perfect.',
            durationSeconds: 26.194,
        });

        expect(metrics.wordCount).toBe(25);
        // Default headline = 0 true fillers: discourse markers are not counted, so the user is NOT told they
        // filled when they merely used "like"/"basically". Coaching pivots to the real issue — very slow pace.
        expect(metrics.fillerCount).toBe(0);
        expect(metrics.wpm).toBe(57);
        expect(metrics.wpmExplanation).toContain('very slow for most listeners');
        expect(metrics.clarityExplanation).toContain('Slow pacing is lowering the score');

        // With the opt-in, the same two discourse markers DO count toward the headline.
        const optedIn = calculateCoreSessionMetrics({
            transcript: 'The stale smell of old beer, like, lingers, basically, a dash of pepper spoils beef stew. Well, the swan dive was far short of perfect.',
            durationSeconds: 26.194,
            includeDiscourseMarkers: true,
        });
        expect(optedIn.fillerCount).toBe(2);
        expect(optedIn.fillerExplanation).toContain('Pick one repeat filler to replace with silence next time');
    });

    it('explains clean transcripts as a next-step coaching opportunity instead of a bare score', () => {
        const metrics = calculateCoreSessionMetrics({
            transcript: 'This answer is clear direct and easy for the audience to follow without filler words today',
            durationSeconds: 7,
        });

        expect(metrics.fillerCount).toBe(0);
        expect(metrics.fillerExplanation).toContain('Keep using silence as your reset');
        expect(metrics.clarityExplanation).toContain('Focus the next run on pacing and emphasis');
    });
});

describe('Live filler SSOT — live count is canonical, recount is diagnostic/fallback', () => {
    // #1: live um:3 vs transcript recount um:1 → the SAVED filler metric follows the live snapshot (3).
    it('save path: supplied live snapshot wins over a lower transcript recount', () => {
        const liveSnapshot = { total: { count: 3, color: '' }, um: { count: 3, color: '' } };
        const metrics = calculateCoreSessionMetrics({
            transcript: 'um only one here', // recount would see um:1
            durationSeconds: 20,
            fillerData: liveSnapshot,
        });
        expect(metrics.fillerCount).toBe(3);
        expect(metrics.fillerData.um.count).toBe(3);
    });

    // #2 + #5: live zero vs transcript-with-fillers → count stays 0, and clarity uses that canonical 0.
    it('save path: a valid live zero stays zero (and clarity consumes the canonical count)', () => {
        const zeroWithFillersInText = calculateCoreSessionMetrics({
            transcript: 'um uh like so basically the words are here for scoring reliably now',
            durationSeconds: 20,
            fillerData: { total: { count: 0, color: '' } }, // canonical live zero
        });
        const recountBaseline = calculateCoreSessionMetrics({
            transcript: 'um uh like so basically the words are here for scoring reliably now',
            durationSeconds: 20, // no fillerData → recount sees the fillers
        });
        expect(zeroWithFillersInText.fillerCount).toBe(0);
        expect(recountBaseline.fillerCount).toBeGreaterThan(0);
        // Clarity reflects the canonical 0 fillers, i.e. it is NOT penalized like the recount path.
        expect(zeroWithFillersInText.clarityScore).toBeGreaterThanOrEqual(recountBaseline.clarityScore);
    });

    // #1306: the stored flat filler_counts is the ONLY source — there is no transcript to recount from.
    it('analytics: the stored filler_counts is authoritative (no transcript recount can inflate it)', () => {
        const session = {
            id: 's', user_id: 'u', created_at: '', title: 't', duration: 60,
            filler_counts: { um: 1 }, // measured: one um
            clarity_score: null, wpm: null,
        } as unknown as PracticeSession;
        const metrics = getSessionAnalysisMetrics(session);
        expect(metrics.fillerCount).toBe(1);
    });

    // #1306: the FOUR filler evidence states are honestly distinguished at the READ boundary — NEVER collapsed
    // into 0, and NEVER recounted from a (non-existent) transcript.
    it('analytics: null/invalid = UNAVAILABLE (null); {} = measured zero (0); nonempty = measured total', () => {
        const base = { id: 's', user_id: 'u', created_at: '', title: 't', duration: 60, clarity_score: null, wpm: null };
        const read = (persisted: unknown) => getSessionAnalysisMetrics({ ...base, filler_counts: persisted } as unknown as PracticeSession).fillerCount;
        // NOT measured / invalid → null (unavailable), never a fabricated 0 "zero fillers".
        expect(read(null)).toBeNull();
        expect(read(undefined)).toBeNull();
        expect(read({ um: -1 })).toBeNull();          // invalid value → unavailable
        expect(read({ 'a prose key': 3 })).toBeNull(); // invalid key → unavailable
        // Measured → a number (0 for `{}`), never a recount.
        expect(read({})).toBeNull();                   // #1472: `{}` alone is not a measured zero (no saved word count → unavailable)
        expect(read({ um: 4 })).toBe(4);               // measured counts
    });

    // #8: no transcript/raw-custom text is embedded in the canonical filler data structure.
    it('canonical filler data carries no transcript text', () => {
        const metrics = calculateCoreSessionMetrics({
            transcript: 'honestly this is honestly the plan um so',
            durationSeconds: 20,
            fillerData: { total: { count: 2, color: '' }, um: { count: 1, color: '' }, so: { count: 1, color: '' } },
        });
        const json = JSON.stringify(metrics.fillerData);
        expect(json).not.toContain('honestly');
        expect(json).not.toContain('the plan');
    });
});

describe('isUsableFillerCounts — valid-zero is usable; only absent/malformed is not', () => {
    it('valid zero (total:0) is usable', () => { expect(isUsableFillerCounts({ total: { count: 0, color: '' } })).toBe(true); });
    it('zero entry without total is usable', () => { expect(isUsableFillerCounts({ um: { count: 0, color: '' } } as never)).toBe(true); });
    it('nonzero counts are usable', () => { expect(isUsableFillerCounts({ total: { count: 3, color: '' } })).toBe(true); });
    it('#1306: null / undefined are NOT usable (not measured); but {} IS usable (a measured zero)', () => {
        expect(isUsableFillerCounts(null)).toBe(false);      // not measured
        expect(isUsableFillerCounts(undefined)).toBe(false); // not measured
        expect(isUsableFillerCounts({})).toBe(true);         // measured zero — must count, not excluded
    });
    it('malformed (non-numeric total, no numeric entry) is NOT usable', () => {
        expect(isUsableFillerCounts({ total: { count: 'x' } } as never)).toBe(false);
    });
    it('#1131 round-4 (#3): an ARRAY or SCALAR filler_words is NOT usable — fail closed, never treated as an object map', () => {
        // typeof [] === 'object', so an array would otherwise be iterated by index. Scalars carry no counts.
        expect(isUsableFillerCounts([{ count: 2 }] as never)).toBe(false);
        expect(validatedFillerTotal([{ count: 2 }] as never)).toBeNull();
        expect(isUsableFillerCounts(5 as never)).toBe(false);
        expect(validatedFillerTotal(5 as never)).toBeNull();
        expect(validatedFillerTotal('x' as never)).toBeNull();
    });
    it('#1131 (#31): a finite but INVALID total (fractional / negative) is NOT usable — never coerced to zero', () => {
        // Previously these were "usable" (Number.isFinite) then getFillerTotal coerced them to a confident 0.
        expect(isUsableFillerCounts({ total: { count: 2.5 } } as never)).toBe(false);
        expect(isUsableFillerCounts({ total: { count: -1 } } as never)).toBe(false);
        // …and validatedFillerTotal returns null for them (the aligned predicate), not 0.
        expect(validatedFillerTotal({ total: { count: 2.5 } } as never)).toBeNull();
        expect(validatedFillerTotal({ total: { count: -1 } } as never)).toBeNull();
        // A genuine zero total remains usable and authoritative.
        expect(isUsableFillerCounts({ total: { count: 0, color: '' } })).toBe(true);
        expect(validatedFillerTotal({ total: { count: 0, color: '' } })).toBe(0);
    });
});

describe('normalizeFillerCounts — accepted canonical filler data ALWAYS exposes total.count', () => {
    it('adds total.count = sum of non-total entries when total is missing (detail-only object)', () => {
        const out = normalizeFillerCounts({ um: { count: 1, color: '' } } as FillerCounts);
        expect(out.total.count).toBe(1);
        expect(out.um.count).toBe(1);
    });
    it('sums multiple entries into total.count', () => {
        const out = normalizeFillerCounts({ um: { count: 3, color: '' }, so: { count: 2, color: '' } } as FillerCounts);
        expect(out.total.count).toBe(5);
    });
    it('#1306: total.count is ALWAYS the validated sum of entries (an inconsistent stored total is not trusted)', () => {
        // Input claims total 4 but its only entry is um:9. The normalized total is the recomputed sum (9),
        // never a blindly-trusted, inconsistent stored total.
        const input = { total: { count: 4, color: '' }, um: { count: 9, color: '' } } as FillerCounts;
        expect(normalizeFillerCounts(input).total.count).toBe(9);
        expect(normalizeFillerCounts(input).um.count).toBe(9);
    });
    it('empty object gets total.count 0', () => {
        expect(normalizeFillerCounts({} as FillerCounts).total.count).toBe(0);
    });

    it('SAVE edge case: a detail-only live snapshot does NOT crash and exposes total.count', () => {
        // calculateCoreSessionMetrics is the single point where canonical filler data is accepted for save.
        const metrics = calculateCoreSessionMetrics({
            transcript: 'the plan is ready for the board',
            durationSeconds: 20,
            fillerData: { um: { count: 1, color: '' } } as FillerCounts, // detail-only, NO total
        });
        // Controller reads fillerWords.total.count at ANALYSIS_COMPLETE — must not throw.
        expect(() => metrics.fillerData.total.count).not.toThrow();
        expect(metrics.fillerData.total.count).toBe(1);
        expect(metrics.fillerCount).toBe(1);
    });
});

describe('metrics-duration: pace uses the persisted RECORDING duration, not finalize-inflated wall-clock', () => {
    // Companion to the SpeechRuntimeController fix: the controller now persists session.duration as
    // the spoken recording length (Stop − Start), excluding the post-Stop finalize decode. This
    // proves the analysis/detail layer divides pace by that persisted duration, so the correct value
    // reaches the user. 750 words over a real 5:00 take = 150 WPM (top of the 130–150 target band).
    const base = {
        id: 's-dur', user_id: 'u', created_at: '2026-07-13T12:00:00.000Z', updated_at: '2026-07-13T12:00:00.000Z',
        title: '5-min take', total_words: 750, transcript: 'point one point two point three',
        filler_words: { total: { count: 0 } }, clarity_score: null, wpm: null,
    };

    it('a 5:00 recording (duration=300) yields 150 WPM — the correct pace', () => {
        const session = { ...base, duration: 300 } as unknown as PracticeSession;
        const metrics = getSessionAnalysisMetrics(session);
        expect(metrics.wordCount).toBe(750);
        expect(metrics.wpm).toBe(150); // 750 words / 5.0 min
    });

    it('dividing by finalize-inflated duration (388s) would understate the SAME words to 116 WPM (the bug)', () => {
        // Guards the exact regression: a 5:00 take whose persisted duration folded in ~88s of finalize
        // shows ~116 WPM ("slow", below the 130 target) instead of 150 ("in target") — a ~23% miscue.
        const good = getSessionAnalysisMetrics({ ...base, duration: 300 } as unknown as PracticeSession).wpm;
        const buggy = getSessionAnalysisMetrics({ ...base, duration: 388 } as unknown as PracticeSession).wpm;
        expect(good).toBe(150);
        expect(buggy).toBe(116);
        expect(good).toBeGreaterThan(buggy);
        // Coaching impact: the recording duration keeps pace in the target band; the wall-clock drops it below.
        expect(good).toBeGreaterThanOrEqual(130);
        expect(buggy).toBeLessThan(130);
    });
});

// #1306 P1-4: UNAVAILABLE filler evidence (null) must produce NEUTRAL N/A copy — never a fabricated
// "no filler words were detected". A MEASURED empty map ({}) is a genuine zero and keeps the zero copy.
// #1472 (Browser PM 6102458581) — the saved headline gates on the count it CLAIMS (the tier), exactly like the live review.
describe('#1472 tier-aligned saved filler evidence', () => {
    const saved = (filler_counts: unknown, extra: Partial<PracticeSession> = {}) => ({
        id: 's', user_id: 'u', created_at: '2025-01-01T00:00:00Z', duration: 60, total_words: 190, filler_counts, ...extra,
    } as unknown as PracticeSession);

    it('CASUALTY: a discourse-only map ({ like: 2 }) with the default true-filler tier is NOT a clean zero', () => {
        const m = getSessionAnalysisMetrics(saved({ like: 2 }));
        expect(m.fillerCount).toBeNull();
        expect(m.fillerExplanation).not.toMatch(/no filler words were detected/i);
        expect(m.fillerExplanation).toMatch(/could not be verified/i);
        expect(m.clarityExplanation).not.toMatch(/no filler words/i);
    });
    it('CONTROL (opt-in): with discourse markers counted, the same map is an observed positive count', () => {
        expect(getSessionAnalysisMetrics(saved({ like: 2 }), { includeDiscourseMarkers: true }).fillerCount).toBe(2);
    });
    it('CONTROL (mixed): a positive true-filler count stays its truthful tier count', () => {
        expect(getSessionAnalysisMetrics(saved({ um: 1, like: 2 })).fillerCount).toBe(1);
        expect(getSessionAnalysisMetrics(saved({ um: 1, like: 2 }), { includeDiscourseMarkers: true }).fillerCount).toBe(3);
    });
    it('discourse-only with zero saved words is no speech (still no zero headline)', () => {
        expect(getSessionAnalysisMetrics(saved({ like: 2 }, { total_words: 0 })).fillerCount).toBeNull();
    });
});

describe('#1306 P1-4 — unavailable vs measured-zero filler copy', () => {
    const PLENTY = 50; // comfortably above MIN_RELIABLE_SCORING_WORDS

    it('getFillerExplanation(null): N/A copy, NEVER "No filler words were detected"', () => {
        const copy = getFillerExplanation(null, PLENTY);
        expect(copy).toMatch(/could not be verified/i);
        expect(copy).not.toMatch(/no filler words were detected/i);
    });

    it('getFillerExplanation(0): genuine measured-zero copy', () => {
        expect(getFillerExplanation(0, PLENTY)).toMatch(/no filler words were detected/i);
    });

    it('getClarityExplanation with null fillers does NOT assert "no filler words ... were detected"', () => {
        const copy = getClarityExplanation({ wordCount: PLENTY, fillerCount: null, errorCount: 0, wpm: 130 });
        expect(copy).not.toMatch(/no filler words or transcript errors were detected/i);
        expect(copy).toMatch(/wasn.t available|pacing/i);
    });

    it('getClarityExplanation with measured-zero fillers keeps the "no filler words ..." wording', () => {
        const copy = getClarityExplanation({ wordCount: PLENTY, fillerCount: 0, errorCount: 0, wpm: 130 });
        expect(copy).toMatch(/no filler words or transcript errors were detected/i);
    });

    it('reader: a NULL persisted filler_counts → fillerCount null + N/A explanation (no fabricated zero)', () => {
        const metrics = getSessionAnalysisMetrics({
            id: 's', user_id: 'u', created_at: '2025-01-01T00:00:00Z',
            duration: 60, total_words: PLENTY, filler_counts: null,
        } as unknown as PracticeSession);
        expect(metrics.fillerCount).toBeNull();
        expect(metrics.fillerExplanation).not.toMatch(/no filler words were detected/i);
        expect(metrics.fillerExplanation).toMatch(/could not be verified/i);
        expect(metrics.clarityExplanation).not.toMatch(/no filler words or transcript errors were detected/i);
    });

    it('CASUALTY #1472 reader: an empty map ({}) over saved words → fillerCount null + "could not be verified", never a clean claim', () => {
        const metrics = getSessionAnalysisMetrics({
            id: 's', user_id: 'u', created_at: '2025-01-01T00:00:00Z',
            duration: 60, total_words: PLENTY, filler_counts: {},
        } as unknown as PracticeSession);
        expect(metrics.fillerCount).toBeNull();
        expect(metrics.fillerExplanation).toMatch(/could not be verified/i);
        expect(metrics.fillerExplanation).not.toMatch(/no filler words were detected/i);
        expect(metrics.clarityExplanation).not.toMatch(/no filler words/i);
    });

    it('reader: clarity_score=NULL → NOT reconstructed; not scorable + neutral N/A copy (no performance claim)', () => {
        const metrics = getSessionAnalysisMetrics({
            id: 's', user_id: 'u', created_at: '2025-01-01T00:00:00Z',
            duration: 60, total_words: PLENTY, wpm: 200, filler_counts: {}, clarity_score: null,
        } as unknown as PracticeSession);
        expect(metrics.isClarityScorable).toBe(false);            // unavailable → not scorable
        expect(metrics.clarityLabel).toBe('Not scored');
        expect(metrics.clarityExplanation).toMatch(/wasn.t scored/i);
        // No fabricated performance claim (e.g. "fast pacing is lowering the score") from an absent score.
        expect(metrics.clarityExplanation).not.toMatch(/lowering the score|pacing is/i);
    });

    it('reader: valid stored clarity + UNAVAILABLE fillers → keeps stored score, invents no filler/transcript-error evidence', () => {
        const metrics = getSessionAnalysisMetrics({
            id: 's', user_id: 'u', created_at: '2025-01-01T00:00:00Z',
            duration: 60, total_words: PLENTY, wpm: 130, filler_counts: null, clarity_score: 82,
        } as unknown as PracticeSession);
        expect(metrics.clarityScore).toBe(82);                    // stored value preserved
        expect(metrics.isClarityScorable).toBe(true);
        // Must not claim "no filler words ... detected" nor "no transcript errors" (no transcript exists).
        expect(metrics.clarityExplanation).not.toMatch(/no filler words/i);
        expect(metrics.clarityExplanation).not.toMatch(/transcript errors/i);
    });

    it('reader: valid stored clarity + MEASURED-zero fillers → no "transcript errors" claim (reader has no transcript)', () => {
        const metrics = getSessionAnalysisMetrics({
            id: 's', user_id: 'u', created_at: '2025-01-01T00:00:00Z',
            duration: 60, total_words: PLENTY, wpm: 130, filler_counts: {}, clarity_score: 88,
        } as unknown as PracticeSession);
        expect(metrics.clarityScore).toBe(88);
        expect(metrics.clarityExplanation).not.toMatch(/transcript errors/i);
    });
});


describe('selectReviewFillerSnapshot (#1314 C3 — one validated snapshot)', () => {
    it('after-state uses the finalized snapshot and derives the total from its chip keys', () => {
        const snap = selectReviewFillerSnapshot({
            inAfter: true,
            finalizedFillerData: { um: { count: 2 }, like: { count: 1 }, total: { count: 9 } } as never,
            liveFillerData: {} as never,
        });
        expect(snap.available).toBe(true);
        expect(snap.total).toBe(2); // um(2) only — discourse "like" excluded; NOT the stale total.count(9)
        expect(Object.keys(snap.counts ?? {})).toEqual(['um']);
    });
    it('measured zero ({}) is available with total 0', () => {
        const snap = selectReviewFillerSnapshot({ inAfter: true, finalizedFillerData: {} as never, liveFillerData: null });
        expect(snap.available).toBe(true);
        expect(snap.total).toBe(0);
        expect(snap.counts).toEqual({});
        expect(snap.countRan).toBe(false); // an empty map cannot show that a count ran
    });
    it.each([
        ['live nested map', countFillerWords('We shipped the release on time.')],
        ['saved flat map', { um: 0, uh: 0, ah: 0, you_know: 0 }],
    ])('a count that ran and found none says so, although no zero survives as a chip (%s)', (_name, map) => {
        const snap = selectReviewFillerSnapshot({ inAfter: true, finalizedFillerData: map as never, liveFillerData: null });
        expect(snap).toMatchObject({ available: true, total: 0, countRan: true });
        expect(snap.counts).toEqual({});
        expect(fillerEvidenceKind({ available: snap.available, total: snap.total, words: 6, countRan: snap.countRan })).toBe('zero_detected');
    });
    it('null finalized snapshot is unavailable (no numeric claim) — no fallback to the live source', () => {
        const snap = selectReviewFillerSnapshot({
            inAfter: true, finalizedFillerData: null,
            liveFillerData: { um: { count: 5 } } as never,
        });
        expect(snap.available).toBe(false);
        expect(snap.counts).toBeNull();
        expect(snap.total).toBe(0);
    });
    it('before/live state selects the live snapshot', () => {
        const snap = selectReviewFillerSnapshot({
            inAfter: false, finalizedFillerData: { um: { count: 9 } } as never,
            liveFillerData: { uh: { count: 4 } } as never,
        });
        expect(snap.total).toBe(4);
        expect(Object.keys(snap.counts ?? {})).toEqual(['uh']);
    });
});
