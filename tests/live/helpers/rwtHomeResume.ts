/**
 * Nightly audit Dec 24 (M11, R6 + R1; #40 "the same action wherever that take's advice is repeated", #8): Home's "From your last
 * session" band as a person reads it. Pure, plus one self-contained in-page reader. No Playwright import.
 *
 * Product (frontend/src/components/practice/AuthenticatedHome.tsx ResumeBand; services/domainServices.ts getRecentReviewable;
 * components/practice/homeEvidence.ts lastSessionView): for the newest completed take, `home-resume-headline` is the take's one saved
 * measurable action as its review words it (`data-source="review-fix"`) ONLY when the take has a saved AI review that its Progress
 * evaluation made eligible; otherwise the run's own line "Your last run is ready to pick up." (`data-source="run-facts"`).
 * `home-resume-meta` is "<date> · <m:ss of the saved duration>" (Math.round), the date in the browser's locale.
 * On a Coaching No account (J6) no AI review exists, so the band must not quote any action, and its length must be the saved one.
 */

export const HOME_RESUME_ROW_J6 = 'Home names the last take with its saved length and no borrowed advice';
export const RUN_FACTS_HEADLINE = 'Your last run is ready to pick up.';

export interface HomeResumeRead { bands: number; source: string | null; headline: string | null; meta: string | null }

/** Self-contained (page.evaluate serialises it). `doc` is the unit test's fake. */
export function homeResumeInPage(doc?: Pick<Document, 'querySelector' | 'querySelectorAll'>): HomeResumeRead {
    const d = doc ?? document;
    const head = d.querySelector('[data-testid="home-resume-headline"]');
    const meta = d.querySelector('[data-testid="home-resume-meta"]');
    const clean = (t: string | null | undefined) => (t ?? '').replace(/\s+/g, ' ').trim();
    return { bands: d.querySelectorAll('[data-testid="home-resume-band"]').length, source: head ? head.getAttribute('data-source') : null,
        headline: head ? clean(head.textContent) : null, meta: meta ? clean(meta.textContent) : null };
}

const clock = (seconds: number): string => { const t = Math.round(seconds); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };

export type HomeResumeVerdict = { status: 'PASS' | 'FAIL' | 'HOLD'; reason: string; detail: string };

/**
 * `newest`: the account's newest completed take as saved (service role; null when unread). `aiReviewSaved`: whether that take can
 * carry a saved AI review at all (false on a Coaching No account; null when unknown, which HOLDs a run-facts expectation).
 *  FAIL: no band for a saved take, more than one; an action quoted for a take with no AI review; a meta without the saved length.
 */
export function homeResumeVerdict(o: { read: HomeResumeRead | null | undefined; newest: { duration?: unknown } | null | undefined; aiReviewSaved: boolean | null }): HomeResumeVerdict {
    if (!o.read) return { status: 'HOLD', reason: 'home_unread', detail: 'Home could not be read' };
    if (!o.newest) return { status: 'HOLD', reason: 'newest_unread', detail: "the account's newest saved take was not read" };
    if (o.read.bands !== 1) return { status: 'FAIL', reason: o.read.bands === 0 ? 'band_missing' : 'band_twice', detail: `Home shows ${o.read.bands} "From your last session" band(s) for a saved take` };
    if (o.aiReviewSaved === null) return { status: 'HOLD', reason: 'review_state_unknown', detail: 'whether the last take has an AI review is unknown' };
    if (!o.aiReviewSaved && (o.read.source !== 'run-facts' || o.read.headline !== RUN_FACTS_HEADLINE)) {
        return { status: 'FAIL', reason: 'advice_without_review', detail: 'Home quotes advice for a last take that has no saved review to take it from' };
    }
    const d = o.newest.duration;
    if (typeof d === 'number' && Number.isFinite(d) && d > 0) {
        if (!o.read.meta || !o.read.meta.endsWith(` · ${clock(d)}`)) return { status: 'FAIL', reason: 'length_not_saved', detail: 'Home does not show the last take\'s saved length' };
    } else if (o.read.meta && /\d+:\d{2}$/.test(o.read.meta)) {
        return { status: 'FAIL', reason: 'length_invented', detail: 'Home shows a length for a take with no saved length' };
    }
    return { status: 'PASS', reason: 'home_names_last_take', detail: 'Home\'s band names the last take with its saved length and no advice it did not save' };
}
