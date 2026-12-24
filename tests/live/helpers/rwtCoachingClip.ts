import type { Locator } from '@playwright/test';

/**
 * M1/M2 (nightly audit Dec 23, PM: "merge only into visible text = saved, including no clipping/truncation"). J1's "coaching
 * length" (a soft 8-10-word target that could never FAIL) and "coaching within the character ceiling" leave the receipt; the
 * server keeps the hard 240-character ceiling (backend/supabase/functions/get-ai-suggestions/index.test.ts, unchanged), and
 * "coaching visible = saved" proves the person sees each saved phrase WHOLE:
 *  - its text equals the saved phrase (the spec's exact, normalised comparison), so a phrase cut short in its text FAILs; and
 *  - its node is not clipped on screen (this module): `innerText` returns text that CSS hides, so a phrase cut by its own box
 *    (overflow hidden/clip with content past the box, `-webkit-line-clamp`, `text-overflow: ellipsis`) or by a clipping
 *    ancestor inside the card FAILs even when its text matches.
 * The soft word target stays evidence only: it never sets a verdict.
 */

export const COACHING_PHRASE_TEST_IDS = ['review-what-went-well', 'review-try-next'] as const;
export const COACHING_CLIP_READ_MS = 5_000;

/** One visible coaching phrase node's on-screen facts (booleans only; no text). */
export interface CoachingClipFacts {
    testId: string;
    /** Its own box hides content: overflow hidden/clip (either axis) with content beyond the box. */
    ownOverflowHidden: boolean;
    /** A line clamp is set on it and content runs past its box. */
    lineClamped: boolean;
    /** text-overflow: ellipsis with content wider than its box. */
    ellipsis: boolean;
    /** An ancestor inside the card with overflow hidden/clip cuts the node's box. */
    ancestorClips: boolean;
}

type StyleOf = (el: Element) => Pick<CSSStyleDeclaration, 'overflowX' | 'overflowY' | 'textOverflow' | 'visibility'> & { webkitLineClamp?: string };

/**
 * In-page collector (serialisable: no imports, no closures). Visible phrase nodes only, scoped to `root` (the coaching card).
 * `styleOf` defaults to the page's getComputedStyle; the unit test passes its own.
 */
export function collectCoachingClipInPage(root: Element, styleOf?: StyleOf): CoachingClipFacts[] {
    const style = styleOf ?? ((el: Element) => getComputedStyle(el) as unknown as ReturnType<StyleOf>);
    const hides = (v: string) => v === 'hidden' || v === 'clip';
    const out: CoachingClipFacts[] = [];
    for (const testId of ['review-what-went-well', 'review-try-next']) {
        for (const el of Array.from(root.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`))) {
            const s = style(el);
            if (el.getClientRects().length === 0 || s.visibility !== 'visible') continue;
            const tall = el.scrollHeight > el.clientHeight + 1;
            const wide = el.scrollWidth > el.clientWidth + 1;
            const clamp = (s.webkitLineClamp ?? 'none').toString();
            const box = el.getBoundingClientRect();
            let ancestorClips = false;
            for (let a = el.parentElement; a; a = a.parentElement) {
                const as = style(a);
                if (hides(as.overflowX) || hides(as.overflowY)) {
                    const r = a.getBoundingClientRect();
                    if (box.top < r.top - 1 || box.bottom > r.bottom + 1 || box.left < r.left - 1 || box.right > r.right + 1) ancestorClips = true;
                }
                if (a === root) break;
            }
            out.push({
                testId,
                ownOverflowHidden: ((hides(s.overflowY) && tall) || (hides(s.overflowX) && wide)),
                lineClamped: clamp !== 'none' && clamp !== '' && tall,
                ellipsis: s.textOverflow === 'ellipsis' && wide,
                ancestorClips,
            });
        }
    }
    return out;
}

/** The card's phrase nodes, bounded; null when the read failed or did not finish (never a pass). */
export async function readCoachingClip(card: Locator, boundMs = COACHING_CLIP_READ_MS): Promise<CoachingClipFacts[] | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            card.first().evaluate(collectCoachingClipInPage, undefined, { timeout: boundMs }).catch(() => null),
            new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), boundMs); }),
        ]);
    } finally {
        clearTimeout(timer);
    }
}

export type CoachingClipVerdict = {
    verdict: 'PASS' | 'FAIL' | 'HOLD';
    reason: 'shown-whole' | 'phrase-clipped' | 'clip-unread' | 'no-phrase-node';
    evidence: { phraseNodes: number | null; clippedNodes: number | null };
};

/**
 * Whether every visible phrase the person sees is shown whole. `expectedNodes` is how many phrase nodes the review must show
 * (2 with the AI's own step, 1 when the take's saved action stands in its place). Unread or fewer nodes than expected → HOLD.
 */
export function coachingClipVerdict(read: readonly CoachingClipFacts[] | null, expectedNodes: number): CoachingClipVerdict {
    if (read === null) return { verdict: 'HOLD', reason: 'clip-unread', evidence: { phraseNodes: null, clippedNodes: null } };
    const clipped = read.filter((f) => f.ownOverflowHidden || f.lineClamped || f.ellipsis || f.ancestorClips).length;
    const evidence = { phraseNodes: read.length, clippedNodes: clipped };
    if (clipped > 0) return { verdict: 'FAIL', reason: 'phrase-clipped', evidence };
    if (read.length < expectedNodes) return { verdict: 'HOLD', reason: 'no-phrase-node', evidence };
    return { verdict: 'PASS', reason: 'shown-whole', evidence };
}

/** A shown phrase that is a strict prefix of the saved one (text cut short), after the spec's normalisation. Diagnostic. */
export function cutShortOf(shown: string, saved: string, normalise: (t: string) => string): boolean {
    const a = normalise(shown).replace(/(\u2026|\.\.\.)$/, '').trim();
    const b = normalise(saved);
    return a !== '' && a !== b && b.startsWith(a);
}
