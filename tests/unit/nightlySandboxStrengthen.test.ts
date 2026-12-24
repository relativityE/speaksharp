// @vitest-environment node
/**
 * Nightly audit Dec 23 (patch set 1): offline bad/good controls for the sandbox legs' new value checks, and the guards that keep
 * the specs using them.
 *  - J1.e (#8): the saved word count and pace are the saved transcript's (savedMetricsConsistency.ts, pinned to the product).
 *  - J9.a (#24): each Progress row's Pace (wpm) is its saved wpm; the seeded row invents no filler number; no row shows the clarity
 *    cell #2300 removed.
 *  - J5.c C1 (#8, #36): the accepted late Retry Save is the lost save, and the saved row keeps it.
 *  - J2: the conversion journey shows the payment wall on screen before paying and after the cancelled Checkout.
 *  - J1.e / J2: the shared wall reader (paymentWallRead.ts) executed on a stub page, so its helper contract has real calls.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { calculateWpm, countTranscriptWords, savedMetricsConsistency } from '../live/helpers/savedMetricsConsistency';
import { progressRowValuesFailure } from '../billing/user-journey/progressRowValues';
import { retryBodyIdentity, sameJson } from '../billing/user-journey/retryBodyIdentity';
import { readWall } from '../live/helpers/paymentWallRead';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const src = (f: string) => readFileSync(path.join(ROOT, f), 'utf8');

describe('J1.e #8 — saved words and pace agree with the saved transcript', () => {
    const transcript = 'So today I want to talk about our plan for next quarter and the budget.'; // 15 words
    it('the copied counters are the product\'s own (sessionAnalysis.ts)', () => {
        const product = src('frontend/src/utils/sessionAnalysis.ts');
        expect(product).toContain("export const countTranscriptWords = (transcript: string): number =>\n    transcript.match(/\\b[\\p{L}\\p{N}][\\p{L}\\p{N}'-]*\\b/gu)?.length ?? 0;");
        expect(product).toContain('export const calculateWpm = (wordCount: number, durationSeconds: number): number =>\n    durationSeconds > 0 ? Math.round((wordCount / durationSeconds) * 60) : 0;');
        expect(product).toContain('const wordCount = countTranscriptWords(transcript);\n    const wpm = calculateWpm(wordCount, durationSeconds);');
        expect(countTranscriptWords(transcript)).toBe(15);
    });
    it('good: words = transcript words, wpm = round(words per minute), including a rounded duration', () => {
        expect(savedMetricsConsistency({ transcript, total_words: 15, wpm: calculateWpm(15, 10), duration: 10 })).toEqual({ status: 'PASS', reason: 'consistent' });
        // The page timed 9.6 s (wpm 94); the column holds 10.
        expect(savedMetricsConsistency({ transcript, total_words: 15, wpm: calculateWpm(15, 9.6), duration: 10 }).status).toBe('PASS');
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
    // A stub page: only the calls readWall makes. `order` is where the delete link sits relative to the pay link.
    const page = (o: { shown?: boolean; pay?: boolean; del?: boolean; order?: 'pay-first' | 'delete-first'; primaryDelete?: boolean;
        noDeleteLink?: boolean; shownIds?: string[]; mic?: 'hidden' | 'enabled' | 'disabled' } = {}) => {
        const shown = o.shown ?? true;
        const payLink: Link = { classList: { contains: () => false }, compareDocumentPosition: () => (o.order === 'delete-first' ? 2 : 4) };
        const deleteLink: Link = { classList: { contains: (c) => c === 'bg-primary' && !!o.primaryDelete }, compareDocumentPosition: () => 0 };
        const node = { querySelector: (sel: string) => sel === 'a[href="/pricing"]' ? payLink : sel === 'a[href="/account/delete"]' ? (o.noDeleteLink ? null : deleteLink) : null };
        const visible = (id: string) => async () => (o.shownIds ?? []).includes(id);
        const locator = (id: string) => id === 'trial-payment-wall' ? {
            waitFor: async () => { if (!shown) throw new Error('timeout'); },
            evaluate: async (fn: (n: unknown) => boolean) => { if (!shown) throw new Error('detached'); return fn(node); },
            getByRole: (_: string, q: { name: string | RegExp }) => ({ isVisible: async () => shown && (typeof q.name === 'string' ? q.name === 'View payment options' && (o.pay ?? true) : q.name.test('Delete account') && (o.del ?? true)) }),
        } : id === 'mic-start' ? { isVisible: async () => (o.mic ?? 'hidden') !== 'hidden', isEnabled: async () => o.mic === 'enabled' }
            : { first: () => ({ isVisible: visible(id) }) };
        return { getByTestId: locator } as never;
    };
    const g = globalThis as { Node?: unknown };
    const hadNode = 'Node' in g;
    const read = async (o: Parameters<typeof page>[0]) => {
        if (!hadNode) g.Node = { DOCUMENT_POSITION_FOLLOWING: 4 };
        try { return await readWall(page(o)); } finally { if (!hadNode) delete g.Node; }
    };
    it('good: a shown wall with Pay before a secondary Delete, nothing behind it reachable', async () => {
        expect(await read({})).toEqual({ wallShown: true, payActionVisible: true, deleteOffered: true, deletePromoted: false,
            historyVisible: false, progressVisible: false, pdfVisible: false, exportVisible: false, recordStartEnabled: false });
    });
    it('Delete promoted, placed before Pay, or missing reads as promoted (never a quiet pass)', async () => {
        expect((await read({ primaryDelete: true })).deletePromoted).toBe(true);
        expect((await read({ order: 'delete-first' })).deletePromoted).toBe(true);
        expect((await read({ noDeleteLink: true })).deletePromoted).toBe(true);
    });
    it('no wall: wallShown false and the unreadable placement is promoted, not fine', async () => {
        expect(await read({ shown: false })).toMatchObject({ wallShown: false, payActionVisible: false, deleteOffered: false, deletePromoted: true });
    });
    it('each surface behind the wall and the record control are read from the page, not assumed', async () => {
        expect(await read({ shownIds: ['history-root', 'export-button'], pay: false })).toMatchObject({ historyVisible: true, exportVisible: true,
            progressVisible: false, pdfVisible: false, payActionVisible: false });
        expect((await read({ mic: 'enabled' })).recordStartEnabled).toBe(true);
        expect((await read({ mic: 'disabled' })).recordStartEnabled).toBe(false);
    });
});

describe('wiring guards', () => {
    it('J1.e judges the saved row with savedMetricsConsistency and reads the wall through the shared reader', () => {
        const j1e = src('tests/live/rwt-trial-expiry-crossing.live.spec.ts');
        expect(j1e).toContain(': content ? savedMetricsConsistency(content) :');
        expect(j1e).toContain("import { readWall } from './helpers/paymentWallRead';");
        expect(j1e).not.toContain('async function readWall(');
    });
    it('J2 conversion shows the wall on screen before paying and after the cancelled Checkout; J9.a judges the Progress numbers', () => {
        const spec = src('tests/billing/user-journey/journey.billing.spec.ts');
        const conversion = spec.slice(spec.indexOf("if (this.journey === 'conversion') {\n      // Nightly audit"), spec.indexOf("} else if (this.journey === 'failed_checkout')"));
        const before = conversion.indexOf("await this.walledOnScreen('paid_wall_before_payment');");
        const click = conversion.indexOf('const answers = (await Promise.all([invoke(), invoke()]))');
        const after = conversion.indexOf("await this.walledOnScreen('abandoned_checkout_stays_walled');");
        const cancelled = conversion.indexOf("this.steps.add('checkout_cancelled');");
        expect(before >= 0 && before < click && click < after && after < cancelled).toBe(true);
        expect(spec).toContain("requireFact(wall.outcome === 'PASS', `${code}_failed`);");
        expect(spec).toContain('const progressMiss = progressRowValuesFailure(');
    });
    it('C1 folds the retry-body identity into the exact-take fact and stops on an unread body', () => {
        const c1 = src('tests/billing/user-journey/closed-tab-retention.billing.spec.ts');
        expect(c1).toContain("transcriptKept: mine?.transcript === spoken && retryBody.result === 'identical',");
        expect(c1).toContain("requireFact(retryBody.result !== 'unread', 'retry_body_unread');");
    });
});
