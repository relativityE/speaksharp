// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { HOME_RESUME_ROW_J6, type HomeResumeRead, homeResumeInPage, homeResumeVerdict, RUN_FACTS_HEADLINE } from '../live/helpers/rwtHomeResume';

const doc = (o: { bands?: number; source?: string; headline?: string; meta?: string | null }) => ({
    querySelector: (sel: string) => (sel === '[data-testid="home-resume-headline"]' ? { textContent: o.headline ?? RUN_FACTS_HEADLINE, getAttribute: () => o.source ?? 'run-facts' }
        : sel === '[data-testid="home-resume-meta"]' && o.meta !== null ? { textContent: o.meta ?? 'Dec 24 · 0:49' } : null),
    querySelectorAll: (sel: string) => (sel === '[data-testid="home-resume-band"]' ? Array.from({ length: o.bands ?? 1 }, () => ({})) : []),
}) as unknown as Pick<Document, 'querySelector' | 'querySelectorAll'>;
const read = (o: Parameters<typeof doc>[0] = {}): HomeResumeRead => homeResumeInPage(doc(o));
const SAVED = { duration: 49 };

describe("Home's \"From your last session\" band (nightly audit Dec 24, M11)", () => {
    it('names the J6 row and reads the band in the page', () => {
        expect(HOME_RESUME_ROW_J6).toBe('Home names the last take with its saved length and no borrowed advice');
        expect(read()).toEqual({ bands: 1, source: 'run-facts', headline: RUN_FACTS_HEADLINE, meta: 'Dec 24 · 0:49' });
    });
    it("PASS on today's Coaching No band: the run's own line and the saved length", () => {
        expect(homeResumeVerdict({ read: read(), newest: SAVED, aiReviewSaved: false })).toMatchObject({ status: 'PASS' });
        expect(homeResumeVerdict({ read: read({ meta: 'Dec 24' }), newest: { duration: null }, aiReviewSaved: false }).status).toBe('PASS');
    });
    it('fail-before: a band that quotes an action the take never saved FAILs', () => {
        expect(homeResumeVerdict({ read: read({ source: 'review-fix', headline: 'Slow to about 140 words per minute.' }), newest: SAVED, aiReviewSaved: false }))
            .toMatchObject({ status: 'FAIL', reason: 'advice_without_review' });
    });
    it.each([
        ['another length', { meta: 'Dec 24 · 0:50' }, SAVED, 'length_not_saved'],
        ['no length although one was saved', { meta: 'Dec 24' }, SAVED, 'length_not_saved'],
        ['a length for a take with none', { meta: 'Dec 24 · 0:00' }, { duration: 0 }, 'length_invented'],
        ['a generic line labelled as the run', { headline: 'Keep practising!' }, SAVED, 'advice_without_review'],
        ['no band for a saved take', { bands: 0 }, SAVED, 'band_missing'],
        ['two bands', { bands: 2 }, SAVED, 'band_twice'],
    ])('FAILs %s', (_n, over, newest, reason) => {
        expect(homeResumeVerdict({ read: read(over), newest, aiReviewSaved: false })).toMatchObject({ status: 'FAIL', reason });
    });
    it('HOLDs on unread evidence', () => {
        expect(homeResumeVerdict({ read: null, newest: SAVED, aiReviewSaved: false }).reason).toBe('home_unread');
        expect(homeResumeVerdict({ read: read(), newest: null, aiReviewSaved: false }).reason).toBe('newest_unread');
        expect(homeResumeVerdict({ read: read(), newest: SAVED, aiReviewSaved: null }).reason).toBe('review_state_unknown');
    });
});
