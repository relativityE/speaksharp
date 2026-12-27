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
/** The row's name is older than the ranked goals it now checks; the plan and its history keep it. */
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
/** PO Dec 27: a saved count that found no filler; the row shows no rate for it either. */
export const COMPARE_NONE_DETECTED = 'None detected';

/** The open dialog, as flags and per-session values (null = that session card shows no such label). */
export interface CompareDialogRead {
    dialogs: number; clarity: boolean; pausesNamed: boolean; fillerRateNamed: boolean;
    values: Record<CompareMarkerKey, string | null>;
}
/** What the Compare step saw: the button never offered, a failed read, or the dialog's read; `takes` are the two compared (digests), in dialog order. */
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
    if (obs.kind === 'not_offered') return pv('FAIL', 'compare_not_offered', 'Progress did not offer "Compare sessions"');
    const r = obs.read;
    if (r.dialogs !== 1) return pv('FAIL', 'dialog_missing', 'pressing "Compare sessions" did not open one comparison');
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
            if (shown === COMPARE_NOT_MEASURED || (k === 'fillers' && shown === COMPARE_NONE_DETECTED)) {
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

// ── 49: ranked goals (PO Dec 27: what to improve, in the person's own order; the weekly count is gone) ─────

/** The order the nightly clicks: not the listed order, so the saved rank can only come from the clicks. */
export const GOAL_PICKS = ['pace', 'pauses'] as const;
export const GOAL_CHOICES = ['pauses', 'fillers', 'pace', 'ai_feedback'] as const;
/** `kept`: the exact value this browser keeps for the account's goals (names only), null when there is none. */
export interface GoalCardRead { ranked: string[]; empty: boolean; pace: string | null; weekly: boolean; kept: string | null }
export interface GoalsRead {
    opened: boolean; title: string | null; offered: string[]; saved: GoalCardRead | null;
    /** The dialog opened again: the choices it shows as picked, in rank order. */
    reopened: string[] | null;
    /** Both unticked and saved: nothing chosen, nothing kept. */
    cleared: GoalCardRead | null;
}

/** IN the page: the Goals card as shown. */
export function readGoalCardInPage(doc?: Doc): GoalCardRead {
    const d = doc ?? document;
    const card = d.querySelector('[data-testid="goals-section"]');
    const ranked = card ? Array.from(card.querySelectorAll('[data-goal]')).map((e) => e.getAttribute('data-goal') ?? '') : [];
    const pace = d.querySelector('[data-testid="goal-now-pace"]');
    let kept: string | null = null;
    try {
        const key = Object.keys(localStorage).find((k) => k.startsWith('speaksharp_progress_goals_v1:'));
        kept = key ? localStorage.getItem(key) : null;
    } catch { kept = null; }
    return {
        ranked, empty: !!d.querySelector('[data-testid="goals-empty"]'), pace: pace ? (pace.textContent ?? '').replace(/\s+/g, ' ').trim() : null,
        weekly: /weekly/i.test(card?.textContent ?? ''), kept,
    };
}

/** HOLD goals_unread. FAIL: what a person would see wrong, in the order they would meet it. */
export function goalsVerdict(g: GoalsRead | null | undefined): PageVerdict {
    if (!g) return pv('HOLD', 'goals_unread', 'the goals were not opened and read');
    const picks = GOAL_PICKS.join(',');
    if (!g.opened || g.title !== 'What do you want to improve?') return pv('FAIL', 'goal_dialog_not_opened', '"Set goals" did not open the goal choices');
    if (g.offered.join(',') !== GOAL_CHOICES.join(',')) return pv('FAIL', 'goal_choices_differ', 'the goal choices are not pauses, filler words, pace and AI feedback');
    if (!g.saved) return pv('FAIL', 'goal_not_savable', 'the goals could not be picked and saved');
    if (g.saved.weekly) return pv('FAIL', 'weekly_goal_shown', 'the Goals card still talks about a weekly goal');
    if (g.saved.ranked.join(',') !== picks) return pv('FAIL', 'goal_rank_differs', 'the Goals card does not list the picks in the order they were clicked');
    if (!/^\d+ words a minute$/.test(g.saved.pace ?? '')) return pv('FAIL', 'goal_pace_missing', 'the pace goal does not show the saved takes\' pace');
    if (g.saved.kept !== JSON.stringify(GOAL_PICKS)) return pv('FAIL', 'goal_not_kept', 'the browser does not keep exactly the picks');
    if (g.reopened?.join(',') !== picks) return pv('FAIL', 'goal_reopen_differs', 'opening "Set goals" again does not show the saved picks');
    if (!g.cleared) return pv('FAIL', 'goal_not_cleared', 'the goals could not be cleared again');
    if (!g.cleared.empty || g.cleared.ranked.length > 0 || g.cleared.kept !== null) return pv('FAIL', 'goal_not_cleared', 'choosing nothing still leaves a goal');
    return pv('PASS', 'goals_ranked', 'goals keep the clicked order, show the current pace, and clear');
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
