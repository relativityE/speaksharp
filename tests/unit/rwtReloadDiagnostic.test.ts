// @vitest-environment node
import { createHash } from 'node:crypto';
import type { Page } from '@playwright/test';
import { describe, expect, it } from 'vitest';
import { openMicEvidence } from '../../frontend/src/services/review/sessionEvidence';
import { analyticsRows, analyticsThroughActions, savedSignalOf, savedSignalState, shownMeasurement } from '../live/helpers/rwtJourney';

/**
 * J1.a run 49299045098: "reopen after reload" FAILED while the post-reload PDF still held the saved transcript. The row
 * now records closed codes for what the reloaded page showed. The verdict and its 45 s window are unchanged.
 */
const SAVED = 'saved transcript';
const digest = createHash('sha256').update(SAVED).digest('hex');

type Shown = Record<string, { count: number; text?: string; visibleAfterMs?: number }>;

/** A page keyed by test id. `afterReload` is what the reloaded page shows; `lateMs` delays a visible wait past 45 s. */
function keyedPage(afterReload: Shown, path = '/progress/s-1', sample?: () => Promise<unknown>) {
    let reloaded = false;
    let returnedToList = false;
    const before: Shown = { 'session-detail-transcript': { count: 1, text: SAVED } };
    const state = () => (reloaded ? afterReload : before);
    const urls = ['https://app.example/progress', 'https://app.example/progress/s-1'];
    const locatorFor = (id: string) => {
        const self = {
            first: () => self, or: () => self, click: async () => { if (id === 'back-to-dashboard') returnedToList = true; },
            count: async () => state()[id]?.count ?? 0,
            innerText: async () => state()[id]?.text ?? '',
            getAttribute: async () => null,
            waitFor: async (opts?: { timeout?: number }) => {
                if (id === 'post-save-review-session-link' || id.startsWith('open-session-detail')) return;
                const entry = state()[id];
                if (!entry || entry.count !== 1) throw new Error('not visible');
                if ((entry.visibleAfterMs ?? 0) > (opts?.timeout ?? 0)) throw new Error('timeout');
            },
        };
        return self;
    };
    const page = {
        getByTestId: (id: string) => locatorFor(id),
        waitForURL: async (matcher: (url: URL) => boolean) => { if (!matcher(new URL(urls.shift() ?? 'https://app.example/x'))) throw new Error('no'); },
        reload: async () => { reloaded = true; },
        url: () => `https://app.example${returnedToList ? '/progress' : reloaded ? path : '/progress/s-1'}`,
        waitForTimeout: async () => undefined,
        evaluate: sample ?? (async () => {
            const transcript = state()['session-detail-transcript'];
            return {
                admissionNotice: state()['app-instance-admission']?.text ?? null,
                notFound: !!state()['session-not-found-heading']?.count,
                transcriptCount: transcript?.count ?? 0,
                alternativeStates: ['expired', 'unavailable', 'not_captured']
                    .filter(kind => state()[`session-detail-transcript-${kind}`]?.count),
                transcriptText: transcript?.count === 1 ? transcript.text ?? '' : null,
            };
        }),
    };
    return page as unknown as Page;
}

function rowsOf(a: Awaited<ReturnType<typeof analyticsThroughActions>>) {
    const rows: { step: string; verdict: string; evidence?: Record<string, unknown> }[] = [];
    analyticsRows({ row: (step: string, verdict: string, _detail: string, evidence?: Record<string, unknown>) => { rows.push({ step, verdict, evidence }); } } as never, a);
    return rows.find(r => r.step === 'reopen after reload')!;
}

describe('reopen after reload: closed-code diagnostic, unchanged verdict', () => {
    const signal = { reasonCode: 'HIGH_FILLER_RATE', actionCode: 'REDUCE_FILLERS', metric: 'filler_rate', value: 6.2, comparator: 'above_target', templateVersion: 'rec_v1' };

    it('names what the take saved for its "From this session" line, by a fixed code only', () => {
        const saved = (signal: unknown) => savedSignalState({ error: null, data: { next_action_signal: signal } });
        expect([saved(signal), saved({ ...signal, metric: 'none' }), saved({ ...signal, note: 'x' }), saved(null), savedSignalState(null), savedSignalState({ error: {}, data: null })])
            .toEqual(['saved-signal-usable', 'saved-signal-without-a-line', 'saved-signal-invalid', 'saved-signal-none', 'saved-signal-unread', 'saved-signal-unread']);
    });

    it('the "From this session" line passes only as the exact sentence this take\'s saved signal produces; unread never passes', () => {
        const coaching = (line: string | null) => ({ well: true, next: true, first: true, oneAction: true, evidenceShown: line !== null,
            evidenceMatches: line !== null && /\ba minute\b/i.test(line), evidenceLine: line === null ? null : shownMeasurement(`FROM THIS SESSION\n${line}`) });
        const written: unknown[] = [];
        const verdict = (line: string | null, read?: Parameters<typeof savedSignalOf>[0]) => {
            const rows: { step: string; verdict: string }[] = [];
            analyticsRows({ row: (step: string, v: string, ...rest: unknown[]) => { rows.push({ step, verdict: v }); written.push(rest); } } as never,
                { coachingBefore: coaching(line), coachingAfter: coaching(line) } as never, false, read === undefined ? undefined : savedSignalOf(read));
            return rows.find((r) => r.step === '"From this session" evidence')!.verdict;
        };
        const read = (over: object) => ({ error: null, data: { next_action_signal: { ...signal, ...over } } });
        // The app's own sentence for the same signal is the one that passes.
        for (const over of [{ metric: 'wpm', value: 171.4, comparator: 'above_target' }, { metric: 'wpm', value: 120, comparator: 'below_baseline' },
            { metric: 'filler_rate', value: 4.25, comparator: 'above_target' }]) {
            const shown = openMicEvidence({ ...signal, ...over });
            expect([shown.length, savedSignalOf(read(over)).line, verdict(shown[0], read(over))]).toEqual([1, shown[0], 'PASS']);
        }
        const pace = { metric: 'wpm', value: 171.4, comparator: 'above_target' };
        for (const wrong of ['172 words a minute, above your target.', '171 words a minute, below your target.', '171 words a minute.',
            '171.0 filler words a minute, above your target.', '171 words a minute, above your target.\n90 words a minute.']) {
            expect([wrong, verdict(wrong, read(pace))]).toEqual([wrong, 'FAIL']);
        }
        const line = '171 words a minute, above your target.';
        expect([verdict(line, read({ metric: 'none' })), verdict(line, read({ note: 'x' })), verdict(line, { error: null, data: { next_action_signal: null } })])
            .toEqual(['FAIL', 'FAIL', 'FAIL']);
        expect([verdict(line, null), verdict(line, { error: {}, data: null })]).toEqual(['HOLD', 'HOLD']);
        expect([verdict(null, read({ metric: 'none' })), verdict(null, read(pace))]).toEqual(['PASS', 'FAIL']);
        expect([verdict(null, read({ note: 'x' })), verdict(null, { error: null, data: { next_action_signal: null } }), verdict(null, null), verdict(null)])
            .toEqual(['HOLD', 'HOLD', 'HOLD', 'HOLD']);
        expect(JSON.stringify(written)).not.toMatch(/171|your target/);
    });

    it('a matching reload passes and records the available transcript', async () => {
        const row = rowsOf(await analyticsThroughActions(keyedPage({ 'session-detail-transcript': { count: 1, text: SAVED } }), 's-1', digest));
        expect(row.verdict).toBe('PASS');
        expect(row.evidence).toEqual({ route: 'detail', notFound: false, admission: 'none', transcriptCount: 1, stateKind: 'available', digestEqual: true });
    });

    it('an expired notice fails and says expired', async () => {
        const row = rowsOf(await analyticsThroughActions(keyedPage({ 'session-detail-transcript-expired': { count: 1 } }), 's-1', digest));
        expect(row.verdict).toBe('FAIL');
        expect(row.evidence).toMatchObject({ stateKind: 'expired', transcriptCount: 0, digestEqual: null });
    });

    it('a later snapshot cannot turn the earlier timeout into a pass', async () => {
        const row = rowsOf(await analyticsThroughActions(keyedPage({ 'session-detail-transcript': { count: 1, text: SAVED, visibleAfterMs: 50_000 } }), 's-1', digest));
        expect(row.verdict).toBe('FAIL');
        expect(row.evidence).toMatchObject({ stateKind: 'available', digestEqual: true });
    });

    it('two transcript elements (strict-mode) fail and report the count', async () => {
        const row = rowsOf(await analyticsThroughActions(keyedPage({ 'session-detail-transcript': { count: 2, text: SAVED } }), 's-1', digest));
        expect(row.verdict).toBe('FAIL');
        expect(row.evidence).toMatchObject({ transcriptCount: 2, stateKind: 'several', digestEqual: null });
    });

    it('a different transcript fails with digestEqual false', async () => {
        const row = rowsOf(await analyticsThroughActions(keyedPage({ 'session-detail-transcript': { count: 1, text: 'other' } }), 's-1', digest));
        expect(row.verdict).toBe('FAIL');
        expect(row.evidence).toMatchObject({ stateKind: 'available', digestEqual: false });
    });

    it.each([['/auth/signin', 'signin'], ['/progress', 'list'], ['/session', 'other']])('reload landing on %s is coded %s; Session Not Found is flagged', async (path, code) => {
        const row = rowsOf(await analyticsThroughActions(keyedPage({ 'session-not-found-heading': { count: 1 } }, path), 's-1', digest));
        expect(row.verdict).toBe('FAIL');
        expect(row.evidence).toMatchObject({ route: code, notFound: true, stateKind: 'none' });
    });

    it.each([
        ['Checking if SpeakSharp is already open…', 'checking'],
        ['SpeakSharp is open elsewhere on your account, private tail', 'occupied'],
        ['SpeakSharp couldn’t confirm this is your only open instance.', 'unavailable_or_reconnecting'],
        ['a new message with a private tail', 'unknown'],
    ])('captures the admission code without emitting the notice (%s)', async (notice, admission) => {
        const row = rowsOf(await analyticsThroughActions(
            keyedPage({ 'app-instance-admission': { count: 1, text: notice } }), 's-1', digest,
        ));
        expect(row.verdict).toBe('FAIL');
        expect(row.evidence).toMatchObject({ admission });
        expect(JSON.stringify(row.evidence)).not.toContain(notice);
    });

    it('captures the reloaded detail before the PDF action navigates to the list', async () => {
        const page = keyedPage({ 'session-detail-transcript': { count: 1, text: SAVED } });
        const row = rowsOf(await analyticsThroughActions(page, 's-1', digest, undefined, undefined, async () => {
            await page.getByTestId('back-to-dashboard').click();
        }));
        expect(new URL(page.url()).pathname).toBe('/progress');
        expect(row.verdict).toBe('PASS');
        expect(row.evidence).toMatchObject({ route: 'detail', stateKind: 'available', digestEqual: true });
    });

    it('a failing diagnostic cannot prevent the post-reload action or change the verdict', async () => {
        let usedRequiredAction = false;
        let diagnosticRan = false;
        const page = keyedPage({ 'session-detail-transcript': { count: 1, text: SAVED } }, '/progress/s-1', async () => {
            diagnosticRan = true;
            throw new Error('diagnostic read failed');
        });
        const row = rowsOf(await analyticsThroughActions(page, 's-1', digest, undefined, undefined, async () => {
            usedRequiredAction = true;
        }));
        expect(diagnosticRan).toBe(true);
        expect(usedRequiredAction).toBe(true);
        expect(row.verdict).toBe('PASS');
        expect(row.evidence).toBeUndefined();
    });

    it('the evidence carries closed codes only: no text, no ids', async () => {
        const row = rowsOf(await analyticsThroughActions(keyedPage({ 'session-detail-transcript': { count: 1, text: 'other words here' } }), 's-1', digest));
        const values = Object.values(row.evidence ?? {});
        for (const v of values) expect(v === null || typeof v === 'number' || typeof v === 'boolean' || /^[a-z_]+$/.test(String(v))).toBe(true);
        expect(JSON.stringify(row.evidence)).not.toMatch(/other words|s-1/);
    });
});
