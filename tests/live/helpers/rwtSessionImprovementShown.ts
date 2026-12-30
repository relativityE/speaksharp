/**
 * Finding 51 (PO-approved, Elon's UI review Dec 24): the after-recording screen shows the take's Session improvement, or says why
 * it can't be calculated, and it is the SAME result the take's reopened saved session shows, both from the app's own calculation.
 *
 * Markers (Elon's combined UI fix v4, d30b9789 on 0045e15a):
 *   after recording  components/progress/AfterTakeImprovement.tsx:36-48, inside the after-state shell's rail
 *                    (SessionOverhaulView.tsx `rail={… <AfterTakeImprovement …/>}`, SessionShell.tsx:65-66):
 *                    root `after-take-improvement` with `data-state` 'measured' | 'checking' | 'unavailable',
 *                    `after-take-improvement-value` ("55 / 100", or "48 / 80" without transcript points, else "—"), `after-take-improvement-detail`
 *                    ("+15 pts vs. your first session (40)" or the baseline line, or the reason, or the load-error sentence).
 *   saved session    components/progress/SessionImprovement.tsx:23-46 inside ProgressPanel.tsx:134-137 (`progress-panel`):
 *                    root `session-improvement`; `session-improvement-value` and `session-improvement-change` for a
 *                    session with a score; otherwise `session-improvement-reason`.
 *   PO 2026-12-24    a score out of 100 plus points against the average of up to four earlier matching sessions; never a percentage.
 *   One copy source  services/progress/sessionImprovementCopy.ts: sessionImprovementScoreLabel, sessionImprovementChangeLabel and
 *                    sessionImprovementReason, used by both components. The check loads the same module, so it never restates the wording.
 *
 * Today's app (0045e15a) renders no Session improvement after recording → FAIL missing_after_recording.
 *
 * Witness take: J1.b's repeat take C. After recording, C's block is read inside J1.b's existing coaching-witness wait (the spec
 * hands the read to J1.d in memory, elon-hunks/H51); J1.d already reopens C at `/progress/<C>` and reads the saved block there.
 * Expected = the app's own `readSessionImprovement` (services/progress/sessionImprovement.ts), fed by exactly the two selects
 * `loadSessionImprovement` makes, run on the leg's service-role client with the owner pinned. The formula is never copied here.
 *
 * Loading the app's module in Playwright's Node process: sessionImprovement.ts → @/lib/supabaseClient (import.meta.env read only
 * inside getSupabaseClient, never at load), @/lib/logger (import.meta.env guarded by try/catch), pino, @supabase/supabase-js (both
 * root dependencies), and pure utils already loaded by the J1 spec through rwtFillerOracle → utils/nextAction. Loaded lazily, so a
 * load failure only HOLDs this row ('expected_unread'), never the leg.
 *
 * Content-free: take and owner leave as digests; only the parsed kind, the score label and the short product sentence are kept.
 */
import { createHash } from 'node:crypto';
import { extractUidFromAuthStorage } from './proofAuthority';

export const SESSION_IMPROVEMENT_AFTER_RECORDING_ROW = 'session-improvement-after-recording-equals-saved';
/** AfterTakeImprovement.tsx:37,44,46. */
export const AFTER_TAKE_IMPROVEMENT = Object.freeze({
    root: '[data-testid="session-shell"][data-session-state="after"] [data-testid="after-take-improvement"]',
    value: '[data-testid="after-take-improvement-value"]',
    text: '[data-testid="after-take-improvement-detail"]',
});
/** SessionImprovement.tsx:23,27,37,42 inside ProgressPanel.tsx:134. */
export const SAVED_IMPROVEMENT = Object.freeze({
    root: '[data-testid="progress-panel"] [data-testid="session-improvement"]',
    value: '[data-testid="session-improvement-value"]',
    text: '[data-testid="session-improvement-change"], [data-testid="session-improvement-reason"]',
});
/** Either screen's three selectors. */
export interface ImprovementMarkers { readonly root: string; readonly value: string; readonly text: string }

export const digest = (v: string) => createHash('sha256').update(v).digest('hex');
const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

/** What one screen shows of Session improvement. */
export type ShownImprovement =
    /** The score, and the line that says what it is set against. */
    | { kind: 'score'; label: string; change: string }
    | { kind: 'text'; text: string }
    | { kind: 'checking' }
    | { kind: 'load_error' }
    | { kind: 'restarted' }
    | { kind: 'absent' }
    | { kind: 'several' };

/** One page read: visible roots, and for exactly one root its state, value and sentence; plus the page's save marker. */
export interface ImprovementBlocksRead {
    roots: number; state: string | null; busy?: boolean; value: string | null; text: string | null; persistedId: string | null;
}
const UNREAD: ImprovementBlocksRead | null = null;

/**
 * IN the page (self-contained; page.evaluate serialises it). Only VISIBLE roots count. `doc` is the unit test's fake document.
 * null = the read itself failed.
 */
export function readImprovementBlocksInPage(markers: { root: string; value: string; text: string },
    doc?: Pick<Document, 'querySelectorAll' | 'documentElement'>): ImprovementBlocksRead | null {
    const d = doc ?? document;
    try {
        const roots = (Array.from(d.querySelectorAll(markers.root)) as HTMLElement[]).filter((el) => el.getClientRects().length > 0);
        const persistedId = d.documentElement?.getAttribute('data-session-persisted-id') ?? null;
        if (roots.length !== 1) return { roots: roots.length, state: null, value: null, text: null, persistedId };
        const root = roots[0];
        const valueEl = root.querySelector(markers.value);
        const textEl = root.querySelector(markers.text);
        return {
            roots: 1, state: root.getAttribute('data-state'), busy: root.getAttribute('aria-busy') === 'true', persistedId,
            value: valueEl ? (valueEl.textContent ?? '') : null, text: textEl ? (textEl.textContent ?? '') : null,
        };
    } catch {
        return null;
    }
}

/** The app's copy module, as the parser and the verdict use it (sessionImprovementCopy.ts). */
export interface ImprovementCopy {
    /** sessionImprovementReason(undefined): the "still loading" sentence. */
    checking: string;
}

/** A score as sessionImprovementScoreLabel writes it ("55 / 100", "48 / 80"), or any other number shown in its place (the old "+4.2%"). */
const SCORE_LABEL = /^[+\u2212-]?\d+(?:\.\d+)?(?:\s*\/\s*(?:100|80)|%)?$/;
const LOAD_ERROR = /couldn[’']t load/i;
const CHECKING = /^Checking\b/i;
const RESTARTED = /^Comparison restarted for this recording setup\.?$/;

/** What the read shows, parsed the same way on both screens. null = unread. */
export function shownImprovementOf(read: ImprovementBlocksRead | null | undefined, copy: ImprovementCopy | null = null): ShownImprovement | null {
    if (!read) return null;
    if (read.roots === 0) return { kind: 'absent' };
    if (read.roots > 1) return { kind: 'several' };
    const value = clean(read.value);
    const text = clean(read.text);
    // Still loading, however it is drawn: the root's data-state, the app's own "checking" sentence, or a "Checking…" line in either
    // the value or the sentence. A value of only "—" is the no-score placeholder, never the reason (AfterTakeImprovement.tsx:42).
    // A score out of 80 is read again once the take's coaching is shown (aria-busy), so a busy block is not its answer yet.
    if (read.busy || read.state === 'checking' || (copy && text === clean(copy.checking)) || CHECKING.test(text) || CHECKING.test(value)) return { kind: 'checking' };
    if (LOAD_ERROR.test(text)) return { kind: 'load_error' };
    if (RESTARTED.test(text)) return { kind: 'restarted' };
    if (SCORE_LABEL.test(value)) return { kind: 'score', label: value, change: text };
    return { kind: 'text', text };
}

/** The calculation's result, structurally (SessionImprovement in sessionImprovement.ts). */
export type ExpectedImprovement = { status: 'unavailable' } | { status: 'partial'; trends?: unknown }
    | { status: 'baseline' | 'comparison'; score: number; [k: string]: unknown };
/** What the app says for that result, from its own copy module. */
export interface ExpectedShown { status: ExpectedImprovement['status']; scoreLabel: string | null; changeLabel: string | null; reason: string | null }

type Answer = { data: unknown; error: unknown };
/** A filter chain as the two selects use it (Supabase's PostgrestFilterBuilder, structurally). */
export interface ImprovementQuery {
    eq(column: string, value: string): ImprovementQuery;
    in(column: string, values: readonly string[]): PromiseLike<Answer>;
    maybeSingle(): PromiseLike<Answer>;
}
/** The slice of a Supabase client the two selects need (stubbable). */
export interface ImprovementAdmin {
    from(table: string): { select(cols: string): ImprovementQuery };
}
export interface CalcModule {
    readSessionImprovement: (sessionId: string, ownerId: string, ports: {
        evaluation: (id: string) => Promise<never | null>; sessions: (ids: string[]) => Promise<never[] | null>;
        pointsMade: (id: string) => Promise<number | null>;
    }) => Promise<ExpectedImprovement>;
    PROGRESS_FORMULA_VERSION: string;
    sessionImprovementScoreLabel: (r: ExpectedImprovement | undefined) => string | null;
    sessionImprovementChangeLabel: (r: ExpectedImprovement | undefined) => string | null;
    sessionImprovementReason: (r: ExpectedImprovement | undefined) => string | null;
}

/** The app's own modules, loaded lazily (see the module comment). */
export async function loadCalc(): Promise<CalcModule> {
    const calc = await import('../../../frontend/src/services/progress/sessionImprovement');
    const formula = await import('../../../frontend/src/services/progress/buildProgressEvaluation');
    const copy = await import('../../../frontend/src/services/progress/sessionImprovementCopy');
    return {
        readSessionImprovement: calc.readSessionImprovement as unknown as CalcModule['readSessionImprovement'],
        PROGRESS_FORMULA_VERSION: formula.PROGRESS_FORMULA_VERSION,
        sessionImprovementScoreLabel: copy.sessionImprovementScoreLabel as unknown as CalcModule['sessionImprovementScoreLabel'],
        sessionImprovementChangeLabel: copy.sessionImprovementChangeLabel as unknown as CalcModule['sessionImprovementChangeLabel'],
        sessionImprovementReason: copy.sessionImprovementReason as unknown as CalcModule['sessionImprovementReason'],
    };
}

/** loadSessionImprovement's two selects (sessionImprovement.ts loadSessionImprovement), column for column. */
const EVALUATION_COLUMNS = 'session_id,user_id,eligible,cohort_key,duration_seconds,word_count,filler_count,wpm,previous_comparable_session_id,baseline_session_id';
const SESSION_COLUMNS = 'id,user_id,created_at,status,product,pause_metrics,filler_counts,transcript_points';

const bounded = async <T>(p: PromiseLike<T>, ms: number): Promise<T | null> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([Promise.resolve(p), new Promise<null>((r) => { timer = setTimeout(() => r(null), ms); })]);
    } finally { if (timer) clearTimeout(timer); }
};

/**
 * Expected: `readSessionImprovement(sessionId, ownerUid)` over the saved rows, through exactly loadSessionImprovement's two
 * selects with `user_id` pinned, and what the app's copy says for it. 'unread' on any load or read failure (HOLD, never a guess).
 */
export async function expectedSessionImprovement(admin: ImprovementAdmin | null, sessionId: string | null, ownerUid: string | null,
    load: () => Promise<CalcModule> = loadCalc, timeoutMs = 15_000): Promise<ExpectedShown | 'unread'> {
    if (!admin || !sessionId || !ownerUid) return 'unread';
    try {
        const calc = await load();
        let failed = false;
        const result = await bounded(calc.readSessionImprovement(sessionId, ownerUid, {
            evaluation: async (id) => {
                const a = await bounded<Answer>(admin.from('session_progress_evaluations').select(EVALUATION_COLUMNS)
                    .eq('user_id', ownerUid).eq('session_id', id).eq('formula_version', calc.PROGRESS_FORMULA_VERSION).maybeSingle(), timeoutMs);
                if (!a || a.error) { failed = true; return null; }
                return (a.data ?? null) as never;
            },
            sessions: async (ids) => {
                const a = await bounded<Answer>(admin.from('sessions').select(SESSION_COLUMNS).eq('user_id', ownerUid).in('id', ids), timeoutMs);
                if (!a || a.error || !Array.isArray(a.data)) { failed = true; return null; }
                return a.data as never[];
            },
            // The witness take is Open Mic, which has no points: being asked for them means this is not that take.
            pointsMade: async () => { failed = true; return null; },
        }), timeoutMs);
        // A failed read makes the calculation answer 'unavailable'; that is not the app's answer, so it is unread.
        if (!result || failed) return 'unread';
        return { status: result.status, scoreLabel: calc.sessionImprovementScoreLabel(result), changeLabel: calc.sessionImprovementChangeLabel(result), reason: calc.sessionImprovementReason(result) };
    } catch {
        return 'unread';
    }
}

/** Was the take's Progress evaluation row written (it feeds the score)? null = unread. */
export async function evaluationWritten(admin: ImprovementAdmin | null, sessionId: string | null, ownerUid: string | null,
    load: () => Promise<Pick<CalcModule, 'PROGRESS_FORMULA_VERSION'>> = loadCalc, timeoutMs = 10_000): Promise<boolean | null> {
    if (!admin || !sessionId || !ownerUid) return null;
    try {
        const { PROGRESS_FORMULA_VERSION } = await load();
        const a = await bounded<Answer>(admin.from('session_progress_evaluations').select('session_id')
            .eq('user_id', ownerUid).eq('session_id', sessionId).eq('formula_version', PROGRESS_FORMULA_VERSION).maybeSingle(), timeoutMs);
        if (!a || a.error) return null;
        return a.data !== null && a.data !== undefined;
    } catch {
        return null;
    }
}

/** The points behind a score, as its popover lists them: "Pace 25 / 25" … and the sum line. Numbers only. */
export interface BreakdownRead { opened: boolean; parts: Array<{ id: string; earned: number; max: number }>; sum: { earned: number; outOf: number } | null }

/** IN the page: presses the score, as a person's tap does. false = there is no single score to press. */
export function openBreakdownInPage(root: string, doc?: Pick<Document, 'querySelectorAll'>): boolean {
    const triggers = Array.from((doc ?? document).querySelectorAll(`${root} [data-testid="score-breakdown-trigger"]`)) as HTMLElement[];
    if (triggers.length !== 1) return false;
    triggers[0].click();
    return true;
}
/** IN the page: what the open popover lists. */
export function readBreakdownInPage(_arg?: unknown, doc?: Pick<Document, 'querySelector'>): BreakdownRead {
    const box = (doc ?? document).querySelector('[data-testid="score-breakdown"]');
    const pair = (text: string | null | undefined) => { const m = /^\s*(\d+)\s*\/\s*(\d+)\s*$/.exec(text ?? ''); return m ? [Number(m[1]), Number(m[2])] : null; };
    if (!box) return { opened: false, parts: [], sum: null };
    const parts = Array.from(box.querySelectorAll('li[data-testid^="score-part-"]')).map((el) => {
        const p = pair(el.querySelector('[data-testid="score-part-points"]')?.textContent);
        return { id: (el.getAttribute('data-testid') ?? '').slice('score-part-'.length), earned: p ? p[0] : NaN, max: p ? p[1] : NaN };
    });
    const sum = /=\s*(\d+)\s*\/\s*(\d+)/.exec(box.querySelector('[data-testid="score-sum"]')?.textContent ?? '');
    return { opened: true, parts, sum: sum ? { earned: Number(sum[1]), outOf: Number(sum[2]) } : null };
}

/** PO 2026-12-27, the points each part can earn. Written out here, not read from the app, so a changed weight is noticed. */
const PART_MAX: Readonly<Record<string, number>> = { filler: 30, pause: 25, pace: 25, content: 20 };

/** Do the points shown make the score shown? null = yes; otherwise what a person would see wrong. */
export function breakdownProblem(label: string, b: BreakdownRead): { reason: string; detail: string } | null {
    if (!b.opened) return { reason: 'breakdown_not_shown', detail: 'pressing the score showed no points behind it' };
    const score = /^(\d+) \/ (\d+)$/.exec(label);
    const want = score?.[2] === '100' ? ['filler', 'pause', 'pace', 'content'] : ['filler', 'pause', 'pace'];
    if (b.parts.length !== want.length || !want.every((id) => b.parts.some((p) => p.id === id && p.max === PART_MAX[id] && p.earned >= 0 && p.earned <= p.max))) {
        return { reason: 'breakdown_parts_wrong', detail: `the points listed are not ${want.map((id) => PART_MAX[id]).join(' + ')}` };
    }
    const earned = b.parts.reduce((n, p) => n + p.earned, 0);
    if (!score || earned !== Number(score[1]) || b.sum?.earned !== earned || b.sum.outOf !== Number(score[2])) {
        return { reason: 'breakdown_does_not_add_up', detail: 'the points listed do not add up to the score shown' };
    }
    return null;
}

/** Were this take's transcript levels saved (they are the last 20 of its 100 points)? null = unread. */
export async function transcriptPointsSaved(admin: ImprovementAdmin | null, sessionId: string | null, ownerUid: string | null, timeoutMs = 10_000): Promise<boolean | null> {
    if (!admin || !sessionId || !ownerUid) return null;
    try {
        const a = await bounded<Answer>(admin.from('sessions').select('transcript_points').eq('user_id', ownerUid).eq('id', sessionId).maybeSingle(), timeoutMs);
        if (!a || a.error || a.data === null || typeof a.data !== 'object') return null;
        return (a.data as { transcript_points?: unknown }).transcript_points != null;
    } catch {
        return null;
    }
}

/**
 * J1.a's first take has AI coaching, so once that coaching is on screen the score is out of 100: the app's own number for this saved
 * take, with four listed parts that add up to it. A score out of 80 there is a failure. Judge only a take whose coaching answered.
 */
export function outOf100Verdict(o: {
    takeDigest: string | null; ownerDigest: string | null; after: AfterRecordingImprovement | null | undefined;
    pointsSaved: boolean | null; expected: ExpectedShown | 'unread' | null | undefined;
}): ImprovementVerdict {
    const shown = o.after?.shown;
    if (!o.takeDigest || !o.ownerDigest || !o.after || !shown) return v('HOLD', 'score_unread', 'the score of the coached take was not read');
    if (o.after.takeDigest !== o.takeDigest || o.after.ownerDigest !== o.ownerDigest) return v('HOLD', 'score_of_another_take', 'the score read was not this take\'s and this owner\'s');
    if (shown.kind === 'absent' || shown.kind === 'several') return v('FAIL', 'score_block_wrong', 'the review does not show Session improvement exactly once');
    if (shown.kind === 'checking' || shown.kind === 'load_error' || shown.kind === 'restarted') return v('HOLD', 'score_never_settled', 'the score was still being read, or could not be loaded');
    if (o.pointsSaved === null || !o.expected || o.expected === 'unread') return v('HOLD', 'saved_score_unread', 'the saved values behind the score could not be read');
    if (!o.pointsSaved) return v('FAIL', 'transcript_points_not_saved', 'the coaching was saved without the transcript levels, so the score cannot be out of 100');
    if (shown.kind !== 'score') return v('FAIL', 'no_score', 'the coached take shows no score');
    if (!/^\d+ \/ 100$/.test(shown.label)) return v('FAIL', 'not_out_of_100', 'the coached take still shows a score that is not out of 100');
    if (shown.label !== o.expected.scoreLabel) return v('FAIL', 'score_differs', 'the score shown differs from the app\'s calculation over the saved take');
    if (!o.after.breakdown) return v('HOLD', 'breakdown_unread', 'the points behind the score were not read');
    const wrong = breakdownProblem(shown.label, o.after.breakdown);
    return wrong ? v('FAIL', wrong.reason, wrong.detail) : v('PASS', 'out_of_100', 'the coached take shows the app\'s own score out of 100, and its four parts add up to it');
}

/** The structural page the reads need (no Playwright import). */
export interface ImprovementPage {
    evaluate<R, A>(fn: (arg: A) => R, arg: A): Promise<R>;
    waitForTimeout(ms: number): Promise<void>;
}

/** One screen's read, bound to the take the page showed and the owner signed in (digests only). */
export interface ImprovementScreen { takeDigest: string | null; ownerDigest: string | null; shown: ShownImprovement | null }
export interface AfterRecordingImprovement extends ImprovementScreen {
    /** Was the take's evaluation row written when the after-recording screen was read? null = unread. */
    evaluationWritten: boolean | null;
    /** The points behind the score, when it had one. null = unread. */
    breakdown?: BreakdownRead | null;
}

/** The loading sentence, from the app's copy (null when the module does not load: then only `data-state` says "checking"). */
async function copyOf(load: () => Promise<CalcModule>): Promise<ImprovementCopy | null> {
    try { const c = await load(); return { checking: c.sessionImprovementReason(undefined) ?? '' }; } catch { return null; }
}

/**
 * Poll one screen (bounded; no fixed wait: it returns as soon as the block has settled). AfterTakeImprovement.tsx re-reads an
 * early "unavailable" up to 6 times 2 s apart while showing "checking", so the bound is 15 s; on the fixed app the block has
 * normally settled long before the read (it is taken after J1.b's coaching-witness wait). A block still checking or absent at
 * the bound is returned as such. `boundTakeId`: the take the caller already proved the page loaded (J1.d: the saved review's own
 * `data-session-id`); when undefined, the page's save marker names the take (the after-recording screen).
 */
export async function readImprovementScreen(page: ImprovementPage, markers: ImprovementMarkers, ownerUid: string | null,
    o: { boundTakeId?: string | null; timeoutMs?: number; now?: () => number; load?: () => Promise<CalcModule> } = {}): Promise<ImprovementScreen> {
    const timeoutMs = o.timeoutMs ?? 15_000;
    const now = o.now ?? Date.now;
    const copy = await copyOf(o.load ?? loadCalc);
    const deadline = now() + timeoutMs;
    let read: ImprovementBlocksRead | null = UNREAD;
    let settled: string | null = null;
    for (let i = 0; i < Math.ceil(timeoutMs / 250) + 1; i += 1) {
        read = await page.evaluate(readImprovementBlocksInPage, markers).catch(() => null);
        const shown = shownImprovementOf(read, copy);
        // The same answer twice in a row: a re-read that starts just after the coaching appears is never missed.
        const answer = shown && shown.kind !== 'checking' && shown.kind !== 'absent' ? JSON.stringify(shown) : null;
        if (answer !== null && answer === settled) break;
        settled = answer;
        if (now() >= deadline) break;
        await page.waitForTimeout(250);
    }
    const take = o.boundTakeId !== undefined ? o.boundTakeId : read?.persistedId ?? null;
    return { takeDigest: take ? digest(take) : null, ownerDigest: ownerUid ? digest(ownerUid) : null, shown: shownImprovementOf(read, copy) };
}

/** IN the page: the local-storage entries the page's own Supabase session lives in (the uid is extracted outside the page). */
export function authStorageEntriesInPage(storage?: Pick<Storage, 'length' | 'key' | 'getItem'>): Array<{ key: string; value: string }> {
    const s = storage ?? localStorage;
    const out: Array<{ key: string; value: string }> = [];
    for (let i = 0; i < s.length; i += 1) { const k = s.key(i); if (k) out.push({ key: k, value: s.getItem(k) ?? '' }); }
    return out;
}

/**
 * J1.b, after C's save is acknowledged and its review is on screen: C's after-recording Session improvement, the owner the page's
 * own session names, and whether C's evaluation row existed at that moment. One call; the spec adds nothing else.
 */
export async function readAfterRecordingImprovement(page: ImprovementPage, o: { admin: ImprovementAdmin | null; takeId: string | null; ownerUid: string | null },
    timeoutMs = 15_000, load: () => Promise<CalcModule> = loadCalc): Promise<AfterRecordingImprovement> {
    const entries = await page.evaluate(authStorageEntriesInPage, undefined).catch(() => null);
    const pageOwnerUid = entries ? extractUidFromAuthStorage(entries) : null;
    const screen = await readImprovementScreen(page, AFTER_TAKE_IMPROVEMENT, pageOwnerUid, { timeoutMs, load });
    let breakdown: BreakdownRead | null = null;
    const pressed = screen.shown?.kind === 'score' ? await page.evaluate(openBreakdownInPage, AFTER_TAKE_IMPROVEMENT.root).catch(() => null) : null;
    if (pressed === false) breakdown = { opened: false, parts: [], sum: null }; // a score nobody can press
    if (pressed) {
        for (let i = 0; i < 12 && !breakdown?.opened; i += 1) {
            if (i > 0) await page.waitForTimeout(250);
            breakdown = await page.evaluate(readBreakdownInPage, undefined).catch(() => null);
        }
        await page.evaluate(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); }, undefined).catch(() => undefined);
    }
    return { ...screen, evaluationWritten: await evaluationWritten(o.admin, o.takeId, o.ownerUid, load), breakdown };
}

export type ImprovementVerdict = { status: 'PASS' | 'FAIL' | 'HOLD'; reason: string; detail: string };
const v = (status: ImprovementVerdict['status'], reason: string, detail: string): ImprovementVerdict => ({ status, reason, detail });

/**
 * Finding 51. `takeDigest`/`ownerDigest`: the witness take C and its owner (digests). Order of judgement:
 *  HOLD  no_witness_take; after_recording_unread / saved_unread (a screen was not read).
 *  HOLD  after_other_take / after_other_owner / saved_other_take / saved_other_owner (a screen showed another take or owner:
 *        the read is cleared, never attributed to C).
 *  FAIL  missing_after_recording (today's app), several_after_blocks, missing_on_saved_session, several_saved_blocks.
 *  HOLD  expected_unread, evaluation_unread, evaluation_not_written_at_read, never_settled (a screen still checking),
 *        load_error (a screen said it couldn't load), saved_history_restarted (the saved panel speaks of a restarted setup).
 *  comparison / baseline: both screens show exactly the app's score label for the calculation (FAIL after_no_score / saved_no_score /
 *        after_score_differs / saved_score_differs) and its line of points or baseline (FAIL after_change_differs / saved_change_differs).
 *  partial / unavailable: neither screen shows a score (FAIL score_without_evidence), and both show exactly the
 *        app's reason sentence for that result (FAIL after_reason_differs / saved_reason_differs; no_reason when one is empty).
 */
export function improvementAfterRecordingVerdict(o: {
    takeDigest: string | null; ownerDigest: string | null;
    after: AfterRecordingImprovement | null | undefined; saved: ImprovementScreen | null | undefined;
    expected: ExpectedShown | 'unread' | null | undefined;
}): ImprovementVerdict {
    if (!o.takeDigest || !o.ownerDigest) return v('HOLD', 'no_witness_take', 'J1.b left no repeat take to witness Session improvement on');
    if (!o.after || !o.after.shown) return v('HOLD', 'after_recording_unread', 'the after-recording Session improvement of the repeat take was not read');
    if (o.after.takeDigest !== o.takeDigest) return v('HOLD', 'after_other_take', 'the after-recording screen read was not the repeat take\'s');
    if (o.after.ownerDigest !== o.ownerDigest) return v('HOLD', 'after_other_owner', 'the after-recording screen read was not the run owner\'s');
    if (o.after.shown.kind === 'absent') return v('FAIL', 'missing_after_recording', 'the after-recording screen shows no Session improvement (neither a score nor why there is none)');
    if (o.after.shown.kind === 'several') return v('FAIL', 'several_after_blocks', 'the after-recording screen shows Session improvement more than once');
    if (!o.saved || !o.saved.shown) return v('HOLD', 'saved_unread', 'the repeat take\'s reopened saved session was not read');
    if (o.saved.takeDigest !== o.takeDigest) return v('HOLD', 'saved_other_take', 'the reopened saved session read was not the repeat take\'s');
    if (o.saved.ownerDigest !== o.ownerDigest) return v('HOLD', 'saved_other_owner', 'the reopened saved session read was not the run owner\'s');
    if (o.saved.shown.kind === 'absent') return v('FAIL', 'missing_on_saved_session', 'the reopened saved session shows no Session improvement');
    if (o.saved.shown.kind === 'several') return v('FAIL', 'several_saved_blocks', 'the reopened saved session shows Session improvement more than once');
    if (!o.expected || o.expected === 'unread') return v('HOLD', 'expected_unread', 'the app\'s Session improvement calculation over the saved rows could not be read');
    if (o.after.evaluationWritten === null) return v('HOLD', 'evaluation_unread', 'whether the take\'s evaluation existed when the after-recording screen was read is unknown');
    if (!o.after.evaluationWritten) return v('HOLD', 'evaluation_not_written_at_read', 'the after-recording screen was read before the take\'s evaluation was saved');
    if (o.after.shown.kind === 'checking' || o.saved.shown.kind === 'checking') return v('HOLD', 'never_settled', 'a Session improvement block was still checking comparable takes');
    if (o.after.shown.kind === 'load_error' || o.saved.shown.kind === 'load_error') return v('HOLD', 'load_error', 'a Session improvement block said it couldn\'t load');
    if (o.saved.shown.kind === 'restarted') return v('HOLD', 'saved_history_restarted', 'the saved session says its comparison restarted for this recording setup');
    const after = o.after.shown;
    const saved = o.saved.shown;
    const want = o.expected;
    if (want.status === 'comparison' || want.status === 'baseline') {
        if (after.kind !== 'score') return v('FAIL', 'after_no_score', 'the after-recording screen shows no score although the calculation has one');
        if (saved.kind !== 'score') return v('FAIL', 'saved_no_score', 'the saved session shows no score although the calculation has one');
        if (after.label !== want.scoreLabel) return v('FAIL', 'after_score_differs', 'the after-recording score differs from the app\'s calculation for this take');
        if (saved.label !== want.scoreLabel) return v('FAIL', 'saved_score_differs', 'the saved session\'s score differs from the app\'s calculation for this take');
        if (after.change !== want.changeLabel) return v('FAIL', 'after_change_differs', 'the after-recording points or baseline line differs from the app\'s calculation for this take');
        if (saved.change !== want.changeLabel) return v('FAIL', 'saved_change_differs', 'the saved session\'s points or baseline line differs from the app\'s calculation for this take');
        if (!o.after.breakdown) return v('HOLD', 'breakdown_unread', 'the points behind the after-recording score were not read');
        const wrong = breakdownProblem(after.label, o.after.breakdown);
        if (wrong) return v('FAIL', wrong.reason, wrong.detail);
        return v('PASS', `same_score_${want.status}`, 'after recording and on the reopened saved session the take shows the same Session improvement score and points, the app\'s own calculation, and the points listed behind it add up to it');
    }
    if (after.kind === 'score' || saved.kind === 'score') return v('FAIL', 'score_without_evidence', 'a Session improvement score is shown although the calculation has none for this take');
    if (after.kind !== 'text' || saved.kind !== 'text' || after.text === '' || saved.text === '') return v('FAIL', 'no_reason', 'a screen shows no score and does not say why');
    const reason = clean(want.reason);
    if (after.text !== reason) return v('FAIL', 'after_reason_differs', 'the after-recording screen gives a different reason for having no score than the app\'s copy for this take');
    if (saved.text !== reason) return v('FAIL', 'saved_reason_differs', 'the saved session gives a different reason for having no score than the after-recording screen');
    return v('PASS', `same_reason_${want.status}`, 'after recording and on the reopened saved session the take says, in the same words, why there is no Session improvement score');
}
