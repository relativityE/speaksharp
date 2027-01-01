/**
 * PO 2027-01-01: after a repeat, "What changed" sets the take beside the one it repeats, right after recording and again when the
 * saved session is reopened. Both ways of repeating make one: the saved review's own action and the button under the review.
 *
 * Judged from the sentences a person reads, with this file's own arithmetic: each take's score must be the one that take's saved rows
 * give, the parts must add up to both scores, every signed change must be the difference shown beside it, and the link must open
 * the take that was repeated. A wrong number FAILs; a screen or a saved score that was not read HOLDs with its reason.
 */
export interface RepeatChangeRead {
    sections: number;
    originalHref: string | null;
    /** The comparison blocks inside the section, its heading and its sentences. */
    comparisons: number;
    heading: string | null;
    score: string | null;
    parts: ReadonlyArray<{ part: string | null; text: string }>;
    points: string | null;
    /** The app's own "could not be compared" sentence, or its failed-read alert. */
    said: string | null;
}

export const REPEAT_CHANGE_ROOT = Object.freeze({ after: 'after-take-repeat', saved: 'repeat-origin' });
export const REPEAT_CHANGE_ROW = 'repeat-shows-what-changed';

/** Self-contained (page.evaluate): the visible comparison inside one section. */
export function readRepeatChangeInPage(root: string, doc: Pick<Document, 'querySelectorAll'> = document): RepeatChangeRead {
    const visible = (el: HTMLElement) => el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible';
    const all = (from: Pick<ParentNode, 'querySelectorAll'>, id: string) => [...from.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)].filter(visible);
    const text = (el: HTMLElement | undefined) => el ? (el.innerText ?? el.textContent ?? '').replace(/\s+/g, ' ').trim() : null;
    const sections = all(doc, root);
    const section = sections[0];
    const comparisons = section ? all(section, 'repeat-take-comparison') : [];
    const c = comparisons[0];
    return {
        sections: sections.length,
        originalHref: section ? all(section, 'repeat-origin-link')[0]?.getAttribute('href') ?? null : null,
        comparisons: comparisons.length,
        heading: c ? text([...c.querySelectorAll<HTMLElement>('h3')].filter(visible)[0]) : null,
        score: c ? text(all(c, 'repeat-score-comparison')[0]) : null,
        parts: c ? all(c, 'repeat-score-part').map((el) => ({ part: el.getAttribute('data-part'), text: text(el) ?? '' })) : [],
        points: c ? text(all(c, 'repeat-points-comparison')[0]) : null,
        said: section ? text(all(section, 'repeat-take-not-compared')[0] ?? all(section, 'repeat-take-comparison-error')[0]) : null,
    };
}

interface ReadablePage { evaluate<A, R>(fn: (arg: A) => R, arg: A): Promise<R>; waitForTimeout(ms: number): Promise<void> }
/** The app reads a repeat again for about 20 s while its results are still being written, so the check waits a little longer. */
export const REPEAT_CHANGE_WAIT_MS = 30_000;
/** The section once its comparison (or the app's own sentence) shows, or as it is when the wait ends. null: unreadable. */
export async function readRepeatChange(page: ReadablePage, root: string, waitMs = REPEAT_CHANGE_WAIT_MS, now: () => number = Date.now): Promise<RepeatChangeRead | null> {
    const until = now() + waitMs;
    let read: RepeatChangeRead | null = null;
    for (;;) {
        read = await page.evaluate(readRepeatChangeInPage as (root: string) => RepeatChangeRead, root).catch(() => null);
        if ((read && (read.comparisons > 0 || read.said !== null)) || now() >= until) return read;
        await page.waitForTimeout(500);
    }
}

/** One repeat on one screen, the two takes' own scores ("89 / 100"), each read from its saved rows; 'unread' when it was not. */
export interface RepeatChangeObservation {
    name: string;
    read: RepeatChangeRead | null;
    originalId: string | null;
    before: string | null | 'unread';
    after: string | null | 'unread';
}
type Verdict = { status: 'PASS' | 'FAIL' | 'HOLD'; reason: string; detail: string };

/** Open Mic's parts and their maxima with AI coaching off (PO 2026-12-27: 30 fillers, 25 pauses, 25 pace, 20 transcript). */
const PARTS: Readonly<Record<string, { name: string; max: number }>> = Object.freeze({
    filler: { name: 'Filler words', max: 30 }, pause: { name: 'Pauses', max: 25 }, pace: { name: 'Pace', max: 25 }, content: { name: 'Transcript', max: 20 },
});
const label = (text: string | null) => { const m = /^(\d+) \/ (\d+)$/.exec(text ?? ''); return m ? { score: Number(m[1]), outOf: Number(m[2]) } : null; };
const change = (before: number, after: number) => after === before ? 'no change' : `${after > before ? '+' : '−'}${Math.abs(after - before)} ${Math.abs(after - before) === 1 ? 'pt' : 'pts'}`;
const sameSign = (text: string) => text.replace(/[-\u2212]/g, '−');

function oneScreen(o: RepeatChangeObservation): Verdict {
    const hold = (reason: string, detail: string): Verdict => ({ status: 'HOLD', reason, detail: `${o.name}: ${detail}` });
    const fail = (reason: string, detail: string): Verdict => ({ status: 'FAIL', reason, detail: `${o.name}: ${detail}` });
    const r = o.read;
    if (!o.originalId) return hold('repeat_take_unread', 'the take it repeats was not read');
    if (!r) return hold('comparison_unread', 'the screen could not be read');
    if (r.sections > 1 || r.comparisons > 1) return fail('comparison_shown_twice', 'the comparison shows more than once');
    if (r.sections === 0) return fail('repeat_not_linked', 'the repeat does not say which take it repeats');
    if (!r.originalHref || r.originalHref !== `/progress/${o.originalId}`) return fail('compared_with_another_take', 'the repeat links to another take');
    if (o.before === 'unread' || o.after === 'unread') return hold('scores_unread', 'the two takes\' saved scores were not read');
    const before = label(o.before), after = label(o.after);
    if (!before || !after) {
        return r.score !== null && /\d/.test(r.score) ? fail('score_without_evidence', 'a score change is shown although a take has no score')
            : hold('take_not_scored', 'a take has no score, so there is no change to show');
    }
    if (r.comparisons === 0) return fail('comparison_missing', 'both takes are scored, but "What changed" is not shown');
    if (r.heading !== 'What changed' || r.score === null) return fail('comparison_missing', '"What changed" shows no score');
    if (before.outOf !== after.outOf) {
        return r.score === 'Score: not compared, because the two takes have different totals.' && r.parts.length === 0
            ? { status: 'PASS', reason: 'different_totals_said', detail: `${o.name}: two totals are not set beside each other` }
            : fail('score_wrong', 'scores out of different totals are compared');
    }
    const want = `Score: ${before.score} → ${after.score} out of ${after.outOf} (${change(before.score, after.score)})`;
    if (sameSign(r.score) !== want) return fail('score_wrong', 'the score change is not the two takes\' own scores');
    const expected = Object.entries(PARTS).filter(([id]) => id !== 'content' || after.outOf === 100);
    if (r.parts.length !== expected.length || expected.some(([id]) => r.parts.filter((p) => p.part === id).length !== 1)) return fail('parts_wrong', 'the score\'s parts are not each shown once');
    let sumBefore = 0, sumAfter = 0;
    for (const { part, text } of r.parts) {
        const { name, max } = PARTS[part as string];
        const m = /^(.+): (\d+) → (\d+) of (\d+) \((.+)\)$/.exec(sameSign(text));
        const [was, is] = m ? [Number(m[2]), Number(m[3])] : [0, 0];
        if (!m || m[1] !== name || Number(m[4]) !== max || was > max || is > max) return fail('parts_wrong', `the ${name} part is not out of ${max}`);
        // "rounding" is the app's word for a whole point that moved while the measurement did not: at most one point.
        if (m[5] !== change(was, is) && !(m[5] === 'rounding' && Math.abs(is - was) === 1)) return fail('parts_wrong', `the ${name} change is not the difference shown`);
        sumBefore += was; sumAfter += is;
    }
    if (sumBefore !== before.score || sumAfter !== after.score) return fail('parts_wrong', 'the parts do not add up to the two scores');
    return { status: 'PASS', reason: 'change_matches_saved_takes', detail: `${o.name}: ${after.score > before.score ? 'higher' : after.score < before.score ? 'lower' : 'same'} score, and its parts add up` };
}

/** Every screen of every repeat the journey made must agree: a FAIL wins, then a HOLD. None observed is a HOLD. */
export function repeatChangeVerdict(screens: readonly RepeatChangeObservation[] | null | undefined): Verdict {
    if (!screens || screens.length === 0) return { status: 'HOLD', reason: 'comparison_unread', detail: 'no repeat was observed' };
    const all = screens.map(oneScreen);
    return all.find((v) => v.status === 'FAIL') ?? all.find((v) => v.status === 'HOLD')
        ?? { status: 'PASS', reason: 'change_matches_saved_takes', detail: all.map((v) => v.detail).join('; ') };
}
