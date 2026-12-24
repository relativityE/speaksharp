/**
 * Nightly audit Dec 24, M12 (#1046 rule; R7 "a control does what it says"): no Focus Points review shows an "Add your filler
 * words" control that does nothing. Sam's ruling (Dec 24, Slack): use the existing own-word action if it is wired, otherwise remove
 * the button. So the check FAILs only a control that is shown and, pressed, opens nothing; it PASSes when the control is absent or
 * opens the existing own-word editor. Pure verdict, a self-contained in-page observer, and its Node side. No Playwright import.
 *
 * v5 (SessionAfterState.tsx:74-81 at v5): the footer falls back (`fillerFooter ?? (…)`) to a footer whose `after-add-fillers` "Add
 * your filler words" is a <button> with no onClick. A Focus review passes `null` for the footer whenever its coverage has no
 * highlighted quote yet, i.e. while it is still checking after Stop (SessionOverhaulView.tsx:1360-1363 at v5): the first
 * after-state commit always has no coverage, so the dead button renders for at least one commit and normally for seconds.
 * v6b2 (this tree, SessionAfterState.tsx:75-77): the fallback footer is `after-stats` alone; `after-add-fillers` is rendered nowhere.
 * The app's own-word action is the Open Mic start's "Edit" popover (TrackedFillerWordsCard.tsx:39-60), whose editor input is
 * `user-filler-words-input` (UserFillerWordsManager.tsx:79). Nothing is typed: the editor is only seen, then closed (Escape).
 *
 * Deterministic (HOLDS-BARS.md §3): a MutationObserver is armed in the page BEFORE the first take's Stop, so the control is seen
 * the moment it renders however briefly; it calls one exposed binding, and Node presses it at once (no 250 ms sampling gap).
 * Wiring: J3.a and J3.b, armed before the first take's Stop, read when the rail settles (rwtFocusPointsJourney row 11). 0 s if the
 * control never shows; at most one press (≤ 4 s) when it does.
 */

export const FOCUS_ADD_FILLERS_ROW = 'Focus review shows no dead filler-word control';

/** The review's filler-word control (v5's id; v6b2 renders it nowhere), and the existing own-word editor a working one must open. */
export const ADD_FILLERS_TESTID = 'after-add-fillers';
export const OWN_WORD_EDITOR_TESTID = 'user-filler-words-input';
/** The page-side names: the binding the observer calls, and where it keeps its record. */
export const ADD_FILLERS_BINDING = '__ssAddFillersShown';
export const ADD_FILLERS_RECORD = '__ssAddFillersRecord';
/** A control shown for less than this, and gone before it could be pressed, could not be pressed by a person either. */
export const UNPRESSABLE_MS = 300;

/** What the observer keeps in the page (serialisable). Times are the page's `performance.now()`. */
export interface AddFillersRecord { maxShown: number; intervals: Array<{ shownAt: number; goneAt: number | null }>; readAt: number }

type ObserverCtor = new (cb: () => void) => { observe(target: unknown, options: Record<string, unknown>): void; disconnect(): void };
/** The unit test's stand-ins for the page globals. */
export interface InPageEnv { doc: Pick<Document, 'querySelectorAll'> & { documentElement?: unknown }; win: Record<string, unknown>; MO: ObserverCtor; now: () => number }

/**
 * Self-contained (page.evaluate serialises it): arms one observer over the whole document (re-arming replaces the last one). On every
 * change it counts the control; when it appears it records the time and calls the binding, when it goes it records that too.
 */
export function armAddFillersObserverInPage(a: { id: string; binding: string; record: string; env?: InPageEnv }): boolean {
    const doc = a.env?.doc ?? document;
    const win = (a.env?.win ?? window) as unknown as Record<string, unknown>;
    const MO = a.env?.MO ?? (MutationObserver as unknown as ObserverCtor);
    const now = a.env?.now ?? (() => performance.now());
    const old = win[`${a.record}Observer`] as { disconnect(): void } | undefined;
    if (old) old.disconnect();
    const rec: AddFillersRecord = { maxShown: 0, intervals: [], readAt: now() };
    let shown = 0;
    const check = () => {
        // By id, and by what a person reads: any button or link that says "Add your filler words", under whatever id.
        const byId = Array.from(doc.querySelectorAll(`[data-testid="${a.id}"]`));
        const byText = Array.from(doc.querySelectorAll('button,a,[role="button"]')).filter((e) => /add your filler words/i.test(e.textContent ?? ''));
        const n = new Set<unknown>([...byId, ...byText]).size;
        rec.maxShown = Math.max(rec.maxShown, n);
        if (n > 0 && shown === 0) {
            rec.intervals.push({ shownAt: now(), goneAt: null });
            const call = win[a.binding];
            if (typeof call === 'function') { try { Promise.resolve((call as () => unknown)()).catch(() => undefined); } catch { /* binding gone */ } }
        }
        if (n === 0 && shown > 0 && rec.intervals.length > 0) rec.intervals[rec.intervals.length - 1].goneAt = now();
        shown = n;
    };
    const observer = new MO(check);
    observer.observe(doc.documentElement ?? doc, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-testid'] });
    win[`${a.record}Observer`] = observer;
    win[a.record] = rec;
    check();
    return true;
}

/** Self-contained (page.evaluate): a copy of the record (null when none was armed in this document); `stop` disconnects it. */
export function readAddFillersRecordInPage(a: { record: string; stop: boolean; env?: Pick<InPageEnv, 'win' | 'now'> }): AddFillersRecord | null {
    const win = (a.env?.win ?? window) as unknown as Record<string, unknown>;
    const now = a.env?.now ?? (() => performance.now());
    const rec = win[a.record] as AddFillersRecord | undefined;
    if (!rec) return null;
    if (a.stop) { (win[`${a.record}Observer`] as { disconnect(): void } | undefined)?.disconnect(); delete win[`${a.record}Observer`]; }
    return { maxShown: rec.maxShown, intervals: rec.intervals.map((i) => ({ ...i })), readAt: now() };
}

/** The slice of a Playwright page the watch uses (stubbable). */
export interface AddFillersPage {
    evaluate<R, A>(fn: (arg: A) => R, arg: A): Promise<R>;
    exposeBinding(name: string, cb: (source: unknown) => unknown): Promise<unknown>;
    getByTestId(id: string): { first(): { click(o: { timeout: number }): Promise<unknown>; waitFor(o: { state: 'visible'; timeout: number }): Promise<unknown> } };
    getByRole?(role: 'button', o: { name: RegExp }): { first(): { click(o: { timeout: number }): Promise<unknown> } };
    keyboard: { press(key: string): Promise<unknown> };
}

export interface AddFillersSeen {
    /** The observer was armed in the page and its record read back. */
    armed: boolean;
    /** The most controls in the page at once (-1 when the record was lost). */
    maxShown: number;
    /** The longest time one appearance stayed in the page, in ms (an appearance still shown is measured to the read). */
    longestShownMs: number;
    /** Whether the control was still shown when the record was read. */
    stillShown: boolean;
    /** Whether the one press was made (null: never needed). */
    pressed: boolean | null;
    /** Whether the own-word editor showed after the press (null: not pressed). */
    opened: boolean | null;
}

// One binding per page (Playwright refuses a second registration); it calls whichever watch is current on that page.
const currentPress = new WeakMap<object, () => void>();
const bound = new WeakMap<object, Promise<boolean>>();

/**
 * Arms the in-page observer (call it BEFORE Stop) and returns `stop()`, which reads the record, waits for the one press, and returns
 * what was seen. Never throws: a page that cannot be armed is reported as not armed (HOLD).
 */
export async function armAddFillersWatch(page: AddFillersPage): Promise<{ stop(): Promise<AddFillersSeen> }> {
    let pressed: boolean | null = null;
    let opened: boolean | null = null;
    let pressing: Promise<void> | null = null;
    const press = () => {
        if (pressing) return;
        pressing = (async () => {
            pressed = await page.getByTestId(ADD_FILLERS_TESTID).first().click({ timeout: 1_000 }).then(() => true, () => false)
                || await (page.getByRole?.('button', { name: /add your filler words/i }).first().click({ timeout: 1_000 }) ?? Promise.reject(new Error('no role query')))
                    .then(() => true, () => false);
            if (pressed) {
                opened = await page.getByTestId(OWN_WORD_EDITOR_TESTID).first().waitFor({ state: 'visible', timeout: 2_000 }).then(() => true, () => false);
                await page.keyboard.press('Escape').catch(() => undefined);
            }
        })();
    };
    currentPress.set(page, press);
    if (!bound.has(page)) bound.set(page, page.exposeBinding(ADD_FILLERS_BINDING, () => { currentPress.get(page)?.(); }).then(() => true, () => false));
    await bound.get(page);
    const armed = await page.evaluate(armAddFillersObserverInPage, { id: ADD_FILLERS_TESTID, binding: ADD_FILLERS_BINDING, record: ADD_FILLERS_RECORD })
        .then((ok) => ok === true, () => false);
    return {
        stop: async () => {
            const rec = armed ? await page.evaluate(readAddFillersRecordInPage, { record: ADD_FILLERS_RECORD, stop: true }).catch(() => null) : null;
            // The binding fires as the control renders; if it could not, the read itself is the cue (the control may still be shown).
            if (rec && rec.maxShown > 0 && !pressing) press();
            if (pressing) await (pressing as Promise<void>).catch(() => undefined);
            if (currentPress.get(page) === press) currentPress.delete(page);
            if (!rec) return { armed: false, maxShown: -1, longestShownMs: 0, stillShown: false, pressed, opened };
            const last = rec.intervals[rec.intervals.length - 1];
            return {
                armed: true, maxShown: rec.maxShown, stillShown: !!last && last.goneAt === null,
                longestShownMs: Math.max(0, ...rec.intervals.map((i) => Math.round((i.goneAt ?? rec.readAt) - i.shownAt))),
                pressed, opened,
            };
        },
    };
}

export type AddFillersVerdict = { status: 'PASS' | 'FAIL' | 'HOLD'; reason: string; detail: string };

/**
 * HOLD: not armed or the record lost; shown for UNPRESSABLE_MS or more (or still shown) and not pressed. FAIL: shown twice at once, or
 * pressed and nothing opened. PASS: never shown; pressed and the own-word editor opened; shown only for less than UNPRESSABLE_MS and
 * gone before the press (a person could not press it either).
 */
export function focusAddFillersVerdict(seen: AddFillersSeen | null | undefined): AddFillersVerdict {
    if (!seen || !seen.armed || seen.maxShown < 0) return { status: 'HOLD', reason: 'review_unread', detail: 'the Focus review was not watched from Stop' };
    if (seen.maxShown > 1) return { status: 'FAIL', reason: 'control_twice', detail: 'the Focus review shows the filler-word control more than once' };
    if (seen.maxShown === 0) return { status: 'PASS', reason: 'no_control', detail: 'the Focus review shows no filler-word control' };
    if (seen.pressed && seen.opened) return { status: 'PASS', reason: 'opens_own_word_action', detail: 'the filler-word control opens the own-word editor' };
    if (seen.pressed) return { status: 'FAIL', reason: 'control_does_nothing', detail: 'the "Add your filler words" control shows on the Focus review and does nothing when pressed' };
    if (!seen.stillShown && seen.longestShownMs < UNPRESSABLE_MS) {
        return { status: 'PASS', reason: 'gone_before_pressable', detail: `the filler-word control showed for under ${UNPRESSABLE_MS} ms and was gone before it could be pressed` };
    }
    return { status: 'HOLD', reason: 'control_not_pressed', detail: 'the filler-word control showed but could not be pressed' };
}
