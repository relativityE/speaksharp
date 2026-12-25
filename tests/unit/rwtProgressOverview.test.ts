// @vitest-environment node
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import {
    cardValuesVerdict, type SavedCardParts, chooseTrackProgress, type ControlsPage, defaultFocusVerdict, exerciseProgressControls, PROGRESS_CONTROLS_ROW, PROGRESS_DEFAULT_FOCUS_ROW, PROGRESS_HEADER_ROW,
    FOCUS_CARD_WORDS, keptFocusVerdict, progressControlsVerdict, progressHeaderVerdict, type ProgressOverviewRead, readProgressOverviewInPage, SPEAK_CLEARLY_CARDS,
    TRACK_PROGRESS_CARDS, visibleLabelOf, worstOf,
} from '../live/helpers/rwtProgressOverview';

const CARDS = [...SPEAK_CLEARLY_CARDS];
/** Nightly 51804393186: the product's focus button also holds a screen-reader-only hint (AnalyticsDashboard.tsx, `analytics-focus-hint`). */
const HINT = "Focus changes which cards and trends you see. It doesn't change your goals.";
const focusButton = (label: string, hint = HINT) => `Focus: ${label}<svg aria-hidden="true"></svg><span id="analytics-focus-hint" class="sr-only">${hint}</span>`;
const elementOf = (html: string) => new JSDOM(`<button>${html}</button>`).window.document.querySelector('button')!;
const TODAY: ProgressOverviewRead = {
    headerLine: "You've done 4 sessions since 24 Dec.", latest: 'Latest: Open Mic, 24 Dec · Working on Speak Clearly',
    focusText: 'Focus: Speak Clearly', focusSelected: 'speak_clearly', statCards: CARDS,
    cardValues: { speaking_pace: '152 wpm', pause_rhythm: '4.1/min', filler_words_per_min: '2.0/min' },
};

/** A real overview document: elements by test id, each with its HTML and attributes. */
const overviewDoc = (els: Array<{ id: string; text?: string; attrs?: Record<string, string> }>) => new JSDOM(els.map((e) =>
    `<div data-testid="${e.id}" ${Object.entries(e.attrs ?? {}).map(([k, v]) => `${k}="${v}"`).join(' ')}>${e.text ?? ''}</div>`).join('')).window.document;

/**
 * The overview's three controls as the product behaves (AnalyticsDashboard.tsx): the focus menu (three radios, Reset to default),
 * Custom shows the two pickers. `fault` breaks one control the way a person would meet it.
 */
function fakeOverview(fault: 'none' | 'focus-does-nothing' | 'stat-cards-missing' | 'analysis-empty' | 'custom-ignored' | 'reset-broken' | 'custom-unnamed' | 'cards-unnamed' = 'none') {
    const s = { open: null as null | 'focus' | 'stats' | 'analysis', selected: 'speak_clearly' };
    const RADIOS = [['speak_clearly', `Speak Clearly${fault === 'cards-unnamed' ? '' : 'Shows your speaking pace, pauses per minute, fillers per minute and session improvement.'}Trends: pace, pauses and fillers over your sessions.`],
        ['track_progress', 'Track ProgressShows how much you practice: total sessions, total practice time, average session length and session improvement.Trends: weekly activity, pace and fillers over your sessions.'],
        ['custom', 'CustomAdvanced: choose specific metrics when you already know what to inspect.']] as const;
    const cards = () => (s.selected === 'custom' ? ['total_sessions', 'speaking_pace'] : s.selected === 'track_progress'
        ? ['total_sessions', 'total_practice_time', 'avg_session_length', 'session_improvement'] : CARDS);
    const fail = () => Promise.reject(new Error('not found'));
    const loc = (o: Partial<{ click: () => Promise<void>; visible: () => boolean; present: () => boolean; texts: () => string[]; text: () => string | null;
        attr: (n: string) => string | null; count: () => number; html: () => string }>): ReturnType<ControlsPage['getByTestId']> => {
        const self = {
            click: async () => { if (o.present && !o.present()) return fail(); return o.click?.(); },
            waitFor: async ({ state }: { state: string }) => {
                const v = o.visible ? o.visible() : (o.present ? o.present() : true);
                if ((state === 'visible') !== v) return fail();
            },
            allTextContents: async () => o.texts?.() ?? [],
            textContent: async () => (o.html ? elementOf(o.html()).textContent : o.text?.() ?? null),
            evaluate: async (fn: (el: Element) => unknown) => fn(elementOf(o.html?.() ?? '')),
            getAttribute: async (n: string) => o.attr?.(n) ?? null,
            count: async () => o.count?.() ?? 0,
            first: () => self, locator: () => self,
        };
        return self as never;
    };
    const page: ControlsPage = {
        getByTestId: (id) => {
            if (id === 'analytics-focus-trigger') return loc({ click: async () => { if (fault !== 'focus-does-nothing') s.open = 'focus'; }, attr: (n) => (n === 'data-selected' ? s.selected : null),
                html: () => focusButton(s.selected === 'custom' && fault !== 'custom-unnamed' ? 'Custom' : s.selected === 'track_progress' ? 'Track Progress' : 'Speak Clearly') });
            if (id === 'choose-stat-cards-button') return loc({ present: () => s.selected === 'custom' && fault !== 'stat-cards-missing', click: async () => { s.open = 'stats'; } });
            if (id === 'choose-analysis-tools-button') return loc({ present: () => s.selected === 'custom', click: async () => { if (fault !== 'analysis-empty') s.open = 'analysis'; } });
            return loc({ present: () => false });
        },
        getByRole: (role, o) => {
            if (role === 'menu') return loc({ visible: () => s.open !== null,
                text: () => (s.open === 'stats' ? 'Display Stats (2/4)Speaking Pace' : s.open === 'analysis' ? 'Display Analysis (3/4)Pace trend' : 'Choose what you want to improve') });
            if (role === 'menuitemradio' && !o?.name) return loc({ texts: () => (s.open === 'focus' ? RADIOS.map(([, t]) => t) : []) });
            if (role === 'menuitemradio') {
                const hit = RADIOS.find(([, t]) => (o!.name as RegExp).test(t));
                return loc({ present: () => s.open === 'focus' && !!hit, click: async () => { if (fault !== 'custom-ignored') s.selected = hit![0]; s.open = null; } });
            }
            if (role === 'menuitem') return loc({ present: () => s.open === 'focus', click: async () => { if (fault !== 'reset-broken') s.selected = 'speak_clearly'; s.open = null; } });
            return loc({ count: () => (s.open === 'stats' ? 9 : s.open === 'analysis' ? 6 : 0) });
        },
        locator: () => loc({ texts: () => (s.open === 'focus' ? RADIOS.filter(([id]) => id === s.selected).map(([, t]) => t) : []) }),
        keyboard: { press: async () => { s.open = null; } },
        evaluate: async <R,>() => cards() as unknown as R,
    };
    return { page, state: s };
}

describe('the Progress overview after J1.d\'s return (nightly audit Dec 24)', () => {
    it('names its three J1.d rows', () => {
        expect([PROGRESS_HEADER_ROW, PROGRESS_DEFAULT_FOCUS_ROW, PROGRESS_CONTROLS_ROW]).toEqual(['progress-header-counts-saved-takes', 'progress-default-focus', 'progress-controls-open']);
    });
    it('reads the header, the focus control and the stat cards in the page (an explanation is not a card)', () => {
        const read = readProgressOverviewInPage(overviewDoc([
            { id: 'progress-header-line', text: "You've done 4 sessions since 24 Dec." }, { id: 'progress-header-latest', text: 'Latest: Open Mic, 24 Dec · Working on Speak Clearly' },
            { id: 'analytics-focus-trigger', text: focusButton('Speak Clearly'), attrs: { 'data-selected': 'speak_clearly' } },
            ...CARDS.flatMap((c) => [{ id: `stat-card-${c}` }, { id: `stat-card-${c}-explanation` }]),
            { id: 'stat-card-speaking_pace-interpretation', text: '152 wpm' }, { id: 'stat-card-pause_rhythm-interpretation', text: '4.1/min' },
            { id: 'stat-card-filler_words_per_min-interpretation', text: '2.0/min' },
        ]));
        expect(read).toEqual(TODAY);
    });

    describe('nightly 51804393186: the focus control is read as a person sees it, without its screen-reader-only hint', () => {
        const docOf = (html: string, latest: string, focus: string) => overviewDoc([
            { id: 'progress-header-line', text: "You've done 4 sessions since 24 Dec." }, { id: 'progress-header-latest', text: latest },
            { id: 'analytics-focus-trigger', text: html, attrs: { 'data-selected': focus } }, ...CARDS.map((c) => ({ id: `stat-card-${c}` })),
        ]);
        const both = (html: string, working = 'Speak Clearly') => {
            const read = readProgressOverviewInPage(docOf(html, `Latest: Open Mic, 24 Dec · Working on ${working}`, 'speak_clearly'));
            return [defaultFocusVerdict(read), progressHeaderVerdict({ read, savedTakes: 4, newestProduct: 'open_mic' })].map((v) => v.reason);
        };
        it('PASSes the button the product renders', () => expect(both(focusButton('Speak Clearly'))).toEqual(['default_focus', 'header_equals_saved']));
        it.each([
            ['another focus shown', focusButton('Track Progress')],
            ['no visible label: only the hint', focusButton('').replace('Focus: ', '')],
            ['the label itself hidden from view', '<span class="sr-only">Focus: Speak Clearly</span>'],
            ['extra words a person can see', `Focus: Speak Clearly<span>${HINT}</span>`],
        ])('still FAILs %s', (_n, html) => expect(both(html)).toEqual(['focus_not_default', 'latest_focus_not_shown_focus']));
        it('still FAILs a header that names another focus', () => expect(both(focusButton('Speak Clearly'), 'Track Progress')[1]).toBe('latest_focus_not_shown_focus'));
        it('leaves the page as it was', () => {
            const el = elementOf(focusButton('Custom'));
            const before = el.outerHTML;
            expect(visibleLabelOf(el)).toBe('Focus: Custom');
            expect(el.outerHTML).toBe(before);
        });
    });

    describe('M7: the header counts the owner\'s saved takes and names the newest one', () => {
        it("today's header PASSes; a single take reads its own sentence", () => {
            expect(progressHeaderVerdict({ read: TODAY, savedTakes: 4, newestProduct: 'open_mic' }).status).toBe('PASS');
            expect(progressHeaderVerdict({ read: { ...TODAY, headerLine: 'Your first session is in.' }, savedTakes: 1, newestProduct: 'open_mic' }).status).toBe('PASS');
        });
        it.each([
            ['an off-by-one count', { headerLine: "You've done 5 sessions since 24 Dec." }, 'header_count_not_saved'],
            ['a count that includes an unsaved take', { headerLine: "You've done 3 sessions since 24 Dec." }, 'header_count_not_saved'],
            ['no count at all', { headerLine: null }, 'header_count_missing'],
            ['another sentence', { headerLine: 'Keep practising!' }, 'header_count_unreadable'],
            ['the wrong product as latest', { latest: 'Latest: Focus Points, 24 Dec · Working on Speak Clearly' }, 'latest_product_not_saved'],
            ['another focus than the one shown', { latest: 'Latest: Open Mic, 24 Dec · Working on Track Progress' }, 'latest_focus_not_shown_focus'],
            ['no latest line', { latest: null }, 'latest_missing'],
        ])('FAILs %s', (_n, over, reason) => {
            expect(progressHeaderVerdict({ read: { ...TODAY, ...over }, savedTakes: 4, newestProduct: 'open_mic' })).toMatchObject({ status: 'FAIL', reason });
        });
        it('HOLDs on unread evidence', () => {
            expect(progressHeaderVerdict({ read: null, savedTakes: 4, newestProduct: 'open_mic' }).status).toBe('HOLD');
            expect(progressHeaderVerdict({ read: TODAY, savedTakes: null, newestProduct: 'open_mic' }).status).toBe('HOLD');
            expect(progressHeaderVerdict({ read: TODAY, savedTakes: 4, newestProduct: null }).status).toBe('HOLD');
        });
    });

    describe('#19: an account that never chose a focus shows the default', () => {
        it('PASS on today\'s default; FAIL on another focus, a missing control or another card set', () => {
            expect(defaultFocusVerdict(TODAY).status).toBe('PASS');
            // The page shows the cards in STAT_CARD_OPTIONS order (pace, fillers/min, pauses, improvement): the same set PASSes.
            expect(defaultFocusVerdict({ ...TODAY, statCards: ['speaking_pace', 'filler_words_per_min', 'pause_rhythm', 'session_improvement'] }).status).toBe('PASS');
            expect(defaultFocusVerdict({ ...TODAY, statCards: ['speaking_pace', 'speaking_pace', 'pause_rhythm', 'session_improvement'] }).reason).toBe('cards_not_default');
            expect(defaultFocusVerdict({ ...TODAY, focusSelected: 'track_progress', focusText: 'Focus: Track Progress' }).reason).toBe('focus_not_default');
            // #19's symptom: no focus selected for an account that never chose one.
            expect(defaultFocusVerdict({ ...TODAY, focusSelected: null, focusText: 'Focus: ' }).reason).toBe('focus_not_default');
            expect(defaultFocusVerdict({ ...TODAY, focusText: null }).reason).toBe('focus_control_missing');
            expect(defaultFocusVerdict({ ...TODAY, statCards: [...CARDS, 'clarity_score'] }).reason).toBe('cards_not_default');
            expect(defaultFocusVerdict({ ...TODAY, statCards: CARDS.slice(0, 3) }).reason).toBe('cards_not_default');
            expect(defaultFocusVerdict(null).status).toBe('HOLD');
        });
    });

    describe('#24/#26: the pace, pauses and fillers cards show exactly what the saved takes add up to', () => {
        // A 60 s take and a 180 s take. Pooled over 4 minutes: 540 words, 14 pauses, 10 fillers.
        const saved = {
            speaking_pace: [{ count: 180, seconds: 60 }, { count: 360, seconds: 180 }],
            pause_rhythm: [{ count: 2, seconds: 60 }, { count: 12, seconds: 180 }],
            filler_words_per_min: [{ count: 7, seconds: 60 }, { count: 3, seconds: 180 }],
        };
        const shown = { speaking_pace: '135 wpm', pause_rhythm: '3.5/min', filler_words_per_min: '2.5/min' };
        const judge = (over: Partial<Record<keyof typeof shown, string | null>>, parts: SavedCardParts = saved) => cardValuesVerdict({ ...TODAY, cardValues: { ...shown, ...over } }, parts);
        it('PASS on the pooled numbers, and a dash only when no take was measured', () => {
            expect(judge({}).status).toBe('PASS');
            expect(judge({ pause_rhythm: '—' }, { ...saved, pause_rhythm: [] }).status).toBe('PASS');
        });
        it('an unmeasured take is left out of both the count and the time', () => {
            // Only the 60 s take measured fillers: 7.0/min. Dividing by all four minutes would say 1.8.
            const one = { ...saved, filler_words_per_min: [{ count: 7, seconds: 60 }] };
            expect(judge({ filler_words_per_min: '7.0/min' }, one).status).toBe('PASS');
            expect(judge({ filler_words_per_min: '1.8/min' }, one)).toMatchObject({ status: 'FAIL', reason: 'card_value_not_saved' });
        });
        it.each([
            // The takes' own rates are 180 and 120 wpm, 2 and 4 pauses, 7 and 1 fillers a minute: every one of these is between them.
            ['the plain average of two takes of different length: pace', { speaking_pace: '150 wpm' }],
            ['the plain average of two takes of different length: pauses', { pause_rhythm: '3.0/min' }],
            ['the plain average of two takes of different length: fillers', { filler_words_per_min: '4.0/min' }],
            ['a pace one off', { speaking_pace: '136 wpm' }],
            ['a rate a tenth off', { filler_words_per_min: '2.6/min' }],
            ['a pace outside every take', { speaking_pace: '240 wpm' }],
        ])('FAILs %s', (_n, over) => expect(judge(over)).toMatchObject({ status: 'FAIL', reason: 'card_value_not_saved' }));
        it.each([
            ['pauses empty although measured (fail-before, #24)', { pause_rhythm: '—' }, saved, 'measured_card_empty'],
            ['a fillers number no take measured (#26)', { filler_words_per_min: '0.0/min' }, { ...saved, filler_words_per_min: [] }, 'unmeasured_card_numbered'],
            ['a card without a value', { pause_rhythm: null }, saved, 'card_value_missing'],
            ['words where the number goes', { pause_rhythm: 'Not enough data' }, saved, 'card_value_unreadable'],
        ] as const)('FAILs %s', (_n, over, parts, reason) => expect(judge(over, parts)).toMatchObject({ status: 'FAIL', reason }));
        it('HOLDs unread evidence', () => {
            expect(cardValuesVerdict(null, saved).status).toBe('HOLD');
            expect(cardValuesVerdict(TODAY, null).status).toBe('HOLD');
            expect(judge({}, { ...saved, pause_rhythm: null }).status).toBe('HOLD');
        });
    });

    describe('#20: a focus chosen before sign-out is still chosen after signing back in', () => {
        const TRACK: ProgressOverviewRead = { ...TODAY, focusText: 'Focus: Track Progress', focusSelected: 'track_progress', statCards: [...TRACK_PROGRESS_CARDS] };
        it('PASS when it came back; FAIL when it reverted, was ignored or showed other cards; HOLD when not chosen or unread', () => {
            expect(keptFocusVerdict({ chosen: TRACK, returned: TRACK }).status).toBe('PASS');
            expect(keptFocusVerdict({ chosen: TRACK, returned: TODAY })).toMatchObject({ status: 'FAIL', reason: 'focus_not_kept' });
            expect(keptFocusVerdict({ chosen: TRACK, returned: { ...TRACK, statCards: CARDS } }).reason).toBe('focus_not_kept');
            expect(keptFocusVerdict({ chosen: TODAY, returned: TRACK }).reason).toBe('focus_choice_ignored');
            expect(keptFocusVerdict({ chosen: null, returned: TRACK }).status).toBe('HOLD');
            expect(keptFocusVerdict({ chosen: TRACK, returned: null }).status).toBe('HOLD');
        });
        it('chooseTrackProgress presses the menu option; a menu that never opens is not a choice', async () => {
            const { page, state } = fakeOverview();
            expect(await chooseTrackProgress(page)).toBe(true);
            expect(state).toEqual({ open: null, selected: 'track_progress' });
            expect(await chooseTrackProgress(fakeOverview('focus-does-nothing').page)).toBe(false);
        });
        it('worstOf: FAIL before HOLD before PASS', () => {
            const [p, h, f] = (['PASS', 'HOLD', 'FAIL'] as const).map((status) => ({ status, reason: status, detail: '' }));
            expect([worstOf(p, h, f), worstOf(p, h), worstOf(p, p)].map((v) => v.status)).toEqual(['FAIL', 'HOLD', 'PASS']);
        });
    });

    it('#32 PIN: the menu renders each focus\'s own card sentence, and it names all four cards', () => {
        const src = readFileSync('frontend/src/components/AnalyticsDashboard.tsx', 'utf8');
        expect(src).toContain('{group.purpose}</span>');
        for (const words of Object.values(FOCUS_CARD_WORDS)) expect(words).toHaveLength(4);
    });

    describe('#21/#22/#41: each control opens what it names, and Reset brings the default back', () => {
        it('PASS on today\'s controls, and the account ends on the default', async () => {
            const { page, state } = fakeOverview();
            const o = await exerciseProgressControls(page);
            expect(progressControlsVerdict(o)).toMatchObject({ status: 'PASS', reason: 'controls_open' });
            expect(state).toEqual({ open: null, selected: 'speak_clearly' });
        });
        it.each([
            ['a focus control that does nothing (fail-before)', 'focus-does-nothing', 'control_focus_menu'],
            ['"Choose Stat Cards" missing under Custom', 'stat-cards-missing', 'control_stat_cards'],
            ['"Choose Analysis Tools" that opens nothing', 'analysis-empty', 'control_analysis_tools'],
            ['Custom that does not take', 'custom-ignored', 'custom_not_chosen'],
            ['Custom that never shows on the control (#22)', 'custom-unnamed', 'custom_not_shown'],
            ['options that show no card names (fail-before, #32)', 'cards-unnamed', 'focus_menu_cards_not_named'],
            ['a Reset that does not restore the default', 'reset-broken', 'reset_not_default'],
        ] as const)('FAILs %s', async (_n, fault, reason) => {
            expect(progressControlsVerdict(await exerciseProgressControls(fakeOverview(fault).page))).toMatchObject({ status: 'FAIL', reason });
        });
        it('FAILs a menu without the three focuses or without the current one checked; HOLDs when not run', async () => {
            const o = await exerciseProgressControls(fakeOverview().page);
            expect(progressControlsVerdict({ ...o, focusMenu: { options: o.focusMenu!.options.slice(0, 2), checked: o.focusMenu!.checked } }).reason).toBe('focus_menu_options');
            expect(progressControlsVerdict({ ...o, focusMenu: { options: o.focusMenu!.options, checked: [] } }).reason).toBe('focus_menu_checked');
            expect(progressControlsVerdict({ ...o, statPicker: { label: 'Display Stats (0/4)', items: 0 } }).reason).toBe('stat_cards_picker_empty');
            expect(progressControlsVerdict(null).status).toBe('HOLD');
        });
    });
});
