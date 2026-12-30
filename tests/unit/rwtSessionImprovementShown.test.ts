// @vitest-environment node
/**
 * Finding 51: the after-recording Session improvement equals the reopened saved session's, both the app's own calculation and copy.
 * Negative control: today's pages (0045e15a) FAIL; the pages of Elon's v4 fix (d30b9789) PASS. Fixtures are built from the TSX of
 * each build (file:line on every fixture); the expected label and reason come from the app's own sessionImprovementCopy.ts.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { type BreakdownRead, breakdownProblem, digest, openBreakdownInPage, outOf100Verdict, readBreakdownInPage, transcriptPointsSaved,
    AFTER_TAKE_IMPROVEMENT, type AfterRecordingImprovement, authStorageEntriesInPage, type CalcModule, evaluationWritten, expectedSessionImprovement,
    type ExpectedShown, type ImprovementAdmin, improvementAfterRecordingVerdict, type ImprovementScreen, loadCalc, readAfterRecordingImprovement,
    readImprovementBlocksInPage, readImprovementScreen, SAVED_IMPROVEMENT, SESSION_IMPROVEMENT_AFTER_RECORDING_ROW, shownImprovementOf,
} from '../live/helpers/rwtSessionImprovementShown';
import { readSessionImprovement } from '../../frontend/src/services/progress/sessionImprovement';
import { sessionImprovementChangeLabel, sessionImprovementReason, sessionImprovementScoreLabel } from '../../frontend/src/services/progress/sessionImprovementCopy';

const d = (v: string) => createHash('sha256').update(v).digest('hex');
const C = 'take-c';
const OWNER = 'owner-1';
const CHECKING = sessionImprovementReason(undefined)!;
const SCORE = '65 / 100';
const CHANGE = '\u221215 pts vs. your first session (80)';

/** A tiny DOM: each node has a testid, optional data-state, text, children and visibility. */
type Node = { testid: string; state?: string; text?: string; children?: Node[]; hidden?: boolean };
const textOf = (n: Node): string => [n.text ?? '', ...(n.children ?? []).map(textOf)].join('');
const tid = (sel: string) => /data-testid="([^"]+)"\]$/.exec(sel)?.[1] ?? '';
const all = (nodes: Node[]): Node[] => nodes.flatMap((n) => [n, ...all(n.children ?? [])]);
const el = (n: Node): unknown => ({
    getClientRects: () => ({ length: n.hidden ? 0 : 1 }),
    getAttribute: (a: string) => (a === 'data-state' ? n.state ?? null : null),
    textContent: textOf(n),
    querySelector: (sel: string) => { const ids = sel.split(',').map((x) => tid(x.trim())); const m = all(n.children ?? []).find((c) => ids.includes(c.testid)); return m ? el(m) : null; },
});
/** `scope` = the root's container as the selector requires it (after-state shell / progress panel); roots outside it don't match. */
const page = (roots: Node[], scope: 'after' | 'saved' | 'other', persistedId: string | null = C) => ({
    querySelectorAll: (sel: string) => {
        const wantScope = sel === AFTER_TAKE_IMPROVEMENT.root ? 'after' : sel === SAVED_IMPROVEMENT.root ? 'saved' : null;
        return wantScope === scope ? roots.filter((r) => r.testid === tid(sel)).map(el) : [];
    },
    documentElement: { getAttribute: (n: string) => (n === 'data-session-persisted-id' ? persistedId : null) },
}) as unknown as Pick<Document, 'querySelectorAll' | 'documentElement'>;

// ── Fixtures ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// TODAY 0045e15a, after recording: SessionOverhaulView.tsx renders no Session improvement (AfterTakeImprovement.tsx does not exist
// at 0045e15a); the rail is afterRail alone (SessionOverhaulView.tsx `rail={confidencePostPending ? null : afterRail}`).
const TODAY_AFTER = page([], 'after');
// TODAY 0045e15a, saved session: SessionImprovement.tsx:21-44 (no value or reason markers; ASCII minus at :25).
const TODAY_SAVED_PERCENT = page([{ testid: 'session-improvement', children: [{ testid: 'h3', text: 'Session improvement' },
    { testid: 'p', text: '-1.5% Recent comparable sessions vs the preceding rolling window' }] }], 'saved', null);
const TODAY_SAVED_UNAVAILABLE = page([{ testid: 'session-improvement', children: [{ testid: 'h3', text: 'Session improvement' },
    { testid: 'p', text: 'Not enough comparable delivery evidence yet.' }] }], 'saved', null);
// FIXED v4, after recording: AfterTakeImprovement.tsx:36-48 (root + data-state :37-38, value :44, detail :46-48).
const V4_AFTER = (state: 'measured' | 'checking' | 'unavailable', value: string, detail: string, extra: Partial<Node> = {}): Node => ({
    testid: 'after-take-improvement', state, ...extra, children: [{ testid: 'h3', text: 'Session improvement' },
        { testid: 'after-take-improvement-value', text: value }, { testid: 'after-take-improvement-detail', text: detail }] });
// FIXED v4, saved session: SessionImprovement.tsx:23-46 (value :27, partial reason :37, other reason :42-46).
const SAVED_SCORE = (label: string, change = CHANGE): Node => ({ testid: 'session-improvement', children: [{ testid: 'h3', text: 'Session improvement' },
    { testid: 'p', children: [{ testid: 'session-improvement-value', text: label }, { testid: 'dot', text: ' · ' }, { testid: 'session-improvement-change', text: change }] },
    { testid: 'details', text: 'How this was measured' }] });
const V4_SAVED_REASON = (reason: string, trends = ''): Node => ({ testid: 'session-improvement', children: [{ testid: 'h3', text: 'Session improvement' },
    { testid: 'session-improvement-reason', text: reason }, ...(trends ? [{ testid: 'dl', text: trends }] : [])] });

const COMPARISON = { status: 'comparison', score: 65, outOf: 100, average: 80, points: -15, earlierTakes: 1, skipped: 0, firstSession: true } as const;
const BASELINE = { status: 'baseline', score: 40, outOf: 100, firstSession: true, current: { filler: 40, pace: 40, pause: 40 } } as const;
const shownFor = (r: Parameters<typeof sessionImprovementReason>[0] & object): ExpectedShown =>
    ({ status: r.status, scoreLabel: sessionImprovementScoreLabel(r), changeLabel: sessionImprovementChangeLabel(r), reason: sessionImprovementReason(r) });
const copy = { checking: CHECKING };
const screen = (doc: ReturnType<typeof page>, markers: typeof AFTER_TAKE_IMPROVEMENT, take: string | null = C, owner: string | null = OWNER): ImprovementScreen =>
    ({ takeDigest: take ? d(take) : null, ownerDigest: owner ? d(owner) : null, shown: shownImprovementOf(readImprovementBlocksInPage(markers, doc), copy) });
/** The points listed behind a shown score, filled from the largest part down until they make it. */
const breakdownFor = (label: string | undefined): BreakdownRead | null => {
    const m = /^(\d+) \/ (\d+)$/.exec(label ?? '');
    if (!m) return null;
    let left = Number(m[1]);
    const parts = ([['filler', 30], ['pause', 25], ['pace', 25], ...(m[2] === '100' ? [['content', 20]] : [])] as Array<[string, number]>)
        .map(([id, max]) => { const earned = Math.min(left, max); left -= earned; return { id, earned, max }; });
    return { opened: true, parts, sum: { earned: Number(m[1]), outOf: Number(m[2]) } };
};
const after = (doc: ReturnType<typeof page>, over: Partial<AfterRecordingImprovement> = {}): AfterRecordingImprovement =>
{
        const s = screen(doc, AFTER_TAKE_IMPROVEMENT);
        return { ...s, evaluationWritten: true, breakdown: s.shown?.kind === 'score' ? breakdownFor(s.shown.label) : null, ...over };
    };
const saved = (doc: ReturnType<typeof page>) => screen(doc, SAVED_IMPROVEMENT);
const verdict = (a: AfterRecordingImprovement | null, s: ImprovementScreen | null, expected: ExpectedShown | 'unread' | null) =>
    improvementAfterRecordingVerdict({ takeDigest: d(C), ownerDigest: d(OWNER), after: a, saved: s, expected });

describe('finding 51: Session improvement after recording = the saved session = the calculation', () => {
    it('row name', () => expect(SESSION_IMPROVEMENT_AFTER_RECORDING_ROW).toBe('session-improvement-after-recording-equals-saved'));

    it('TODAY (0045e15a): no Session improvement after recording → FAIL missing_after_recording, for every result', () => {
        for (const [doc, r] of [[TODAY_SAVED_PERCENT, COMPARISON], [TODAY_SAVED_UNAVAILABLE, { status: 'unavailable' } as const]] as const) {
            expect(verdict(after(TODAY_AFTER), saved(doc), shownFor(r))).toMatchObject({ status: 'FAIL', reason: 'missing_after_recording' });
        }
        // An absent block is the product's miss even before the evaluation exists or the calculation is read.
        expect(verdict(after(TODAY_AFTER, { evaluationWritten: false }), null, 'unread')).toMatchObject({ status: 'FAIL', reason: 'missing_after_recording' });
    });

    it('TODAY\'s saved session alone (if an after block existed) has no reason marker → FAIL no_reason, and an old % is no score', () => {
        expect(verdict(after(page([V4_AFTER('unavailable', '—', sessionImprovementReason({ status: 'unavailable' })!)], 'after')),
            saved(TODAY_SAVED_UNAVAILABLE), shownFor({ status: 'unavailable' })).reason).toBe('no_reason');
        expect(verdict(after(page([V4_AFTER('measured', SCORE, CHANGE)], 'after')),
            saved(TODAY_SAVED_PERCENT), shownFor(COMPARISON)).reason).toBe('saved_no_score');
    });

    it('the same score and the same points on both screens, equal to the calculation → PASS; a baseline too', () => {
        for (const [r, value, change] of [[COMPARISON, SCORE, CHANGE], [BASELINE, '40 / 100', 'First session sets your baseline']] as const) {
            expect([sessionImprovementScoreLabel(r as never), sessionImprovementChangeLabel(r as never)]).toEqual([value, change]);
            expect(verdict(after(page([V4_AFTER('measured', value, change)], 'after')),
                saved(page([SAVED_SCORE(value, change)], 'saved', null)), shownFor(r as never))).toMatchObject({ status: 'PASS', reason: `same_score_${r.status}` });
        }
    });

    it('no score → the same reason sentence on both screens, the app\'s own copy → PASS for each result', () => {
        for (const r of [{ status: 'unavailable' }, { status: 'partial', trends: [] }] as const) {
            const reason = sessionImprovementReason(r as never)!;
            expect(verdict(after(page([V4_AFTER('unavailable', '—', reason)], 'after')),
                saved(page([V4_SAVED_REASON(reason, r.status === 'partial' ? 'Pace: 60.0 → 70.0' : '')], 'saved', null)), shownFor(r as never)))
                .toMatchObject({ status: 'PASS', reason: `same_reason_${r.status}` });
        }
    });

    it('negatives: wrong score or points, the old %, a score without evidence, a different reason, missing or doubled blocks', () => {
        const s65 = saved(page([SAVED_SCORE(SCORE)], 'saved', null));
        const a = (value: string, detail = CHANGE, state: 'measured' | 'unavailable' = 'measured') => after(page([V4_AFTER(state, value, detail)], 'after'));
        const want = shownFor(COMPARISON);
        const reason = sessionImprovementReason({ status: 'unavailable' })!;
        expect(verdict(a(SCORE), s65, want).status).toBe('PASS');
        expect(verdict(a('66 / 100'), s65, want).reason).toBe('after_score_differs');
        // The percentage this replaced must never pass as the score.
        expect(verdict(a('\u22121.5%'), s65, want).reason).toBe('after_score_differs');
        expect(verdict(a(SCORE, '+15 pts vs. your first session (80)'), s65, want).reason).toBe('after_change_differs');
        expect(verdict(a(SCORE), saved(page([SAVED_SCORE('64 / 100')], 'saved', null)), want).reason).toBe('saved_score_differs');
        expect(verdict(a(SCORE), saved(page([SAVED_SCORE(SCORE, '-15 pts vs. your first session (80)')], 'saved', null)), want).reason).toBe('saved_change_differs');
        expect(verdict(a('—', reason, 'unavailable'), s65, want).reason).toBe('after_no_score');
        expect(verdict(a(SCORE), saved(page([V4_SAVED_REASON(reason)], 'saved', null)), want).reason).toBe('saved_no_score');
        expect(verdict(a(SCORE), saved(page([], 'saved', null)), want).reason).toBe('missing_on_saved_session');
        expect(verdict(a(SCORE), saved(page([SAVED_SCORE(SCORE), SAVED_SCORE(SCORE)], 'saved', null)), want).reason).toBe('several_saved_blocks');
        expect(verdict(after(page([V4_AFTER('measured', SCORE, CHANGE), V4_AFTER('measured', SCORE, CHANGE)], 'after')), s65, want).reason).toBe('several_after_blocks');
        // A hidden twin is not shown, so it is not a second block; a block outside the after-state shell is not the after screen.
        expect(verdict(after(page([V4_AFTER('measured', SCORE, CHANGE), V4_AFTER('measured', '99 / 100', '', { hidden: true })], 'after')), s65, want).status).toBe('PASS');
        expect(verdict(after(page([V4_AFTER('measured', SCORE, CHANGE)], 'other')), s65, want).reason).toBe('missing_after_recording');
        const none = shownFor({ status: 'unavailable' });
        expect(verdict(a(SCORE), saved(page([V4_SAVED_REASON(reason)], 'saved', null)), none).reason).toBe('score_without_evidence');
        expect(verdict(a('—', 'Not enough comparable delivery evidence yet.', 'unavailable'), saved(page([V4_SAVED_REASON(reason)], 'saved', null)), none).reason).toBe('after_reason_differs');
        expect(verdict(a('—', reason, 'unavailable'), saved(page([V4_SAVED_REASON('Needs more')], 'saved', null)), none).reason).toBe('saved_reason_differs');
        expect(verdict(a('—', '', 'unavailable'), saved(page([V4_SAVED_REASON(reason)], 'saved', null)), none).reason).toBe('no_reason');
    });

    it('HOLD, never PASS: another take or owner (cleared, never attributed), unread, not yet saved, still checking, a load error', () => {
        const label = SCORE;
        const ok = after(page([V4_AFTER('measured', label, '')], 'after'));
        const s = saved(page([SAVED_SCORE(label)], 'saved', null));
        const want = shownFor(COMPARISON);
        expect(verdict(null, s, want).reason).toBe('after_recording_unread');
        expect(verdict({ ...ok, takeDigest: d('take-b') }, s, want).reason).toBe('after_other_take');
        expect(verdict({ ...ok, ownerDigest: d('owner-2') }, s, want).reason).toBe('after_other_owner');
        expect(verdict(ok, { ...s, takeDigest: d('take-b') }, want).reason).toBe('saved_other_take');
        expect(verdict(ok, { ...s, ownerDigest: d('owner-2') }, want).reason).toBe('saved_other_owner');
        expect(verdict(ok, null, want).reason).toBe('saved_unread');
        expect(verdict(ok, s, 'unread').reason).toBe('expected_unread');
        expect(verdict({ ...ok, evaluationWritten: null }, s, want).reason).toBe('evaluation_unread');
        expect(verdict({ ...ok, evaluationWritten: false }, s, want).reason).toBe('evaluation_not_written_at_read');
        expect(verdict(after(page([V4_AFTER('checking', '—', CHECKING)], 'after')), s, want).reason).toBe('never_settled');
        expect(verdict(ok, saved(page([V4_SAVED_REASON(CHECKING)], 'saved', null)), want).reason).toBe('never_settled');
        expect(verdict(after(page([V4_AFTER('unavailable', '—', 'Session improvement couldn’t load. You can see it in Progress.')], 'after')), s, want).reason).toBe('load_error');
        expect(verdict(ok, saved(page([V4_SAVED_REASON('Comparison restarted for this recording setup.')], 'saved', null)), want).reason).toBe('saved_history_restarted');
        expect(improvementAfterRecordingVerdict({ takeDigest: null, ownerDigest: d(OWNER), after: ok, saved: s, expected: want }).reason).toBe('no_witness_take');
        for (const st of ['after_recording_unread', 'after_other_take', 'expected_unread', 'never_settled']) expect(st).not.toBe('PASS');
    });
});

describe('the in-page reads', () => {
    it('reads one visible root with its state, value and sentence; a thrown query is unread (null)', () => {
        const r = readImprovementBlocksInPage(AFTER_TAKE_IMPROVEMENT, page([V4_AFTER('measured', '+4.2%', 'L.')], 'after'));
        expect(r).toEqual({ roots: 1, state: 'measured', busy: false, value: '+4.2%', text: 'L.', persistedId: C });
        const broken = { querySelectorAll: () => { throw new Error('detached'); }, documentElement: null } as unknown as Document;
        expect(readImprovementBlocksInPage(AFTER_TAKE_IMPROVEMENT, broken)).toBeNull();
        expect(shownImprovementOf(null)).toBeNull();
    });
    it('a lone "—" value is the no-score placeholder, never the reason; "Checking…" on any line is still checking (CANT-PASS-2)', () => {
        const no = (state: string, value: string, text: string) =>
            shownImprovementOf(readImprovementBlocksInPage(AFTER_TAKE_IMPROVEMENT, page([V4_AFTER(state, value, text)], 'after')));
        expect(no('unavailable', '—', 'Your first comparable session sets the starting point.')).toEqual({ kind: 'text', text: 'Your first comparable session sets the starting point.' });
        expect(no('unavailable', '—', '')).toEqual({ kind: 'text', text: '' });
        // Loading drawn with a state other than "checking": still HOLD, never after_no_percent.
        expect(no('unavailable', '—', 'Checking your newest session\u2026')).toEqual({ kind: 'checking' });
        expect(no('unavailable', 'Checking…', '')).toEqual({ kind: 'checking' });
        expect(no('measured', '+4.2%', 'L.')).toEqual({ kind: 'score', label: '+4.2%', change: 'L.' });
        expect(no('measured', SCORE, CHANGE)).toEqual({ kind: 'score', label: SCORE, change: CHANGE });
        expect(no('measured', '48 / 80', CHANGE)).toEqual({ kind: 'score', label: '48 / 80', change: CHANGE });
        expect(no('measured', '48 / 90', CHANGE)).toEqual({ kind: 'text', text: CHANGE });
    });
    it('Open Mic: a score out of 80 being read again for its transcript points is not the answer; the one out of 100 is', async () => {
        const read = (value: string, busy: boolean) => ({ roots: 1, state: 'measured', busy, value, text: CHANGE, persistedId: C });
        const of = async (...reads: ReturnType<typeof read>[]) => {
            let n = 0;
            return (await readImprovementScreen({ evaluate: async () => reads[Math.min(n++, reads.length - 1)], waitForTimeout: async () => undefined } as never,
                AFTER_TAKE_IMPROVEMENT, OWNER, { timeoutMs: 2000 })).shown;
        };
        // The feedback is on screen and the second read has started, or starts between two looks.
        expect(await of(read('80 / 80', true), read('96 / 100', false))).toMatchObject({ label: '96 / 100' });
        expect(await of(read('80 / 80', false), read('80 / 80', true), read('96 / 100', false))).toMatchObject({ label: '96 / 100' });
        // CONTROL: a score that stays out of 80 is reported as shown.
        expect(await of(read('80 / 80', false))).toMatchObject({ label: '80 / 80' });
    });
    it('authStorageEntriesInPage lists every key', () => {
        const store = { length: 2, key: (i: number) => ['a', 'sb-x-auth-token'][i], getItem: (k: string) => `v-${k}` };
        expect(authStorageEntriesInPage(store)).toEqual([{ key: 'a', value: 'v-a' }, { key: 'sb-x-auth-token', value: 'v-sb-x-auth-token' }]);
    });
    it('readImprovementScreen returns once two reads in a row agree, polls a checking block until the bound, binds the take', async () => {
        let n = 0;
        const docs = [page([V4_AFTER('checking', '—', CHECKING)], 'after'), page([V4_AFTER('measured', SCORE, CHANGE)], 'after')];
        const fake = { evaluate: async (fn: (a: unknown, doc?: unknown) => unknown, arg: unknown) => fn(arg, docs[Math.min(n++, 1)]), waitForTimeout: async () => undefined };
        const s = await readImprovementScreen(fake as never, AFTER_TAKE_IMPROVEMENT, OWNER, { timeoutMs: 1000 });
        expect(s).toEqual({ takeDigest: d(C), ownerDigest: d(OWNER), shown: { kind: 'score', label: SCORE, change: CHANGE } });
        expect(n).toBe(3);
        let t = 0;
        const stuck = { evaluate: async (fn: (a: unknown, doc?: unknown) => unknown, arg: unknown) => fn(arg, docs[0]), waitForTimeout: async () => { t += 250; } };
        const held = await readImprovementScreen(stuck as never, SAVED_IMPROVEMENT, OWNER, { boundTakeId: 'take-x', timeoutMs: 500, now: () => t });
        expect(held).toMatchObject({ takeDigest: d('take-x'), shown: { kind: 'absent' } });
    });
});

describe('PO 2026-12-27: the points behind the score', () => {
    const ok = breakdownFor('65 / 100')!;
    const of80 = breakdownFor('48 / 80')!;
    it('presses the one score on the page and reads the points its popover lists (ScoreBreakdown.tsx)', () => {
        const root = '[data-testid="after-take-improvement"]';
        const score = '<button data-testid="score-breakdown-trigger">65 / 100</button>';
        const part = (id: string, points: string) => `<li data-testid="score-part-${id}"><span>${id}</span><span data-testid="score-part-points">${points}</span></li>`;
        const popover = `<div data-testid="score-breakdown"><ul>${part('filler', '30 / 30')}${part('pause', '25 / 25')}${part('pace', '10 / 25')}${part('content', '0 / 20')}</ul>`
            + '<p data-testid="score-sum">30 + 25 + 10 + 0 = 65 / 100</p></div>';
        const dom = (html: string) => new JSDOM(`<body>${html}</body>`).window.document;
        const shown = dom(`<div data-testid="after-take-improvement">${score}</div>`);
        let presses = 0;
        shown.querySelector('button')!.addEventListener('click', () => { presses += 1; shown.body.insertAdjacentHTML('beforeend', popover); });
        expect(readBreakdownInPage(undefined, shown)).toEqual({ opened: false, parts: [], sum: null });
        expect(openBreakdownInPage(root, shown)).toBe(true);
        expect(presses).toBe(1);
        const read = readBreakdownInPage(undefined, shown);
        expect(read).toEqual({ opened: true, sum: { earned: 65, outOf: 100 }, parts: [
            { id: 'filler', earned: 30, max: 30 }, { id: 'pause', earned: 25, max: 25 }, { id: 'pace', earned: 10, max: 25 }, { id: 'content', earned: 0, max: 20 }] });
        expect(breakdownProblem('65 / 100', read)).toBeNull();
        // No score, two scores, or a score elsewhere on the page is never pressed.
        for (const html of ['<div data-testid="after-take-improvement"></div>', `<div data-testid="after-take-improvement">${score}${score}</div>`, score]) {
            expect(openBreakdownInPage(root, dom(html))).toBe(false);
        }
        // A part without readable points is not read as zero.
        const unread = readBreakdownInPage(undefined, dom(`<div data-testid="score-breakdown">${part('pace', 'soon')}</div>`));
        expect(unread).toEqual({ opened: true, parts: [{ id: 'pace', earned: NaN, max: NaN }], sum: null });
        expect(breakdownProblem('65 / 100', unread)).toMatchObject({ reason: 'breakdown_parts_wrong' });
    });
    it('adds up, out of 100 and out of 80', () => {
        expect(breakdownProblem('65 / 100', ok)).toBeNull();
        expect(breakdownProblem('48 / 80', of80)).toBeNull();
    });
    it.each<[string, string, string, BreakdownRead]>([
        ['never opened', 'breakdown_not_shown', '65 / 100', { opened: false, parts: [], sum: null }],
        ['a part missing', 'breakdown_parts_wrong', '65 / 100', { ...ok, parts: ok.parts.slice(0, 3) }],
        ['a part too many out of 80', 'breakdown_parts_wrong', '48 / 80', { ...of80, parts: [...of80.parts, { id: 'content', earned: 0, max: 20 }] }],
        ['a part worth the wrong maximum', 'breakdown_parts_wrong', '65 / 100', { ...ok, parts: ok.parts.map((p) => (p.id === 'filler' ? { ...p, max: 40 } : p)) }],
        ['another score than the points', 'breakdown_does_not_add_up', '66 / 100', ok],
        ['a wrong total', 'breakdown_does_not_add_up', '65 / 100', { ...ok, sum: { earned: 64, outOf: 100 } }],
        ['no total', 'breakdown_does_not_add_up', '65 / 100', { ...ok, sum: null }],
    ])('FAIL when it shows %s: %s', (_case, reason, label, read) => { expect(breakdownProblem(label, read)).toMatchObject({ reason }); });
    it('decides the row: a score whose points do not add up FAILs; unread points HOLD', () => {
        const doc = page([V4_AFTER('measured', SCORE, CHANGE)], 'after');
        const s = saved(page([SAVED_SCORE(SCORE)], 'saved', null));
        expect(verdict(after(doc), s, shownFor(COMPARISON)).status).toBe('PASS');
        expect(verdict(after(doc, { breakdown: { ...ok, sum: null } }), s, shownFor(COMPARISON))).toMatchObject({ status: 'FAIL', reason: 'breakdown_does_not_add_up' });
        expect(verdict(after(doc, { breakdown: null }), s, shownFor(COMPARISON))).toMatchObject({ status: 'HOLD', reason: 'breakdown_unread' });
    });
});

/** A fake service-role client: one row per table key, recording every filter. */
const adminOver = (evals: Record<string, unknown>, sessions: unknown[], fail = false) => {
    const filters: string[] = [];
    const q = (table: string, cols: string) => {
        const eqs: Record<string, string> = {};
        const chain = {
            eq: (c: string, val: string) => { eqs[c] = val; filters.push(`${table}.${c}=${val}`); return chain; },
            in: async (_c: string, ids: readonly string[]) => (fail ? { data: null, error: 'boom' }
                : { data: (sessions as Array<{ id: string; user_id: string }>).filter((s) => ids.includes(s.id) && s.user_id === eqs.user_id), error: null }),
            maybeSingle: async () => (fail ? { data: null, error: 'boom' } : { data: evals[eqs.session_id] ?? null, error: null }),
            cols,
        };
        return chain;
    };
    return { admin: { from: (table: string) => ({ select: (cols: string) => q(table, cols) }) } as unknown as ImprovementAdmin, filters };
};

describe('the expected result is the app\'s own calculation and copy (no copied formula)', () => {
    const ev = (id: string, prev: string | null, base: string | null, wpm: number) => ({ session_id: id, user_id: OWNER, eligible: true, cohort_key: 'k',
        duration_seconds: 60, word_count: 120, filler_count: 2, wpm, previous_comparable_session_id: prev, baseline_session_id: base });
    const sess = (id: string, at: string) => ({ id, user_id: OWNER, created_at: at, status: 'completed', product: 'open_mic',
        pause_metrics: { silencePercentage: 20, transitionPauses: 3, extendedPauses: 1, longestPause: 2 }, filler_counts: { um: { count: 2 }, total: { count: 2 } } });
    const evals = { [C]: ev(C, 'take-b', 'take-a', 150), 'take-b': ev('take-b', 'take-a', 'take-a', 200), 'take-a': ev('take-a', null, null, 210) };
    const sessions = [sess(C, '2026-12-24T10:03:00Z'), sess('take-b', '2026-12-24T10:02:00Z'), sess('take-a', '2026-12-24T10:01:00Z')];

    it('equals readSessionImprovement over the same rows, with the app\'s label and reason; owner pinned on every select', async () => {
        const { admin, filters } = adminOver(evals, sessions);
        const got = await expectedSessionImprovement(admin, C, OWNER, loadCalc);
        const direct = await readSessionImprovement(C, OWNER, { evaluation: async (id) => evals[id] as never ?? null, sessions: async (ids) => sessions.filter((s) => ids.includes(s.id)) as never });
        expect(got).toEqual({ status: direct.status, scoreLabel: sessionImprovementScoreLabel(direct), changeLabel: sessionImprovementChangeLabel(direct), reason: sessionImprovementReason(direct) });
        expect(filters.filter((f) => f.endsWith(`user_id=${OWNER}`)).length).toBe(filters.filter((f) => f.includes('.user_id=')).length);
        expect(filters.some((f) => f.includes('formula_version='))).toBe(true);
    });
    it('a failed read, a missing argument or a module that cannot load is unread (HOLD), never "unavailable"', async () => {
        expect(await expectedSessionImprovement(adminOver(evals, sessions, true).admin, C, OWNER, loadCalc)).toBe('unread');
        expect(await expectedSessionImprovement(null, C, OWNER)).toBe('unread');
        expect(await expectedSessionImprovement(adminOver(evals, sessions).admin, C, null)).toBe('unread');
        const noLoad = async (): Promise<CalcModule> => { throw new Error('cannot load'); };
        expect(await expectedSessionImprovement(adminOver(evals, sessions).admin, C, OWNER, noLoad)).toBe('unread');
        expect(await evaluationWritten(adminOver(evals, sessions).admin, C, OWNER, noLoad)).toBeNull();
    });
    it('evaluationWritten: true for a written row, false for none, null when the read fails', async () => {
        expect(await evaluationWritten(adminOver(evals, sessions).admin, C, OWNER, loadCalc)).toBe(true);
        expect(await evaluationWritten(adminOver({}, sessions).admin, C, OWNER, loadCalc)).toBe(false);
        expect(await evaluationWritten(adminOver(evals, sessions, true).admin, C, OWNER, loadCalc)).toBeNull();
    });
    it('PO 2026-12-27: the points behind the score are read once it is pressed, and a score nobody can press says so', async () => {
        const doc = page([V4_AFTER('measured', SCORE, CHANGE)], 'after');
        const shownBreakdown = breakdownFor(SCORE);
        const read = (press: boolean, answers: Array<BreakdownRead | null>) => readAfterRecordingImprovement({ evaluate: async (fn: (a: unknown, doc?: unknown) => unknown, arg: unknown) => {
            if (fn === (authStorageEntriesInPage as unknown)) return [];
            if (fn === (openBreakdownInPage as unknown)) return press;
            if (fn === (readBreakdownInPage as unknown)) return answers.length > 1 ? answers.shift() : answers[0];
            return fn(arg, doc);
        }, waitForTimeout: async () => undefined } as never, { admin: adminOver(evals, sessions).admin, takeId: C, ownerUid: OWNER }, 1000, loadCalc);
        const closed = { opened: false, parts: [], sum: null };
        expect((await read(true, [closed, shownBreakdown])).breakdown).toEqual(shownBreakdown);
        expect((await read(true, [closed])).breakdown).toEqual(closed);
        expect((await read(false, [null])).breakdown).toEqual(closed);
    });
    it('readAfterRecordingImprovement: the page\'s own owner, the after screen, and whether the evaluation existed', async () => {
        const doc = page([V4_AFTER('measured', SCORE, CHANGE)], 'after');
        const fake = { evaluate: async (fn: (a: unknown, doc?: unknown) => unknown, arg: unknown) =>
            (fn === (authStorageEntriesInPage as unknown) ? [] : fn(arg, doc)), waitForTimeout: async () => undefined };
        const r = await readAfterRecordingImprovement(fake as never, { admin: adminOver(evals, sessions).admin, takeId: C, ownerUid: OWNER }, 1000, loadCalc);
        expect(r).toMatchObject({ takeDigest: d(C), ownerDigest: null, shown: { kind: 'score', label: SCORE, change: CHANGE }, evaluationWritten: true });
    });
});

describe('J1.a: a coached take shows its score out of 100', () => {
    type Input = Parameters<typeof outOf100Verdict>[0];
    const after = (shown: AfterRecordingImprovement['shown'], breakdown: BreakdownRead | null = breakdownFor(SCORE)!): AfterRecordingImprovement =>
        ({ takeDigest: digest(C), ownerDigest: digest(OWNER), shown, evaluationWritten: true, breakdown });
    const score = (label: string): AfterRecordingImprovement['shown'] => ({ kind: 'score', label, change: null } as never);
    const good: Input = { takeDigest: digest(C), ownerDigest: digest(OWNER), after: after(score(SCORE)), pointsSaved: true,
        expected: { status: 'baseline', scoreLabel: SCORE, changeLabel: null, reason: null } as never };

    it('PASS only for the app\'s own number out of 100 whose four parts add up', () => {
        expect(digest(C)).toBe(d(C));
        expect(outOf100Verdict(good)).toMatchObject({ status: 'PASS', reason: 'out_of_100' });
    });
    it.each<[string, 'FAIL' | 'HOLD', string, Partial<Input>]>([
        ['still out of 80 after the coaching', 'FAIL', 'not_out_of_100', { after: after(score('48 / 80'), breakdownFor('48 / 80')!) }],
        ['coaching saved without its transcript levels', 'FAIL', 'transcript_points_not_saved', { pointsSaved: false }],
        ['a different number from the calculation', 'FAIL', 'score_differs', { after: after(score('66 / 100')) }],
        ['no score, only a reason', 'FAIL', 'no_score', { after: after({ kind: 'text', text: 'why' } as never) }],
        ['no Session improvement at all', 'FAIL', 'score_block_wrong', { after: after({ kind: 'absent' } as never) }],
        ['parts that do not add up', 'FAIL', 'breakdown_parts_wrong', { after: after(score(SCORE), { ...breakdownFor(SCORE)!, parts: breakdownFor(SCORE)!.parts.slice(0, 3) }) }],
        ['the points were not read', 'HOLD', 'breakdown_unread', { after: after(score(SCORE), null) }],
        ['another take on screen', 'HOLD', 'score_of_another_take', { takeDigest: digest('take-d') }],
        ['another owner on screen', 'HOLD', 'score_of_another_take', { ownerDigest: digest('owner-2') }],
        ['the page was not read', 'HOLD', 'score_unread', { after: null }],
        ['still checking', 'HOLD', 'score_never_settled', { after: after({ kind: 'checking' } as never) }],
        ['the saved levels were not read', 'HOLD', 'saved_score_unread', { pointsSaved: null }],
        ['the calculation was not read', 'HOLD', 'saved_score_unread', { expected: 'unread' }],
    ])('%s: %s %s', (_case, status, reason, change) => { expect(outOf100Verdict({ ...good, ...change })).toMatchObject({ status, reason }); });

    it('reads only this owner\'s take, and an unread row is never "not saved"', async () => {
        const asked: string[] = [];
        const reader = (answer: unknown) => {
            const q = { select: (c: string) => { asked.push(c); return q; }, eq: (k: string, v: string) => { asked.push(`${k}=${v}`); return q; },
                maybeSingle: () => (answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer)) };
            return { from: (t: string) => { asked.push(t); return q; } } as unknown as ImprovementAdmin;
        };
        expect(await transcriptPointsSaved(reader({ data: { transcript_points: { version: 'transcript_points_v1' } }, error: null }), C, OWNER)).toBe(true);
        expect(asked).toEqual(['sessions', 'transcript_points', `user_id=${OWNER}`, `id=${C}`]);
        expect(await transcriptPointsSaved(reader({ data: { transcript_points: null }, error: null }), C, OWNER)).toBe(false);
        for (const unread of [{ data: null, error: null }, { data: null, error: { code: 'x' } }, new Error('down')]) {
            expect(await transcriptPointsSaved(reader(unread), C, OWNER)).toBeNull();
        }
        expect(await transcriptPointsSaved(null, C, OWNER)).toBeNull();
        expect(await transcriptPointsSaved(reader({}), null, OWNER)).toBeNull();
    });
    it('is required of J1.a, and its failure reasons can be published', () => {
        const { OUT_OF_100_REASONS } = createRequire(import.meta.url)('../../tools/cloud-test/nightly/fail-codes.cjs') as { OUT_OF_100_REASONS: Set<string> };
        const source = readFileSync('tests/live/helpers/rwtSessionImprovementShown.ts', 'utf8');
        const body = source.slice(source.indexOf('export function outOf100Verdict'), source.indexOf('/** The structural page the reads need'));
        const own = [...body.matchAll(/v\('(?:FAIL|HOLD)', '([a-z0-9_]+)'/g)].map((m) => m[1]);
        const parts = [...source.matchAll(/reason: '(breakdown_[a-z_]+)'/g)].map((m) => m[1]);
        expect(own.length).toBeGreaterThan(8);
        expect([...new Set([...own, ...parts])].sort()).toEqual([...OUT_OF_100_REASONS].sort());
        expect(readFileSync('tests/live/helpers/rwtAcceptance.ts', 'utf8').split("'a coached take shows its score out of 100'")).toHaveLength(3);
    });
});
