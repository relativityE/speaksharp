// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
    type ControlsPage, defaultFocusVerdict, exerciseProgressControls, PROGRESS_CONTROLS_ROW, PROGRESS_DEFAULT_FOCUS_ROW, PROGRESS_HEADER_ROW,
    progressControlsVerdict, progressHeaderVerdict, type ProgressOverviewRead, readProgressOverviewInPage, SPEAK_CLEARLY_CARDS,
} from '../live/helpers/rwtProgressOverview';

const CARDS = [...SPEAK_CLEARLY_CARDS];
const TODAY: ProgressOverviewRead = {
    headerLine: "You've done 4 sessions since 24 Dec.", latest: 'Latest: Open Mic, 24 Dec · Working on Speak Clearly',
    focusText: 'Focus: Speak Clearly', focusSelected: 'speak_clearly', statCards: CARDS,
};

/** A fake overview document: elements by test id, each with text and attributes. */
const overviewDoc = (els: Array<{ id: string; text?: string; attrs?: Record<string, string> }>) => {
    const node = (e: { id: string; text?: string; attrs?: Record<string, string> }) => ({ textContent: e.text ?? '',
        getAttribute: (n: string) => (n === 'data-testid' ? e.id : e.attrs?.[n] ?? null) });
    return {
        querySelector: (sel: string) => { const id = /^\[data-testid="(.+)"\]$/.exec(sel)?.[1]; const e = els.find((x) => x.id === id); return e ? node(e) : null; },
        querySelectorAll: (sel: string) => (sel === '[data-testid^="stat-card-"]' ? els.filter((e) => e.id.startsWith('stat-card-')).map(node) : []),
    } as unknown as Pick<Document, 'querySelector' | 'querySelectorAll'>;
};

/**
 * The overview's three controls as the product behaves (AnalyticsDashboard.tsx): the focus menu (three radios, Reset to default),
 * Custom shows the two pickers. `fault` breaks one control the way a person would meet it.
 */
function fakeOverview(fault: 'none' | 'focus-does-nothing' | 'stat-cards-missing' | 'analysis-empty' | 'custom-ignored' | 'reset-broken' = 'none') {
    const s = { open: null as null | 'focus' | 'stats' | 'analysis', selected: 'speak_clearly' };
    const RADIOS = [['speak_clearly', 'Speak ClearlyTrends: pace, pauses and fillers over your sessions.'],
        ['track_progress', 'Track ProgressTrends: weekly activity, pace and fillers over your sessions.'],
        ['custom', 'CustomAdvanced: choose specific metrics when you already know what to inspect.']] as const;
    const cards = () => (s.selected === 'custom' ? ['total_sessions', 'speaking_pace'] : s.selected === 'track_progress'
        ? ['total_sessions', 'total_practice_time', 'avg_session_length', 'session_improvement'] : CARDS);
    const fail = () => Promise.reject(new Error('not found'));
    const loc = (o: Partial<{ click: () => Promise<void>; visible: () => boolean; present: () => boolean; texts: () => string[]; text: () => string | null;
        attr: (n: string) => string | null; count: () => number }>): ReturnType<ControlsPage['getByTestId']> => {
        const self = {
            click: async () => { if (o.present && !o.present()) return fail(); return o.click?.(); },
            waitFor: async ({ state }: { state: string }) => {
                const v = o.visible ? o.visible() : (o.present ? o.present() : true);
                if ((state === 'visible') !== v) return fail();
            },
            allTextContents: async () => o.texts?.() ?? [],
            textContent: async () => o.text?.() ?? null,
            getAttribute: async (n: string) => o.attr?.(n) ?? null,
            count: async () => o.count?.() ?? 0,
            first: () => self, locator: () => self,
        };
        return self as never;
    };
    const page: ControlsPage = {
        getByTestId: (id) => {
            if (id === 'analytics-focus-trigger') return loc({ click: async () => { if (fault !== 'focus-does-nothing') s.open = 'focus'; }, attr: (n) => (n === 'data-selected' ? s.selected : null) });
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
            { id: 'analytics-focus-trigger', text: ' Focus: Speak Clearly ', attrs: { 'data-selected': 'speak_clearly' } },
            ...CARDS.flatMap((c) => [{ id: `stat-card-${c}` }, { id: `stat-card-${c}-explanation` }]),
        ]));
        expect(read).toEqual(TODAY);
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
