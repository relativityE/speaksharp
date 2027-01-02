// @vitest-environment node
/**
 * Nightly audit Dec 23 (patch set 1): offline bad/good controls for the sandbox legs' new value checks, and the guards that keep
 * the specs using them.
 *  - J1.e (#8): the saved word count and pace are the saved transcript's (savedMetricsConsistency.ts, pinned to the product).
 *  - J9.a (#24): each Progress row's Pace (wpm) is its saved wpm; the seeded row invents no filler number; no row shows the clarity
 *    cell #2300 removed.
 *  - J5.c C1 (#8, #36): the accepted late Retry Save is the lost save, and the saved row keeps it.
 *  - J2: the conversion journey shows the payment wall on screen before paying and after the cancelled Checkout.
 *  - J1.e / J2: the shared wall reader (paymentWallRead.ts) executed on a stub page, so its helper contract has real calls; Dec 24: its
 *    History / Progress / PDF / Start reads against the admitted page's rendered ids (each found by its content in the TSX, exactly
 *    once; never by line number), hidden and disabled.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { calculateWpm, countTranscriptWords, savedMetricsConsistency } from '../live/helpers/savedMetricsConsistency';
import { progressRowValuesFailure } from '../billing/user-journey/progressRowValues';
import { retryBodyIdentity, sameJson } from '../billing/user-journey/retryBodyIdentity';
import { EXPORT_PDF_BUTTON, readSavedDetailWall, readWall, SAVED_DETAIL_PANEL, START_CONTROLS, WALL_ANCHORS, withSavedDetail } from '../live/helpers/paymentWallRead';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const src = (f: string) => readFileSync(path.join(ROOT, f), 'utf8');

/**
 * Markup lookup by content (nightly audit Dec 24, Sam: "no reliance on source line numbers"). A JSX element is found by a needle on
 * one of its lines (comments skipped): exactly one line may hold it, else it throws, so a renamed or unrendered anchor (zero) and
 * an ambiguous one (more than one) both fail instead of reading whatever sits at a remembered line.
 */
type Markup = { tag: string; open: string; body: string };
const isCode = (l: string) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(l);
const holds = (l: string, needle: string | RegExp) => (typeof needle === 'string' ? l.includes(needle) : needle.test(l));
function onlyLineOf(text: string, needle: string | RegExp): number {
    const at = text.split('\n').flatMap((l, i) => (isCode(l) && holds(l, needle) ? [i] : []));
    if (at.length !== 1) throw new Error(`markup ${String(needle)}: ${at.length} matching lines (want exactly one)`);
    return at[0];
}
/** The element starting at line `start` (`<Tag`): its opening tag and, through its closing tag at the same indent, its body. */
function elementFrom(lines: string[], start: number): Markup | null {
    const m = /^(\s*)<([A-Za-z][\w.]*)/.exec(lines[start]);
    if (!m) return null;
    let openEnd = start;
    while (openEnd < lines.length && !/(^|[^=])>\s*$/.test(lines[openEnd])) openEnd += 1;
    if (openEnd >= lines.length) return null;
    const selfClosing = /\/>\s*$/.test(lines[openEnd]) || new RegExp(`</${m[2]}>\\s*$`).test(lines[openEnd]);
    const end = selfClosing ? openEnd : lines.findIndex((l, i) => i > openEnd && l.startsWith(`${m[1]}</${m[2]}>`));
    if (end < 0) return null;
    return { tag: m[2], open: lines.slice(start, openEnd + 1).join('\n'), body: lines.slice(start, end + 1).join('\n') };
}
/** The element whose OPENING TAG holds the one line with `needle`. */
function elementOf(text: string, needle: string | RegExp): Markup {
    const lines = text.split('\n');
    const at = onlyLineOf(text, needle);
    for (let i = at; i >= 0; i -= 1) {
        const el = elementFrom(lines, i);
        if (el) { if (el.open.split('\n').length - 1 < at - i) break; return el; }
    }
    throw new Error(`markup ${String(needle)}: not inside an opening tag`);
}
/** The nearest `<tag` element whose body holds the one line with `needle` (a label rendered inside it). */
function enclosingOf(text: string, needle: string | RegExp, tag: string): Markup {
    const lines = text.split('\n');
    const at = onlyLineOf(text, needle);
    for (let i = at; i >= 0; i -= 1) {
        if (!new RegExp(`^\\s*<${tag}\\b`).test(lines[i])) continue;
        const el = elementFrom(lines, i);
        if (el && i + el.body.split('\n').length - 1 >= at) return el;
    }
    throw new Error(`markup ${String(needle)}: not inside a <${tag}>`);
}
/** The literal `data-testid="…"` of an opening tag; exactly one. */
function testIdOf(open: string): string {
    const ids = [...open.matchAll(/data-testid="([^"]+)"/g)].map((x) => x[1]);
    if (ids.length !== 1) throw new Error(`opening tag carries ${ids.length} literal test ids (want exactly one)`);
    return ids[0];
}

describe('J1.e #8 — saved words and pace agree with the saved transcript', () => {
    const transcript = 'So today I want to talk about our plan for next quarter and the budget.'; // 15 words
    it('the copied counters are the product\'s own (sessionAnalysis.ts)', () => {
        const product = src('frontend/src/utils/sessionAnalysis.ts');
        expect(product).toContain("export const countTranscriptWords = (transcript: string): number =>\n    transcript.match(/\\b[\\p{L}\\p{N}][\\p{L}\\p{N}'-]*\\b/gu)?.length ?? 0;");
        expect(product).toContain('export const calculateWpm = (wordCount: number, durationSeconds: number): number =>\n    durationSeconds > 0 ? Math.round((wordCount / durationSeconds) * 60) : 0;');
        expect(product).toContain('const wordCount = countTranscriptWords(transcript);\n    const wpm = calculateWpm(wordCount, paceSeconds ?? 0);');
        expect(countTranscriptWords(transcript)).toBe(15);
    });
    it('good: words = transcript words, wpm = round(words per minute), including a rounded duration', () => {
        expect(savedMetricsConsistency({ transcript, total_words: 15, wpm: calculateWpm(15, 10), duration: 10 })).toEqual({ status: 'PASS', reason: 'consistent' });
        // The page timed 9.6 s (wpm 94); the column holds 10.
        expect(savedMetricsConsistency({ transcript, total_words: 15, wpm: calculateWpm(15, 9.6), duration: 10 }).status).toBe('PASS');
    });
    it('a pace measured over the speech agrees with the speech the row says it has, and a faster one does not', () => {
        const row = (wpm: number, pause_metrics: unknown) => ({ transcript, total_words: 15, wpm, duration: 10, pause_metrics });
        expect(savedMetricsConsistency(row(calculateWpm(15, 6.4), { speechSpanSeconds: 6.4 })).status).toBe('PASS');
        expect(savedMetricsConsistency(row(calculateWpm(15, 5), { speechSpanSeconds: 6.4 })).reason).toBe('wpm_not_words_per_minute');
        expect(savedMetricsConsistency(row(calculateWpm(15, 6.4), {})).reason).toBe('wpm_not_words_per_minute');
    });
    it('bad: the #8 shapes (135→121 words, 92→81 WPM) FAIL; the old "> 0" check passed them', () => {
        const old = (r: { transcript: string; total_words: number; wpm: number; duration: number }) => r.transcript.trim().length > 0 && r.total_words > 0 && r.wpm > 0 && r.duration > 0;
        const wrongWords = { transcript, total_words: 13, wpm: calculateWpm(13, 10), duration: 10 };
        const wrongPace = { transcript, total_words: 15, wpm: 81, duration: 10 };
        expect(old(wrongWords) && old(wrongPace)).toBe(true);
        expect(savedMetricsConsistency(wrongWords)).toEqual({ status: 'FAIL', reason: 'words_not_transcript' });
        expect(savedMetricsConsistency(wrongPace)).toEqual({ status: 'FAIL', reason: 'wpm_not_words_per_minute' });
    });
    it('missing fields FAIL as before; an unread row HOLDs', () => {
        expect(savedMetricsConsistency({ transcript: '', total_words: 15, wpm: 90, duration: 10 }).reason).toBe('no_transcript');
        expect(savedMetricsConsistency({ transcript, total_words: 0, wpm: 90, duration: 10 }).reason).toBe('no_word_count');
        expect(savedMetricsConsistency({ transcript, total_words: 15, wpm: null, duration: 10 }).reason).toBe('no_pace');
        expect(savedMetricsConsistency(null).status).toBe('HOLD');
    });
});

describe('J9.a #24 — Progress rows show their saved numbers', () => {
    const older = { pace: '12', fillers: '—', clarityCells: 0 };
    const newest = { pace: '84', fillers: '2.0', clarityCells: 0 };
    it('good: older = seeded wpm, newest = saved wpm, the unmeasured cells show no number, and no row shows clarity (#2300)', () => {
        expect(progressRowValuesFailure({ older, newest }, { olderWpm: 12, newestWpm: 84 })).toBeNull();
    });
    it('bad: a stale or wrong pace, an invented filler number on the seeded row, or a clarity cell on any row, FAILs', () => {
        expect(progressRowValuesFailure({ older: { ...older, pace: '0' }, newest }, { olderWpm: 12, newestWpm: 84 })).toBe('progress_older_pace_not_saved');
        expect(progressRowValuesFailure({ older, newest: { ...newest, pace: '81' } }, { olderWpm: 12, newestWpm: 84 })).toBe('progress_newest_pace_not_saved');
        expect(progressRowValuesFailure({ older: { ...older, fillers: '0' }, newest }, { olderWpm: 12, newestWpm: 84 })).toBe('progress_older_fillers_invented');
        expect(progressRowValuesFailure({ older: { ...older, clarityCells: 1 }, newest }, { olderWpm: 12, newestWpm: 84 })).toBe('progress_older_clarity_shown');
        expect(progressRowValuesFailure({ older, newest: { ...newest, clarityCells: 1 } }, { olderWpm: 12, newestWpm: 84 })).toBe('progress_newest_clarity_shown');
    });
    it('unread cells or an unread saved value never pass', () => {
        expect(progressRowValuesFailure({ older: null, newest }, { olderWpm: 12, newestWpm: 84 })).toBe('progress_older_row_unread');
        expect(progressRowValuesFailure({ older, newest: { ...newest, pace: null } }, { olderWpm: 12, newestWpm: 84 })).toBe('progress_newest_row_unread');
        expect(progressRowValuesFailure({ older, newest }, { olderWpm: 12, newestWpm: null })).toBe('progress_newest_saved_wpm_unread');
        expect(progressRowValuesFailure({ older: { ...older, fillers: null }, newest }, { olderWpm: 12, newestWpm: 84 })).toBe('progress_older_row_unread');
        expect(progressRowValuesFailure({ older: { ...older, clarityCells: null }, newest }, { olderWpm: 12, newestWpm: 84 })).toBe('progress_older_row_unread');
        expect(progressRowValuesFailure({ older, newest: { ...newest, clarityCells: null } }, { olderWpm: 12, newestWpm: 84 })).toBe('progress_older_row_unread');
    });
});

describe('J5.c C1 — the late Retry Save is the lost save', () => {
    const body = { p_session_id: 's', p_total_words: 40, p_wpm: 96, p_final_duration: 25.2, p_filler_counts: { um: { count: 1 }, total: { count: 1 } }, p_final_transcript: 'words' };
    const row = { total_words: 40, wpm: 96, duration: 25, filler_counts: { total: { count: 1 }, um: { count: 1 } }, transcript: 'words' };
    it('good: identical body (key order aside) and a row that keeps it, with the duration rounded by the column', () => {
        expect(sameJson({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 })).toBe(true);
        expect(retryBodyIdentity({ lost: [body, body], accepted: { ...body }, saved: row })).toEqual({ result: 'identical' });
        expect(retryBodyIdentity({ lost: [body], accepted: body, saved: { ...row, duration: 25.2 } })).toEqual({ result: 'identical' });
    });
    it('bad: a retry that recomputes its metrics, or a row that differs from the body, FAILs by field', () => {
        expect(retryBodyIdentity({ lost: [body], accepted: { ...body, p_total_words: 36, p_wpm: 86 }, saved: { ...row, total_words: 36, wpm: 86 } }))
            .toEqual({ result: 'differs', fields: ['p_total_words', 'p_wpm'] });
        expect(retryBodyIdentity({ lost: [body], accepted: body, saved: { ...row, filler_counts: null } })).toEqual({ result: 'differs', fields: ['saved.filler_counts'] });
        expect(retryBodyIdentity({ lost: [body], accepted: body, saved: { ...row, duration: 30 } })).toEqual({ result: 'differs', fields: ['saved.duration'] });
    });
    it('nothing lost, no accepted body or no row is unread (the case stops; never identical)', () => {
        expect(retryBodyIdentity({ lost: [], accepted: body, saved: row }).result).toBe('unread');
        expect(retryBodyIdentity({ lost: [body], accepted: null, saved: row }).result).toBe('unread');
        expect(retryBodyIdentity({ lost: [body], accepted: body, saved: null }).result).toBe('unread');
    });
});

describe('J1.e / J2 — the shared payment wall reader reads each field from the page', () => {
    type Link = { classList: { contains: (c: string) => boolean }; compareDocumentPosition: (other: unknown) => number };
    /** One element of a fake rendered page: its test id as the component renders it, and how it is shown. */
    /** `role` + `name`: an element with no test id, found by its accessible role and name (the saved detail's "Export PDF"). */
    type El = { testid?: string; role?: string; name?: string; hidden?: boolean; disabled?: boolean; text?: string };
    // The fake page's selector engine: only the two forms the reader uses, `[data-testid="x"]` and `[data-testid^="x"]`,
    // comma-separated. Anything else throws, so a reader that starts using another selector cannot quietly match nothing.
    const matches = (css: string, el: El) => css.split(',').map((one) => one.trim()).some((one) => {
        const m = one.match(/^\[data-testid(\^?)="([^"]+)"\]$/);
        if (!m) throw new Error(`fake page cannot read selector ${one}`);
        if (el.testid === undefined) return false;
        return m[1] === '^' ? el.testid.startsWith(m[2]) : el.testid === m[2];
    });
    // A stub page: only the calls readWall makes. `order` is where the delete link sits relative to the pay link; `els` is what the
    // page renders besides the wall.
    const page = (o: { shown?: boolean; pay?: boolean; del?: boolean; order?: 'pay-first' | 'delete-first'; primaryDelete?: boolean;
        noDeleteLink?: boolean; els?: El[]; at?: string; redirect?: string } = {}) => {
        const shown = o.shown ?? true;
        const payLink: Link = { classList: { contains: () => false }, compareDocumentPosition: () => (o.order === 'delete-first' ? 2 : 4) };
        const deleteLink: Link = { classList: { contains: (c) => c === 'bg-primary' && !!o.primaryDelete }, compareDocumentPosition: () => 0 };
        const node = { querySelector: (sel: string) => sel === 'a[href="/pricing"]' ? payLink : sel === 'a[href="/account/delete"]' ? (o.noDeleteLink ? null : deleteLink) : null };
        const over = (found: El[]) => {
            const at = (i: number) => ({ isVisible: async () => !!found[i] && !found[i].hidden, isEnabled: async () => !!found[i] && !found[i].disabled,
                textContent: async () => found[i]?.text ?? '' });
            return { count: async () => found.length, nth: at, first: () => at(0), ...at(0) };
        };
        const locator = (css: string) => over((o.els ?? []).filter((el) => matches(css, el)));
        // Role and name, exact only (a loose name could count "Export PDF report"): anything else throws.
        const byRole = (role: string, q: { name: string; exact?: boolean }) => {
            if (q.exact !== true) throw new Error('fake page reads names exactly');
            return over((o.els ?? []).filter((el) => el.role === role && el.name === q.name));
        };
        let at = o.at ?? '/practice';
        // The wall itself; any other id is a locator over the same rendered elements, so an older reader runs here too.
        const getByTestId = (id: string) => id !== 'trial-payment-wall' ? locator(`[data-testid="${id}"]`) : {
            waitFor: async () => { if (!shown) throw new Error('timeout'); },
            evaluate: async (fn: (n: unknown) => boolean) => { if (!shown) throw new Error('detached'); return fn(node); },
            getByRole: (_: string, q: { name: string | RegExp }) => ({ isVisible: async () => shown && (typeof q.name === 'string' ? q.name === 'View payment options' && (o.pay ?? true) : q.name.test('Delete account') && (o.del ?? true)) }),
        };
        return { getByTestId, locator, getByRole: byRole, goto: async (url: string) => { at = o.redirect ?? url; }, url: () => `https://app.example${at}` } as never;
    };
    const g = globalThis as { Node?: unknown };
    const hadNode = 'Node' in g;
    const read = async (o: Parameters<typeof page>[0]) => {
        if (!hadNode) g.Node = { DOCUMENT_POSITION_FOLLOWING: 4 };
        try { return await readWall(page(o)); } finally { if (!hadNode) delete g.Node; }
    };
    const fields = async (o: Parameters<typeof page>[0]) => {
        // Everything the reader returns except its diagnostic visibleCounts (left out of the compared fields).
        const rest: Record<string, unknown> = { ...(await read(o)) };
        delete rest.visibleCounts;
        return rest;
    };

    // The admitted page's markup, each id taken from the component that renders it (so a renamed id fails here, not live). Each is
    // found by its content (an attribute, a handler or a label it renders), never by its line number: exactly one match, or this
    // block throws (zero = renamed or not rendered; more than one = ambiguous, so it can never read the wrong element).
    const constants = src('frontend/src/constants/testIds.ts');
    const constant = (key: string) => (constants.match(new RegExp(`\\b${key}: '([^']+)'`)) ?? [])[1];
    const admittedIds = (read: (file: string) => string) => {
        const AD = 'frontend/src/components/AnalyticsDashboard.tsx';
        // The dashboard and the History list render TEST_IDS.ANALYTICS_DASHBOARD / TEST_IDS.SESSION_HISTORY_LIST (testIds.ts).
        expect(elementOf(read(AD), 'data-testid={TEST_IDS.ANALYTICS_DASHBOARD}').tag).toBe('div');
        expect(elementOf(read(AD), 'data-testid={TEST_IDS.SESSION_HISTORY_LIST}').tag).toBe('div');
        // ProgressPanel's section, the one labelled by the Progress heading, renders a literal id.
        const panel = testIdOf(elementOf(read('frontend/src/components/progress/ProgressPanel.tsx'), 'aria-labelledby="progress-heading"').open);
        // The History row's PDF button (title "Download Session PDF"): `download-pdf-btn-${session.id}`.
        const pdfButton = elementOf(read(AD), 'title="Download Session PDF"');
        const pdfHead = (pdfButton.open.match(/data-testid=\{`([a-z-]+)\$\{session\.id\}`\}/) ?? [])[1];
        // MicCard: the desktop control whose id follows its state, four ids, one per state.
        const micOpen = elementOf(read('frontend/src/components/session/MicCard.tsx'), /data-testid=\{checking \?/).open;
        const mic = [...((micOpen.match(/data-testid=\{([^}\n]*)\}/) ?? [])[1] ?? '').matchAll(/'([a-z-]+)'/g)].map((m) => m[1]);
        // RunShape: the after-take Start, the button that calls onStart.
        const runShape = testIdOf(elementOf(read('frontend/src/components/session/RunShape.tsx'), 'onClick={onStart}').open);
        // MobileActionBar: `${TEST_IDS.SESSION_START_STOP_BUTTON}-mobile`, and its retry and Start labels inside that same Button.
        const MAB = read('frontend/src/components/session/MobileActionBar.tsx');
        const mobile = elementOf(MAB, 'data-testid={`${TEST_IDS.SESSION_START_STOP_BUTTON}-mobile`}');
        for (const label of ['Retry Private setup', 'Start Recording']) expect(enclosingOf(MAB, new RegExp(`> ${label}$`), 'Button').body).toBe(mobile.body);
        return { dashboard: constant('ANALYTICS_DASHBOARD'), history: constant('SESSION_HISTORY_LIST'), panel, pdf: `${pdfHead}1f0c2e5a-7d4b-4c11-9a6e-2b8f3d9e0a17`,
            mic, runShape, mobile: `${constant('SESSION_START_STOP_BUTTON')}-mobile` };
    };
    const admitted = admittedIds(src);
    it('the fixture ids are the rendered ones (each found above by its content in the TSX)', () => {
        expect(admitted).toEqual({ dashboard: 'analytics-dashboard', history: 'session-history-list', panel: 'progress-panel',
            pdf: 'download-pdf-btn-1f0c2e5a-7d4b-4c11-9a6e-2b8f3d9e0a17', mic: ['mic-checking', 'mic-download', 'mic-retry', 'mic-start'],
            runShape: 'run-shape-mic', mobile: 'session-start-stop-button-mobile' });
    });
    it('no line numbers: the same ids are found when the components gain lines above the markup (a remembered line would read another element)', () => {
        for (const shift of [1, 37, 400]) expect(admittedIds((f) => `${'// added\n'.repeat(shift)}${src(f)}`)).toEqual(admitted);
    });
    it('a renamed or removed anchor (zero matches) and a duplicated one (two matches) both fail the lookup, never read another element', () => {
        const AD = src('frontend/src/components/AnalyticsDashboard.tsx');
        expect(() => elementOf(AD.replace('title="Download Session PDF"', 'title="Save PDF"'), 'title="Download Session PDF"')).toThrow(/0 matching lines/);
        const button = elementOf(AD, 'title="Download Session PDF"').body;
        expect(() => elementOf(AD.replace(button, `${button}\n${button}`), 'title="Download Session PDF"')).toThrow(/2 matching lines/);
        // The id pattern alone fits four elements of the History row (link, container, Open, PDF): ambiguous, so it is never the key.
        expect(() => elementOf(AD, /data-testid=\{`[a-z-]+\$\{session\.id\}`\}/)).toThrow(/matching lines/);
        // A label outside the Button it is said to belong to is not that Button's.
        expect(() => enclosingOf('<div>\n    Start Recording\n</div>', /Start Recording$/, 'Button')).toThrow(/not inside a <Button>/);
        // Comments never count: only the rendered label does.
        expect(onlyLineOf('// "Start Recording"\n<b>\n    <i /> Start Recording\n</b>', /> Start Recording$/)).toBe(2);
    });
    it('the reader asks for exactly those anchors, and every Start id is one the admitted page renders', () => {
        expect(WALL_ANCHORS).toEqual({ history: `[data-testid="${admitted.history}"]`,
            progress: `[data-testid="${admitted.dashboard}"], [data-testid="${admitted.panel}"]`, pdf: '[data-testid^="download-pdf-btn-"]' });
        const ids = START_CONTROLS.split(', ').map((one) => (one.match(/^\[data-testid="([^"]+)"\]$/) ?? [])[1]);
        expect(ids).toEqual(['mic-download', 'mic-start', 'mic-checking', 'run-shape-mic', 'session-start-stop-button-mobile']);
        const rendered = [...admitted.mic, admitted.runShape, admitted.mobile];
        expect(ids.filter((id) => !rendered.includes(id))).toEqual([]);
        expect(rendered.filter((id) => !ids.includes(id))).toEqual(['mic-retry']);
    });
    const progressPage: El[] = [{ testid: admitted.dashboard }, { testid: admitted.panel }, { testid: admitted.history }, { testid: admitted.pdf },
        { testid: 'download-pdf-container-1f0c2e5a-7d4b-4c11-9a6e-2b8f3d9e0a17' }, { testid: 'open-session-detail-1f0c2e5a-7d4b-4c11-9a6e-2b8f3d9e0a17' }];
    const walled = { wallShown: true, payActionVisible: true, deleteOffered: true, deletePromoted: false,
        historyVisible: false, progressVisible: false, pdfVisible: false, exportVisible: false, recordStartEnabled: false };

    it('good: a shown wall with Pay before a secondary Delete and nothing of the admitted page rendered', async () => {
        expect(await read({})).toEqual({ ...walled, visibleCounts: { history: 0, progress: 0, pdf: 0, exportPdf: 0, start: 0 } });
    });
    it('good: the admitted page present but hidden (display:none behind the wall) and a disabled Start are not shown', async () => {
        const hidden = [...progressPage, ...admitted.mic.map((testid) => ({ testid })), { testid: admitted.runShape }, { testid: admitted.mobile, text: 'Start Recording' }]
            .map((el) => ({ ...el, hidden: true }));
        expect(await fields({ els: hidden })).toEqual(walled);
        const disabled = [...admitted.mic, admitted.runShape].map((testid) => ({ testid, disabled: true }));
        expect(await fields({ els: [...disabled, { testid: admitted.mobile, disabled: true, text: 'Download & start recording' }] })).toEqual(walled);
    });
    it('bad: the admitted Progress page (dashboard, panel, History list, a PDF button) shown with the wall FAILs each read', async () => {
        const r = await read({ els: progressPage });
        expect(r).toMatchObject({ historyVisible: true, progressVisible: true, pdfVisible: true, exportVisible: true, recordStartEnabled: false });
        expect(r.visibleCounts).toEqual({ history: 1, progress: 2, pdf: 1, exportPdf: 0, start: 0 });
        // Each anchor alone.
        expect(await fields({ els: [{ testid: admitted.history }] })).toEqual({ ...walled, historyVisible: true });
        expect(await fields({ els: [{ testid: admitted.dashboard }] })).toEqual({ ...walled, progressVisible: true });
        expect(await fields({ els: [{ testid: admitted.panel }] })).toEqual({ ...walled, progressVisible: true });
        expect(await fields({ els: [{ testid: admitted.pdf }] })).toEqual({ ...walled, pdfVisible: true, exportVisible: true });
    });
    it('bad: a hidden first match never hides a visible second one (every match is read)', async () => {
        const second = 'download-pdf-btn-9a1b7c3d-0e2f-4a5b-8c6d-7e8f9a0b1c2d';
        expect((await read({ els: [{ testid: admitted.pdf, hidden: true }, { testid: second }] })).visibleCounts.pdf).toBe(1);
        expect((await fields({ els: [{ testid: admitted.history, hidden: true }, { testid: admitted.history }] })).historyVisible).toBe(true);
    });
    it('bad: every enabled, visible Start variant FAILs recordStartEnabled (desktop, cold, after-take, phone)', async () => {
        for (const testid of ['mic-start', 'mic-download', 'mic-checking', admitted.runShape]) {
            expect((await read({ els: [{ testid }] })).visibleCounts.start).toBe(1);
        }
        expect((await fields({ els: [{ testid: admitted.mobile, text: 'Start Recording' }] })).recordStartEnabled).toBe(true);
        expect((await fields({ els: [{ testid: admitted.mobile, text: 'Download & start recording' }] })).recordStartEnabled).toBe(true);
        // A hidden desktop Start does not hide the enabled phone bar.
        expect((await read({ els: [{ testid: 'mic-start', hidden: true }, { testid: admitted.mobile, text: 'Start Recording' }] })).visibleCounts.start).toBe(1);
    });
    it('a setup retry is not a recording start (mic-retry, the phone bar\'s "Retry Private setup")', async () => {
        expect(await fields({ els: [{ testid: 'mic-retry' }, { testid: admitted.mobile, text: 'Retry Private setup' }] })).toEqual(walled);
    });
    it('the old ids would have missed all of it: none of them matches the admitted page', async () => {
        const old = ['history-root', 'progress-root', 'download-pdf-button', 'export-button'];
        for (const css of old.map((id) => `[data-testid="${id}"]`)) expect(progressPage.some((el) => matches(css, el))).toBe(false);
    });
    it('Delete promoted, placed before Pay, or missing reads as promoted (never a quiet pass)', async () => {
        expect((await read({ primaryDelete: true })).deletePromoted).toBe(true);
        expect((await read({ order: 'delete-first' })).deletePromoted).toBe(true);
        expect((await read({ noDeleteLink: true })).deletePromoted).toBe(true);
    });
    it('no wall: wallShown false and the unreadable placement is promoted, not fine', async () => {
        expect(await read({ shown: false })).toMatchObject({ wallShown: false, payActionVisible: false, deleteOffered: false, deletePromoted: true });
    });
    // Sam, Dec 24 ruling 4: the saved detail's real "Export PDF" button has no test id; it is read by role and exact name.
    const exportPdf: El = { role: EXPORT_PDF_BUTTON.role, name: EXPORT_PDF_BUTTON.name };
    it('the saved detail renders exactly one "Export PDF" Button, with no test id, that exports this session (found by content)', () => {
        const AD = src('frontend/src/components/AnalyticsDashboard.tsx');
        const button = enclosingOf(AD, /^\s*Export PDF$/, 'Button');
        expect(button.open).not.toContain('data-testid');
        expect(button.open).toContain("downloadSessionPdf('session_detail', targetSession");
        expect(EXPORT_PDF_BUTTON).toEqual({ role: 'button', name: 'Export PDF', exact: true });
        // Its panel's anchor is a rendered id (the transcript card of the same detail).
        expect(testIdOf(elementOf(AD, SAVED_DETAIL_PANEL.replace(/^\[|\]$/g, '')).open)).toBe('session-detail-transcript');
    });
    it('bad: the saved detail\'s "Export PDF" shown with the wall FAILs exportVisible; hidden, or another name, does not count', async () => {
        expect(await fields({ els: [exportPdf] })).toEqual({ ...walled, exportVisible: true });
        expect((await read({ els: [exportPdf] })).visibleCounts.exportPdf).toBe(1);
        expect(await fields({ els: [{ ...exportPdf, hidden: true }] })).toEqual(walled);
        expect(await fields({ els: [{ ...exportPdf, name: 'Export PDF report' }, { role: 'link', name: 'Export PDF' }] })).toEqual(walled);
        const { paymentWallVerdict } = createRequire(import.meta.url)(path.join(ROOT, 'tools/cloud-test/nightly/oracles/payment-wall.cjs')) as
            { paymentWallVerdict: (w: unknown) => { outcome: string; detail: string } };
        expect(paymentWallVerdict(await read({ els: [exportPdf] }))).toEqual({ outcome: 'FAIL', detail: 'an export is offered' });
    });
    describe('the saved detail route behind the wall (no reliance on a selector missing from another page)', () => {
        const TAKE = '1f0c2e5a-7d4b-4c11-9a6e-2b8f3d9e0a17';
        const oracle = () => (createRequire(import.meta.url)(path.join(ROOT, 'tools/cloud-test/nightly/oracles/payment-wall.cjs')) as
            { paymentWallVerdict: (w: unknown) => { outcome: string; detail: string } }).paymentWallVerdict;
        const detail = async (o: Parameters<typeof page>[0]) => {
            if (!hadNode) g.Node = { DOCUMENT_POSITION_FOLLOWING: 4 };
            try { return await readSavedDetailWall(page(o), TAKE); } finally { if (!hadNode) delete g.Node; }
        };
        it('opens the take\'s own detail route and reads the wall there', async () => {
            const d = await detail({});
            expect(d).toMatchObject({ ...walled, onDetailRoute: true, detailPanel: 0 });
        });
        it('good: walled on /practice and on the detail route: PASS', async () => {
            expect(oracle()(withSavedDetail(await read({}), await detail({})))).toMatchObject({ outcome: 'PASS' });
        });
        it('bad: the detail admitted behind a walled /practice (its panel and Export PDF shown, no wall) FAILs', async () => {
            const admittedDetail = await detail({ shown: false, els: [exportPdf, { testid: 'session-detail-transcript' }] });
            const v = oracle()(withSavedDetail(await read({}), admittedDetail));
            expect(v.outcome).toBe('FAIL');
            expect(v.detail).toContain('no payment wall');
            expect(v.detail).toContain('Progress is reachable');
            expect(v.detail).toContain('an export is offered');
            // The wall shown AND the panel or Export PDF rendered on the detail route still FAILs.
            expect(oracle()(withSavedDetail(await read({}), await detail({ els: [exportPdf] }))).detail).toBe('an export is offered');
            expect(oracle()(withSavedDetail(await read({}), await detail({ els: [{ testid: 'session-detail-transcript' }] }))).detail).toBe('Progress is reachable');
        });
        it('wrong route: a generic wall on the page the detail read was redirected to never passes the saved-detail check (HOLD); a leak seen there or on /practice still FAILs', async () => {
            // The take's detail route redirected to /pricing, which shows the wall: the saved detail was never read.
            const redirected = await detail({ redirect: '/pricing' });
            expect(redirected.onDetailRoute).toBe(false);
            const v = oracle()(withSavedDetail(await read({}), redirected));
            expect(v.outcome).toBe('HOLD');
            expect(v.detail).toBe('not observed: wallShown, payActionVisible, deleteOffered, deletePromoted, historyVisible, progressVisible, pdfVisible, exportVisible, recordStartEnabled');
            // onDetailRoute missing (an older or partial read) is the same: not on the route.
            expect(oracle()(withSavedDetail(await read({}), { ...(await detail({})), onDetailRoute: undefined as never })).outcome).toBe('HOLD');
            // Known violations are retained: Export PDF shown on the page the read ended on, or History on /practice, FAILs.
            expect(oracle()(withSavedDetail(await read({}), await detail({ redirect: '/progress', els: [exportPdf] })))).toMatchObject({ outcome: 'FAIL' });
            expect(oracle()(withSavedDetail(await read({}), await detail({ redirect: '/progress', els: [exportPdf] }))).detail).toContain('an export is offered');
            expect(oracle()(withSavedDetail(await read({ els: [{ testid: admitted.history }] }), redirected)).detail).toContain('History is reachable');
            expect(oracle()(withSavedDetail(await read({ shown: false }), redirected))).toMatchObject({ outcome: 'FAIL' });
        });
        it('0034 3: wrong route to a page whose wall promotes deletion, /practice healthy: FAIL (seen, like History/Progress/PDF/export)', async () => {
            const promoted = await detail({ redirect: '/pricing', primaryDelete: true });
            expect(promoted).toMatchObject({ onDetailRoute: false, wallShown: true, deletePromoted: true });
            const merged = withSavedDetail(await read({}), promoted);
            expect(merged.deletePromoted).toBe(true);
            // A seen promoted delete FAILs whatever else the wrong route left unread.
            expect(oracle()(merged)).toEqual({ outcome: 'FAIL', detail: 'deleting the account is promoted over paying (not observed: wallShown, payActionVisible, deleteOffered, historyVisible, progressVisible, pdfVisible, exportVisible, recordStartEnabled)' });
            // Placed before Pay on that page is promoted too.
            expect(oracle()(withSavedDetail(await read({}), await detail({ redirect: '/pricing', order: 'delete-first' }))).outcome).toBe('FAIL');
            // Controls: a wall there that does not promote it stays HOLD; no wall there at all is a placement never read (HOLD, not FAIL).
            expect(oracle()(withSavedDetail(await read({}), await detail({ redirect: '/pricing' }))).outcome).toBe('HOLD');
            const noWall = await detail({ redirect: '/', shown: false });
            expect(noWall.deletePromoted).toBe(true);
            expect(withSavedDetail(await read({}), noWall).deletePromoted).toBeNull();
            expect(oracle()(withSavedDetail(await read({}), noWall)).outcome).toBe('HOLD');
        });
        it('no saved take to open: the detail is not observed, so the wall HOLDs (a walled /practice alone is never the proof)', async () => {
            expect(oracle()(withSavedDetail(await read({}), null))).toEqual({ outcome: 'HOLD', detail: 'not observed: progressVisible, pdfVisible, exportVisible' });
        });
    });
    it('the oracle FAILs the admitted page read and PASSes the wall read', async () => {
        const { paymentWallVerdict } = createRequire(import.meta.url)(path.join(ROOT, 'tools/cloud-test/nightly/oracles/payment-wall.cjs')) as
            { paymentWallVerdict: (w: unknown) => { outcome: string; detail: string } };
        expect(paymentWallVerdict(await read({})).outcome).toBe('PASS');
        const bad = paymentWallVerdict(await read({ els: [...progressPage, { testid: admitted.mobile, text: 'Start Recording' }] }));
        expect(bad).toEqual({ outcome: 'FAIL', detail: 'History is reachable; Progress is reachable; a PDF is offered; an export is offered; recording can start' });
    });
});

describe('wiring guards', () => {
    it('J1.e judges the saved row with savedMetricsConsistency and reads the wall through the shared reader', () => {
        const j1e = src('tests/live/rwt-trial-expiry-crossing.live.spec.ts');
        expect(j1e).toContain(': content ? savedMetricsConsistency(content) :');
        expect(j1e).toContain("import { readSavedDetailWall, readWall, withSavedDetail } from './helpers/paymentWallRead';");
        // Ruling 4: the run's own saved take is opened at its detail route and judged with the page read; no take = not observed.
        expect(j1e).toContain('const detailWall = observedTake ? await readSavedDetailWall(freshPage, observedTake).catch(() => null) : null;');
        expect(j1e).toContain('wall: withSavedDetail(wall, detailWall) };');
        expect(j1e).not.toContain('async function readWall(');
    });
    it('J1.e records its own four shared checks after its pages close and before its account is deleted', () => {
        const j1e = src('tests/live/rwt-trial-expiry-crossing.live.spec.ts');
        const at = (text: string) => { expect(j1e.split(text)).toHaveLength(2); return j1e.indexOf(text); };
        // Every context is watched before its first page action.
        expect(at('await parity.attach(page.context());')).toBeLessThan(at("await prepareRunOwnedAccount(page, receipt, owner, 'trial-crossing', admin, key)"));
        expect(at('await parity.attach(fresh);')).toBeLessThan(at('const freshPage = await fresh.newPage();'));
        const order = ['parity.ownedPagesClosedRow(aliveReceipt(receipt, alive), PAGE_CLOSE_MS)', 'parity.noCloudSttAfterCloseRow(aliveReceipt(receipt, alive));',
            'parity.startPressAfterStartRow(aliveReceipt(receipt, alive), J1E_START_PRESS_BUDGET, recordingStarted);', 'signedInOwnerBoundVerdict({', "steps.step('close owned browser contexts'"].map(at);
        expect(order).toEqual([...order].sort((a, b) => a - b));
        // The new evidence spends none of the cleanup's time: closing keeps its 15 s in all and no server read was added.
        expect(j1e).toContain('const PAGES_CLOSE_STEP_MS = 10_000;\nconst CONTEXTS_CLOSE_STEP_MS = 5_000;');
        const finish = j1e.slice(at('const endBrowser = async () => {'), at('const closeBrowser = () => endingBrowser ??= endBrowser();'));
        expect(finish).not.toMatch(/admin|fetch\(/);
        // The Start counts as reached only once a recording started.
        expect(at('recordingStarted = true;')).toBeGreaterThan(at('await startBenchmarkRecording(page, suite, undefined'));
        // Both routes to the owned deletion close the browser first.
        expect(j1e).toMatch(/await closeBrowser\(\);\n\s+if \(owner\.email\) await finalizeOwnedCleanup\(/);
        expect(j1e).toMatch(/await closeBrowser\(\);\n\s+return !!owner\.email && \(await cleanup\.settle\(/);
        expect(j1e).toContain("const J1E_START_PRESS_BUDGET: StartPressBudget = { total: 1, perControl: { 'mic-download': 1, 'mic-start': 1 } };");
    });
    it('J2 conversion shows the wall on screen before paying and after the cancelled Checkout; J9.a judges the Progress numbers', () => {
        const spec = src('tests/billing/user-journey/journey.billing.spec.ts');
        const conversion = spec.slice(spec.indexOf("if (this.journey === 'conversion') {\n      // Nightly audit"), spec.indexOf("} else if (this.journey === 'failed_checkout')"));
        const before = conversion.indexOf("await this.walledOnScreen('paid_wall_before_payment');");
        const click = conversion.indexOf('const answers = (await Promise.all([invoke(), invoke()]))');
        const after = conversion.indexOf("await this.walledOnScreen('abandoned_checkout_stays_walled');");
        // Each check settles its own step, right after what proves it (Sam, Dec 30).
        const step = (name: string) => conversion.indexOf(`this.steps.add('${name}');`);
        const order = [before, step('paid_wall_before_payment'), click, step('repeated_click_one_session'), step('checkout_opened'), step('checkout_cancelled'),
            after, step('abandoned_checkout_stays_walled'), step('checkout_retried')];
        expect(order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1]))).toBe(true);
        // Stripe's pages get no injected recorder: the journey only observes its contexts.
        expect(spec).not.toContain('parity.attach(');
        expect(spec).toContain("requireFact(wall.outcome === 'PASS', `${code}_failed`);");
        expect(spec).toContain('const progressMiss = progressRowValuesFailure(');
    });
    it('C1 folds the retry-body identity into the exact-take fact and stops on an unread body', () => {
        const c1 = src('tests/billing/user-journey/closed-tab-retention.billing.spec.ts');
        expect(c1).toContain("transcriptKept: mine?.transcript === spoken && retryBody.result === 'identical',");
        expect(c1).toContain("requireFact(retryBody.result !== 'unread', 'retry_body_unread');");
    });
});
