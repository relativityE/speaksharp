// @vitest-environment node
/**
 * Elon's UI review Dec 24, findings 44, 45, 49 and 50 on J1.d's Progress page. Each verdict runs on a fake of TODAY's page (the
 * product source at 0045e15a) and must FAIL, and on the FIXED page and must PASS (the negative control), plus its HOLD cases.
 */
import { describe, expect, it } from 'vitest';
import {
    COMPARE_LABELS, COMPARE_NOT_MEASURED, type CompareMarkerKey, type CompareObservation, compareMeasuresVerdict, colourIsInvisible, goalBarVerdict, goalDialogVerdict, type GoalRoundTrip, goalRoundTripVerdict, practiceSpellingVerdict, PROGRESS_COMPARE_ROW, PROGRESS_GOAL_BAR_ROW,
    PROGRESS_METHOD_ROW, PROGRESS_PRACTICE_SPELLING_ROW, readCompareDialogInPage, readGoalBarInPage, readPracticeSpellingInPage,
    readRuleMethodInPage, ruleMethodVerdict,
} from '../live/helpers/rwtProgressPageChecks';
import type { DeliveryKey, MarkerRead } from '../live/helpers/rwtDeliveryMarkers';

/** A tiny fake DOM: elements with a test id or other attributes, text, children; selectors by attribute or tag only. */
type Spec = { tag?: string; attrs?: Record<string, string>; text?: string; children?: Spec[]; open?: boolean; width?: string; hidden?: boolean };
interface FakeEl {
    tag: string; attrs: Record<string, string>; children: FakeEl[]; open?: boolean; style: { width: string }; textContent: string; innerText: string;
    parentElement: FakeEl | null; nextElementSibling: FakeEl | null;
    getAttribute(n: string): string | null; getClientRects(): { length: number }; querySelector(s: string): FakeEl | null; querySelectorAll(s: string): FakeEl[];
}
const matches = (e: FakeEl, sel: string) => sel.split(/(?=\[)/).every((part) => {
    const attr = /^\[([a-z-]+)="(.*)"\]$/.exec(part);
    return attr ? e.attrs[attr[1]] === attr[2] : e.tag === part;
});
const el = (s: Spec, parent: FakeEl | null = null): FakeEl => {
    const kids: FakeEl[] = [];
    const all = (): FakeEl[] => kids.flatMap((c) => [c, ...c.querySelectorAll('*')]);
    const self: FakeEl = {
        tag: s.tag ?? 'div', attrs: s.attrs ?? {}, children: kids, open: s.open, style: { width: s.width ?? '' }, parentElement: parent,
        get nextElementSibling() { const sib = parent ? parent.children : []; return sib[sib.indexOf(self) + 1] ?? null; },
        get textContent() { return (s.text ?? '') + kids.map((c) => c.textContent).join(''); },
        get innerText() { return [s.text ?? '', ...kids.filter((c) => !c.attrs.hidden).map((c) => c.innerText)].filter(Boolean).join('\n'); },
        getAttribute: (n) => s.attrs?.[n] ?? null,
        getClientRects: () => ({ length: s.hidden ? 0 : 1 }),
        querySelectorAll: (sel) => (sel === '*' ? all() : all().filter((e) => matches(e, sel))),
        querySelector: (sel) => self.querySelectorAll(sel)[0] ?? null,
    };
    for (const c of s.children ?? []) kids.push(el(c, self));
    return self;
};
const tid = (id: string, rest: Omit<Spec, 'attrs'> & { attrs?: Record<string, string> } = {}): Spec => ({ ...rest, attrs: { 'data-testid': id, ...(rest.attrs ?? {}) } });
const page = (...children: Spec[]) => {
    const body = el({ tag: 'body', children });
    return { querySelector: body.querySelector, querySelectorAll: body.querySelectorAll, body } as never;
};

// ── 44 ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** RuleCard.tsx as rendered after the person taps the summary (`open`), with the method paragraph `p`. */
const ruleCard = (p: string, open = true) => tid('try-this-next', { children: [
    tid('try-this-next-action', { text: 'You averaged 2.0 filler words per session.' }),
    { tag: 'details', open, children: [tid('hero-method', { tag: 'summary', text: 'How we worked this out' }), { tag: 'p', text: p }] },
] });
/** TODAY 0045e15a RuleCard.tsx:45-47 (summary :44, card root `try-this-next`). */
const TODAY_METHOD = 'We compare each delivery signal (pace, fillers, clarity, pause rhythm) against its target across your last 4 sessions and surface the one with the largest, most persistent gap — never more than one at a time.';
/** FIXED v4 (d30b9789) RuleCard.tsx:45-47, word for word. */
const FIXED_METHOD = 'We compare each delivery signal (pace, pauses and fillers) against its target across your last 4 sessions and surface the one with the largest, most persistent gap — never more than one at a time.';

describe('finding 44: "How we worked this out" names pace, pauses and fillers only', () => {
    it('row name', () => expect(PROGRESS_METHOD_ROW).toBe('progress-method-names-three-signals'));
    it('TODAY (0045e15a RuleCard.tsx:46) FAILs clarity_named; v4 (RuleCard.tsx:46) PASSes', () => {
        expect(ruleMethodVerdict(readRuleMethodInPage(page(ruleCard(TODAY_METHOD))))).toMatchObject({ status: 'FAIL', reason: 'clarity_named' });
        expect(ruleMethodVerdict(readRuleMethodInPage(page(ruleCard(FIXED_METHOD))))).toMatchObject({ status: 'PASS', reason: 'three_signals' });
    });
    it('negatives: "clear delivery", a missing signal, a tap that opens nothing, no control, an empty method, two cards', () => {
        const v = (p: Spec) => ruleMethodVerdict(readRuleMethodInPage(page(p))).reason;
        expect(v(ruleCard(FIXED_METHOD.replace('and fillers', 'and clear delivery')))).toBe('clarity_named');
        expect(v(ruleCard(FIXED_METHOD.replace('pace, pauses and fillers', 'pace and fillers')))).toBe('missing_pauses');
        expect(v(ruleCard(FIXED_METHOD, false))).toBe('method_not_opened');
        expect(v(tid('try-this-next', { children: [tid('try-this-next-action', { text: 'x' })] }))).toBe('method_control_missing');
        expect(v(ruleCard(''))).toBe('method_empty');
        expect(ruleMethodVerdict(readRuleMethodInPage(page(ruleCard(FIXED_METHOD), ruleCard(FIXED_METHOD)))).reason).toBe('several_rule_cards');
    });
    it('HOLD: no rule card on these takes, or an unread page', () => {
        expect(ruleMethodVerdict(readRuleMethodInPage(page(tid('goals-section'))))).toMatchObject({ status: 'HOLD', reason: 'rule_card_absent' });
        expect(ruleMethodVerdict(null)).toMatchObject({ status: 'HOLD', reason: 'method_unread' });
    });
});

// ── 45 ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const row = (m: Record<DeliveryKey, [string, string | null]>) => Object.fromEntries(Object.entries(m).map(([k, [state, value]]) =>
    [k, { state, value, reason: state === 'unavailable' ? `${k} not measured` : null, text: value ?? '—' } as MarkerRead])) as Record<DeliveryKey, MarkerRead>;
// The two Recent rows as J1.d reads them (AnalyticsDashboard.tsx:620-622 RowMetric data-state / data-value; session 2 has no
// counted filler).
const ROW_1 = row({ pace: ['measured', '138'], pauses: ['measured', '4.7'], fillers: ['measured', '2.4'] });
const ROW_2 = row({ pace: ['measured', '141.2'], pauses: ['measured', '4.0'], fillers: ['unavailable', null] });
/** One labelled value as both builds render it: `<div><span>{label}</span><span>{value}</span></div>`. */
const pair = (label: string, value: string): Spec => ({ children: [{ tag: 'span', text: label }, { tag: 'span', text: value }] });
const card = (n: number, values: Spec[]): Spec => ({ children: [{ children: [{ tag: 'h3', text: `Session ${n}` }, { tag: 'p', text: 'Dec 24, 2026' }] },
    { children: [pair('Duration:', '0m 51s'), ...values] }] });
/** TODAY 0045e15a SessionComparisonDialog.tsx:81-150: WPM :98-99, Clarity :102-103, Fillers (a raw count) :106-107; no pauses. */
const TODAY_DIALOG = tid('dialog', { attrs: { 'aria-label': 'Session Comparison', role: 'dialog' }, children: [
    { tag: 'h2', text: 'Session Comparison' },
    { children: [card(1, [pair('WPM:', '138'), pair('Clarity:', '78%'), pair('Fillers:', '2')]), card(2, [pair('WPM:', '141.2'), pair('Clarity:', '81%'), pair('Fillers:', '0')])] },
    { children: [{ tag: 'h3', text: 'Progress Analysis' }, pair('WPM:', '141.2'), pair('Clarity', 'N/A')] },
] });
/** FIXED v4 SessionComparisonDialog.tsx:81-158: Pace :102-103, Pauses :106-107, Fillers (/min) :110-111 per card (Session 2 at
 *  :128-138); "Not measured" :52-54; the Progress Analysis card's ProgressIndicator repeats "Pace (wpm):" with a value (it must not
 *  be read as a session's value). */
const FIXED_DIALOG = (over: Partial<Record<CompareMarkerKey, string>> = {}) => {
    const v = (k: CompareMarkerKey, d: string) => over[k] ?? d;
    return tid('dialog', { attrs: { 'aria-label': 'Session Comparison', role: 'dialog' }, children: [
        { tag: 'h2', text: 'Session Comparison' },
        { children: [
            card(1, [pair('Pace (wpm):', v('pace-1', '138')), pair('Pauses (/min):', v('pauses-1', '4.7')), pair('Fillers (/min):', v('fillers-1', '2.4'))]),
            card(2, [pair('Pace (wpm):', v('pace-2', '141.2')), pair('Pauses (/min):', v('pauses-2', '4.0')), pair('Fillers (/min):', v('fillers-2', 'Not measured'))]),
        ] },
        { children: [{ tag: 'h3', text: 'Progress Analysis' }, pair('Pace (wpm):', '141.2'), pair('Pauses (/min):', '4.0'), pair('Fillers (/min)', 'Not measured')] },
    ] });
};
const opened = (dialog: Spec): CompareObservation => ({ kind: 'read', takes: ['d1', 'd2'], read: readCompareDialogInPage(page(dialog)) });
const compare = (o: CompareObservation | null, rows: [typeof ROW_1 | undefined, typeof ROW_1 | undefined] = [ROW_1, ROW_2]) => compareMeasuresVerdict(o, rows);

describe('finding 45: Compare shows the same three measures as Progress', () => {
    it('row name and the labels are v4\'s', () => {
        expect(PROGRESS_COMPARE_ROW).toBe('progress-compare-shows-three-measures');
        expect(COMPARE_LABELS).toEqual({ pace: 'Pace (wpm):', pauses: 'Pauses (/min):', fillers: 'Fillers (/min):' });
        expect(COMPARE_NOT_MEASURED).toBe('Not measured');
    });
    it('reads each session\'s own card, not the Progress Analysis repeat', () => {
        expect(readCompareDialogInPage(page(FIXED_DIALOG())).values).toEqual({
            'pace-1': '138', 'pauses-1': '4.7', 'fillers-1': '2.4', 'pace-2': '141.2', 'pauses-2': '4.0', 'fillers-2': 'Not measured' });
    });
    it('TODAY (0045e15a) FAILs clarity_shown (and pauses / filler rate next); v4 PASSes', () => {
        expect(compare(opened(TODAY_DIALOG))).toMatchObject({ status: 'FAIL', reason: 'clarity_shown' });
        const noClarity = tid('dialog', { attrs: { 'aria-label': 'Session Comparison' }, children: [card(1, [pair('WPM:', '138'), pair('Fillers:', '2')])] });
        expect(compare(opened(noClarity)).reason).toBe('pauses_missing');
        const noRate = tid('dialog', { attrs: { 'aria-label': 'Session Comparison' }, children: [card(1, [pair('Pace (wpm):', '138'), pair('Pauses:', '4'), pair('Fillers:', '2')])] });
        expect(compare(opened(noRate)).reason).toBe('filler_rate_missing');
        expect(compare(opened(FIXED_DIALOG()))).toMatchObject({ status: 'PASS', reason: 'same_three_as_progress' });
    });
    it('negatives: a value off the Progress row, an invented or hidden value, a non-number, a missing value, no button, no dialog', () => {
        expect(compare(opened(FIXED_DIALOG({ 'pauses-1': '4.8' }))).reason).toBe('pauses_differs_from_progress');
        expect(compare(opened(FIXED_DIALOG({ 'pauses-1': '4.70' }))).reason).toBe('pauses_differs_from_progress');
        expect(compare(opened(FIXED_DIALOG({ 'fillers-2': '0.0' }))).reason).toBe('fillers_invented');
        expect(compare(opened(FIXED_DIALOG({ 'pace-1': 'Not measured' }))).reason).toBe('pace_hidden');
        expect(compare(opened(FIXED_DIALOG({ 'pace-2': 'N/A' }))).reason).toBe('pace_not_a_number');
        expect(compare(opened(FIXED_DIALOG()), [ROW_1, { ...ROW_2, pace: { state: 'measured', value: '141', reason: null, text: '141' } }]).reason).toBe('pace_differs_from_progress');
        const short = tid('dialog', { attrs: { 'aria-label': 'Session Comparison' }, children: [card(1, [pair('Pace (wpm):', '138'), pair('Pauses (/min):', '4.7'), pair('Fillers (/min):', '2.4')])] });
        expect(compare(opened(short)).reason).toBe('value_missing_pace');
        expect(compare({ kind: 'not_offered' })).toMatchObject({ status: 'FAIL', reason: 'compare_not_offered' });
        expect(compare({ kind: 'read', takes: ['d1', 'd2'], read: readCompareDialogInPage(page(tid('goals-section'))) }).reason).toBe('dialog_missing');
    });
    it('HOLD: the dialog unread, a compared take\'s Progress row unread', () => {
        expect(compare({ kind: 'unread' }).status).toBe('HOLD');
        expect(compare(null).status).toBe('HOLD');
        expect(compare(opened(FIXED_DIALOG()), [ROW_1, undefined])).toMatchObject({ status: 'HOLD', reason: 'progress_row_unread_pace' });
    });
});

// ── 49 ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * TODAY 0045e15a GoalsSection.tsx:19-40 + :120-122: "N / G" (`weekly-sessions-value`), the fill on a max(goal×1.5, actual, 1)
 * scale and the aria-hidden `goal-tick` (:31-37). FIXED v4 GoalsSection.tsx:16-27 + :107-109: the fill is actual ÷ goal, capped
 * at 100%, and there is no tick.
 */
const goals = (value: string, width: string, tick: Spec | null = tid('goal-tick', { attrs: { 'aria-hidden': 'true' } }), extra: Spec[] = []) =>
    tid('goals-section', { children: [tid('weekly-sessions-value', { text: value }), tid('goal-actual-fill-track', { children: [tid('goal-actual-fill', { width }), ...(tick ? [tick] : [])] }), ...extra] });

describe('finding 49 on v5: the bar is drawn, not only styled (Sam, Dec 24)', () => {
    // v4 GoalsSection.tsx:21 gives a met goal `bg-success`, which is not one of the app's colours, so the browser computes no fill:
    // rgba(0, 0, 0, 0). v5 (:21) uses `bg-state-success`, a real colour. The live reader passes getComputedStyle and drawn widths.
    const read = (value: string, width: string, fillColor: string | null, renderedFraction: number | null) =>
        ({ value, width, tick: false, tickExplained: false, fillColor, renderedFraction });
    it('v4 at the goal: full width but transparent → FAIL fill_invisible; v5 → PASS full_at_goal', () => {
        expect(goalBarVerdict(read('5 / 5', '100%', 'rgba(0, 0, 0, 0)', 1), 5)).toMatchObject({ status: 'FAIL', reason: 'fill_invisible' });
        expect(goalBarVerdict(read('5 / 5', '100%', 'transparent', 1), 5)).toMatchObject({ status: 'FAIL', reason: 'fill_invisible' });
        expect(goalBarVerdict(read('5 / 5', '100%', 'rgb(22, 163, 74)', 1), 5)).toMatchObject({ status: 'PASS', reason: 'full_at_goal' });
        expect(goalBarVerdict(read('6 / 5', '100%', 'oklch(0.6 0.15 150)', 1), 6).status).toBe('PASS');
    });
    it('styled 100% but drawn short at the goal → FAIL not_full_at_goal; below the goal the drawn width must match', () => {
        expect(goalBarVerdict(read('5 / 5', '100%', 'rgb(22, 163, 74)', 0.667), 5)).toMatchObject({ status: 'FAIL', reason: 'not_full_at_goal' });
        expect(goalBarVerdict(read('4 / 5', '80%', 'rgb(37, 99, 235)', 0.8), 4)).toMatchObject({ status: 'PASS', reason: 'proportional' });
        expect(goalBarVerdict(read('4 / 5', '80%', 'rgb(37, 99, 235)', 0.533), 4)).toMatchObject({ status: 'FAIL', reason: 'fill_not_toward_goal' });
        expect(goalBarVerdict(read('4 / 5', '80%', 'rgba(37, 99, 235, 0)', 0.8), 4)).toMatchObject({ status: 'FAIL', reason: 'fill_invisible' });
        expect(goalBarVerdict(read('4 / 5', '80%', 'rgb(37 99 235 / 0)', 0.8), 4)).toMatchObject({ status: 'FAIL', reason: 'fill_invisible' });
    });
    it('a live page whose colour could not be read HOLDs; no layout leaves the style-width rule alone', () => {
        expect(goalBarVerdict(read('4 / 5', '80%', null, 0.8), 4)).toMatchObject({ status: 'HOLD', reason: 'fill_colour_unread' });
        expect(goalBarVerdict({ value: '4 / 5', width: '80%', tick: false, tickExplained: false }, 4).status).toBe('PASS');
        expect(goalBarVerdict(read('4 / 5', '80%', 'rgb(37, 99, 235)', null), 4).status).toBe('PASS');
        expect(goalBarVerdict(read('0 / 5', '0%', 'rgba(0, 0, 0, 0)', 0), 0).status).toBe('PASS');
    });
    it('colourIsInvisible', () => {
        for (const c of ['', 'transparent', 'rgba(0, 0, 0, 0)', 'hsla(0, 0%, 0%, 0)', 'rgb(1 2 3 / 0)', 'rgb(1 2 3 / 0%)']) expect(colourIsInvisible(c)).toBe(true);
        for (const c of ['rgb(22, 163, 74)', 'rgba(22, 163, 74, 0.5)', 'oklch(0.6 0.15 150)', 'rgb(1 2 3 / 0.4)']) expect(colourIsInvisible(c)).toBe(false);
    });
});

describe('finding 49: the weekly goal bar fills to the goal', () => {
    it('row name', () => expect(PROGRESS_GOAL_BAR_ROW).toBe('progress-goal-bar-fills-to-goal'));
    // The widths each build writes into style.width, for 4 of 5 and 5 of 5.
    const todayWidth = (actual: number, goal: number) => `${Math.min(100, Math.max(0, (actual / Math.max(Math.max(goal * 1.5, actual, 1), 1)) * 100))}%`;
    const v4Width = (actual: number, goal: number) => `${goal > 0 ? Math.min(100, Math.max(0, (actual / goal) * 100)) : 0}%`;
    it('TODAY (0045e15a): 4 of 5 fills 53.3% and 5 of 5 fills 66.7% → FAIL fill_not_toward_goal; v4 80% / 100%, no tick → PASS', () => {
        expect(goalBarVerdict(readGoalBarInPage(page(goals('4 / 5', todayWidth(4, 5)))), 4)).toMatchObject({ status: 'FAIL', reason: 'fill_not_toward_goal' });
        expect(goalBarVerdict(readGoalBarInPage(page(goals('5 / 5', todayWidth(5, 5)))), 5)).toMatchObject({ status: 'FAIL', reason: 'fill_not_toward_goal' });
        expect(goalBarVerdict(readGoalBarInPage(page(goals('4 / 5', v4Width(4, 5), null))), 4)).toMatchObject({ status: 'PASS', reason: 'proportional' });
        expect(goalBarVerdict(readGoalBarInPage(page(goals('5 / 5', v4Width(5, 5), null))), 5)).toMatchObject({ status: 'PASS', reason: 'full_at_goal' });
        // Today's tick alone (if the fill were right) is unexplained: aria-hidden, no label.
        expect(goalBarVerdict(readGoalBarInPage(page(goals('4 / 5', v4Width(4, 5)))), 4).reason).toBe('tick_unexplained');
    });
    it('at and past the goal the bar is full; a kept tick must be explained', () => {
        expect(goalBarVerdict(readGoalBarInPage(page(goals('5 / 5', '100%', null))), 5)).toMatchObject({ status: 'PASS', reason: 'full_at_goal' });
        expect(goalBarVerdict(readGoalBarInPage(page(goals('6 / 5', '100%', null))), 6).status).toBe('PASS');
        expect(goalBarVerdict(readGoalBarInPage(page(goals('5 / 5', `${(5 / 7.5) * 100}%`, null))), 5).reason).toBe('fill_not_toward_goal');
        expect(goalBarVerdict(readGoalBarInPage(page(goals('4 / 5', '80%'))), 4).reason).toBe('tick_unexplained');
        expect(goalBarVerdict(readGoalBarInPage(page(goals('4 / 5', '80%', tid('goal-tick', { attrs: { 'aria-label': 'Your goal: 5 sessions' } })))), 4).status).toBe('PASS');
        expect(goalBarVerdict(readGoalBarInPage(page(goals('4 / 5', '80%', undefined, [tid('goal-tick-label', { text: 'Line = your weekly goal' })]))), 4).status).toBe('PASS');
        expect(goalBarVerdict(readGoalBarInPage(page(goals('4 / 5', '80%', undefined, [tid('goal-tick-label', { text: 'Line = your weekly goal', hidden: true })]))), 4).reason).toBe('tick_unexplained');
    });
    it('#29: the card saying account goal sync is unavailable FAILs, whatever the bar shows', () => {
        const notice = { tag: 'p', attrs: { role: 'status' }, text: 'Account goal sync is unavailable. Showing local goals or defaults.' };
        expect(goalBarVerdict(readGoalBarInPage(page(goals('4 / 5', '80%', null, [notice as Spec]))), 4)).toMatchObject({ status: 'FAIL', reason: 'goal_sync_unavailable' });
        expect(goalBarVerdict(readGoalBarInPage(page(goals('4 / 5', '80%', null))), 4).status).toBe('PASS');
    });
    it('#28: "Set goals" opens with the goal shown and closes; a dead button, another number or a stuck dialog FAILs', () => {
        const d = { opened: true, title: 'Set your goals', weekly: '5', closed: true };
        expect(goalDialogVerdict(d, '4 / 5').status).toBe('PASS');
        expect(goalDialogVerdict({ opened: false, title: null, weekly: null, closed: false }, '4 / 5').reason).toBe('goal_dialog_not_opened');
        expect(goalDialogVerdict({ ...d, weekly: '3' }, '4 / 5').reason).toBe('goal_dialog_other_goal');
        expect(goalDialogVerdict({ ...d, closed: false }, '4 / 5').reason).toBe('goal_dialog_stuck');
        expect(goalDialogVerdict(null, '4 / 5').status).toBe('HOLD');
        expect(goalDialogVerdict(d, null).status).toBe('HOLD');
    });
    describe('#49 saved for real: goal 4 draws a full bar, then 5 is put back', () => {
        const full = { value: '4 / 4', width: '100%', tick: false, tickExplained: false, fillColor: 'rgb(22, 163, 74)', renderedFraction: 1 };
        const ok: GoalRoundTrip = { before: 5, target: { ownerIsRun: true, pressed: true, saidSaved: true, stored: 4 }, bar: full, restored: { ownerIsRun: true, pressed: true, saidSaved: true, stored: 5 } };
        const judge = (over: Partial<GoalRoundTrip>, saved: number | null = 4) => goalRoundTripVerdict({ ...ok, ...over }, saved);
        it('PASS: saved on the account, drawn full, restored on the account', () => expect(judge({}).status).toBe('PASS'));
        it.each([
            ['the old bar, two thirds full at a met goal', { bar: { ...full, width: '66.67%', renderedFraction: 0.667 } }, 'fill_not_toward_goal'],
            ['a met goal drawn with no colour', { bar: { ...full, fillColor: 'rgba(0, 0, 0, 0)' } }, 'fill_invisible'],
            ['a page still on the old goal', { bar: { ...full, value: '4 / 5', width: '80%', renderedFraction: 0.8 } }, 'goal_not_shown'],
            ['a save the page refused', { target: { ownerIsRun: true, pressed: true, saidSaved: false, stored: 5 } }, 'goal_save_refused'],
            ['"Goals saved" with nothing on the account', { target: { ownerIsRun: true, pressed: true, saidSaved: true, stored: 5 } }, 'goal_not_on_account'],
            ['a goal never put back', { restored: null }, 'goal_not_restored'],
            ['a restore that did not land', { restored: { ownerIsRun: true, pressed: true, saidSaved: true, stored: 4 } }, 'goal_not_restored'],
            ['Save pressed, then the page went away and nothing was put back', { target: { ownerIsRun: true, pressed: true, saidSaved: false, stored: null }, bar: null, restored: null }, 'goal_not_restored'],
            ['a dialog that would not take the goal', { target: { ownerIsRun: true, pressed: false, saidSaved: false, stored: null }, bar: null, restored: null }, 'goal_not_savable'],
            ['a goal saved without a word, then left', { target: { ownerIsRun: true, pressed: true, saidSaved: false, stored: 4 }, restored: null }, 'goal_not_restored'],
        ] as const)('FAILs %s', (_n, over, reason) => expect(judge(over as Partial<GoalRoundTrip>)).toMatchObject({ status: 'FAIL', reason }));
        it('PASS from an account that had no goal row yet: the app shows its default of 5', () => expect(judge({ before: 'none' }).status).toBe('PASS'));
        it.each([
            ['no drawn width', { renderedFraction: null }], ['no width at all', { renderedFraction: undefined }], ['a width that is no number', { renderedFraction: NaN }],
            ['no colour at all', { fillColor: undefined }],
        ])('a full bar is only claimed from its own drawing: %s HOLDs', (_n, over) =>
            expect(judge({ bar: { ...full, ...over } })).toMatchObject({ status: 'HOLD', reason: 'goal_bar_not_measured' }));
        it('HOLDs, with nothing saved, when the account\'s goal was unread or was not 5 to begin with', () => {
            expect(judge({ before: null, target: null, bar: null, restored: null })).toMatchObject({ status: 'HOLD', reason: 'goal_before_unread' });
            expect(judge({ before: 3, target: null, bar: null, restored: null })).toMatchObject({ status: 'HOLD', reason: 'goal_before_not_default' });
        });
        it('HOLDs another owner, an unread row or bar, and fewer than four takes', () => {
            expect(goalRoundTripVerdict(null, 4).status).toBe('HOLD');
            expect(judge({ target: { ownerIsRun: false, pressed: false, saidSaved: false, stored: null }, bar: null, restored: null }).reason).toBe('goal_owner_not_run');
            expect(judge({ target: { ownerIsRun: true, pressed: true, saidSaved: true, stored: null } }).reason).toBe('goal_row_unread');
            expect(judge({ restored: { ownerIsRun: true, pressed: true, saidSaved: true, stored: null } }).reason).toBe('goal_restore_unread');
            expect(judge({ bar: null }).status).toBe('HOLD');
            expect(judge({ bar: { ...full, value: '3 / 4', width: '75%', renderedFraction: 0.75 } }, 3).reason).toBe('goal_not_reached');
        });
    });
    it('the count is the run\'s saved takes', () => {
        expect(goalBarVerdict(readGoalBarInPage(page(goals('3 / 5', '60%', null))), 4)).toMatchObject({ status: 'FAIL', reason: 'weekly_count_differs' });
    });
    it('HOLD: weekly not loaded ("—"), no bar, the saved count unknown, an unread page', () => {
        expect(goalBarVerdict(readGoalBarInPage(page(tid('goals-section', { children: [tid('weekly-sessions-value', { text: '— / 5' })] }))), 4).status).toBe('HOLD');
        expect(goalBarVerdict(readGoalBarInPage(page(goals('4 / 5', '80%', null))), null)).toMatchObject({ status: 'HOLD', reason: 'saved_count_unread' });
        expect(goalBarVerdict(null, 4).status).toBe('HOLD');
    });
});

// ── 50 ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** RuleCard.tsx:38-42 (both builds): `hero-practise-now` reads "Practise {metric}" today (0045e15a :40), "Practice {metric}" in v4 (:40). */
const progress = (button: string | null, extra = '') => page(
    tid('try-this-next', { children: [tid('rule-card-chip', { text: 'Recommended focus: fillers' }), ...(button ? [tid('hero-practise-now', { text: button })] : [])] }),
    { text: `Current Goals${extra}` });

describe('finding 50: "Practice" everywhere on Progress', () => {
    it('row name', () => expect(PROGRESS_PRACTICE_SPELLING_ROW).toBe('progress-practice-spelled-one-way'));
    it('TODAY ("Practise fillers", 0045e15a RuleCard.tsx:40) FAILs; v4 ("Practice fillers", RuleCard.tsx:40) PASSes', () => {
        expect(practiceSpellingVerdict(readPracticeSpellingInPage(progress('Practise fillers')))).toMatchObject({ status: 'FAIL', reason: 'practise_shown' });
        expect(practiceSpellingVerdict(readPracticeSpellingInPage(progress('Practice fillers')))).toMatchObject({ status: 'PASS', reason: 'practice_button' });
    });
    it('every British form anywhere visible FAILs; a button that is not "Practice …" FAILs; no button and a clean page PASSes', () => {
        for (const w of [' practising daily', ' Practised', ' practises']) expect(practiceSpellingVerdict(readPracticeSpellingInPage(progress('Practice fillers', w))).reason).toBe('practise_shown');
        expect(practiceSpellingVerdict(readPracticeSpellingInPage(progress('Try fillers'))).reason).toBe('button_not_practice');
        expect(practiceSpellingVerdict(readPracticeSpellingInPage(progress(null)))).toMatchObject({ status: 'PASS', reason: 'scan_clean_no_button' });
        // "Practice" in other words is not the British form.
        expect(practiceSpellingVerdict(readPracticeSpellingInPage(progress('Practice fillers', ' Practice time'))).status).toBe('PASS');
    });
    it('HOLD: an unread page', () => expect(practiceSpellingVerdict(null)).toMatchObject({ status: 'HOLD', reason: 'page_unread' }));
});
