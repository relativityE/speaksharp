/**
 * Nightly audit Dec 24 (M2, R1 "what I see is what was saved"; #8, #2, #39): the Open Mic review's own numbers against the saved
 * row, after the page has confirmed the save of THIS take. Pure, plus one self-contained in-page reader. No Playwright import.
 *
 * What a person sees after Stop (frontend/src/components/session):
 *   ThisRunCard.tsx  `this-run-card-pace`     "Pace (wpm) 92"         Math.round(the saved wpm) once the save is confirmed
 *                                                                     (savedTakeMetrics.ts resolveReviewPace / savedTakeDisplayedWpm)
 *                    `this-run-card-fillers`  "Fillers (at least) 7"  the counted fillers (#38: um, uh, ah, you know) of the saved map,
 *                                                                     when claimable (contracts/fillerEvidence.ts: > 0, or a 0
 *                                                                     the count itself wrote for every counted word); absent else
 *   RunShape.tsx     `run-shape-duration`     "00:49"                 formatTimer(the saved duration) (utils/sessionFormat.ts: floor, MM:SS)
 * Before the page confirms the save (html `data-session-persisted` = 'true' and `data-session-persisted-id` = this take) the card may
 * still show page-timer values, so nothing is judged then (HOLD). The PO's #8 case (92 saved, 81 shown) FAILs here.
 */

export const REVIEW_NUMBERS_ROW_J7 = "the recovered take's review shows its saved pace, fillers and length";

/** One read of the review, in the page. null fields: the element is absent. */
export interface ReviewNumbersRead {
    persisted: string | null; persistedId: string | null;
    pace: string | null; paceUnavailable: boolean;
    fillers: string | null;
    duration: string | null;
}

/**
 * Self-contained (page.evaluate serialises it): the save marker and the three shown values, as text. `doc` is the unit test's fake.
 * More than one element for a test id is read as the joined texts, so a duplicate never reads as one clean value.
 */
export function readReviewNumbersInPage(doc?: Pick<Document, 'querySelectorAll' | 'documentElement'>): ReviewNumbersRead {
    const d = doc ?? document;
    const text = (id: string): string | null => {
        const els = Array.from(d.querySelectorAll(`[data-testid="${id}"]`));
        if (els.length === 0) return null;
        return els.map((e) => (e.textContent ?? '').trim()).join(' | ');
    };
    const root = d.documentElement;
    return {
        persisted: root ? root.getAttribute('data-session-persisted') : null,
        persistedId: root ? root.getAttribute('data-session-persisted-id') : null,
        pace: text('this-run-card-pace'),
        paceUnavailable: d.querySelectorAll('[data-testid="this-run-card-pace-unavailable"]').length > 0,
        fillers: text('this-run-card-fillers'),
        duration: text('run-shape-duration'),
    };
}

const COUNTED = ['um', 'uh', 'ah', 'you_know'] as const;
const APPROVED = new Set(['um', 'uh', 'ah', 'like', 'you_know', 'so', 'actually', 'oh', 'i_mean', 'basically', 'literally', 'kind_of', 'sort_of']);
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 1_000_000;

/** utils/sessionFormat.ts formatTimer, restated: floor, zero-padded MM:SS. */
export function formatTimerOf(seconds: number): string {
    const s = Math.max(0, Math.floor(seconds));
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * What the review must show for a saved row (fresh account: no own words, discourse words not opted in). null = must not be shown.
 * The map is refused whole (fillerCounts.ts): any unapproved key, a `total`, or a malformed count makes the count unavailable.
 */
export function expectedReviewNumbers(row: { wpm?: unknown; duration?: unknown; filler_counts?: unknown }):
    { pace: string | null; fillers: string | null; duration: string | null } {
    const pace = typeof row.wpm === 'number' && Number.isFinite(row.wpm) ? String(Math.round(row.wpm)) : null;
    const map = row.filler_counts;
    let counted: number | null = null;
    if (map !== null && typeof map === 'object' && !Array.isArray(map)
        && Object.entries(map as Record<string, unknown>).every(([k, v]) => APPROVED.has(k) && isCount(v))) {
        counted = COUNTED.reduce((n, k) => n + (((map as Record<string, number>)[k]) ?? 0), 0);
        // A 0 is shown only when the count ran: every counted word carries its own 0.
        if (counted === 0 && !COUNTED.every((k) => k in map)) counted = null;
    }
    const duration = typeof row.duration === 'number' && Number.isFinite(row.duration) && row.duration >= 0 ? formatTimerOf(row.duration) : null;
    return { pace, fillers: counted === null ? null : String(counted), duration };
}

export type ReviewNumbersVerdict = { status: 'PASS' | 'FAIL' | 'HOLD'; reason: string };

/**
 * The review's Pace, Fillers (at least) and length against the saved row of the take whose save the page confirmed.
 *  HOLD: the page was not read, no saved take, the saved row was not read, or the page has not confirmed THIS take's save.
 *  FAIL: a shown value differs from the saved one (pace not round(saved wpm), a count that is not the four-key saved count, a length
 *        that is not the saved duration), a value shown where the saved row has none, a saved value not shown (the length "—").
 */
export interface LiveReads { midPace: number | null; endPace: number | null; silentNotice: boolean }
/** In-page: the pace shown while recording and whether the page says it hears nothing. */
export function liveReadInPage(doc: Pick<Document, 'querySelector'> = document): { pace: number | null; silentNotice: boolean } {
    const text = doc.querySelector('[data-testid="this-run-pace"]')?.textContent ?? '';
    const shown = /\d+/.exec(text)?.[0];
    return { pace: shown ? Number(shown) : null, silentNotice: doc.querySelector('[data-testid="mic-silent-notice"]') !== null };
}
/**
 * The pace shown while speaking agrees with the saved pace. Wide on purpose: part of a take can really be faster or slower. Dividing by the
 * clock instead of the audio heard read a third low a few sentences in, and told normal speakers to speed up.
 */
export const LIVE_PACE_RANGE: readonly [number, number] = [0.7, 1.4];
export function livePaceVerdict(o: { live: LiveReads | null; savedWpm: unknown }): ReviewNumbersVerdict {
    if (!o.live) return { status: 'HOLD', reason: 'live_unread' };
    if (o.live.silentNotice) return { status: 'FAIL', reason: 'silent_notice_while_speaking' };
    if (typeof o.savedWpm !== 'number' || !(o.savedWpm > 0)) return { status: 'HOLD', reason: 'saved_pace_unread' };
    if (o.live.endPace === null) return { status: 'FAIL', reason: 'live_pace_missing' };
    const saved = o.savedWpm;
    const off = [o.live.midPace, o.live.endPace].some((p) => p !== null && (p < saved * LIVE_PACE_RANGE[0] || p > saved * LIVE_PACE_RANGE[1]));
    return off ? { status: 'FAIL', reason: 'live_pace_not_the_take' } : { status: 'PASS', reason: 'live_pace_agrees' };
}

export function reviewNumbersVerdict(o: { read: ReviewNumbersRead | null | undefined; savedId: string | null;
    saved: { wpm?: unknown; duration?: unknown; filler_counts?: unknown } | null | undefined }): ReviewNumbersVerdict {
    if (!o.savedId) return { status: 'HOLD', reason: 'no_saved_take' };
    if (!o.read) return { status: 'HOLD', reason: 'review_unread' };
    if (!o.saved) return { status: 'HOLD', reason: 'saved_unread' };
    if (o.read.persisted !== 'true' || o.read.persistedId !== o.savedId) return { status: 'HOLD', reason: 'save_unconfirmed' };
    const want = expectedReviewNumbers(o.saved);
    const r = o.read;
    if (want.pace === null) {
        if (r.pace !== null) return { status: 'FAIL', reason: 'pace_invented' };
    } else if (r.pace === null) {
        return { status: 'FAIL', reason: r.paceUnavailable ? 'pace_saved_value_hidden' : 'pace_missing' };
    } else if (r.pace !== want.pace) return { status: 'FAIL', reason: 'pace_not_saved' };
    if (want.fillers === null) {
        if (r.fillers !== null) return { status: 'FAIL', reason: 'fillers_invented' };
    } else if (r.fillers === null) return { status: 'FAIL', reason: 'fillers_missing' };
    else if (r.fillers !== want.fillers) return { status: 'FAIL', reason: 'fillers_not_saved' };
    if (want.duration === null) return { status: 'HOLD', reason: 'saved_duration_unread' };
    if (r.duration === null) return { status: 'FAIL', reason: 'duration_missing' };
    if (r.duration !== want.duration) return { status: 'FAIL', reason: 'duration_not_saved' };
    return { status: 'PASS', reason: 'review_numbers_equal_saved' };
}
