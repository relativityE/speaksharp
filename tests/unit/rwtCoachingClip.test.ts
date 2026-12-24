// @vitest-environment node
/**
 * M1/M2 (nightly audit Dec 23, PM: "merge only into visible text = saved, including no clipping/truncation; server hard ceiling
 * remains tested, soft word target isn't a hard verdict"). The on-screen half of "coaching visible = saved": each failing control
 * changes one fact of a phrase node that is shown whole.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
    COACHING_PHRASE_TEST_IDS, type CoachingClipFacts, coachingClipVerdict, collectCoachingClipInPage, cutShortOf, readCoachingClip,
} from '../live/helpers/rwtCoachingClip';
import { requiredAutomatedRows } from '../live/helpers/rwtAcceptance';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const src = (f: string) => readFileSync(path.join(ROOT, f), 'utf8');
const norm = (t: string) => t.toLowerCase().replace(/\s+/g, ' ').replace(/[.!?]+(\s|$)/g, '$1').trim();

type Box = { top: number; bottom: number; left: number; right: number };
type Node = {
    testId?: string; parentElement: Node | null; rects: number; scrollHeight: number; clientHeight: number; scrollWidth: number; clientWidth: number; box: Box;
    style: { overflowX: string; overflowY: string; textOverflow: string; visibility: string; webkitLineClamp?: string };
};
const style = (o: Partial<Node['style']> = {}) => ({ overflowX: 'visible', overflowY: 'visible', textOverflow: 'clip', visibility: 'visible', webkitLineClamp: 'none', ...o });
const box = (top: number, bottom: number): Box => ({ top, bottom, left: 0, right: 300 });
/** A card holding the two phrase nodes, each 40 px tall and shown whole; `edit` changes one fact. */
function card(edit: (nodes: { card: Node; well: Node; next: Node }) => void = () => undefined) {
    const c: Node = { parentElement: null, rects: 1, scrollHeight: 200, clientHeight: 200, scrollWidth: 300, clientWidth: 300, box: box(0, 200), style: style() };
    const mk = (testId: string, top: number): Node => ({ testId, parentElement: c, rects: 1, scrollHeight: 40, clientHeight: 40, scrollWidth: 300, clientWidth: 300, box: box(top, top + 40), style: style() });
    const nodes = { card: c, well: mk('review-what-went-well', 10), next: mk('review-try-next', 80) };
    edit(nodes);
    const all = [nodes.well, nodes.next];
    const el = (n: Node) => ({
        n, get parentElement() { return n.parentElement ? el(n.parentElement) : null; }, getClientRects: () => ({ length: n.rects }),
        scrollHeight: n.scrollHeight, clientHeight: n.clientHeight, scrollWidth: n.scrollWidth, clientWidth: n.clientWidth, getBoundingClientRect: () => n.box,
    });
    const root = { ...el(c), querySelectorAll: (sel: string) => all.filter((n) => sel === `[data-testid="${n.testId}"]`).map(el) } as unknown as Element;
    const styleOf = (e: Element) => (e as unknown as { n: Node }).n.style as never;
    const collect = () => collectCoachingClipInPage(root, styleOf);
    return { collect, nodes };
}

describe('collectCoachingClipInPage — the on-screen read of each visible phrase node', () => {
    it('two phrases shown whole → no clipping facts', () => {
        const facts = card().collect();
        expect(facts.map((f) => f.testId)).toEqual([...COACHING_PHRASE_TEST_IDS]);
        expect(facts.every((f) => !f.ownOverflowHidden && !f.lineClamped && !f.ellipsis && !f.ancestorClips)).toBe(true);
        expect(coachingClipVerdict(facts, 2)).toMatchObject({ verdict: 'PASS', reason: 'shown-whole', evidence: { phraseNodes: 2, clippedNodes: 0 } });
    });
    it('a phrase box with overflow hidden and content past it (a max-height cut) → FAIL', () => {
        const facts = card(({ next }) => { next.style = style({ overflowY: 'hidden' }); next.scrollHeight = 64; }).collect();
        expect(facts[1].ownOverflowHidden).toBe(true);
        expect(coachingClipVerdict(facts, 2)).toMatchObject({ verdict: 'FAIL', reason: 'phrase-clipped', evidence: { clippedNodes: 1 } });
    });
    it('a line clamp that hides lines → FAIL; a clamp with everything shown → PASS', () => {
        const cut = card(({ well }) => { well.style = style({ webkitLineClamp: '2', overflowY: 'hidden' }); well.scrollHeight = 60; }).collect();
        expect(cut[0].lineClamped).toBe(true);
        expect(coachingClipVerdict(cut, 2).verdict).toBe('FAIL');
        const fits = card(({ well }) => { well.style = style({ webkitLineClamp: '3', overflowY: 'hidden' }); }).collect();
        expect(coachingClipVerdict(fits, 2).verdict).toBe('PASS');
    });
    it('text-overflow: ellipsis on a single line wider than its box → FAIL', () => {
        const facts = card(({ well }) => { well.style = style({ textOverflow: 'ellipsis', overflowX: 'hidden' }); well.scrollWidth = 520; }).collect();
        expect(facts[0].ellipsis && facts[0].ownOverflowHidden).toBe(true);
        expect(coachingClipVerdict(facts, 2).verdict).toBe('FAIL');
    });
    it('a clipping ancestor inside the card that cuts the phrase box → FAIL; a scrolling one is not a cut', () => {
        const cut = card(({ card: c }) => { c.style = style({ overflowY: 'hidden' }); c.box = box(0, 100); }).collect();
        expect(cut[1].ancestorClips).toBe(true);
        expect(coachingClipVerdict(cut, 2).verdict).toBe('FAIL');
        const scroll = card(({ card: c }) => { c.style = style({ overflowY: 'auto' }); c.box = box(0, 100); }).collect();
        expect(coachingClipVerdict(scroll, 2).verdict).toBe('PASS');
    });
    it('hidden nodes are not read; fewer phrase nodes than the review must show → HOLD, never PASS', () => {
        const facts = card(({ next }) => { next.rects = 0; }).collect();
        expect(facts).toHaveLength(1);
        expect(coachingClipVerdict(facts, 2)).toMatchObject({ verdict: 'HOLD', reason: 'no-phrase-node' });
        // With the take's saved action in place of the AI's step, one phrase node is the whole review.
        expect(coachingClipVerdict(facts, 1).verdict).toBe('PASS');
    });
    it('an unread box → HOLD', () => {
        expect(coachingClipVerdict(null, 2)).toMatchObject({ verdict: 'HOLD', reason: 'clip-unread', evidence: { phraseNodes: null } });
    });
});

describe('readCoachingClip — bounded; a failed or stalled read is null (HOLD)', () => {
    const fact: CoachingClipFacts = { testId: 'review-what-went-well', ownOverflowHidden: false, lineClamped: false, ellipsis: false, ancestorClips: false };
    const locator = (evaluate: () => Promise<unknown>) => ({ first: () => ({ evaluate }) }) as never;
    it('returns the page facts, null on a refused read and null at the bound', async () => {
        expect(await readCoachingClip(locator(async () => [fact]))).toEqual([fact]);
        expect(await readCoachingClip(locator(async () => { throw new Error('detached'); }))).toBeNull();
        expect(await readCoachingClip(locator(() => new Promise(() => undefined)), 20)).toBeNull();
    });
});

describe('cutShortOf — a shown phrase that stops before the saved one (text truncation)', () => {
    const saved = 'Pause for a breath after each main point you make.';
    it('a strict prefix, with or without an ellipsis, is cut short; the whole phrase or another phrase is not', () => {
        expect(cutShortOf('Pause for a breath after each main', saved, norm)).toBe(true);
        expect(cutShortOf('Pause for a breath after each main…', saved, norm)).toBe(true);
        expect(cutShortOf(saved, saved, norm)).toBe(false);
        expect(cutShortOf('Slow down in the middle section.', saved, norm)).toBe(false);
        expect(cutShortOf('', saved, norm)).toBe(false);
    });
});

describe('wiring — J1 merges length and ceiling into "coaching visible = saved"', () => {
    const spec = src('tests/live/rwt-open-mic-first-session.live.spec.ts');
    it('the row reads the on-screen box after the text comparison and FAILs a clipped phrase; unread is HOLD', () => {
        // #2300: the AI's own step is never shown, so What went well is the one phrase node; a shown AI tip is checked for a cut.
        expect(spec).toContain("const clip = coachingParent.verdict === 'EXTERNAL' ? null : coachingClipVerdict(await readCoachingClip(card), 1);");
        expect(spec).toContain("|| (savedNext !== '' && shownAiTip !== '' && cutShortOf(shownAiTip, savedNext, normalisePhraseText));");
        expect(spec).toContain("clip.verdict === 'FAIL' ? { verdict: 'FAIL' as const, detail: 'a visible phrase equals the saved one but is clipped on screen (not shown whole)' }");
        expect(spec).toContain("clip.verdict === 'HOLD' ? { verdict: 'HOLD' as const,");
        expect(spec.indexOf('const clip = ')).toBeLessThan(spec.indexOf("receipt.row('coaching visible = saved'"));
    });
    it('the soft word target is evidence only: no row is decided by it, and the two merged rows are gone', () => {
        expect(spec).not.toContain("receipt.row('coaching length'");
        expect(spec).not.toContain("receipt.row('coaching within the character ceiling'");
        expect(spec).toContain('withinWordTarget: withinTarget });');
        // withinTarget feeds only the evidence of the merged row, never a verdict expression.
        const uses = spec.split('\n').filter((l) => /\bwithinTarget\b/.test(l));
        expect(uses.every((l) => /const withinTarget =|withinWordTarget: withinTarget/.test(l))).toBe(true);
        const required = requiredAutomatedRows('open-mic-first-session')!.product;
        expect(required).toContain('coaching visible = saved');
        expect(required).not.toContain('coaching length');
        expect(required).not.toContain('coaching within the character ceiling');
    });
    it('the server hard ceiling stays tested (240 served, 241 refused)', () => {
        const server = src('backend/supabase/functions/get-ai-suggestions/index.test.ts');
        expect(server).toContain('#1258: the character ceiling is exact — 240 is served, 241 is refused (over_character_ceiling)');
        expect(server).toContain('assertEquals(COACHING_CHARACTER_CEILING, { what_worked: 240, what_to_try_next: 240 });');
    });
});
