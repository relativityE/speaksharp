// @vitest-environment node
/**
 * Elon's UI review Dec 24, findings 44, 45, 49 and 50 on J1.d's Progress page. Each verdict runs on a fake of TODAY's page (the
 * product source at 0045e15a) and must FAIL, and on the FIXED page and must PASS (the negative control), plus its HOLD cases.
 */
import { describe, expect, it } from 'vitest';
import {
    COMPARE_LABELS, COMPARE_NOT_MEASURED, type CompareMarkerKey, type CompareObservation, compareMeasuresVerdict, type GoalsRead, goalsVerdict, practiceSpellingVerdict, PROGRESS_COMPARE_ROW, PROGRESS_GOAL_BAR_ROW,
    PROGRESS_METHOD_ROW, PROGRESS_PRACTICE_SPELLING_ROW, readCompareDialogInPage, readGoalCardInPage, readPracticeSpellingInPage,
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
    const attr = /^\[([a-z-]+)(?:="(.*)")?\]$/.exec(part);
    return attr ? (attr[2] === undefined ? attr[1] in e.attrs : e.attrs[attr[1]] === attr[2]) : e.tag === part;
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

describe('finding 49: ranked goals (PO Dec 27)', () => {
    it('row name', () => expect(PROGRESS_GOAL_BAR_ROW).toBe('progress-goal-bar-fills-to-goal'));
    const card = (children: Spec[]) => page(tid('goals-section', { children }));
    it('the card is read in rank order; a weekly count is seen; an empty card says so', () => {
        expect(readGoalCardInPage(card([
            { attrs: { 'data-goal': 'pace' }, children: [tid('goal-now-pace', { text: '118  words a minute' })] }, { attrs: { 'data-goal': 'pauses' } },
        ]))).toMatchObject({ ranked: ['pace', 'pauses'], empty: false, pace: '118 words a minute', weekly: false });
        expect(readGoalCardInPage(card([{ text: 'Weekly Sessions 4 / 5' }])).weekly).toBe(true);
        expect(readGoalCardInPage(card([tid('goals-empty', { text: 'Pick' })]))).toMatchObject({ ranked: [], empty: true, pace: null });
    });
    const saved = { ranked: ['pace', 'pauses'], empty: false, pace: '118 words a minute', weekly: false, kept: '["pace","pauses"]' };
    const none = { ranked: [], empty: true, pace: null, weekly: false, kept: null };
    const ok: GoalsRead = { opened: true, title: 'What do you want to improve?', offered: ['pauses', 'fillers', 'pace', 'ai_feedback'], saved, reopened: ['pace', 'pauses'], cleared: none };
    it('PASS on the fixed page; HOLD when nothing was read', () => {
        expect(goalsVerdict(ok).status).toBe('PASS');
        expect(goalsVerdict(null).status).toBe('HOLD');
    });
    it.each([
        ['the old weekly dialog', { title: 'Set your goals' }, 'goal_dialog_not_opened'],
        ['a missing choice', { offered: ['pauses', 'fillers', 'pace'] }, 'goal_choices_differ'],
        ['nothing saved', { saved: null }, 'goal_not_savable'],
        ['a weekly goal still shown', { saved: { ...saved, weekly: true } }, 'weekly_goal_shown'],
        ['the listed order instead of the clicked one', { saved: { ...saved, ranked: ['pauses', 'pace'] } }, 'goal_rank_differs'],
        ['no pace although takes were saved', { saved: { ...saved, pace: 'Not measured yet.' } }, 'goal_pace_missing'],
        ['anything but the names kept', { saved: { ...saved, kept: '{"pace":118}' } }, 'goal_not_kept'],
        ['the picks forgotten on reopening', { reopened: [] }, 'goal_reopen_differs'],
        ['a goal that can\'t be cleared', { cleared: saved }, 'goal_not_cleared'],
    ] as const)('FAILs %s', (_n, over, reason) => expect(goalsVerdict({ ...ok, ...over } as GoalsRead)).toMatchObject({ status: 'FAIL', reason }));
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
