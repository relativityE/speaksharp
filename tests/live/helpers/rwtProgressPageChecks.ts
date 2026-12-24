/**
 * Elon's UI review Dec 24, findings 44, 45, 49 and 50: what a returning person reads on /progress, judged on J1.d's return to
 * Progress (J1.a's run-owned account and its four saved takes). Pure verdicts plus self-contained in-page readers (page.evaluate
 * serialises them; `doc` is the unit test's fake document). Nothing here writes: the Compare ticks are client state only, the
 * "How we worked this out" tap opens a <details>.
 *
 *  44  RuleCard.tsx:45-47        "How we worked this out" names pace, pauses and fillers, and never clarity.
 *  45  SessionComparisonDialog   Compare shows the Progress three measures (pace, pauses /min, fillers /min) for both sessions, each
 *                                equal to that session's Progress row; no Clarity. Read from v4's labelled values in each session
 *                                card (SessionComparisonDialog.tsx:101-112, :127-138); today's dialog (WPM / Clarity / Fillers) FAILs.
 *  49  GoalsSection.tsx           the weekly bar fills saves ÷ goal (100% at the goal); any goal tick is explained (a visible
 *                                `goal-tick-label`, or an aria-label/title on a tick that is not aria-hidden). Today (0045e15a
 *                                :19-40, :122) fills on a 1.5×goal scale with an aria-hidden tick; v4 (:16-27, :109) fills
 *                                actual ÷ goal and has no tick.
 *  50  RuleCard.tsx and others   no visible "Practise" on the page; the practice button reads "Practice …".
 *
 * Content-free: readers return flags, counts, markers and widths; no visible page text leaves the page except the practice
 * button's own short label.
 */
import { DELIVERY_KEYS, type DeliveryKey, type MarkerRead } from './rwtDeliveryMarkers';

export const PROGRESS_METHOD_ROW = 'progress-method-names-three-signals';
export const PROGRESS_COMPARE_ROW = 'progress-compare-shows-three-measures';
export const PROGRESS_GOAL_BAR_ROW = 'progress-goal-bar-fills-to-goal';
export const PROGRESS_PRACTICE_SPELLING_ROW = 'progress-practice-spelled-one-way';

export type PageVerdict = { status: 'PASS' | 'FAIL' | 'HOLD'; reason: string; detail: string };
const pv = (status: PageVerdict['status'], reason: string, detail: string): PageVerdict => ({ status, reason, detail });

type Doc = Pick<Document, 'querySelector' | 'querySelectorAll'> & { body?: { innerText?: string } | null };

// ── 44: "How we worked this out" ────────────────────────────────────────────────────────────────────────────────────────────

/** What the opened method shows, as flags. `cards`: rule cards on the page; `open`: null when the card has no method control. */
export interface RuleMethodRead { cards: number; open: boolean | null; empty: boolean; clarity: boolean; pace: boolean; pauses: boolean; fillers: boolean }

/** IN the page, after the person's tap on the summary: the rule card's method text (the <details> minus its summary). */
export function readRuleMethodInPage(doc?: Doc): RuleMethodRead {
    const d = doc ?? document;
    const cards = Array.from(d.querySelectorAll('[data-testid="try-this-next"]'));
    const none = { open: null, empty: true, clarity: false, pace: false, pauses: false, fillers: false };
    if (cards.length !== 1) return { cards: cards.length, ...none };
    const summary = cards[0].querySelector('[data-testid="hero-method"]');
    const details = cards[0].querySelector('details') as HTMLDetailsElement | null;
    if (!summary || !details) return { cards: 1, ...none };
    const text = (details.textContent ?? '').replace(summary.textContent ?? '', '').replace(/\s+/g, ' ').trim();
    return {
        cards: 1, open: details.open === true, empty: text === '', clarity: /clarity|clear delivery/i.test(text),
        pace: /\bpace\b/i.test(text), pauses: /\bpaus/i.test(text), fillers: /\bfiller/i.test(text),
    };
}

/**
 * 44. HOLD method_unread (the read failed) or rule_card_absent (Progress shows no rule card on this run's takes).
 * FAIL several_rule_cards, method_control_missing, method_not_opened (the tap did nothing), method_empty, clarity_named (today),
 * missing_<signal>. PASS when the opened method names pace, pauses and fillers and nothing about clarity.
 */
export function ruleMethodVerdict(read: RuleMethodRead | null | undefined): PageVerdict {
    if (!read) return pv('HOLD', 'method_unread', 'the Progress rule card could not be read');
    if (read.cards === 0) return pv('HOLD', 'rule_card_absent', 'Progress shows no rule card for these takes, so "How we worked this out" was not shown');
    if (read.cards > 1) return pv('FAIL', 'several_rule_cards', 'Progress shows more than one rule card');
    if (read.open === null) return pv('FAIL', 'method_control_missing', 'the rule card has no "How we worked this out" control');
    if (!read.open) return pv('FAIL', 'method_not_opened', 'pressing "How we worked this out" did not open the explanation');
    if (read.empty) return pv('FAIL', 'method_empty', '"How we worked this out" opened with no explanation');
    if (read.clarity) return pv('FAIL', 'clarity_named', '"How we worked this out" still says the recommendation uses clarity');
    const missing = (['pace', 'pauses', 'fillers'] as const).filter((k) => !read[k]);
    if (missing.length > 0) return pv('FAIL', `missing_${missing.join('_')}`, `"How we worked this out" does not name ${missing.join(' and ')}`);
    return pv('PASS', 'three_signals', '"How we worked this out" names pace, pauses and fillers, and not clarity');
}

// ── 45: Compare ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

export type CompareMarkerKey = `${DeliveryKey}-${1 | 2}`;
/**
 * The labels each session card of Elon's v4 Compare dialog shows (SessionComparisonDialog.tsx:101-112 and :127-138:
 * `<span>Pace (wpm):</span><span>{value}</span>`, value "Not measured" when the take has none). The dialog has no per-value test
 * ids, so each value is the label's next sibling inside that session's own card (CardTitle "Session 1" / "Session 2").
 */
export const COMPARE_LABELS: Readonly<Record<DeliveryKey, string>> = Object.freeze({ pace: 'Pace (wpm):', pauses: 'Pauses (/min):', fillers: 'Fillers (/min):' });
/** SessionComparisonDialog.tsx:52-54 (v4): an unmeasured value. */
export const COMPARE_NOT_MEASURED = 'Not measured';

/** The open dialog, as flags and per-session values (null = that session card shows no such label). */
export interface CompareDialogRead {
    dialogs: number; clarity: boolean; pausesNamed: boolean; fillerRateNamed: boolean;
    values: Record<CompareMarkerKey, string | null>;
}
/** What the Compare step saw: the button never offered, a failed read, or the dialog's read; `takes` are the two ticked (digests), in dialog order. */
export type CompareObservation = { kind: 'not_offered' } | { kind: 'unread' } | { kind: 'read'; takes: [string, string]; read: CompareDialogRead };

/** IN the page, with the dialog open (self-contained: page.evaluate serialises it; `doc` is the unit test's fake document). */
export function readCompareDialogInPage(doc?: Doc): CompareDialogRead {
    const d = doc ?? document;
    const labels: Record<string, string> = { pace: 'Pace (wpm):', pauses: 'Pauses (/min):', fillers: 'Fillers (/min):' };
    const dialogs = Array.from(d.querySelectorAll('[aria-label="Session Comparison"]'));
    const root = (dialogs[0] ?? null) as HTMLElement | null;
    const text = root ? (root.innerText ?? root.textContent ?? '') : '';
    const own = (e: Element) => (e.textContent ?? '').replace(/\s+/g, ' ').trim();
    const values: Record<string, string | null> = {};
    const nodes = root ? Array.from(root.querySelectorAll('*')) : [];
    for (const n of [1, 2]) {
        // The session's card: climb from its title until the ancestor holds a pace label (the title's own card).
        const title = nodes.find((e) => own(e) === `Session ${n}` && e.children.length === 0) ?? null;
        let card: Element | null = title;
        while (card && card !== root && !Array.from(card.querySelectorAll('span')).some((sp) => own(sp) === labels.pace)) card = card.parentElement;
        for (const k of ['pace', 'pauses', 'fillers']) {
            const label = card && card !== root ? Array.from(card.querySelectorAll('span')).find((sp) => own(sp) === labels[k]) : undefined;
            const value = label?.nextElementSibling ?? null;
            values[`${k}-${n}`] = value ? own(value) : null;
        }
    }
    return {
        dialogs: dialogs.length, clarity: /clarity|clear delivery/i.test(text), pausesNamed: /\bpause/i.test(text),
        fillerRateNamed: /fillers?\s*\(\s*\/\s*min\s*\)|fillers? (?:per|a|\/) ?min/i.test(text),
        values: values as Record<CompareMarkerKey, string | null>,
    };
}

const NUMBER_ONLY = /^-?\d+(?:\.\d+)?$/;

/**
 * 45. `rows[i]`: take i's Progress row markers as J1.d already read them (undefined = unread; AnalyticsDashboard.tsx RowMetric,
 * whose values are checked against the saved rows by history-preserved). Compare must show the SAME three measures for both
 * sessions, each equal to that take's Progress row (v4 builds both from one `takeRates`, AnalyticsDashboard.tsx:542-553).
 * HOLD compare_unread, progress_row_unread_<k>. FAIL compare_not_offered, dialog_missing, clarity_shown (today), pauses_missing
 * (today), filler_rate_missing (today: a raw count), value_missing_<k>, <k>_invented (a number where the row has none),
 * <k>_hidden (Not measured where the row has a number), <k>_not_a_number, <k>_differs_from_progress.
 */
export function compareMeasuresVerdict(obs: CompareObservation | null | undefined,
    rows: readonly [Record<DeliveryKey, MarkerRead | null | undefined> | undefined, Record<DeliveryKey, MarkerRead | null | undefined> | undefined]): PageVerdict {
    if (!obs || obs.kind === 'unread') return pv('HOLD', 'compare_unread', 'the Compare dialog could not be opened and read');
    if (obs.kind === 'not_offered') return pv('FAIL', 'compare_not_offered', 'ticking two Recent sessions did not offer "Compare Selected (2)"');
    const r = obs.read;
    if (r.dialogs !== 1) return pv('FAIL', 'dialog_missing', 'pressing "Compare Selected (2)" did not open one comparison');
    if (r.clarity) return pv('FAIL', 'clarity_shown', 'Compare still shows Clarity');
    if (!r.pausesNamed) return pv('FAIL', 'pauses_missing', 'Compare does not show pauses');
    if (!r.fillerRateNamed) return pv('FAIL', 'filler_rate_missing', 'Compare does not show the filler rate per minute');
    for (const i of [0, 1] as const) {
        for (const k of DELIVERY_KEYS) {
            const shown = r.values[`${k}-${(i + 1) as 1 | 2}`];
            if (shown === null || shown === undefined) return pv('FAIL', `value_missing_${k}`, `Compare shows no ${k} for session ${i + 1}`);
            const row = rows[i]?.[k];
            if (row === undefined) return pv('HOLD', `progress_row_unread_${k}`, 'a compared take\'s Progress row was not read');
            const rowMeasured = row !== null && row.state === 'measured' && row.value !== null && NUMBER_ONLY.test(row.value.trim());
            if (shown === COMPARE_NOT_MEASURED) {
                if (rowMeasured) return pv('FAIL', `${k}_hidden`, `Compare says ${k} was not measured for session ${i + 1}, but its Progress row shows it`);
                continue;
            }
            if (!NUMBER_ONLY.test(shown)) return pv('FAIL', `${k}_not_a_number`, `Compare's ${k} for session ${i + 1} is neither a number nor "Not measured"`);
            if (!rowMeasured) return pv('FAIL', `${k}_invented`, `Compare shows a ${k} for session ${i + 1} that its Progress row does not have`);
            if (shown !== row!.value!.trim()) return pv('FAIL', `${k}_differs_from_progress`, `Compare's ${k} for session ${i + 1} differs from its Progress row`);
        }
    }
    return pv('PASS', 'same_three_as_progress', 'Compare shows pace, pauses and fillers per minute for both sessions, each equal to its Progress row');
}

// ── 49: Goals bar ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface GoalBarRead {
    value: string | null; width: string | null; tick: boolean; tickExplained: boolean;
    /** Sam, Dec 24 (#49 on v5): the fill as drawn. `fillColor` is the computed background colour (null: not readable);
     * `renderedFraction` is the fill's drawn width over its track's (null: no layout, e.g. the unit test's fake document). */
    fillColor?: string | null; renderedFraction?: number | null;
    /** #29: the card says account goal sync is unavailable (or goals could not load). */
    notice?: boolean;
}

/** A computed CSS colour that draws nothing: `transparent`, or an rgba/hsla/color() whose alpha is 0. */
export function colourIsInvisible(c: string | null | undefined): boolean {
    const v = (c ?? '').trim().toLowerCase();
    if (v === '' || v === 'transparent' || v === 'none') return true;
    const slash = /\/\s*([0-9.]+%?)\s*\)$/.exec(v);
    const comma = /^(?:rgba|hsla)\((?:[^,]+,){3}\s*([0-9.]+%?)\s*\)$/.exec(v);
    const a = (slash ?? comma)?.[1];
    if (a === undefined) return false;
    return Number.parseFloat(a) === 0;
}

/** IN the page: the weekly sessions "N / G", the fill's width and whether the goal tick is explained. */
export function readGoalBarInPage(doc?: Doc): GoalBarRead {
    const d = doc ?? document;
    const value = d.querySelector('[data-testid="weekly-sessions-value"]');
    const fill = d.querySelector('[data-testid="goal-actual-fill"]') as HTMLElement | null;
    const tick = d.querySelector('[data-testid="goal-tick"]');
    const label = d.querySelector('[data-testid="goal-tick-label"]') as HTMLElement | null;
    const labelled = !!tick && tick.getAttribute('aria-hidden') !== 'true' && !!((tick.getAttribute('aria-label') ?? '').trim() || (tick.getAttribute('title') ?? '').trim());
    const labelShown = !!label && label.getClientRects().length > 0 && (label.textContent ?? '').trim() !== '';
    const track = fill?.parentElement ?? null;
    const view = (d as Document).defaultView;
    // undefined = this reader has no layout (the unit test's fake document); null = a live page whose fill was missing.
    const fillColor = view?.getComputedStyle ? (fill ? view.getComputedStyle(fill).backgroundColor : null) : undefined;
    const fw = fill?.getBoundingClientRect?.().width;
    const tw = track?.getBoundingClientRect?.().width;
    const renderedFraction = typeof fw === 'number' && typeof tw === 'number' && tw > 0 ? fw / tw : null;
    return {
        value: value ? (value.textContent ?? '').replace(/\s+/g, ' ').trim() : null,
        width: fill ? (fill.style?.width ?? null) : null,
        tick: !!tick, tickExplained: labelled || labelShown,
        fillColor, renderedFraction,
        notice: /goal sync is unavailable|local goals|could not load goals/i.test(d.querySelector('[data-testid="goals-section"]')?.textContent ?? ''),
    };
}

/** #28: "Set goals" opened and closed without saving: its title and the weekly number it offers (null: it did not open). */
export interface GoalDialogRead { opened: boolean; title: string | null; weekly: string | null; closed: boolean }
export function goalDialogVerdict(d: GoalDialogRead | null | undefined, goalShown: string | null): PageVerdict {
    if (!d) return pv('HOLD', 'goal_dialog_unread', '"Set goals" was not pressed');
    if (!d.opened || !/^Set your goals$/.test(d.title ?? '')) return pv('FAIL', 'goal_dialog_not_opened', '"Set goals" did not open the goal settings');
    const goal = /\/ ?(\d+)$/.exec(goalShown ?? '')?.[1] ?? null;
    if (goal === null) return pv('HOLD', 'goal_unread', 'the weekly goal could not be read');
    if (d.weekly !== goal) return pv('FAIL', 'goal_dialog_other_goal', `"Set goals" offers ${d.weekly ?? 'no number'}, the page shows a goal of ${goal}`);
    if (!d.closed) return pv('FAIL', 'goal_dialog_stuck', 'the goal settings did not close');
    return pv('PASS', 'goal_dialog', '"Set goals" opens with the goal shown and closes');
}

/**
 * 49. `savedThisWeek`: the run's own saved takes (all made in this run, inside the app's rolling 7 days, useAnalytics.ts:98), null
 * when the inventory is not exact. HOLD goal_unread (no "N / G", "—", no fill) and saved_count_unread. FAIL weekly_count_differs,
 * fill_not_toward_goal (today: 4 of 5 fills 53.3% of a 1.5×goal scale, not 80%), tick_unexplained.
 */
/**
 * #49, saved for real (PO Dec 24: "let the nightly save the test account's weekly goal as 4 and restore it to 5"). J1 saves four
 * takes, so a goal of 4 is a reached goal. Only the run's own account, checked before each save; its cleanup removes the row.
 */
export const GOAL_TARGET = 4, GOAL_RESTORED = 5;
/** The account's own goal row: its number, `none` when the account has no row yet (a fresh account shows the default), null = unread. */
export type StoredGoal = number | 'none' | null;
/** One save through the dialog: the owner was still the run's just before Save, Save was pressed, the dialog said "Goals saved", and the row afterwards. */
export interface GoalSaveRead { ownerIsRun: boolean; pressed: boolean; saidSaved: boolean; stored: StoredGoal }
/** `before`: the row before anything was pressed. `target`: null when that row did not allow a save. */
export interface GoalRoundTrip { before: StoredGoal; target: GoalSaveRead | null; bar: GoalBarRead | null; restored: GoalSaveRead | null }

export function goalRoundTripVerdict(t: GoalRoundTrip | null | undefined, savedThisWeek: number | null): PageVerdict {
    if (!t) return pv('HOLD', 'goal_not_saved', 'the weekly goal was not saved in this run');
    // The restore is judged first: whatever else happened, the account must not be left on the test's number.
    if (t.target && (t.target.pressed || t.target.saidSaved || t.target.stored === GOAL_TARGET)) {
        if (!t.restored) return pv('FAIL', 'goal_not_restored', 'the weekly goal was changed and never put back');
        if (typeof t.restored.stored === 'number' && t.restored.stored !== GOAL_RESTORED) return pv('FAIL', 'goal_not_restored', `the account keeps a weekly goal of ${t.restored.stored}, not ${GOAL_RESTORED}`);
        if (typeof t.restored.stored !== 'number' || !t.restored.ownerIsRun) return pv('HOLD', 'goal_restore_unread', 'the restored weekly goal could not be read back');
        if (!t.restored.saidSaved) return pv('FAIL', 'goal_save_unconfirmed', 'the restored goal was saved without the page saying so');
    }
    if (!t.target) {
        return t.before === null ? pv('HOLD', 'goal_before_unread', 'the account\'s goal could not be read first, so nothing was saved')
            : pv('HOLD', 'goal_before_not_default', `the account's goal was not ${GOAL_RESTORED} to begin with, so nothing was saved`);
    }
    if (!t.target.ownerIsRun) return pv('HOLD', 'goal_owner_not_run', 'the signed-in account was not the run\'s own, so nothing was saved');
    if (!t.target.pressed) return pv('FAIL', 'goal_not_savable', 'the goal could not be typed and saved in the dialog');
    if (!t.target.saidSaved) return pv('FAIL', 'goal_save_refused', 'saving a weekly goal did not report "Goals saved"');
    if (t.target.stored === null) return pv('HOLD', 'goal_row_unread', 'the saved weekly goal could not be read back');
    if (t.target.stored !== GOAL_TARGET) return pv('FAIL', 'goal_not_on_account', `the page said saved, the account holds ${t.target.stored === 'none' ? 'no goal' : t.target.stored}`);
    const bar = goalBarVerdict(t.bar, savedThisWeek);
    if (bar.status !== 'PASS') return bar;
    if (!new RegExp(`/ ?${GOAL_TARGET}$`).test(t.bar?.value ?? '')) return pv('FAIL', 'goal_not_shown', 'the page does not show the goal just saved');
    if (bar.reason !== 'full_at_goal') return pv('HOLD', 'goal_not_reached', `the run saved fewer than ${GOAL_TARGET} takes, so a full bar was not seen`);
    // "Drawn full" needs the drawing itself: a real colour and a measured width. A style alone is not that (review, Dec 24).
    if (!t.bar?.fillColor || !Number.isFinite(t.bar.renderedFraction ?? NaN)) return pv('HOLD', 'goal_bar_not_measured', 'the full bar\'s drawn colour and width were not both read');
    if (Math.abs(t.bar.renderedFraction! - 1) > 0.01) return pv('FAIL', 'not_full_at_goal', 'the bar is not drawn full at a met goal');
    return pv('PASS', 'goal_round_trip', 'a reached goal draws a full bar, and the account is back on its own goal');
}

export function goalBarVerdict(read: GoalBarRead | null | undefined, savedThisWeek: number | null): PageVerdict {
    if (!read) return pv('HOLD', 'goal_unread', 'the weekly goal could not be read');
    // #29: goals saved to the account show no "sync is unavailable" line.
    if (read.notice) return pv('FAIL', 'goal_sync_unavailable', 'the Goals card says account goals could not be read or saved');
    const m = /^(\d+) ?\/ ?(\d+)$/.exec(read.value ?? '');
    const width = read.width === null ? NaN : Number.parseFloat(read.width);
    if (!m || !read.width?.trim().endsWith('%') || !Number.isFinite(width)) return pv('HOLD', 'goal_unread', 'the weekly goal shows no count and bar yet');
    const [n, g] = [Number(m[1]), Number(m[2])];
    if (g <= 0) return pv('FAIL', 'goal_not_positive', 'the weekly goal is not a positive number');
    if (savedThisWeek === null) return pv('HOLD', 'saved_count_unread', 'the run\'s saved takes were not established, so the weekly count cannot be judged');
    if (n !== savedThisWeek) return pv('FAIL', 'weekly_count_differs', `the weekly goal counts ${n} session(s), the run saved ${savedThisWeek}`);
    const want = Math.min(100, (100 * n) / g);
    if (Math.abs(width - want) > 0.5) return pv('FAIL', 'fill_not_toward_goal', `the weekly bar is ${width.toFixed(1)}% full at ${n} of ${g}, not ${want.toFixed(1)}%`);
    if (read.tick && !read.tickExplained) return pv('FAIL', 'tick_unexplained', 'the weekly bar shows a marker that nothing explains');
    // Drawn, not just styled (Sam, Dec 24): v4's met-goal class `bg-success` resolves to no colour, so a reached goal drew an empty
    // track. The live page reports its computed colour and drawn width; a reader with no layout (fake document) reports null.
    if (n > 0 && read.fillColor !== undefined) {
        if (read.fillColor === null) return pv('HOLD', 'fill_colour_unread', 'the weekly bar\'s drawn colour could not be read');
        if (colourIsInvisible(read.fillColor)) return pv('FAIL', 'fill_invisible', `the weekly bar is ${width.toFixed(1)}% wide but draws no colour at ${n} of ${g}`);
        if (read.renderedFraction !== null && read.renderedFraction !== undefined) {
            if (Math.abs(100 * read.renderedFraction - want) > 1) return pv('FAIL', n >= g ? 'not_full_at_goal' : 'fill_not_toward_goal', `the weekly bar is drawn ${(100 * read.renderedFraction).toFixed(1)}% across at ${n} of ${g}, not ${want.toFixed(1)}%`);
        }
    }
    return pv('PASS', n >= g ? 'full_at_goal' : 'proportional', `the weekly bar is ${want.toFixed(1)}% full at ${n} of ${g}, and any marker is explained`);
}

// ── 50: "Practice" ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface PracticeSpellingRead { practiseShown: number; buttonText: string | null }

/** IN the page: how many visible "Practise…" words, and the practice button's label when it is shown. */
export function readPracticeSpellingInPage(doc?: Doc): PracticeSpellingRead {
    const d = doc ?? document;
    const text = d.body?.innerText ?? '';
    const button = d.querySelector('[data-testid="hero-practise-now"]') as HTMLElement | null;
    const shown = !!button && button.getClientRects().length > 0;
    return {
        practiseShown: (text.match(/\bpractis(?:e|es|ed|ing)\b/gi) ?? []).length,
        buttonText: shown ? (button!.textContent ?? '').replace(/\s+/g, ' ').trim() : null,
    };
}

/**
 * 50. HOLD page_unread. FAIL practise_shown (today, whenever the rule card recommends a metric: "Practise fillers"),
 * button_not_practice. PASS: no "Practise" anywhere visible; the reason says whether the practice button was on screen (when it
 * is not, only the page scan was possible; "everywhere" is a frontend source test, not the nightly).
 */
export function practiceSpellingVerdict(read: PracticeSpellingRead | null | undefined): PageVerdict {
    if (!read) return pv('HOLD', 'page_unread', 'the Progress page text could not be read');
    if (read.practiseShown > 0) return pv('FAIL', 'practise_shown', 'Progress spells it "Practise" where the rest of the app says "Practice"');
    if (read.buttonText !== null && !/^Practice\b/.test(read.buttonText)) return pv('FAIL', 'button_not_practice', 'the practice button does not read "Practice …"');
    return read.buttonText !== null ? pv('PASS', 'practice_button', 'Progress says "Practice" on its practice button and nowhere "Practise"')
        : pv('PASS', 'scan_clean_no_button', 'Progress shows no "Practise" (no practice button was shown on this run)');
}
