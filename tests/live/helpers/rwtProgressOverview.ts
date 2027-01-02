/**
 * Nightly audit Dec 24: the Progress overview as a person reads and uses it, on J1.d's return to /progress (J1.a's run-owned
 * account, its four known saved takes). Pure verdicts, one self-contained in-page reader, and one bounded press sequence over a
 * structural page (no Playwright import). Product: frontend/src/components/AnalyticsDashboard.tsx and analytics/ProgressHeader.tsx.
 *
 *  M7 (R1, #24/#26)   the header "You've done N sessions since <date>." counts exactly the owner's saved takes, and "Latest:
 *                     <product>, <date> · Working on <focus>" names the newest saved take's product and the focus shown.
 *  #19 (R8)           a run-owned account that never chose a focus shows "Focus: Speak Clearly" and exactly its four cards
 *                     (speaking_pace, pause_rhythm, filler_words_per_min, session_improvement); no leg ever changes it before J1.d.
 *  #21/#22/#41 (R7)   each control opens what its label says: the focus control opens a menu of the three focuses with the current
 *                     one checked; with Custom chosen, "Choose Stat Cards" and "Choose Analysis Tools" each open their picker. The
 *                     sequence ends with the menu's own "Reset to default", and the default must be back (nothing left changed).
 * Their prominence (colour, size) stays a component and human check (#42). Nothing here writes the account: focus and the custom
 * pickers live in this browser's localStorage, keyed by owner.
 */

export const PROGRESS_HEADER_ROW = 'progress-header-counts-saved-takes';
export const PROGRESS_DEFAULT_FOCUS_ROW = 'progress-default-focus';
export const PROGRESS_CONTROLS_ROW = 'progress-controls-open';

/** #32: the words each focus option must show for its own four cards. */
export const FOCUS_CARD_WORDS: Readonly<Record<string, readonly string[]>> = Object.freeze({
    'Speak Clearly': ['speaking pace', 'pauses per minute', 'fillers per minute', 'session improvement'],
    'Track Progress': ['total sessions', 'total practice time', 'average session length', 'session improvement'],
});
export const TRACK_PROGRESS_CARDS = Object.freeze(['total_sessions', 'total_practice_time', 'avg_session_length', 'session_improvement'] as const);
export const SPEAK_CLEARLY_CARDS = Object.freeze(['speaking_pace', 'pause_rhythm', 'filler_words_per_min', 'session_improvement'] as const);
const PRODUCT_LABEL: Readonly<Record<string, string>> = Object.freeze({ open_mic: 'Open Mic', focus_points: 'Focus Points' });

export interface ProgressOverviewRead {
    headerLine: string | null;
    latest: string | null;
    focusText: string | null;
    focusSelected: string | null;
    /** The ids of the overview's stat cards (`stat-card-<id>`), in page order. */
    statCards: string[];
    /** #24/#26: each measured card's big number as shown ("—" when it says there is none); absent in older observations. */
    cardValues?: Record<string, string | null>;
}

/**
 * Nightly 51804393186: a control's label as a person sees it. The focus button also holds a screen-reader-only hint
 * (AnalyticsDashboard.tsx, `analytics-focus-hint`), which `textContent` joins onto the label. Reads a copy, so the page is
 * unchanged. Self-contained (Locator.evaluate serialises it); `readProgressOverviewInPage` holds its own copy for that reason.
 */
export function visibleLabelOf(el: Element): string {
    const copy = el.cloneNode(true) as Element;
    copy.querySelectorAll('.sr-only').forEach((hidden) => hidden.remove());
    return (copy.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** Self-contained (page.evaluate serialises it). `doc` is the unit test's own document. */
export function readProgressOverviewInPage(doc?: Pick<Document, 'querySelector' | 'querySelectorAll'>): ProgressOverviewRead {
    const d = doc ?? document;
    const text = (id: string) => { const el = d.querySelector(`[data-testid="${id}"]`); return el ? (el.textContent ?? '').replace(/\s+/g, ' ').trim() : null; };
    const trigger = d.querySelector('[data-testid="analytics-focus-trigger"]');
    // The visible label only (visibleLabelOf, repeated here because page.evaluate serialises this function alone).
    const visible = (el: Element) => { const copy = el.cloneNode(true) as Element; copy.querySelectorAll('.sr-only').forEach((h) => h.remove()); return (copy.textContent ?? '').replace(/\s+/g, ' ').trim(); };
    const statCards = Array.from(d.querySelectorAll('[data-testid^="stat-card-"]'))
        .map((el) => /^stat-card-([a-z_]+)$/.exec(el.getAttribute('data-testid') ?? '')?.[1] ?? null)
        .filter((id): id is string => id !== null);
    return {
        headerLine: text('progress-header-line'), latest: text('progress-header-latest'),
        focusText: trigger ? visible(trigger) : null,
        focusSelected: trigger ? trigger.getAttribute('data-selected') : null,
        statCards,
        cardValues: Object.fromEntries(['speaking_pace', 'pause_rhythm', 'filler_words_per_min'].map((id) => [id, text(`stat-card-${id}-interpretation`)])),
    };
}

/** The overview's existing page-readiness budget: its cards, and (below) its header, must render within this, from one start. */
export const OVERVIEW_READY_MS = 15_000;
/** The few page calls the bounded read needs (Playwright's Page; a unit test's fake). */
export interface OverviewPage {
    getByTestId(id: string): { first(): { waitFor(o: { state: 'visible'; timeout: number }): Promise<unknown> } };
    evaluate<T>(fn: () => T, arg?: undefined): Promise<T>;
}
/**
 * The overview once its card has rendered, and, with `header`, once the header's count line and latest line have rendered too,
 * all inside ONE `budgetMs` window from the start (run 51690450753: the count and the oldest date are separate loads, so the
 * card could render first and the header be read before it said anything). Condition-based: it returns as soon as each is
 * shown, and never sleeps for a fixed time. At the end of the window the page is read as it is, so a header still missing, or
 * one with the wrong count, is judged exactly as before (`header_count_missing`, `header_count_not_saved`).
 */
export async function readOverviewWhenReady(page: OverviewPage, card: string,
    { header = false, budgetMs = OVERVIEW_READY_MS, now = Date.now }: { header?: boolean; budgetMs?: number; now?: () => number } = {}): Promise<ProgressOverviewRead | null> {
    const end = now() + budgetMs;
    const shown = async (id: string) => {
        const left = end - now();
        if (left > 0) await page.getByTestId(id).first().waitFor({ state: 'visible', timeout: left }).catch(() => undefined);
    };
    await shown(`stat-card-${card}`);
    if (header) { await shown('progress-header-line'); await shown('progress-header-latest'); }
    return page.evaluate(readProgressOverviewInPage, undefined).catch(() => null);
}

/** The same card set, whatever the order: the page shows them in STAT_CARD_OPTIONS order, not the focus's own list order. */
export const sameCardSet = (shown: readonly string[] | null | undefined, want: readonly string[]): boolean =>
    !!shown && shown.length === want.length && new Set(shown).size === shown.length && want.every((id) => shown.includes(id));

export type RowVerdict = { status: 'PASS' | 'FAIL' | 'HOLD'; reason: string; detail: string };
const pass = (reason: string, detail: string): RowVerdict => ({ status: 'PASS', reason, detail });
const fail = (reason: string, detail: string): RowVerdict => ({ status: 'FAIL', reason, detail });
const hold = (reason: string, detail: string): RowVerdict => ({ status: 'HOLD', reason, detail });

/**
 * M7: `savedTakes` = the owner's saved (listable) takes read independently before sign-out; `newestProduct` = the newest one's saved
 * product (null when unread). ProgressHeader: one take "Your first session is in."; more "You've done N sessions since <date>.".
 */
export function progressHeaderVerdict(o: { read: ProgressOverviewRead | null | undefined; savedTakes: number | null; newestProduct: string | null }): RowVerdict {
    if (!o.read) return hold('overview_unread', 'the Progress overview could not be read after the return');
    if (o.savedTakes === null || o.savedTakes < 1) return hold('saved_takes_unread', "the owner's saved takes were not established, so the header count cannot be judged");
    const line = o.read.headerLine;
    if (line === null) return fail('header_count_missing', 'the Progress header states no session count although the owner has saved takes');
    const shown = o.savedTakes === 1 ? (line === 'Your first session is in.' ? 1 : null)
        : Number(/^You've done (\d+) sessions since \S.*\.$/.exec(line)?.[1] ?? NaN);
    if (shown === null || !Number.isSafeInteger(shown)) return fail('header_count_unreadable', 'the Progress header line is not the product\'s count sentence');
    if (shown !== o.savedTakes) return fail('header_count_not_saved', `the Progress header counts ${shown} session(s), the owner has ${o.savedTakes} saved take(s)`);
    if (o.newestProduct === null) return hold('newest_product_unread', 'the newest saved take\'s product was not read');
    const label = PRODUCT_LABEL[o.newestProduct];
    if (!label) return hold('newest_product_unknown', 'the newest saved take has no product the header can name');
    const latest = o.read.latest;
    if (latest === null) return fail('latest_missing', 'the Progress header names no latest session');
    const focus = (o.read.focusText ?? '').replace(/^Focus:\s*/, '');
    if (!latest.startsWith(`Latest: ${label}, `)) return fail('latest_product_not_saved', 'the Progress header\'s latest session is not the newest saved take\'s product');
    if (!focus || !latest.endsWith(` · Working on ${focus}`)) return fail('latest_focus_not_shown_focus', 'the Progress header says it is working on another focus than the one shown');
    return pass('header_equals_saved', `the Progress header counts the owner's ${o.savedTakes} saved takes and names the newest one's product and the shown focus`);
}

/** #19: a run-owned account that never chose a focus shows the default and exactly its four cards (any order). */
export function defaultFocusVerdict(read: ProgressOverviewRead | null | undefined): RowVerdict {
    if (!read) return hold('overview_unread', 'the Progress overview could not be read after the return');
    if (read.focusText === null) return fail('focus_control_missing', 'the Progress overview shows no focus control');
    if (read.focusSelected !== 'speak_clearly' || read.focusText !== 'Focus: Speak Clearly') {
        return fail('focus_not_default', 'an account that never chose a focus does not show "Focus: Speak Clearly"');
    }
    if (!sameCardSet(read.statCards, SPEAK_CLEARLY_CARDS)) {
        return fail('cards_not_default', 'the default focus does not show exactly its four cards (pace, pauses, fillers per minute, session improvement)');
    }
    return pass('default_focus', 'the account shows "Focus: Speak Clearly" with exactly its four cards');
}

/** What one saved take adds to a card: what was counted (words, pauses or counted fillers) over its own measured seconds. */
export interface SavedCardPart { count: number; seconds: number;
    /** Pace and pauses: which part of the take they were measured over. One card never adds up two kinds. */
    method?: 'whole_recording' | 'speech_span' }
/** Each card's measured takes. null = some take's evidence was not read, so the exact value is not established. */
export type SavedCardParts = Readonly<Record<'speaking_pace' | 'pause_rhythm' | 'filler_words_per_min', readonly SavedCardPart[] | null>>;

/**
 * #24/#26: the pace, pauses and fillers cards against the owner's saved takes (all inside the cards' window of four). The product
 * pools each card: everything counted over all the measured time (calculateOverallStats and the recent window), pace to a whole
 * number and the rates to one decimal. The number must be exactly that one: a plain average of the takes' own rates is wrong
 * whenever the takes differ in length. With no measured take the card shows "—", and with one it never does.
 */
export function cardValuesVerdict(read: ProgressOverviewRead | null | undefined, saved: SavedCardParts | null): RowVerdict {
    if (!read?.cardValues) return hold('card_values_unread', 'the Progress cards\' numbers were not read');
    if (!saved) return hold('saved_rates_unread', 'the saved takes\' measurements were not read, so the Progress cards cannot be judged');
    for (const [id, parts] of Object.entries(saved)) {
        const shown = read.cardValues[id] ?? null;
        if (shown === null) return fail('card_value_missing', `the ${id} card shows no value`);
        if (parts === null) return hold('saved_rates_unread', `a saved take's ${id} measurement was not read`);
        if (shown === '—') { if (parts.length > 0) return fail('measured_card_empty', `the ${id} card is empty although a saved take measured it`); continue; }
        const n = Number(/^(-?\d+(?:\.\d+)?)/.exec(shown)?.[1] ?? NaN);
        if (!Number.isFinite(n)) return fail('card_value_unreadable', `the ${id} card shows neither a number nor "—"`);
        if (parts.length === 0) return fail('unmeasured_card_numbered', `the ${id} card shows a number no saved take measured`);
        const count = parts.reduce((sum, part) => sum + part.count, 0), minutes = parts.reduce((sum, part) => sum + part.seconds, 0) / 60;
        const want = id === 'speaking_pace' ? Math.round(count / minutes) : Number((count / minutes).toFixed(1));
        if (n !== want) return fail('card_value_not_saved', `the ${id} card shows ${n}, the saved takes give ${want}`);
    }
    return pass('cards_equal_saved', 'the pace, pauses and fillers cards show exactly what the saved takes add up to');
}

/** #20: "Track Progress", chosen before sign-out, is still the shown focus with its own cards after signing back in. */
export function keptFocusVerdict(o: { chosen: ProgressOverviewRead | null | undefined; returned: ProgressOverviewRead | null | undefined }): RowVerdict {
    const isTrack = (r: ProgressOverviewRead) => r.focusSelected === 'track_progress' && r.focusText === 'Focus: Track Progress' && sameCardSet(r.statCards, TRACK_PROGRESS_CARDS);
    if (!o.chosen) return hold('focus_not_chosen', 'Track Progress was not chosen before sign-out, so keeping it is unproven');
    if (!isTrack(o.chosen)) return fail('focus_choice_ignored', 'choosing Track Progress did not show it with its four cards');
    if (!o.returned) return hold('overview_unread', 'the Progress overview could not be read after the return');
    if (!isTrack(o.returned)) return fail('focus_not_kept', 'the focus chosen before sign-out was not the one shown after signing back in');
    return pass('focus_kept', 'the focus chosen before sign-out came back with its own cards');
}

/** The first verdict that is not PASS, FAIL before HOLD; otherwise the first (one receipt row over several facts). */
export const worstOf = (...v: RowVerdict[]): RowVerdict => v.find((x) => x.status === 'FAIL') ?? v.find((x) => x.status === 'HOLD') ?? v[0];

/** What the press sequence saw. null fields: that step did not run (an earlier step stopped it) or could not be read. */
export interface ProgressControlsObservation {
    /** The focus menu: its radio options' labels, and which is checked. */
    focusMenu: { options: string[]; checked: string[] } | null;
    /** After choosing Custom: the trigger's data-selected, and the words a person reads on it. */
    customSelected: string | null;
    customText: string | null;
    /** "Choose Stat Cards" / "Choose Analysis Tools": the picker's heading and its checkbox count once pressed. */
    statPicker: { label: string | null; items: number } | null;
    analysisPicker: { label: string | null; items: number } | null;
    /** After "Reset to default": the trigger's data-selected and the stat cards shown. */
    resetSelected: string | null;
    resetCards: string[] | null;
    /** The step that could not be done (a control absent or not pressable), if any. */
    stoppedAt: string | null;
}

/**
 * #21/#22/#41: each control opens what its label says, and "Reset to default" restores the default.
 *  FAIL: a control absent or doing nothing; the focus menu not listing exactly Speak Clearly, Track Progress and Custom with Speak
 *        Clearly checked; Custom not taking; a picker without its heading or options; the default not back after Reset.
 *  HOLD: the sequence did not run (no overview).
 */
export function progressControlsVerdict(o: ProgressControlsObservation | null | undefined, current: 'Speak Clearly' | 'Track Progress' = 'Speak Clearly'): RowVerdict {
    if (!o) return hold('controls_not_run', 'the Progress controls were not exercised');
    if (o.stoppedAt) return fail(`control_${o.stoppedAt}`, `the Progress control step "${o.stoppedAt}" could not be done: the control is missing or did not open`);
    const m = o.focusMenu;
    const labels = m?.options.map((t) => t.trim()) ?? [];
    if (!m || labels.length !== 3 || !['Speak Clearly', 'Track Progress', 'Custom'].every((l, i) => labels[i]?.startsWith(l))) {
        return fail('focus_menu_options', 'the focus control did not open a menu of Speak Clearly, Track Progress and Custom');
    }
    // #32: each focus says which cards it shows.
    for (const [i, name] of ['Speak Clearly', 'Track Progress'].entries()) {
        const missing = FOCUS_CARD_WORDS[name].filter((w) => !labels[i].toLowerCase().includes(w));
        if (missing.length) return fail('focus_menu_cards_not_named', `the ${name} option does not name its card(s): ${missing.join(', ')}`);
    }
    if (m.checked.length !== 1 || !m.checked[0].startsWith(current)) return fail('focus_menu_checked', 'the focus menu does not mark the current focus');
    if (o.customSelected !== 'custom') return fail('custom_not_chosen', 'choosing Custom in the focus menu did not change the focus');
    if (o.customText !== 'Focus: Custom') return fail('custom_not_shown', 'after choosing Custom the focus control does not read "Focus: Custom"');
    for (const [name, p, heading] of [['stat_cards', o.statPicker, 'Display Stats'], ['analysis_tools', o.analysisPicker, 'Display Analysis']] as const) {
        if (!p || !p.label?.startsWith(heading) || p.items < 2) return fail(`${name}_picker_empty`, `"Choose ${name === 'stat_cards' ? 'Stat Cards' : 'Analysis Tools'}" did not open its picker`);
    }
    if (o.resetSelected !== 'speak_clearly' || !sameCardSet(o.resetCards, SPEAK_CLEARLY_CARDS)) {
        return fail('reset_not_default', '"Reset to default" did not bring back Speak Clearly and its four cards');
    }
    return pass('controls_open', 'the focus control, "Choose Stat Cards" and "Choose Analysis Tools" each opened what they name, and Reset brought the default back');
}

/** The slice of a Playwright page the press sequence uses (structural, so this module stays free of Playwright). */
interface Loc {
    click(o?: { timeout?: number }): Promise<void>;
    waitFor(o: { state: 'visible' | 'hidden' | 'detached'; timeout: number }): Promise<void>;
    allTextContents(): Promise<string[]>;
    textContent(o?: { timeout?: number }): Promise<string | null>;
    evaluate(fn: (el: Element) => string, arg?: undefined, o?: { timeout?: number }): Promise<string>;
    getAttribute(n: string, o?: { timeout?: number }): Promise<string | null>;
    count(): Promise<number>;
    first(): Loc;
    locator(sel: string): Loc;
}
export interface ControlsPage {
    getByTestId(id: string): Loc;
    getByRole(role: 'menu' | 'menuitemradio' | 'menuitem' | 'menuitemcheckbox', o?: { name?: string | RegExp }): Loc;
    locator(sel: string): Loc;
    keyboard: { press(key: string): Promise<void> };
    evaluate<R>(fn: () => R): Promise<R>;
}

/** #20: before sign-out, choose "Track Progress" in the focus menu (this browser's own setting; nothing is written to the account). */
export async function chooseTrackProgress(page: ControlsPage): Promise<boolean> {
    const T = 5_000;
    const ok = (p: Promise<unknown>) => p.then(() => true, () => false);
    const menu = page.getByRole('menu').first();
    if (!(await ok(page.getByTestId('analytics-focus-trigger').first().click({ timeout: T })))) return false;
    if (!(await ok(page.getByRole('menuitemradio', { name: /^Track Progress/ }).first().click({ timeout: T })))) { await page.keyboard.press('Escape').catch(() => undefined); return false; }
    return ok(menu.waitFor({ state: 'hidden', timeout: T }));
}

/**
 * The bounded press sequence (each wait is a condition with a 5 s bound; no fixed sleep). Any step that cannot be done stops the
 * sequence with `stoppedAt`, after a best-effort Reset so the account's focus is not left changed.
 */
export async function exerciseProgressControls(page: ControlsPage): Promise<ProgressControlsObservation> {
    const T = 5_000;
    const o: ProgressControlsObservation = { focusMenu: null, customSelected: null, customText: null, statPicker: null, analysisPicker: null,
        resetSelected: null, resetCards: null, stoppedAt: null };
    const trigger = page.getByTestId('analytics-focus-trigger').first();
    const menu = page.getByRole('menu').first();
    const ok = (p: Promise<unknown>) => p.then(() => true, () => false);
    const openMenu = async () => (await ok(trigger.click({ timeout: T }))) && ok(menu.waitFor({ state: 'visible', timeout: T }));
    const closeMenu = async () => { await page.keyboard.press('Escape').catch(() => undefined); await menu.waitFor({ state: 'hidden', timeout: T }).catch(() => undefined); };
    const picker = async (testId: string) => {
        if (!(await ok(page.getByTestId(testId).first().click({ timeout: T })))) return null;
        if (!(await ok(menu.waitFor({ state: 'visible', timeout: T })))) return null;
        const label = await menu.textContent({ timeout: T }).catch(() => null);
        const items = await page.getByRole('menuitemcheckbox').count().catch(() => 0);
        await closeMenu();
        return { label: label === null ? null : label.replace(/\s+/g, ' ').trim(), items };
    };
    const reset = async () => {
        if (!(await openMenu())) return false;
        const done = await ok(page.getByRole('menuitem', { name: /Reset to default/ }).first().click({ timeout: T }));
        if (!done) await closeMenu();
        return done;
    };
    try {
        if (!(await openMenu())) { o.stoppedAt = 'focus_menu'; return o; }
        const radios = page.getByRole('menuitemradio');
        o.focusMenu = { options: await radios.allTextContents().catch(() => []),
            checked: await page.locator('[role="menuitemradio"][aria-checked="true"]').allTextContents().catch(() => []) };
        if (!(await ok(page.getByRole('menuitemradio', { name: /^Custom/ }).first().click({ timeout: T })))) { await closeMenu(); o.stoppedAt = 'choose_custom'; return o; }
        await menu.waitFor({ state: 'hidden', timeout: T }).catch(() => undefined);
        o.customSelected = await trigger.getAttribute('data-selected', { timeout: T }).catch(() => null);
        o.customText = await trigger.evaluate(visibleLabelOf, undefined, { timeout: T }).catch(() => null);
        if (o.customSelected !== 'custom') return o; // the verdict names it (custom_not_chosen); the pickers exist only under Custom
        o.statPicker = await picker('choose-stat-cards-button');
        if (!o.statPicker) { o.stoppedAt = 'stat_cards'; return o; }
        o.analysisPicker = await picker('choose-analysis-tools-button');
        if (!o.analysisPicker) { o.stoppedAt = 'analysis_tools'; return o; }
        return o;
    } finally {
        // Always end on the default, so nothing the person had is left changed (best effort when a step stopped early).
        if (await reset()) {
            await page.getByTestId('choose-stat-cards-button').first().waitFor({ state: 'detached', timeout: T }).catch(() => undefined);
            o.resetSelected = await trigger.getAttribute('data-selected', { timeout: T }).catch(() => null);
            o.resetCards = await page.evaluate(() => Array.from(document.querySelectorAll('[data-testid^="stat-card-"]'))
                .map((el) => /^stat-card-([a-z_]+)$/.exec(el.getAttribute('data-testid') ?? '')?.[1] ?? null)
                .filter((id): id is string => id !== null)).catch(() => null);
        } else if (!o.stoppedAt) o.stoppedAt = 'reset_to_default';
    }
}
