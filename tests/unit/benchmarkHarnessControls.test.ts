/* @vitest-environment jsdom */
// #1306 — BEHAVIORAL contract for the live desktop-journey helpers.
//
// WHY THIS EXISTS. The previous guard for this defect was a source scan: it checked that a selector
// string appeared somewhere in the repository. `session-start-stop-button` DOES appear — as a constant,
// referenced from MobileActionBar, which renders the SUFFIXED `-mobile` id. So the scan passed while
// the harness clicked a control that renders on no viewport, and attempt 5 spent 40 production minutes
// waiting for it without ever invoking model acquisition.
//
// A scan cannot qualify this proof. So these tests EXECUTE the real helper functions against a real
// (jsdom) DOM containing only the controls the product actually renders. If a helper asks for a
// control that does not exist in the state under test, it fails here — in milliseconds, for free —
// instead of during a production dispatch.
//
// Playwright's assertion library is replaced with a shim that understands the same matchers, because
// the subject under test is the helpers' SELECTOR CHOICE and CONTROL FLOW, not Playwright itself.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MIC_CONTROL_BY_STATUS, RECORDER_BAR, RECORDER_STOP, RETIRED_COMBINED_CONTROL } from '../helpers/micControls';
import { applyHumanReflex } from '../live/helpers/rwtHumanReflex';
import { CONSENT_MODES, captureConsentGate, type ChoiceClient } from '../live/helpers/rwtPracticeConsent';

vi.mock('@playwright/test', () => {
    const isLocator = (v: unknown): v is FakeLocator =>
        !!v && typeof v === 'object' && (v as { __locator?: boolean }).__locator === true;

    const pwExpect = (actual: unknown, message?: string) => {
        if (isLocator(actual)) {
            const fail = (why: string) => { throw new Error(`${message ?? ''} ${why}`.trim()); };
            const node = () => document.querySelector(actual.selector);
            return {
                // A REAL `toBeVisible` WAITS. The synchronous check could only ever see the first
                // instant, so an asynchronous transition (`mic-start` disabled, then RecorderBar) was
                // untestable here and any fix for it would have been validated against a fake that
                // cannot express it. Polls on real timers, like Playwright, with a short deadline.
                toBeVisible: async () => {
                    const deadline = Date.now() + 1_000;
                    while (!node()) {
                        if (Date.now() > deadline) fail(`expected ${actual.selector} to be visible`);
                        await new Promise((r) => setTimeout(r, 5));
                    }
                },
                toBeEnabled: async () => {
                    const el = node();
                    if (!el) fail(`expected ${actual.selector} to exist`);
                    if (el!.hasAttribute('disabled')) fail(`expected ${actual.selector} to be enabled`);
                },
                toHaveCount: async (n: number) => {
                    const c = document.querySelectorAll(actual.selector).length;
                    if (c !== n) fail(`expected ${actual.selector} count ${n}, got ${c}`);
                },
                toHaveAttribute: async (attr: string, value: string) => {
                    const el = node();
                    if (!el) fail(`expected ${actual.selector} to exist to read ${attr}`);
                    if (el!.getAttribute(attr) !== value) fail(`expected ${attr}=${value}`);
                },
            };
        }
        if (typeof actual === 'function') {
            return {
                toPass: async () => {
                    // The fake DOM is deterministic, so one attempt is decisive.
                    await (actual as () => Promise<void>)();
                },
            };
        }
        // Value matchers are implemented here rather than delegated, because the matcher is chosen by
        // the CALLER: returning vitest's `expect(...)` from this position is indistinguishable from an
        // assertion with no matcher. These are the only forms the helpers under test use.
        const fail = (why: string) => { throw new Error(`${message ?? ''} ${why}`.trim()); };
        const shown = () => JSON.stringify(actual);
        return {
            toBe: (v: unknown) => { if (actual !== v) fail(`expected ${shown()} to be ${JSON.stringify(v)}`); },
            toMatch: (re: RegExp) => { if (!(typeof actual === 'string' && re.test(actual))) fail(`expected ${shown()} to match ${String(re)}`); },
            toContain: (v: unknown) => {
                const has = Array.isArray(actual) ? actual.includes(v)
                    : typeof actual === 'string' && typeof v === 'string' ? actual.includes(v) : false;
                if (!has) fail(`expected ${shown()} to contain ${JSON.stringify(v)}`);
            },
            toBeGreaterThan: (v: number) => {
                if (!(typeof actual === 'number' && actual > v)) fail(`expected ${shown()} > ${v}`);
            },
            toBeGreaterThanOrEqual: (v: number) => {
                if (!(typeof actual === 'number' && actual >= v)) fail(`expected ${shown()} >= ${v}`);
            },
            not: {
                toBe: (v: unknown) => { if (actual === v) fail(`expected ${shown()} not to be ${JSON.stringify(v)}`); },
                toContain: (v: unknown) => {
                    const has = Array.isArray(actual) && actual.includes(v);
                    if (has) fail(`expected ${shown()} not to contain ${JSON.stringify(v)}`);
                },
            },
        };
    };
    return { expect: pwExpect };
});

// Transcript-surface helpers are exercised in benchmarkHarnessSurface.test.tsx, which mounts the REAL
// SessionDuringState rather than hand-written markup. This file covers the mic/recorder controls.
const { preparePrivateModelIfPrompted, PrivateModelReadinessError, expectMicControlForState, expectBenchmarkRecordingStarted, stopBenchmarkRecording, startBenchmarkRecording, assertPreStartMode, pressCaptureControl } =
    await import('../live/helpers/benchmark-utils');

interface FakeLocator {
    __locator: true;
    selector: string;
    count(): Promise<number>;
    isVisible(): Promise<boolean>;
    click(): Promise<void>;
    scrollIntoViewIfNeeded(): Promise<void>;
    textContent(): Promise<string | null>;
    getAttribute(name: string): Promise<string | null>;
    /** Playwright's locator union / index, as the helpers use them. */
    or(other: FakeLocator): FakeLocator;
    first(): FakeLocator;
    elementHandle(): Promise<{ click(): Promise<void>; evaluate(fn: (element: Element, arg: unknown) => unknown, arg: unknown): Promise<unknown>; dispose(): Promise<void> } | null>;
}

/** Every testid the helper asked for, and every one it clicked — the two things that broke. */
const asked: string[] = [];
const clicked: string[] = [];
/** Applied to `data-model-status` when the acquisition CTA is clicked; null = the CTA does nothing. */
let onDownloadClick: string | null = 'ready';
/**
 * #1416 — THE COLD PRESS RECORDS, AND THIS FAKE USED TO DENY IT.
 *
 * `onDownloadClick = 'ready'` alone models the PRE-#1416 product: press the gate, get a ready
 * `mic-start`. That is not what ships. The cold press is one activation that consents, downloads AND
 * records, so acquisition completing resumes the held intent, `SessionDuringState` replaces `MicCard`,
 * and `mic-start` stops existing.
 *
 * Because the fake denied it, the helper's assertion that `mic-start` is rendered after setup passed
 * here and failed on Production — the same shape as `useSessionLifecycle.test.tsx` pinning the
 * cold-start defect as correct behaviour. A fix validated against this fake would have been validated
 * against a product that no longer exists.
 */
let coldPressRecords = true;
/**
 * Consultant condition on `76876df3` — THE GAP BETWEEN `ready` AND THE RECORDER.
 *
 * `'sync'` renders the recorder inside the click handler, so any snapshot taken afterwards always sees
 * it: the timing gap cannot exist. The canary artifact showed the other shape — `mic-start` RENDERED
 * BUT DISABLED while the engine starts, replaced by `SessionDuringState` a tick later. `'disabled-then-
 * recording'` models that, which is the only way a snapshot-based setup can be shown to break and a
 * terminal-outcome wait to hold.
 */
let coldPressTiming: 'sync' | 'disabled-then-recording' = 'sync';
let waitFailure: Error | null = null;
let afterHandleCapture: (() => void) | null = null;
let afterReadinessObservation: (() => void) | null = null;
let simulateMissingHandleWait = false;
let beforePinnedClick: ((element: Element) => void) | null = null;
const locatorHandleBudgets: number[] = [];
const waitTimeouts: number[] = [];

const locatorFor = (selector: string): FakeLocator => ({
    __locator: true,
    selector,
    count: async () => document.querySelectorAll(selector).length,
    isVisible: async () => !!document.querySelector(selector),
    scrollIntoViewIfNeeded: async () => undefined,
    textContent: async () => document.querySelector(selector)?.textContent ?? null,
    getAttribute: async (name) => document.querySelector(selector)?.getAttribute(name) ?? null,
    // A CSS union matches either shape, and `querySelector` returns the first in document order —
    // which is what `.or(...).first()` means for these helpers.
    or: (other: FakeLocator) => locatorFor(`${selector}, ${other.selector}`),
    first: () => locatorFor(selector),
    elementHandle: async () => {
        locatorHandleBudgets.push(90_000);
        if (simulateMissingHandleWait && !document.querySelector(selector)) {
            await new Promise((resolve) => setTimeout(resolve, 90_000));
        }
        const original = document.querySelector(selector);
        const callback = afterHandleCapture;
        afterHandleCapture = null;
        callback?.();
        return original ? { click: async () => {
            if (!original.isConnected) throw new Error('the original start control was detached');
            if (original.hasAttribute('disabled')) throw new Error('the original start control is disabled');
            await locatorFor(selector).click();
        }, evaluate: async (fn: (element: Element, arg: unknown) => unknown, arg: unknown) => fn(original, arg),
        dispose: async () => undefined } : null;
    },
    click: async () => {
        const el = document.querySelector(selector);
        if (!el) throw new Error(`click on a control that does not exist: ${selector}`);
        if (!el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }))) return;
        clicked.push(selector);
        if (selector.includes(MIC_CONTROL_BY_STATUS['download-required']) && onDownloadClick) {
            // Acquisition completing re-renders the card into the next state's control, as in the app.
            renderState(onDownloadClick);
            // ...and then the held recording intent resumes, replacing the card entirely (#1416).
            if (coldPressRecords && onDownloadClick === 'ready') {
                if (coldPressTiming === 'sync') {
                    renderRecording();
                } else {
                    // `ready` is reached with the start control present but DISABLED, and the recorder
                    // replaces it only on a later tick.
                    document.body.innerHTML =
                        `<button data-testid="${MIC_CONTROL_BY_STATUS.ready}" disabled>c</button>`;
                    setTimeout(renderRecording, 25);
                }
            }
        }
    },
});

const page = {
    url: () => 'https://example.test/session',
    evaluate: async (fn: (arg?: unknown) => unknown, arg?: unknown) => fn(arg),
    locator: (selector: string) => { asked.push(selector); return locatorFor(selector); },
    getByTestId: (id: string) => { asked.push(id); return locatorFor(`[data-testid="${id}"]`); },
    getByLabel: (re: RegExp) => locatorFor(`[aria-label-re="${String(re)}"]`),
    waitForFunction: async (fn: (arg: unknown) => unknown, arg: unknown, options: { timeout: number }) => {
        waitTimeouts.push(options.timeout);
        if (waitFailure) throw waitFailure;
        const deadline = Date.now() + options.timeout;
        let observed = fn(arg);
        while (!observed) {
            if (Date.now() >= deadline) {
                const error = new Error('page predicate deadline exceeded');
                error.name = 'TimeoutError';
                throw error;
            }
            await new Promise((r) => setTimeout(r, 2));
            observed = fn(arg);
        }
        const beforeReturn = afterReadinessObservation;
        afterReadinessObservation = null;
        beforeReturn?.();
        const original = observed instanceof Element ? observed : null;
        const afterCapture = afterHandleCapture;
        afterHandleCapture = null;
        // The original implementation only captures at locator.elementHandle, after another lookup.
        if (original) afterCapture?.();
        else afterHandleCapture = afterCapture;
        return {
            asElement: () => original ? {
                evaluate: async (fn: (element: Element, arg?: unknown) => unknown, arg?: unknown) => fn(original, arg),
                evaluateHandle: async (fn: (element: Element, arg: string) => unknown, arg: string) => {
                    const state = fn(original, arg);
                    return { evaluate: async (read: (value: unknown) => unknown) => read(state), dispose: async () => undefined };
                },
                click: async (options?: { timeout: number }) => {
                const mutate = beforePinnedClick;
                beforePinnedClick = null;
                mutate?.(original);
                const deadline = Date.now() + (options?.timeout ?? 90_000);
                while (original.hasAttribute('disabled')) {
                    if (Date.now() >= deadline) throw new Error('actionability timed out');
                    await new Promise((resolve) => setTimeout(resolve, 2));
                }
                if (!original.isConnected) throw new Error('the original start control was detached');
                if (original.hasAttribute('disabled')) throw new Error('the original start control is disabled');
                await locatorFor(`[data-testid="${original.getAttribute('data-testid')}"]`).click();
            } } : null,
            dispose: async () => undefined,
        };
    },
} as unknown as Parameters<typeof preparePrivateModelIfPrompted>[0];

/** Render only what the product renders in `status`. Nothing else exists — as on a real page. */
function renderState(status: string) {
    document.documentElement.setAttribute('data-model-status', status);
    const control = status === 'loading' ? 'mic-start' : MIC_CONTROL_BY_STATUS[status as keyof typeof MIC_CONTROL_BY_STATUS];
    document.body.innerHTML = control
        ? `<button data-testid="${control}"${status === 'loading' ? ' disabled' : ''}>c</button>`
        : '';
}

function renderRecording() {
    document.documentElement.setAttribute('data-recording-state', 'recording');
    document.body.innerHTML =
        `<div data-testid="${RECORDER_BAR}"><button data-testid="${RECORDER_STOP}">Stop</button></div>`;
}

beforeEach(() => {
    asked.length = 0; clicked.length = 0; onDownloadClick = 'ready'; coldPressRecords = true;
    coldPressTiming = 'sync';
    waitFailure = null; afterHandleCapture = null; waitTimeouts.length = 0;
    afterReadinessObservation = null; simulateMissingHandleWait = false; locatorHandleBudgets.length = 0;
    beforePinnedClick = null;
    document.documentElement.removeAttribute('data-recording-state');
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

describe('acquisition drives the state-specific CTA', () => {
    it('clicks mic-download in download-required and never the retired combined control', async () => {
        renderState('download-required');
        const { recordingAlreadyStarted } = await preparePrivateModelIfPrompted(page, 5_000);
        expect(clicked).toContain(`[data-testid="${MIC_CONTROL_BY_STATUS['download-required']}"]`);
        expect(asked.join(' '), 'the retired control must never be requested')
            .not.toContain(RETIRED_COMBINED_CONTROL);
        expect(document.documentElement.getAttribute('data-model-status')).toBe('ready');
        // #1416: that one press also started the take, and setup must SAY so rather than deny it.
        expect(recordingAlreadyStarted, 'the cold press starts the take').toBe(true);
    });

    /**
     * CASUALTY — the failure the retention proof would have spent a paid Production run to rediscover.
     * Setup must not assert a control that recording has correctly removed.
     */
    it('CASUALTY: setup SUCCEEDS when the cold press has already started the take', async () => {
        renderState('download-required');
        await expect(preparePrivateModelIfPrompted(page, 5_000)).resolves.toEqual({ recordingAlreadyStarted: true });
        expect(document.querySelector(`[data-testid="${RECORDER_STOP}"]`), 'the recorder is up').not.toBeNull();
        expect(document.querySelector(`[data-testid="mic-start"]`), 'mic-start is correctly gone').toBeNull();
    });

    /**
     * CASUALTY — Consultant condition on `76876df3`. THE SNAPSHOT VERSION FAILS HERE.
     *
     * Production reaches `ready` with `mic-start` rendered but DISABLED, and replaces it with the
     * recorder a tick later. A setup that takes ONE snapshot at `ready` sees no recorder, falls into
     * `expectMicControlForState`, and waits for a control that goes disabled and then disappears —
     * `CONTROL_NOT_RENDERED`, intermittent, discovered on the PAID proof. Waiting for a terminal
     * outcome (running take OR enabled start) settles it either way.
     */
    it('CASUALTY: setup waits through a disabled mic-start and reports the take that follows it', async () => {
        coldPressTiming = 'disabled-then-recording';
        renderState('download-required');
        await expect(preparePrivateModelIfPrompted(page, 5_000)).resolves.toEqual({ recordingAlreadyStarted: true });
        expect(document.querySelector(`[data-testid="${RECORDER_STOP}"]`), 'the recorder replaced the card').not.toBeNull();
        expect(document.querySelector('[data-testid="mic-start"]'), 'the disabled start control is gone').toBeNull();
    });

    /**
     * PM RETURN on `b0695d14a` (P1). This test used to PIN THE DEFECT: "a cold press that does NOT record
     * still ends setup on a rendered mic-start". The cold press is ONE activation that downloads AND
     * starts the take, so an enabled idle Start after it is a failed automatic resume — and reporting
     * `recordingAlreadyStarted: false` let the consumer press Start a second time and turn a product
     * regression into a passing paid proof.
     */
    it('CASUALTY: a cold press that reaches ready but never records FAILS — one download click, no Start click', async () => {
        coldPressRecords = false;
        renderState('download-required');
        await expect(preparePrivateModelIfPrompted(page, 5_000)).rejects.toThrow(/COLD_START_DID_NOT_RECORD/);
        const downloadClicks = clicked.filter((c) => c.includes(MIC_CONTROL_BY_STATUS['download-required']));
        const startClicks = clicked.filter((c) => c.includes(MIC_CONTROL_BY_STATUS.ready));
        expect({ downloadClicks: downloadClicks.length, startClicks: startClicks.length, total: clicked.length })
            .toEqual({ downloadClicks: 1, startClicks: 0, total: 1 });
    });

    it('CASUALTY: a consumer cannot reach a second press after a failed cold start (zero second session)', async () => {
        // The migrated consumer shape: setup, then the recording-aware start. The failed resume must stop
        // the journey inside setup, so the start helper never gets the chance to press an idle Start.
        coldPressRecords = false;
        renderState('download-required');
        const journey = async () => {
            await preparePrivateModelIfPrompted(page, 5_000);
            await startBenchmarkRecording(page, 'consumer');
        };
        await expect(journey()).rejects.toThrow(/COLD_START_DID_NOT_RECORD/);
        expect(clicked.filter((c) => c.includes(MIC_CONTROL_BY_STATUS.ready)), 'no session-starting press').toEqual([]);
        expect(document.querySelector(`[data-testid="${RECORDER_STOP}"]`), 'no take was started by the harness').toBeNull();
    });

    it('CONTROL: a cold auto-start succeeds with exactly one click', async () => {
        renderState('download-required');
        await expect(preparePrivateModelIfPrompted(page, 5_000)).resolves.toEqual({ recordingAlreadyStarted: true });
        expect(clicked.length, `one activation only, got ${JSON.stringify(clicked)}`).toBe(1);
        await startBenchmarkRecording(page, 'consumer');
        expect(clicked.length, 'the start helper leaves the running take alone').toBe(1);
    });

    it('CONTROL: a warm enabled Start is activated once, by the start helper', async () => {
        renderState('ready');
        await expect(preparePrivateModelIfPrompted(page, 5_000)).resolves.toEqual({ recordingAlreadyStarted: false });
        expect(clicked, 'warm setup clicks nothing').toEqual([]);
        await startBenchmarkRecording(page, 'consumer');
        expect(clicked.filter((c) => c.includes(MIC_CONTROL_BY_STATUS.ready)).length, 'exactly one Start press').toBe(1);
    });

    it('FALSIFICATION: a page rendering only the retired control fails in seconds, not minutes', async () => {
        // This is attempt 5 exactly: the state is download-required and the harness's control is absent.
        document.documentElement.setAttribute('data-model-status', 'download-required');
        document.body.innerHTML = `<button data-testid="${RETIRED_COMBINED_CONTROL}">c</button>`;
        await expect(preparePrivateModelIfPrompted(page, 5_000)).rejects.toThrow(/CTA_NOT_RENDERED/);
        expect(clicked, 'nothing may be clicked when the real CTA is absent').toEqual([]);
    });

    it('Sam (6cd2a664): a model still loading after the CTA when the bounded wait ends is the typed setup-deadline', async () => {
        renderState('download-required');
        onDownloadClick = 'loading';
        const error = await preparePrivateModelIfPrompted(page, 400).then(() => null, (e: unknown) => e);
        expect(error).toBeInstanceOf(PrivateModelReadinessError);
        expect((error as PrivateModelReadinessError).code).toBe('setup-deadline');
        // Both classifiers map this typed code: rwtPrivateModelStop.test.ts (journey wrapper and Private proof stop).
        expect(clicked.filter((c) => c.includes(MIC_CONTROL_BY_STATUS['download-required']))).toHaveLength(1);
    });

    it('CONTROL (6cd2a664): a terminal failure after the CTA stays a product FAIL, not the deadline', async () => {
        renderState('download-required');
        onDownloadClick = 'init-failed';
        const error = await preparePrivateModelIfPrompted(page, 400).then(() => null, (e: unknown) => e);
        expect((error as PrivateModelReadinessError).code).toBe('model-init-failed');
    });

    it('a CTA that does not move the state FAILS — the "button does nothing" outcome', async () => {
        renderState('download-required');
        onDownloadClick = null;
        await expect(preparePrivateModelIfPrompted(page, 5_000)).rejects.toThrow(/must leave download-required/);
    });

    it('Private setup waits for a delayed cold CTA and keeps its pinned consent just before the only press', async () => {
        renderState('loading');
        const beforeClick = vi.fn(async () => { expect(clicked).toEqual([]); });
        const delayed = setTimeout(() => renderState('download-required'), 15);
        try {
            await expect(preparePrivateModelIfPrompted(page, 500, { beforeClick }))
                .resolves.toEqual({ recordingAlreadyStarted: true });
            expect(beforeClick).toHaveBeenCalledTimes(1);
            expect(clicked).toEqual(['[data-testid="mic-download"]']);
            expect(waitTimeouts[0]).toBeLessThanOrEqual(500);
        } finally { clearTimeout(delayed); }
    });

    it('Private setup waits for delayed warm readiness without pressing a control', async () => {
        renderState('loading');
        const beforeClick = vi.fn(async () => undefined);
        const delayed = setTimeout(() => renderState('ready'), 15);
        try {
            await expect(preparePrivateModelIfPrompted(page, 500, { beforeClick }))
                .resolves.toEqual({ recordingAlreadyStarted: false });
            expect(clicked).toEqual([]);
            expect(beforeClick).not.toHaveBeenCalled();
        } finally { clearTimeout(delayed); }
    });

    it('Private setup refuses ready plus a visible first-run note', async () => {
        renderState('ready');
        document.body.insertAdjacentHTML('beforeend', '<span data-testid="private-first-run-note">Download the model</span>');
        await expect(preparePrivateModelIfPrompted(page, 500)).rejects.toThrow(/setup-ambiguous/);
        expect(clicked).toEqual([]);
    });

    it('Private setup cannot activate the pinned CTA after consent used its remaining deadline', async () => {
        renderState('download-required');
        let now = 1000;
        const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
        try {
            const beforeClick = vi.fn(async () => { now = 1101; });
            await expect(preparePrivateModelIfPrompted(page, 100, { beforeClick }))
                .rejects.toThrow(/setup-deadline/);
            expect(beforeClick).toHaveBeenCalledTimes(1);
            expect(clicked).toEqual([]);
        } finally { clock.mockRestore(); }
    });

    it('Private setup separates terminal product initialization failure from setup deadline', async () => {
        renderState('loading');
        await expect(preparePrivateModelIfPrompted(page, 25)).rejects.toThrow(/setup-deadline/);
        expect(waitTimeouts[0]).toBeLessThanOrEqual(25);
        renderState('init-failed');
        await expect(preparePrivateModelIfPrompted(page, 500)).rejects.toThrow(/model-init-failed/);
        expect(clicked).toEqual([]);
    });

    it('cold cache counts only successful pinned weight requests begun after the consent boundary', async () => {
        const { observeColdPrivateModelFetch } = await import('../live/helpers/zeroHuggingFaceAudit.mjs');
        const { EventEmitter } = await import('node:events');
        const context = new EventEmitter();
        const weight = 'https://example.test/models/model/encoder.onnx';
        const observer = observeColdPrivateModelFetch(context as never, [weight, 'https://example.test/models/model/config.json']);
        const req = (url: string) => ({ method: () => 'GET', url: () => url });
        const resp = (request: ReturnType<typeof req>, status = 200, worker = false) => ({ request: () => request, status: () => status, fromServiceWorker: () => worker });
        const early = req(weight);
        context.emit('request', early);
        observer.arm();
        context.emit('response', resp(early));
        for (const [url, status, worker] of [
            [weight, 404, false], [weight, 200, true],
            ['https://example.test/models/other.onnx', 200, false], ['https://example.test/models/model/config.json', 200, false],
        ] as const) {
            const request = req(url);
            context.emit('request', request);
            context.emit('response', resp(request, status, worker));
        }
        expect(observer.successfulWeightFetches()).toBe(0);
        const good = req(weight);
        context.emit('request', good);
        context.emit('response', resp(good));
        expect(observer.successfulWeightFetches()).toBe(1);
        observer.stop();
        expect(context.listenerCount('request') + context.listenerCount('response')).toBe(0);
    });

    it('a warm cache skips setup without clicking anything, and reports no take running', async () => {
        renderState('ready');
        await expect(preparePrivateModelIfPrompted(page, 5_000)).resolves.toEqual({ recordingAlreadyStarted: false });
        expect(clicked).toEqual([]);
    });
});

describe('every desktop state resolves to its own rendered control', () => {
    it.each(Object.entries(MIC_CONTROL_BY_STATUS))('%s -> %s', async (status, control) => {
        renderState(status);
        await expectMicControlForState(page, status);
        expect(asked).toContain(control);
    });

    it('FALSIFICATION: substituting the mobile control for the desktop journey fails', async () => {
        document.documentElement.setAttribute('data-model-status', 'ready');
        document.body.innerHTML = `<button data-testid="${RETIRED_COMBINED_CONTROL}-mobile">c</button>`;
        await expect(expectMicControlForState(page, 'ready')).rejects.toThrow(/CONTROL_NOT_RENDERED/);
    });
});

describe('recording is proven through rendered state, not a dead attribute', () => {
    it('Private warm cache waits for the recorder after the accepted Start before beginning the pinned save hold', async () => {
        renderState('ready');
        await startBenchmarkRecording(page, 'private-cache-warm');
        expect(clicked).toEqual(['[data-testid="mic-start"]']);
        expect(document.querySelector(`[data-testid="${RECORDER_BAR}"]`)).toBeNull();
        const mounted = setTimeout(renderRecording, 25);
        try {
            await expectBenchmarkRecordingStarted(page, 'private-cache-warm');
            expect(asked).toContain(RECORDER_BAR);
            expect(clicked).toEqual(['[data-testid="mic-start"]']);
        } finally { clearTimeout(mounted); }
    });

    it('accepts the recorder bar + stop control and rejects a still-showing start control', async () => {
        renderRecording();
        await expectBenchmarkRecordingStarted(page, 'r1');
        expect(asked).toContain(RECORDER_BAR);
        expect(asked).toContain(RECORDER_STOP);
    });

    it('FALSIFICATION: the old start control still on screen is NOT a recording page', async () => {
        renderRecording();
        document.body.insertAdjacentHTML('beforeend', '<button data-testid="mic-start">c</button>');
        await expect(expectBenchmarkRecordingStarted(page, 'r1')).rejects.toThrow(/recording precondition failed/);
    });

    it('FALSIFICATION: a page with only the retired control never counts as recording', async () => {
        document.body.innerHTML = `<button data-testid="${RETIRED_COMBINED_CONTROL}" data-recording="true">c</button>`;
        await expect(expectBenchmarkRecordingStarted(page, 'r1')).rejects.toThrow(/recording precondition failed/);
        expect(clicked).toEqual([]);
    });

    it('stop clicks recorder-stop and requires the recorder to DISAPPEAR', async () => {
        renderRecording();
        // Stopping unmounts the recorder, which is why asserting an attribute on it cannot work.
        document.querySelector(`[data-testid="${RECORDER_STOP}"]`)!
            .addEventListener('click', () => { document.body.innerHTML = '<button data-testid="mic-start">c</button>'; });
        await stopBenchmarkRecording(page, 'r1', 5_000);
        expect(clicked).toContain(`[data-testid="${RECORDER_STOP}"]`);
        expect(document.querySelector(`[data-testid="${RECORDER_BAR}"]`)).toBeNull();
    });

    it('FALSIFICATION: a recorder that never disappears fails the stop assertion', async () => {
        renderRecording();
        await expect(stopBenchmarkRecording(page, 'r1', 5_000)).rejects.toThrow(/stop precondition failed/);
    });
});

/**
 * #1416 — NO SECOND TAKE. A cold setup press already started the recording, so the shared start helper
 * must refuse to press anything. A second press writes a SECOND session row, which corrupts exactly the
 * count the three-session retention proof exists to measure — on a paid Production run.
 */
describe('startBenchmarkRecording never starts a second take', () => {
    it('CASUALTY: with the recorder already up it presses nothing and succeeds', async () => {
        renderRecording();
        await expect(startBenchmarkRecording(page, 'cold-take')).resolves.toBeUndefined();
        expect(clicked, 'no control may be pressed while a take is running').toEqual([]);
    });

    it('still starts the take normally when nothing is recording', async () => {
        renderState('ready');
        await startBenchmarkRecording(page, 'warm-take');
        expect(clicked).toEqual([`[data-testid="mic-start"]`]);
    });

    it('END TO END: cold setup starts the take, and the start helper leaves it alone', async () => {
        renderState('download-required');
        const { recordingAlreadyStarted } = await preparePrivateModelIfPrompted(page, 5_000);
        expect(recordingAlreadyStarted).toBe(true);
        const pressesAfterSetup = clicked.length;
        await startBenchmarkRecording(page, 'cold-take');
        expect(clicked.length, 'exactly one press across setup AND start').toBe(pressesAfterSetup);
        expect(clicked).toHaveLength(1);
    });
});

describe('#1593 case2 bounded model readiness before a product-switch Start', () => {
    it('loading→ready waits for the actual enabled control and presses once', async () => {
        renderState('loading');
        const timer = setTimeout(() => renderState('ready'), 15);
        try {
            await startBenchmarkRecording(page, 'focus-points-session-switch-focus', 100);
            expect(clicked).toEqual(['[data-testid="mic-start"]']);
        } finally { clearTimeout(timer); }
    });

    it('a take that starts during model loading receives no second activation', async () => {
        renderState('loading');
        const timer = setTimeout(renderRecording, 15);
        try {
            await startBenchmarkRecording(page, 'loading-auto-start', 100);
            expect(clicked).toEqual([]);
        } finally { clearTimeout(timer); }
    });

    it('ready-but-disabled→recording during resume receives no second activation', async () => {
        renderState('loading');
        const ready = setTimeout(() => {
            renderState('ready');
            document.querySelector('button')!.setAttribute('disabled', '');
        }, 10);
        const running = setTimeout(renderRecording, 25);
        try {
            await startBenchmarkRecording(page, 'ready-resume-gap', 100);
            expect(clicked).toEqual([]);
        } finally { clearTimeout(ready); clearTimeout(running); }
    });

    it('persistent loading reaches a named bounded failure without any click', async () => {
        renderState('loading');
        await expect(startBenchmarkRecording(page, 'hung-loading', 20)).rejects.toThrow(/MODEL_READINESS_TIMEOUT.*20ms/);
        expect(clicked).toEqual([]);
    });

    it('lost observation is not mislabeled as a model timeout', async () => {
        renderState('loading');
        waitFailure = new Error('navigation context lost');
        await expect(startBenchmarkRecording(page, 'lost-observer', 20)).rejects.toThrow(/MODEL_READINESS_OBSERVATION_FAILED/);
        expect(clicked).toEqual([]);
    });

    it('unreadable settled status stays unqualified', async () => {
        renderState('loading');
        const timer = setTimeout(() => document.documentElement.removeAttribute('data-model-status'), 10);
        try {
            await expect(startBenchmarkRecording(page, 'missing-model-status', 100)).rejects.toThrow(/MODEL_READINESS_OBSERVATION_FAILED/);
            expect(clicked).toEqual([]);
        } finally { clearTimeout(timer); }
    });

    it('a replacement Start is never borrowed after the observed node detaches', async () => {
        renderState('ready');
        afterHandleCapture = () => renderState('ready');
        await expect(startBenchmarkRecording(page, 'detached-start')).rejects.toThrow(/original start control was detached/);
        expect(clicked).toEqual([]);
    });

    it('a requested longer model budget is capped at thirty seconds', async () => {
        renderState('loading');
        const timer = setTimeout(() => renderState('ready'), 10);
        try {
            await startBenchmarkRecording(page, 'bounded-budget', 999_999);
            expect(waitTimeouts[0]).toBe(30_000);
        } finally { clearTimeout(timer); }
    });

    it.each(['error', 'init-failed', 'idle', 'download-required'])('loading→%s is reported rather than silently retried', async (status) => {
        renderState('loading');
        const timer = setTimeout(() => renderState(status), 10);
        try {
            await expect(startBenchmarkRecording(page, 'terminal-model-state', 100)).rejects.toThrow(/MODEL_READINESS_FAILED/);
            expect(clicked).toEqual([]);
        } finally { clearTimeout(timer); }
    });

    it('waiting never bypasses explicit model-download consent', async () => {
        const previous = process.env.PRIVATE_SETUP_USER_CONSENT_REQUIRED;
        process.env.PRIVATE_SETUP_USER_CONSENT_REQUIRED = 'true';
        renderState('loading');
        const timer = setTimeout(() => renderState('download-required'), 10);
        try {
            await expect(startBenchmarkRecording(page, 'consent-boundary', 100)).rejects.toThrow(/MODEL_READINESS_FAILED/);
            expect(clicked).toEqual([]);
        } finally {
            clearTimeout(timer);
            if (previous === undefined) delete process.env.PRIVATE_SETUP_USER_CONSENT_REQUIRED;
            else process.env.PRIVATE_SETUP_USER_CONSENT_REQUIRED = previous;
        }
    });
});

describe('#1667 review: pinned readiness action uses real human-reflex timing and bounded capture', () => {
    // Exercise the actual wrapper against real class prototypes, rather than merely mocking its delay getter.
    class ReflexLocator {
        constructor(readonly base: FakeLocator) {}
        count() { return this.base.count(); }
        click() { return this.base.click(); }
        elementHandle() { return this.base.elementHandle(); }
    }
    class ReflexKeyboard { async press() { /* not used by this helper */ } }
    const reflexPage = {
        ...page,
        locator: (selector: string) => new ReflexLocator(locatorFor(selector)),
        getByTestId: (id: string) => new ReflexLocator(locatorFor(`[data-testid="${id}"]`)),
        keyboard: new ReflexKeyboard(),
    } as unknown as typeof page;

    it.each([500, 1000] as const)('actual applyHumanReflex(%i) delays the pinned Start exactly once', async (ms) => {
        vi.useFakeTimers();
        const release = applyHumanReflex(reflexPage, ms);
        renderState('ready');
        try {
            const pending = startBenchmarkRecording(reflexPage, 'integrated-reflex');
            await vi.advanceTimersByTimeAsync(ms - 1);
            expect(clicked).toEqual([]);
            await vi.advanceTimersByTimeAsync(1);
            await pending;
            expect(clicked).toEqual(['[data-testid="mic-start"]']);
            expect(vi.getTimerCount()).toBe(0);
        } finally { release(); vi.useRealTimers(); }
    });

    it('a replacement between readiness and the old locator lookup cannot become the pinned target', async () => {
        renderState('ready');
        afterReadinessObservation = () => renderState('ready');
        await expect(startBenchmarkRecording(page, 'replace-before-capture')).rejects.toThrow(/original start control was detached/);
        expect(clicked).toEqual([]);
        expect(locatorHandleBudgets).toEqual([]);
    });

    it('removal before capture never invokes the 90s default locator wait', async () => {
        vi.useFakeTimers();
        renderState('ready');
        simulateMissingHandleWait = true;
        afterReadinessObservation = () => { document.body.innerHTML = ''; };
        let settled = false;
        const pending = startBenchmarkRecording(page, 'remove-before-capture').catch(() => { settled = true; });
        try {
            await vi.advanceTimersByTimeAsync(8_001);
            expect(settled).toBe(true);
            expect(locatorHandleBudgets).toEqual([]);
            expect(clicked).toEqual([]);
        } finally {
            await vi.advanceTimersByTimeAsync(90_001);
            await pending;
            vi.useRealTimers();
        }
    });

    it('identity remains pinned while the actual human-reflex delay is in progress', async () => {
        vi.useFakeTimers();
        const release = applyHumanReflex(reflexPage, 500);
        renderState('ready');
        const outcome = startBenchmarkRecording(reflexPage, 'replace-during-reflex').then(() => null, (error: Error) => error);
        setTimeout(() => renderState('ready'), 250);
        try {
            await vi.advanceTimersByTimeAsync(500);
            expect((await outcome)?.message).toMatch(/original start control was detached/);
            expect(clicked).toEqual([]);
        } finally { release(); vi.useRealTimers(); }
    });

    it('auto-resume during the actual human-reflex delay receives no second activation', async () => {
        vi.useFakeTimers();
        const release = applyHumanReflex(reflexPage, 500);
        renderState('ready');
        const pending = startBenchmarkRecording(reflexPage, 'resume-during-reflex');
        setTimeout(renderRecording, 250);
        try {
            await vi.advanceTimersByTimeAsync(500);
            await pending;
            expect(clicked).toEqual([]);
        } finally { release(); vi.useRealTimers(); }
    });

    it('the same DOM node changing from Start to Retry during the reflex is never silently activated', async () => {
        vi.useFakeTimers();
        const release = applyHumanReflex(reflexPage, 500);
        renderState('ready');
        const outcome = startBenchmarkRecording(reflexPage, 'changed-action-during-reflex').then(() => null, (error: Error) => error);
        setTimeout(() => document.querySelector('button')!.setAttribute('data-testid', 'mic-retry'), 250);
        try {
            await vi.advanceTimersByTimeAsync(500);
            expect((await outcome)?.message).toMatch(/changed identity before activation/);
            expect(clicked).toEqual([]);
        } finally { release(); vi.useRealTimers(); }
    });

    it('readiness and reflex time consume the same eight-second control budget', async () => {
        vi.useFakeTimers();
        const release = applyHumanReflex(reflexPage, 500);
        renderState('ready');
        afterReadinessObservation = () => { vi.advanceTimersByTime(7_800); };
        const outcome = startBenchmarkRecording(reflexPage, 'total-control-budget').then(() => null, (error: Error) => error);
        try {
            await vi.advanceTimersByTimeAsync(8_500);
            expect((await outcome)?.message).toMatch(/Start control budget expired/);
            expect(clicked).toEqual([]);
        } finally { release(); vi.useRealTimers(); }
    });

    it('Start changing to disabled then Retry during actionability cannot activate the new action', async () => {
        renderState('ready');
        const productAction = vi.fn();
        document.querySelector('button')!.addEventListener('click', productAction);
        beforePinnedClick = (element) => {
            element.setAttribute('disabled', '');
            setTimeout(() => {
                element.setAttribute('data-testid', 'mic-retry');
                element.removeAttribute('disabled');
            }, 10);
        };
        await expect(startBenchmarkRecording(page, 'changed-during-actionability')).rejects.toThrow(/identity.*activation/);
        expect(clicked).toEqual([]);
        expect(productAction).not.toHaveBeenCalled();
        // A failed attempt must remove its guard rather than blocking a later deliberate user action.
        const retry = document.querySelector('button')!;
        expect(retry.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }))).toBe(true);
        expect(productAction).toHaveBeenCalledOnce();
    });

    it('a valid native Start can change its own button state after activation without false rejection', async () => {
        renderState('ready');
        const button = document.querySelector('button')!;
        const productAction = vi.fn(() => {
            button.setAttribute('disabled', '');
            button.setAttribute('data-testid', 'mic-retry');
        });
        button.addEventListener('click', productAction);
        await startBenchmarkRecording(page, 'valid-activation-state-change');
        expect(productAction).toHaveBeenCalledOnce();
        expect(clicked).toEqual(['[data-testid="mic-start"]']);
    });

    it('an identity excursion during actionability stays invalid even if it returns to Start before click', async () => {
        renderState('ready');
        beforePinnedClick = (element) => {
            element.setAttribute('disabled', '');
            element.setAttribute('data-testid', 'mic-retry');
            setTimeout(() => {
                element.setAttribute('data-testid', 'mic-start');
                element.removeAttribute('disabled');
            }, 10);
        };
        await expect(startBenchmarkRecording(page, 'identity-excursion')).rejects.toThrow(/identity.*activation/);
        expect(clicked).toEqual([]);
    });

    it('an actionability timeout removes the guard without invoking product handlers', async () => {
        vi.useFakeTimers();
        renderState('ready');
        beforePinnedClick = (element) => { element.setAttribute('disabled', ''); };
        const outcome = startBenchmarkRecording(page, 'activation-timeout').then(() => null, (error: Error) => error);
        try {
            await vi.advanceTimersByTimeAsync(8_001);
            expect((await outcome)?.message).toMatch(/actionability timed out/);
            const button = document.querySelector('button')!;
            button.removeAttribute('disabled');
            expect(button.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }))).toBe(true);
            expect(clicked).toEqual([]);
        } finally { vi.useRealTimers(); }
    });

    it.each([false, true])('duplicate Start controls fail strictness even if the second is hidden=%s', async (hidden) => {
        renderState('ready');
        const duplicate = document.querySelector('button')!.cloneNode(true) as HTMLButtonElement;
        duplicate.hidden = hidden;
        document.body.append(duplicate);
        await expect(startBenchmarkRecording(page, 'duplicate-at-readiness')).rejects.toThrow(/START_CONTROL_NOT_UNIQUE/);
        expect(clicked).toEqual([]);
    });

    it('a duplicate added during the actual reflex cannot produce a passing pinned Start', async () => {
        vi.useFakeTimers();
        const release = applyHumanReflex(reflexPage, 500);
        renderState('ready');
        const outcome = startBenchmarkRecording(reflexPage, 'duplicate-during-reflex').then(() => null, (error: Error) => error);
        setTimeout(() => document.body.append(document.querySelector('button')!.cloneNode(true)), 250);
        try {
            await vi.advanceTimersByTimeAsync(500);
            expect((await outcome)?.message).toMatch(/identity.*activation/);
            expect(clicked).toEqual([]);
        } finally { release(); vi.useRealTimers(); }
    });

    it('a duplicate added after the final identity read is rejected at actual activation', async () => {
        renderState('ready');
        beforePinnedClick = (element) => { element.after(element.cloneNode(true)); };
        await expect(startBenchmarkRecording(page, 'duplicate-at-activation')).rejects.toThrow(/identity.*activation/);
        expect(clicked).toEqual([]);
    });
});

/**
 * #1519 P1 (Codex + PM RETURN on 85d30695) — THE HELPER BEING RIGHT IS NOT THE CALLERS BEING RIGHT.
 *
 * Every test above executes the helpers, because the question there is whether a control EXISTS in the
 * state under test, and a source scan cannot answer that (see this file's header). The question here is
 * different and genuinely structural: do the cold-setup consumers DELEGATE their start to the helper, or
 * do they resolve and press a control themselves? That is a property of the source, so the source is the
 * right instrument — the same reasoning as #1518's stale-behaviour guard.
 *
 * It matters because setup may return with the take already running. A caller that then demands a
 * ready-state control fails on a healthy cold account, and one that presses anyway writes a SECOND
 * session row — corrupting exactly the count the three-session retention proof exists to measure, on a
 * paid Production run.
 *
 * SCOPE IS DERIVED, NOT LISTED: every spec that imports `preparePrivateModelIfPrompted` is a consumer of
 * cold setup, so a consumer added later is covered without anyone remembering to add it here.
 *
 * KNOWN EXCLUSION, stated rather than silently skipped: `tester-b-private-native-stt.live.spec.ts` still
 * presses the retired combined control, as do the two analytics specs. That was declared out of scope by
 * the change under test and is tracked separately; it is excluded here by name so the gap stays visible
 * instead of being hidden by a guard that quietly passes.
 */
describe('#1519 Codex P1 on 1e5420e8: the pre-start mode check knows the cold press may be the take', () => {
    // `assertPreStartMode` demanded READY|IDLE unconditionally. Both production proofs call it right
    // after `preparePrivateModelIfPrompted`, which on a cold account returns with the take RECORDING —
    // so the proof polled for 15 s and failed before ever reaching the recording-aware start.
    const runtimeFor = (preferred: string) => {
        (window as unknown as { __SPEECH_RUNTIME_DEBUG__?: () => unknown }).__SPEECH_RUNTIME_DEBUG__ =
            () => ({ controllerPreferredMode: preferred, policy: { preferredMode: preferred } });
    };
    const at = (runtimeState: string, preferred = 'private') => {
        document.documentElement.setAttribute('data-runtime-state', runtimeState);
        runtimeFor(preferred);
    };

    it('CASUALTY: after a cold press that started the take, the running take passes the mode check', async () => {
        at('RECORDING');
        await expect(assertPreStartMode(page, 'private', { takeAlreadyRunning: true })).resolves.toBeUndefined();
    });

    it('END TO END: the setup result is what tells the check a take is running', async () => {
        renderState('download-required');
        document.documentElement.setAttribute('data-runtime-state', 'READY');
        runtimeFor('private');
        const setup = await preparePrivateModelIfPrompted(page, 5_000);
        document.documentElement.setAttribute('data-runtime-state', 'RECORDING');
        expect(setup.recordingAlreadyStarted).toBe(true);
        await expect(assertPreStartMode(page, 'private', { takeAlreadyRunning: setup.recordingAlreadyStarted })).resolves.toBeUndefined();
    });

    it('CONTROL: with no take running, only READY or IDLE is a pre-start state', async () => {
        at('READY');
        await expect(assertPreStartMode(page, 'private')).resolves.toBeUndefined();
        at('RECORDING');
        await expect(assertPreStartMode(page, 'private')).rejects.toThrow(/PRE_START_MODE_STATE failed/);
    });

    it('FALSIFICATION: a take that setup claims but the runtime does not show is refused', async () => {
        at('READY');
        await expect(assertPreStartMode(page, 'private', { takeAlreadyRunning: true })).rejects.toThrow(/PRE_START_MODE_STATE failed/);
    });

    it('FALSIFICATION: the mode is still enforced while the take runs', async () => {
        at('RECORDING', 'native');
        await expect(assertPreStartMode(page, 'private', { takeAlreadyRunning: true })).rejects.toThrow(/PRE_START_MODE_STATE failed/);
    });
});

describe('#1519 every cold-setup consumer delegates its start to the recording-aware helper', () => {
    const repoRoot = resolve(__dirname, '..', '..');
    const EXCLUDED = ['tester-b-private-native-stt.live.spec.ts'];

    const consumers = readdirSync(resolve(repoRoot, 'tests/live'))
        .filter((f) => f.endsWith('.spec.ts'))
        .filter((f) => !EXCLUDED.includes(f))
        .map((f) => ({ file: f, src: readFileSync(resolve(repoRoot, 'tests/live', f), 'utf8') }))
        .filter(({ src }) => src.includes('preparePrivateModelIfPrompted'));

    it('the scope actually resolved (an empty sweep would make every assertion below vacuous)', () => {
        expect(consumers.length).toBeGreaterThanOrEqual(6);
        expect(consumers.map((c) => c.file)).toContain('three-session-retention-proof.live.spec.ts');
        expect(consumers.map((c) => c.file)).toContain('benchmark-cpu.live.spec.ts');
        expect(consumers.map((c) => c.file)).toContain('private-recording-proof.live.spec.ts');
    });

    it('CASUALTY: none of them presses the retired combined control', () => {
        // FORBID THE CALL, PERMIT THE MENTION. A substring guard fails on the comments that explain WHY
        // the control is retired — which is how a guard teaches its next reader to delete the
        // explanation instead of the defect (Consultant, #1518). So this matches the SELECTOR FORMS a
        // press actually goes through, and says nothing about prose.
        const selectorForms = [
            new RegExp(`getByTestId\\(\\s*['"\`]${RETIRED_COMBINED_CONTROL}['"\`]`),
            new RegExp(`data-testid=\\\\?["']${RETIRED_COMBINED_CONTROL}`),
            new RegExp(`locator\\([^)]*${RETIRED_COMBINED_CONTROL}`),
        ];
        for (const { file, src } of consumers) {
            for (const form of selectorForms) {
                expect(form.test(src), `${file} selects ${RETIRED_COMBINED_CONTROL}, which renders on no viewport`).toBe(false);
            }
        }
    });

    it('the mention/press distinction holds in both directions', () => {
        // A doc comment naming the retired control passes; either press form fails. Without this, the
        // guard above could be satisfied by a regex that matches nothing at all.
        const pressForms = [
            `await page.getByTestId('${RETIRED_COMBINED_CONTROL}').click();`,
            `page.locator('[data-testid="${RETIRED_COMBINED_CONTROL}"]').first().click();`,
        ];
        const mention = `// ${RETIRED_COMBINED_CONTROL} is the retired combined toggle and renders nowhere.`;
        const forms = [
            new RegExp(`getByTestId\\(\\s*['"\`]${RETIRED_COMBINED_CONTROL}['"\`]`),
            new RegExp(`data-testid=\\\\?["']${RETIRED_COMBINED_CONTROL}`),
            new RegExp(`locator\\([^)]*${RETIRED_COMBINED_CONTROL}`),
        ];
        for (const press of pressForms) {
            expect(forms.some((f) => f.test(press)), `a press must be caught: ${press}`).toBe(true);
        }
        expect(forms.some((f) => f.test(mention)), 'a doc mention must be permitted').toBe(false);
    });

    it('CASUALTY: none of them resolves and clicks its own start control after setup', () => {
        // The exact shape that fails on a cold account: ask for the `ready` control, then click it.
        const selfResolvedStart = /expectMicControlForState\(\s*page\s*,\s*'ready'\s*\)/;
        for (const { file, src } of consumers) {
            expect(selfResolvedStart.test(src), `${file} must start through startBenchmarkRecording`).toBe(false);
        }
    });

    it('CASUALTY (Codex P1 on 1e5420e8): a pre-start check after setup is told whether the take is running', () => {
        const bareCheck = /assertPreStartMode\(\s*page\s*,\s*'private'\s*\)/;
        const checked = consumers.filter(({ src }) => src.includes('assertPreStartMode('));
        expect(checked.map((c) => c.file)).toContain('three-session-retention-proof.live.spec.ts');
        expect(checked.map((c) => c.file)).toContain('private-recording-proof.live.spec.ts');
        for (const { file, src } of checked) {
            expect(bareCheck.test(src), `${file} checks pre-start state after a cold setup without passing the setup result`).toBe(false);
        }
    });

    it('every consumer that starts a take does so through the helper', () => {
        for (const { file, src } of consumers) {
            const startsATake = src.includes('expectBenchmarkRecordingStarted') || src.includes('stopBenchmarkRecording');
            if (!startsATake) continue;
            expect(src, `${file} starts a take, so it must call startBenchmarkRecording`)
                .toContain('startBenchmarkRecording(');
        }
    });
});

describe('#1916 review hold (Sam): the caller\'s consent readback runs inside the activation path, immediately before the click', () => {
    /** Capture-phase click listeners currently installed on the document: the ordinary Start's event-time guard. */
    const installed = new Set<EventListenerOrEventListenerObject>();
    // applyHumanReflex patches real class prototypes (as Playwright's are), so install it through classes like #1667's.
    // The activation calls below use the ordinary fake page: the helpers' pinned-handle clicks are not wrapped, and the
    // reflex they take is the explicit one they read from activeHumanReflexMs().
    class ConsentReflexLocator {
        constructor(readonly base: FakeLocator) {}
        click() { return this.base.click(); }
    }
    class ConsentReflexKeyboard { async press() { /* not used */ } }
    const reflexInstallPage = {
        ...page,
        locator: (selector: string) => new ConsentReflexLocator(locatorFor(selector)),
        keyboard: new ConsentReflexKeyboard(),
    } as unknown as typeof page;
    afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
    const realAdd = document.addEventListener.bind(document);
    const realRemove = document.removeEventListener.bind(document);
    beforeEach(() => {
        installed.clear();
        vi.spyOn(document, 'addEventListener').mockImplementation((type: string, fn: EventListenerOrEventListenerObject, opt?: boolean | AddEventListenerOptions) => {
            if (type === 'click' && opt === true) installed.add(fn);
            realAdd(type, fn, opt);
        });
        vi.spyOn(document, 'removeEventListener').mockImplementation((type: string, fn: EventListenerOrEventListenerObject, opt?: boolean | EventListenerOptions) => {
            if (type === 'click' && opt === true) installed.delete(fn);
            realRemove(type, fn, opt);
        });
    });
    const WITHDRAWN = new Error('HOLD practice consent: readback_differs');
    /** A readback that records what had already happened when it ran, and refuses once the choice is withdrawn. */
    const readback = (state: { choice: 'yes' | 'withdrawn' }, seen: Array<{ clicks: number; guards: number; status: string | null }>) =>
        async () => {
            seen.push({ clicks: clicked.length, guards: installed.size, status: document.documentElement.getAttribute('data-model-status') });
            if (state.choice === 'withdrawn') throw WITHDRAWN;
        };

    it('ordinary Start: the readback runs after the reflex pause and with the click guard armed, then the click follows', async () => {
        const release = applyHumanReflex(reflexInstallPage, 500);
        vi.useFakeTimers();
        renderState('ready');
        const seen: Array<{ clicks: number; guards: number; status: string | null }> = [];
        try {
            const pending = startBenchmarkRecording(page, 'ordinary-consent', undefined, { beforeClick: readback({ choice: 'yes' }, seen) });
            await vi.advanceTimersByTimeAsync(499);
            expect(seen).toEqual([]); // still inside the reflex pause: no readback yet
            await vi.advanceTimersByTimeAsync(1);
            await pending;
            expect(seen).toEqual([{ clicks: 0, guards: 1, status: 'ready' }]);
            expect(clicked).toEqual(['[data-testid="mic-start"]']);
            expect(installed.size).toBe(0);
        } finally { release(); vi.useRealTimers(); }
    });

    it('ordinary Start: consent withdrawn during setup (the reflex pause) → zero clicks, guard removed, the HOLD propagates unchanged', async () => {
        const release = applyHumanReflex(reflexInstallPage, 500);
        vi.useFakeTimers();
        renderState('ready');
        const state: { choice: 'yes' | 'withdrawn' } = { choice: 'yes' };
        const seen: Array<{ clicks: number; guards: number; status: string | null }> = [];
        try {
            const outcome = startBenchmarkRecording(page, 'withdrawn-during-setup', undefined, { beforeClick: readback(state, seen) })
                .then(() => null, (error: unknown) => error);
            setTimeout(() => { state.choice = 'withdrawn'; }, 250);
            await vi.advanceTimersByTimeAsync(500);
            expect(await outcome).toBe(WITHDRAWN); // the caller's own error object, never wrapped as a start failure
            expect(seen).toHaveLength(1);
            expect(clicked).toEqual([]);
            expect(installed.size).toBe(0);
            expect(document.querySelector('[data-testid="mic-start"]')).not.toBeNull(); // nothing was started
        } finally { release(); vi.useRealTimers(); }
    });

    it('ordinary Start: a slow but successful readback does not spend the control budget (Codex on ab89d68)', async () => {
        const release = applyHumanReflex(reflexInstallPage, 500);
        vi.useFakeTimers();
        renderState('ready');
        const seen: Array<{ clicks: number; guards: number; status: string | null }> = [];
        try {
            // A server read slower than the whole 8 s control budget, after the reflex pause has already used part of it.
            const slow = async () => { await readback({ choice: 'yes' }, seen)(); await new Promise((resolve) => setTimeout(resolve, 9_000)); };
            const outcome = startBenchmarkRecording(page, 'slow-readback', undefined, { beforeClick: slow }).then(() => null, (error: Error) => error);
            await vi.advanceTimersByTimeAsync(9_600);
            expect(await outcome).toBeNull();
            expect(seen).toEqual([{ clicks: 0, guards: 1, status: 'ready' }]);
            expect(clicked).toEqual(['[data-testid="mic-start"]']);
            expect(installed.size).toBe(0);
        } finally { release(); vi.useRealTimers(); }
    });

    it('ordinary Start: a slow refusal (longer than the whole control budget) → zero clicks, guard removed, the HOLD propagates unchanged', async () => {
        const release = applyHumanReflex(reflexInstallPage, 500);
        vi.useFakeTimers();
        renderState('ready');
        const seen: Array<{ clicks: number; guards: number; status: string | null }> = [];
        try {
            // The server read takes 9 s, then reports the choice withdrawn: the refusal, not a budget timeout, decides.
            const slowRefusal = async () => {
                await new Promise((resolve) => setTimeout(resolve, 9_000));
                await readback({ choice: 'withdrawn' }, seen)();
            };
            const outcome = startBenchmarkRecording(page, 'slow-refusal', undefined, { beforeClick: slowRefusal })
                .then(() => null, (error: unknown) => error);
            await vi.advanceTimersByTimeAsync(9_600);
            expect(await outcome).toBe(WITHDRAWN); // the caller's own error object, never wrapped as a start failure
            expect(seen).toEqual([{ clicks: 0, guards: 1, status: 'ready' }]);
            expect(clicked).toEqual([]);
            expect(installed.size).toBe(0);
            expect(document.querySelector('[data-testid="mic-start"]')).not.toBeNull(); // nothing was started
        } finally { release(); vi.useRealTimers(); }
    });

    it('ordinary Start: a control already out of time still fails with a readback in place → the readback runs, zero clicks, budget expired', async () => {
        const release = applyHumanReflex(reflexInstallPage, 500);
        vi.useFakeTimers();
        renderState('ready');
        // Readiness takes 7.8 s and the reflex 0.5 s: the 8 s control budget is gone before the readback starts. The
        // readback's own time is added back, but only that: nothing restores the time already spent.
        afterReadinessObservation = () => { vi.advanceTimersByTime(7_800); };
        const seen: Array<{ clicks: number; guards: number; status: string | null }> = [];
        try {
            const outcome = startBenchmarkRecording(page, 'out-of-time-with-readback', undefined, { beforeClick: readback({ choice: 'yes' }, seen) })
                .then(() => null, (error: Error) => error);
            await vi.advanceTimersByTimeAsync(8_500);
            expect((await outcome)?.message).toMatch(/Start control budget expired/);
            expect(seen).toEqual([{ clicks: 0, guards: 1, status: 'ready' }]);
            expect(clicked).toEqual([]);
            expect(installed.size).toBe(0);
        } finally { release(); vi.useRealTimers(); }
    });

    it('ordinary Start after a model-readiness wait: the readback still comes after that wait, right before the click', async () => {
        renderState('loading');
        const seen: Array<{ clicks: number; guards: number; status: string | null }> = [];
        setTimeout(() => renderState('ready'), 20);
        await startBenchmarkRecording(page, 'after-loading', 1_000, { beforeClick: readback({ choice: 'yes' }, seen) });
        expect(seen).toEqual([{ clicks: 0, guards: 1, status: 'ready' }]);
        expect(clicked).toEqual(['[data-testid="mic-start"]']);
    });

    it('ordinary Start: a take already running is never read back or clicked', async () => {
        renderRecording();
        const seen: Array<{ clicks: number; guards: number; status: string | null }> = [];
        await startBenchmarkRecording(page, 'already-running', undefined, { beforeClick: readback({ choice: 'yes' }, seen) });
        expect(seen).toEqual([]);
        expect(clicked).toEqual([]);
    });

    it('cold Start: the readback runs after the CTA checks, scroll and reflex pause, then the one cold click follows', async () => {
        const release = applyHumanReflex(reflexInstallPage, 500);
        vi.useFakeTimers();
        renderState('download-required');
        const seen: Array<{ clicks: number; guards: number; status: string | null }> = [];
        try {
            const pending = preparePrivateModelIfPrompted(page, 5_000, { beforeClick: readback({ choice: 'yes' }, seen) });
            await vi.advanceTimersByTimeAsync(499);
            expect(seen).toEqual([]);
            await vi.advanceTimersByTimeAsync(1);
            await vi.advanceTimersByTimeAsync(1_000);
            await expect(pending).resolves.toEqual({ recordingAlreadyStarted: true });
            expect(seen).toEqual([{ clicks: 0, guards: 0, status: 'download-required' }]);
            expect(clicked).toEqual(['[data-testid="mic-download"]']);
        } finally { release(); vi.useRealTimers(); }
    });

    it('cold Start: consent withdrawn during setup → zero clicks, the model is not downloaded, the HOLD propagates unchanged', async () => {
        const release = applyHumanReflex(reflexInstallPage, 500);
        vi.useFakeTimers();
        renderState('download-required');
        const state: { choice: 'yes' | 'withdrawn' } = { choice: 'yes' };
        const seen: Array<{ clicks: number; guards: number; status: string | null }> = [];
        try {
            const outcome = preparePrivateModelIfPrompted(page, 5_000, { beforeClick: readback(state, seen) }).then(() => null, (error: unknown) => error);
            setTimeout(() => { state.choice = 'withdrawn'; }, 250);
            await vi.advanceTimersByTimeAsync(500);
            expect(await outcome).toBe(WITHDRAWN);
            expect(seen).toHaveLength(1);
            expect(clicked).toEqual([]);
            expect(document.documentElement.getAttribute('data-model-status')).toBe('download-required');
        } finally { release(); vi.useRealTimers(); }
    });

    it('cold Start: a CTA that changed during the reflex pause is never read back or clicked', async () => {
        const release = applyHumanReflex(reflexInstallPage, 500);
        vi.useFakeTimers();
        renderState('download-required');
        const seen: Array<{ clicks: number; guards: number; status: string | null }> = [];
        try {
            const outcome = preparePrivateModelIfPrompted(page, 5_000, { beforeClick: readback({ choice: 'yes' }, seen) }).then(() => null, (error: Error) => error);
            setTimeout(() => document.querySelector('button')!.setAttribute('disabled', ''), 250);
            await vi.advanceTimersByTimeAsync(500);
            expect((await outcome)?.message).toMatch(/CTA_CHANGED/);
            expect(seen).toEqual([]);
            expect(clicked).toEqual([]);
        } finally { release(); vi.useRealTimers(); }
    });

    it('cold Start: a CTA that changed during a slow readback is never clicked (re-checked after the readback)', async () => {
        renderState('download-required');
        const seen: Array<{ clicks: number; guards: number; status: string | null }> = [];
        const slow = async () => { await readback({ choice: 'yes' }, seen)(); document.querySelector('button')!.setAttribute('disabled', ''); };
        const outcome = await preparePrivateModelIfPrompted(page, 5_000, { beforeClick: slow }).then(() => null, (error: Error) => error);
        expect(outcome?.message).toMatch(/CTA_CHANGED/);
        expect(seen).toHaveLength(1);
        expect(clicked).toEqual([]);
    });

    it('cold Start: a warm cache presses nothing and reads nothing back (the ordinary Start reads back at its own click)', async () => {
        renderState('ready');
        const seen: Array<{ clicks: number; guards: number; status: string | null }> = [];
        await expect(preparePrivateModelIfPrompted(page, 5_000, { beforeClick: readback({ choice: 'yes' }, seen) }))
            .resolves.toEqual({ recordingAlreadyStarted: false });
        expect(seen).toEqual([]);
        expect(clicked).toEqual([]);
    });

    it('no hook: both helpers behave exactly as before (the cold CTA is a plain locator click, no pinned handle)', async () => {
        renderState('download-required');
        await expect(preparePrivateModelIfPrompted(page, 5_000)).resolves.toEqual({ recordingAlreadyStarted: true });
        expect(clicked).toEqual(['[data-testid="mic-download"]']);
        expect(locatorHandleBudgets).toEqual([]);
        clicked.length = 0;
        renderState('ready');
        await startBenchmarkRecording(page, 'no-hook');
        expect(clicked).toEqual(['[data-testid="mic-start"]']);
    });

    // #1835 (Sam, #1916 hold) for J5, J6 and J7: the capture-capable presses those journeys make directly (Retry, a Start or
    // cold Download outside the Start helpers, the take-over) go through ONE helper that reads consent back INSIDE the press.
    describe('pressCaptureControl: one direct press, the readback inside it, immediately before the click', () => {
        it('order: wait for the one enabled control → reflex pause → readback → click; returns the id it pressed', async () => {
            const release = applyHumanReflex(reflexInstallPage, 500);
            vi.useFakeTimers();
            renderState('ready');
            const seen: Array<{ clicks: number; guards: number; status: string | null }> = [];
            try {
                const pressed = pressCaptureControl(page, ['mic-start'], { beforeClick: readback({ choice: 'yes' }, seen) });
                await vi.advanceTimersByTimeAsync(499);
                expect(seen).toEqual([]); // still inside the reflex pause: no readback yet, nothing clicked
                expect(clicked).toEqual([]);
                await vi.advanceTimersByTimeAsync(1);
                expect(await pressed).toBe('mic-start');
                expect(seen).toEqual([{ clicks: 0, guards: 0, status: 'ready' }]);
                expect(clicked).toEqual(['[data-testid="mic-start"]']);
            } finally { release(); vi.useRealTimers(); }
        });

        it('slow SUCCESS: a readback longer than the click timeout and the wait still clicks exactly once', async () => {
            vi.useFakeTimers();
            renderState('ready');
            const seen: Array<{ clicks: number; guards: number; status: string | null }> = [];
            try {
                const slow = async () => { await readback({ choice: 'yes' }, seen)(); await new Promise((resolve) => setTimeout(resolve, 45_000)); };
                const outcome = pressCaptureControl(page, ['mic-start'], { beforeClick: slow, waitMs: 30_000, clickTimeoutMs: 30_000 })
                    .then((id) => id, (error: Error) => error);
                await vi.advanceTimersByTimeAsync(45_000);
                expect(await outcome).toBe('mic-start');
                expect(clicked).toEqual(['[data-testid="mic-start"]']);
            } finally { vi.useRealTimers(); }
        });

        it('slow REFUSAL: zero clicks, and the caller\'s own HOLD propagates unchanged (never wrapped)', async () => {
            vi.useFakeTimers();
            renderState('download-required');
            const state: { choice: 'yes' | 'withdrawn' } = { choice: 'yes' };
            const seen: Array<{ clicks: number; guards: number; status: string | null }> = [];
            try {
                const slow = async () => { await new Promise((resolve) => setTimeout(resolve, 45_000)); state.choice = 'withdrawn'; await readback(state, seen)(); };
                const outcome = pressCaptureControl(page, ['mic-download'], { beforeClick: slow }).then(() => null, (error: unknown) => error);
                await vi.advanceTimersByTimeAsync(45_000);
                expect(await outcome).toBe(WITHDRAWN);
                expect(seen).toHaveLength(1);
                expect(clicked).toEqual([]);
                expect(document.querySelector('[data-testid="mic-download"]')).not.toBeNull(); // nothing was started
            } finally { vi.useRealTimers(); }
        });

        it('OUT OF TIME: a control that never becomes the one enabled control fails, with no readback and no click', async () => {
            vi.useFakeTimers();
            renderState('loading'); // `mic-start` rendered but disabled
            const seen: Array<{ clicks: number; guards: number; status: string | null }> = [];
            try {
                const outcome = pressCaptureControl(page, ['mic-start'], { beforeClick: readback({ choice: 'yes' }, seen), waitMs: 1_000 })
                    .then(() => null, (error: Error) => error);
                await vi.advanceTimersByTimeAsync(1_010);
                expect((await outcome)?.message).toBe('the mic-start control was not the one enabled control within 1000 ms; nothing was pressed');
                expect(seen).toEqual([]);
                expect(clicked).toEqual([]);
            } finally { vi.useRealTimers(); }
        });

        it('a control that changed DURING the readback (disabled, replaced, or renamed) is never clicked', async () => {
            for (const change of [
                () => document.querySelector('button')!.setAttribute('disabled', ''),
                () => renderState('ready'), // a fresh node with the same id
                () => renderState('error'), // now Retry
            ]) {
                clicked.length = 0;
                renderState('ready');
                const seen: Array<{ clicks: number; guards: number; status: string | null }> = [];
                const changing = async () => { await readback({ choice: 'yes' }, seen)(); change(); };
                const outcome = await pressCaptureControl(page, ['mic-start'], { beforeClick: changing }).then(() => null, (error: Error) => error);
                expect(outcome?.message).toMatch(/^the mic-start control changed before activation .*; nothing was pressed$/);
                expect(seen).toHaveLength(1);
                expect(clicked).toEqual([]);
            }
        });

        it('a control that changed during the reflex pause is never read back or clicked', async () => {
            const release = applyHumanReflex(reflexInstallPage, 500);
            vi.useFakeTimers();
            renderState('ready');
            const seen: Array<{ clicks: number; guards: number; status: string | null }> = [];
            try {
                const outcome = pressCaptureControl(page, ['mic-start'], { beforeClick: readback({ choice: 'yes' }, seen) }).then(() => null, (error: Error) => error);
                setTimeout(() => document.querySelector('button')!.setAttribute('disabled', ''), 250);
                await vi.advanceTimersByTimeAsync(500);
                expect((await outcome)?.message).toMatch(/changed before activation/);
                expect(seen).toEqual([]);
                expect(clicked).toEqual([]);
            } finally { release(); vi.useRealTimers(); }
        });

        it('two visible capture controls: neither is pressed; a hidden duplicate does not count', async () => {
            vi.useFakeTimers();
            document.body.innerHTML = '<button data-testid="mic-start">a</button><button data-testid="mic-download">b</button>';
            const seen: Array<{ clicks: number; guards: number; status: string | null }> = [];
            try {
                const outcome = pressCaptureControl(page, ['mic-start', 'mic-download'], { beforeClick: readback({ choice: 'yes' }, seen), waitMs: 500 })
                    .then(() => null, (error: Error) => error);
                await vi.advanceTimersByTimeAsync(510);
                expect((await outcome)?.message).toMatch(/was not the one enabled control within 500 ms/);
                expect(seen).toEqual([]);
                expect(clicked).toEqual([]);
            } finally { vi.useRealTimers(); }
            const proto = HTMLElement.prototype as unknown as { checkVisibility?: () => boolean };
            proto.checkVisibility = function (this: HTMLElement) { return this.textContent !== 'hidden'; };
            try {
                document.body.innerHTML = '<button data-testid="mic-start">hidden</button><button data-testid="mic-download">b</button>';
                expect(await pressCaptureControl(page, ['mic-start', 'mic-download'], { beforeClick: readback({ choice: 'yes' }, seen) })).toBe('mic-download');
                expect(seen).toHaveLength(1);
                expect(clicked).toEqual(['[data-testid="mic-download"]']);
            } finally { delete proto.checkVisibility; }
        });

        it('either of two ids: presses whichever one is rendered (the take-over and the denied press)', async () => {
            renderState('download-required');
            expect(await pressCaptureControl(page, ['mic-start', 'mic-download'], { beforeClick: async () => undefined })).toBe('mic-download');
            expect(clicked).toEqual(['[data-testid="mic-download"]']);
        });

        it('no hook: one click, nothing read back', async () => {
            renderState('ready');
            expect(await pressCaptureControl(page, ['mic-start'])).toBe('mic-start');
            expect(clicked).toEqual(['[data-testid="mic-start"]']);
        });
    });

    /**
     * Per journey (the coordinator's ask): each capture-capable press J1, J5.b/c, J6 and J7 make, exactly as the journey calls it,
     * with the REAL consent gate over a server read that takes 45 s (longer than every press bound). Slow success clicks once
     * and records the row PASS; slow refusal (the saved choice changed while the read ran) clicks nothing and is the journey's
     * consent HOLD with the row FAIL; out of time (the control never becomes enabled) still fails, with nothing read back.
     * J5.a's cold Start and recovery presses have the same three cases in rwtPendingStartRecovery.test.ts.
     */
    describe('per journey: slow success, slow refusal and out of time through the real consent gate', () => {
        const OWNER = 'owner-1916';
        const SAVE_ON = { user_id: OWNER, transcript_save: true, ai_coaching: false, consent_version: 1 };
        const gateOver = (current: { row: Record<string, unknown>; reads: number }) => {
            const rows: Array<{ status: string; reason: string }> = [];
            const client: ChoiceClient = {
                from: () => ({
                    select: () => ({
                        eq: () => ({ maybeSingle: async () => {
                            current.reads += 1;
                            await new Promise((resolve) => setTimeout(resolve, 45_000));
                            return { data: current.row, error: null };
                        } }),
                        limit: async () => ({ data: [], error: null }),
                    }),
                }),
            } as unknown as ChoiceClient;
            const gate = captureConsentGate({ consent: { build: 'includes_1835', choice: CONSENT_MODES.save_on, mode: 'save_on' }, client,
                ownerId: OWNER, mode: 'save_on', record: (status, _d, e) => rows.push({ status, reason: e.reason }) });
            return { gate, rows };
        };
        type Press = (beforeClick: () => Promise<void>) => Promise<unknown>;
        const JOURNEY_PRESSES: Array<{ journey: string; state: string; selector: string; press: Press; timeoutCase: boolean }> = [
            { journey: 'J1, J5.b/c and J6 first take, cold: the model helper presses Download to start speaking', state: 'download-required',
                selector: '[data-testid="mic-download"]', press: (beforeClick) => preparePrivateModelIfPrompted(page, 900_000, { beforeClick }), timeoutCase: false },
            { journey: 'J1, J5.b/c and J6 first take, warm: the ordinary Start', state: 'ready',
                selector: '[data-testid="mic-start"]', press: (beforeClick) => startBenchmarkRecording(page, 'first-take', undefined, { beforeClick }), timeoutCase: false },
            { journey: 'J5.b/c return Start and second press; J6 same-browser tab', state: 'ready',
                selector: '[data-testid="mic-start"]', press: (beforeClick) => pressCaptureControl(page, ['mic-start'], { beforeClick }), timeoutCase: true },
            { journey: 'J6 other device, first press (the lease press)', state: 'download-required',
                selector: '[data-testid="mic-download"]', press: (beforeClick) => pressCaptureControl(page, ['mic-download'], { beforeClick, waitMs: 30_000, clickTimeoutMs: 30_000 }), timeoutCase: true },
            { journey: 'J6 take-over', state: 'ready',
                selector: '[data-testid="mic-start"]', press: (beforeClick) => pressCaptureControl(page, ['mic-start', 'mic-download'], { beforeClick }), timeoutCase: true },
            { journey: 'J7.a denied press', state: 'download-required',
                selector: '[data-testid="mic-download"]', press: (beforeClick) => pressCaptureControl(page, ['mic-download', 'mic-start'], { beforeClick }), timeoutCase: true },
            { journey: 'J7.b/c cold download', state: 'download-required',
                selector: '[data-testid="mic-download"]', press: (beforeClick) => pressCaptureControl(page, ['mic-download'], { beforeClick }), timeoutCase: true },
            { journey: 'J7.b/c Retry', state: 'error',
                selector: '[data-testid="mic-retry"]', press: (beforeClick) => pressCaptureControl(page, ['mic-retry'], { beforeClick }), timeoutCase: true },
            { journey: 'J7.b/c Start after Retry', state: 'ready',
                selector: '[data-testid="mic-start"]', press: (beforeClick) => pressCaptureControl(page, ['mic-start'], { beforeClick }), timeoutCase: true },
        ];

        for (const j of JOURNEY_PRESSES) {
            it(`${j.journey}: a slow successful readback clicks once and the row is PASS`, async () => {
                vi.useFakeTimers();
                renderState(j.state);
                const current = { row: { ...SAVE_ON } as Record<string, unknown>, reads: 0 };
                const { gate, rows } = gateOver(current);
                try {
                    const outcome = j.press(() => gate.confirm()).then(() => null, (error: Error) => error);
                    await vi.advanceTimersByTimeAsync(46_000);
                    expect(await outcome).toBeNull();
                    expect(current.reads).toBe(1);
                    expect(clicked).toEqual([j.selector]);
                    gate.recordPass();
                    expect(rows).toEqual([{ status: 'PASS', reason: 'choice_recorded' }]);
                } finally { vi.useRealTimers(); }
            });
            it(`${j.journey}: a slow refusal clicks nothing and stays the consent HOLD`, async () => {
                vi.useFakeTimers();
                renderState(j.state);
                const current = { row: { ...SAVE_ON } as Record<string, unknown>, reads: 0 };
                const { gate, rows } = gateOver(current);
                try {
                    const outcome = j.press(() => gate.confirm()).then(() => null, (error: Error) => error);
                    // The owner's saved choice changes while the 45 s read is in flight.
                    setTimeout(() => { current.row = { ...SAVE_ON, transcript_save: false }; }, 1_000);
                    await vi.advanceTimersByTimeAsync(46_000);
                    expect((await outcome)?.message).toBe('HOLD practice consent: readback_differs');
                    expect(clicked).toEqual([]);
                    expect(rows.map((r) => r.status)).not.toContain('PASS');
                    expect(() => gate.recordPass()).toThrow('HOLD practice consent: not_confirmed_before_capture');
                } finally { vi.useRealTimers(); }
            });
            if (j.timeoutCase) {
                it(`${j.journey}: out of time (never the one enabled control) still fails, with nothing read back`, async () => {
                    vi.useFakeTimers();
                    renderState(j.state);
                    document.querySelector('button')!.setAttribute('disabled', '');
                    const current = { row: { ...SAVE_ON } as Record<string, unknown>, reads: 0 };
                    const { gate } = gateOver(current);
                    try {
                        const outcome = j.press(() => gate.confirm()).then(() => null, (error: Error) => error);
                        await vi.advanceTimersByTimeAsync(61_000);
                        expect((await outcome)?.message).toMatch(/was not the one enabled control within (30000|60000) ms; nothing was pressed/);
                        expect(current.reads).toBe(0);
                        expect(clicked).toEqual([]);
                    } finally { vi.useRealTimers(); }
                });
            }
        }
    });
});
