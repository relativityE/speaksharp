// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ANALYTICS_FOCUS_KEY_PREFIX, CUSTOM_FOCUS_VALUES, type ClarityDetailRead, clarityDetailInPage, LEGACY_CLARITY_DETAIL_LABEL, LEGACY_CLARITY_DETAIL_ROW,
    legacyClarityDetailVerdict } from '../live/helpers/rwtLegacyClarityDetail';

/**
 * A fake page built from the detail's markup. v5 (frontend/src/components/AnalyticsDashboard.tsx:1043-1056 → StatCard :466-494):
 * `<Card data-testid="clarity-score-value">` holds the value span, then `<p>{label}</p>` = "Clear Delivery", then the
 * explanation `<p data-testid="clarity-score-value-explanation">`. SessionImprovement.tsx:23-44: `session-improvement` with its
 * score and its points.
 */
const page = (o: { cards?: Array<{ label: string; explanation?: string }>; focus?: string[]; improvement?: string }) => {
    const cards = (o.cards ?? []).map((c) => ({ querySelectorAll: (sel: string) => (sel === 'p' ? [{ textContent: c.label }, { textContent: c.explanation ?? 'Fillers and pace from this session.' }] : []) }));
    const improvement = o.improvement === undefined ? [] : [{ textContent: o.improvement }];
    const doc = { querySelectorAll: (sel: string) => (sel === '[data-testid="clarity-score-value"]' ? cards : sel === '[data-testid="session-improvement"]' ? improvement : []) } as unknown as Pick<Document, 'querySelectorAll'>;
    const keys = (o.focus ?? []).map((_v, i) => `${ANALYTICS_FOCUS_KEY_PREFIX}owner-${i}`);
    const storage = { length: keys.length + 1, key: (i: number) => (i < keys.length ? keys[i] : 'sb-auth-token'),
        getItem: (k: string) => (o.focus ?? [])[keys.indexOf(k)] ?? null } as unknown as Pick<Storage, 'length' | 'key' | 'getItem'>;
    return clarityDetailInPage({ doc, storage });
};
// v5's detail: the unlabelled card on every reopen, whatever the focus, and today's Session improvement block (pace, pauses, fillers).
const V5 = { cards: [{ label: 'Clear Delivery' }], improvement: '+4.2% vs your last comparable session Pace, pauses and fillers' };

describe(`M4: ${LEGACY_CLARITY_DETAIL_ROW}`, () => {
    it('names the row and the ruled label; reads the card, the stored focus and the improvement block', () => {
        expect(LEGACY_CLARITY_DETAIL_ROW).toBe('the next take reopens with no default clarity score');
        // The app's own export (repeatOutcomeCopy.ts:18), not a copy.
        expect(LEGACY_CLARITY_DETAIL_LABEL).toBe('Clear Delivery (legacy diagnostic)');
        expect(page(V5)).toEqual({ cards: 1, label: 'Clear Delivery', focus: 'default', improvementNamesClarity: false });
        expect(page({ ...V5, focus: ['custom'] }).focus).toBe('custom');
        expect(page({ ...V5, focus: ['custom', 'speak_clearly'] }).focus).toBe('several');
    });
    it("FAILs v5's detail on the default focus (the account J5.c reopens), and on every read given", () => {
        expect(legacyClarityDetailVerdict([page(V5), page(V5)])).toMatchObject({ status: 'FAIL', reason: 'clarity_on_default_focus' });
        expect(legacyClarityDetailVerdict([page({ ...V5, focus: ['speak_clearly'] })]).reason).toBe('clarity_on_default_focus');
        // The unlabelled card in Custom FAILs too (v5 shows "Clear Delivery" there as well).
        expect(legacyClarityDetailVerdict([page({ ...V5, focus: ['custom'] })]).reason).toBe('clarity_unlabelled');
    });
    it('PASSes the ruled fix: no card by default; in Custom only with the legacy-diagnostic label', () => {
        expect(legacyClarityDetailVerdict([page({ cards: [] }), page({ cards: [] })])).toMatchObject({ status: 'PASS', reason: 'no_clarity_card' });
        expect(legacyClarityDetailVerdict([page({ cards: [{ label: LEGACY_CLARITY_DETAIL_LABEL }], focus: ['custom'] })]))
            .toMatchObject({ status: 'PASS', reason: 'custom_legacy_labelled' });
    });
    it.each([
        ['the card twice', { cards: [{ label: LEGACY_CLARITY_DETAIL_LABEL }, { label: LEGACY_CLARITY_DETAIL_LABEL }], focus: ['custom'] }, 'clarity_card_twice'],
        ['the labelled card on the default focus', { cards: [{ label: LEGACY_CLARITY_DETAIL_LABEL }] }, 'clarity_on_default_focus'],
        ['clarity used as the session improvement', { cards: [], improvement: '+3% Clear delivery vs your last session' }, 'clarity_in_session_improvement'],
    ] as const)('FAILs %s', (_n, o, reason) => {
        expect(legacyClarityDetailVerdict([page(o as never)])).toMatchObject({ status: 'FAIL', reason });
    });
    it('a later read that FAILs is not hidden by an earlier PASS', () => {
        expect(legacyClarityDetailVerdict([page({ cards: [] }), page(V5)]).status).toBe('FAIL');
    });
    it('HOLDs with no read, a failed read, or an ambiguous focus', () => {
        expect(legacyClarityDetailVerdict(null).reason).toBe('detail_unread');
        expect(legacyClarityDetailVerdict([]).reason).toBe('detail_unread');
        expect(legacyClarityDetailVerdict([page({ cards: [] }), null]).reason).toBe('detail_unread');
        const several: ClarityDetailRead = { ...page(V5), focus: 'several' };
        expect(legacyClarityDetailVerdict([several]).reason).toBe('focus_ambiguous');
    });
});

/**
 * v6b2 (Elon, SHA256 5a564bd6…): the detail's card markup read from the source at test time, so a moved gate or label fails here.
 * AnalyticsDashboard.tsx:719 `showLegacyClearDelivery = isCustomFocus && customStatCards.includes('clarity_score')`;
 * :1048-1059 `{showLegacyClearDelivery && <StatCard … label={LEGACY_CLEAR_DELIVERY_LABEL} … testId={TEST_IDS.CLARITY_SCORE_VALUE} />}`;
 * StatCard :497 renders the label as the first `<p>` after the value; :396/:401 the stored values that open Custom.
 */
describe('M4 on v6b2: the reopened detail on the default focus shows no clarity card; Custom shows the labelled one', () => {
    const SRC = readFileSync('frontend/src/components/AnalyticsDashboard.tsx', 'utf8');
    it('PIN: the card is gated on Custom + its pick and carries the exported label; the focus values that open Custom', () => {
        expect(SRC).toMatch(/const showLegacyClearDelivery = isCustomFocus && customStatCards\.includes\('clarity_score'\);/);
        expect(SRC).toMatch(/\{showLegacyClearDelivery && <StatCard\s+icon=\{<Target \/>\}\s+label=\{LEGACY_CLEAR_DELIVERY_LABEL\}/);
        expect(SRC).toMatch(/testId=\{TEST_IDS\.CLARITY_SCORE_VALUE\}\s+\/>\}/);
        expect(SRC).not.toMatch(/label="Clear Delivery"/);
        expect(SRC).toContain('<p className="mt-1 text-sm font-semibold text-foreground/75">{label}</p>');
        // The page's focus comes from progressFocusPreference.ts, which keeps `custom` and maps the older name to it.
        expect(SRC).toMatch(/readProgressFocus\(/);
        const focusSource = readFileSync('frontend/src/lib/progressFocusPreference.ts', 'utf8');
        expect(focusSource).toMatch(/const FOCUS_IDS: readonly string\[\] = \[[^\]]*'custom'\];/);
        expect(focusSource).toContain("if (FOCUS_IDS.includes(saved)) return saved as ProgressFocusId;");
        expect(focusSource).toContain("custom_toolkit: 'custom',");
        expect([...CUSTOM_FOCUS_VALUES]).toEqual(['custom', 'custom_toolkit']);
        // The Session improvement block's comparison label names no clarity (sessionImprovementCopy.ts:22).
        expect(readFileSync('frontend/src/services/progress/sessionImprovementCopy.ts', 'utf8')).toMatch(/vs\. your \$\{against\}/);
    });
    // v6b2 on J5.c's account (never chose a focus): no card, and the improvement block's own label.
    const V6B2_DEFAULT = { cards: [], improvement: '55 / 100 · +15 pts vs. your first session (40)' };
    it("PASSes v6b2's default-focus detail on every read; FAILs v5's on the same account", () => {
        expect(legacyClarityDetailVerdict([page(V6B2_DEFAULT), page(V6B2_DEFAULT)])).toMatchObject({ status: 'PASS', reason: 'no_clarity_card' });
        expect(legacyClarityDetailVerdict([page(V5), page(V5)])).toMatchObject({ status: 'FAIL', reason: 'clarity_on_default_focus' });
    });
    it("PASSes v6b2's Custom card (stored 'custom' or legacy 'custom_toolkit') with the exported label", () => {
        for (const focus of CUSTOM_FOCUS_VALUES) {
            expect(legacyClarityDetailVerdict([page({ cards: [{ label: LEGACY_CLARITY_DETAIL_LABEL }], focus: [focus] })]))
                .toMatchObject({ status: 'PASS', reason: 'custom_legacy_labelled' });
        }
    });
});
