/**
 * Nightly audit Dec 24, M4 (#25/#27; R2 + R11): a reopened saved take never shows the legacy clarity score as a default card.
 * Sam's ruling (Dec 24, Slack): the saved session's clarity card is labelled "Clear Delivery (legacy diagnostic)", shown only in
 * the Custom focus where supported, never by default, and never used as the session improvement. Pure, plus one self-contained
 * in-page reader. No Playwright import.
 *
 * Product today (v5, frontend/src/components/AnalyticsDashboard.tsx:1043-1056): the detail's metric row always renders the
 * StatCard `clarity-score-value` with label "Clear Delivery" (its `p` under the value, :479) and the value or "Not enough data",
 * whatever focus the account chose. The focus is kept per account in localStorage `speaksharp_analytics_tool_group_v1:<owner>`
 * (:378, :409-419); nothing saved means the default focus "Speak Clearly" (:377). The saved session's Session improvement block is
 * `session-improvement` (components/progress/SessionImprovement.tsx:23).
 *
 * Elon's v6b2 (frontend/src/components/AnalyticsDashboard.tsx:719, :1048-1059): the detail renders the card only when
 * `showLegacyClearDelivery` = Custom focus AND the account's Custom picks include `clarity_score`, labelled
 * LEGACY_CLEAR_DELIVERY_LABEL (components/progress/repeatOutcomeCopy.ts:18), the StatCard's label `<p>` (:497). A stored legacy
 * value `custom_toolkit` also opens Custom (LEGACY_ANALYTICS_FOCUS_MAP :396).
 *
 * Wiring: J5.c, on the next take's detail reopened from Analytics after its reload (rwt-abandon-and-two-tabs, where the saved
 * pace and fillers are already read), on an account the journey never moves off the default focus. 0 s: one page read, no wait.
 * Deterministic: the account never chooses a focus, so v5 always shows the unlabelled card and v6b2 never shows one.
 */
import { LEGACY_CLEAR_DELIVERY_LABEL } from '../../../frontend/src/components/progress/repeatOutcomeCopy';

export const LEGACY_CLARITY_DETAIL_ROW = 'the next take reopens with no default clarity score';

/** The label Sam ruled for the saved session's clarity card (Custom focus only): the app's own export, matched to v6b2. */
export const LEGACY_CLARITY_DETAIL_LABEL = LEGACY_CLEAR_DELIVERY_LABEL;

/** Stored focus values that open Custom (AnalyticsDashboard.tsx:401 `custom`, and the legacy `custom_toolkit` at :396). */
export const CUSTOM_FOCUS_VALUES: readonly string[] = Object.freeze(['custom', 'custom_toolkit']);

/** The product's focus storage key prefix (AnalyticsDashboard.tsx:378, :407). */
export const ANALYTICS_FOCUS_KEY_PREFIX = 'speaksharp_analytics_tool_group_v1:';

export interface ClarityDetailRead {
    /** `clarity-score-value` cards on the detail. */
    cards: number;
    /** The one card's label line (StatCard `p` after the value), null when not exactly one card. */
    label: string | null;
    /** The account's saved focus: 'default' when none is saved, 'several' when more than one account key is held, else its value. */
    focus: string;
    /** The Session improvement block's text names clarity or clear delivery. */
    improvementNamesClarity: boolean;
}

/** Self-contained (page.evaluate serialises it). `doc` and `storage` are the unit test's fakes. */
export function clarityDetailInPage(arg?: { doc?: Pick<Document, 'querySelectorAll'>; storage?: Pick<Storage, 'length' | 'key' | 'getItem'> }): ClarityDetailRead {
    const d = arg?.doc ?? document;
    const s = arg?.storage ?? localStorage;
    const prefix = 'speaksharp_analytics_tool_group_v1:';
    const cards = Array.from(d.querySelectorAll('[data-testid="clarity-score-value"]'));
    const card = cards.length === 1 ? cards[0] : null;
    const ps = card ? Array.from(card.querySelectorAll('p')) : [];
    // The StatCard's first <p> is its label (AnalyticsDashboard.tsx:479); the explanation is the second.
    const label = ps.length > 0 ? (ps[0].textContent ?? '').replace(/\s+/g, ' ').trim() : null;
    const values: string[] = [];
    for (let i = 0; i < s.length; i += 1) {
        const k = s.key(i);
        if (k && k.startsWith(prefix)) values.push(s.getItem(k) ?? '');
    }
    const improvement = Array.from(d.querySelectorAll('[data-testid="session-improvement"]')).map((el) => el.textContent ?? '').join(' ');
    return { cards: cards.length, label, focus: values.length === 0 ? 'default' : values.length > 1 ? 'several' : values[0],
        improvementNamesClarity: /clarity|clear delivery/i.test(improvement) };
}

export type ClarityDetailVerdict = { status: 'PASS' | 'FAIL' | 'HOLD'; reason: string; detail: string };

/**
 * Every read of the reopened detail (before and after its reload) must pass. HOLD: no read, or the account's focus is ambiguous.
 * FAIL: the card twice; the card on a focus other than Custom (today's default); the card without the legacy-diagnostic label;
 * clarity named in the Session improvement block. PASS: no card, or the labelled card in Custom.
 */
export function legacyClarityDetailVerdict(reads: ReadonlyArray<ClarityDetailRead | null | undefined> | null | undefined): ClarityDetailVerdict {
    if (!reads || reads.length === 0 || reads.some((r) => !r)) return { status: 'HOLD', reason: 'detail_unread', detail: 'the reopened detail was not read' };
    let labelled = false;
    for (const r of reads as ClarityDetailRead[]) {
        if (r.improvementNamesClarity) return { status: 'FAIL', reason: 'clarity_in_session_improvement', detail: 'the Session improvement block names clarity' };
        if (r.cards > 1) return { status: 'FAIL', reason: 'clarity_card_twice', detail: 'the detail shows more than one clarity card' };
        if (r.cards === 0) continue;
        if (r.focus === 'several') return { status: 'HOLD', reason: 'focus_ambiguous', detail: 'more than one account focus is stored, so the focus shown is unknown' };
        if (!CUSTOM_FOCUS_VALUES.includes(r.focus)) return { status: 'FAIL', reason: 'clarity_on_default_focus', detail: 'the legacy clarity card shows on a focus other than Custom' };
        if (r.label !== LEGACY_CLARITY_DETAIL_LABEL) return { status: 'FAIL', reason: 'clarity_unlabelled', detail: 'the clarity card is not labelled as the legacy diagnostic' };
        labelled = true;
    }
    return labelled ? { status: 'PASS', reason: 'custom_legacy_labelled', detail: 'the clarity card shows only in Custom, labelled as the legacy diagnostic' }
        : { status: 'PASS', reason: 'no_clarity_card', detail: 'the reopened detail shows no clarity score' };
}
