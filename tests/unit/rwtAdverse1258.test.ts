// @vitest-environment node
/**
 * #1258 R3 (row 17) — the adverse microphone/model live spec's verdicts, each with the failing controls a real run could
 * produce, and the guards that keep the spec, the acceptance map and the product copy in step.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
    ADVERSE_SUITE, MIC_BLOCKED_COPY, MODEL_FAILED_STATES, NO_TAKE_SAVED_ROW, downloadFailureVerdict, micDeniedVerdict, recoveredTakeVerdict,
} from '../live/helpers/rwtAdverse';
import { MIC_RECOVERY_SAVED_ROW } from '../live/helpers/rwtMicRecovery';
import type { TabState } from '../live/helpers/rwtAbandonTakeover';
import {
    ADVERSE_DOWNLOAD_FAILS_SUITE, ADVERSE_MIC_DENIED_SUITE, ADVERSE_OFFLINE_SUITE, requiredAutomatedRows, requiredHumanObservations,
} from '../live/helpers/rwtAcceptance';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const src = (f: string) => readFileSync(path.join(ROOT, f), 'utf8');
const idle: TabState = { runtimeState: 'READY', recorderVisible: false, liveTracks: 0 };

describe('micDeniedVerdict — a blocked microphone is stated, and nothing records', () => {
    it('denial applied, stated, nothing recording → PASS', () => {
        expect(micDeniedVerdict({ deniedAtAcquisition: true, blockedCopyShown: true, tab: idle }).status).toBe('PASS');
    });
    it('the browser never applied the denial → HOLD, not PASS', () => {
        expect(micDeniedVerdict({ deniedAtAcquisition: false, blockedCopyShown: true, tab: idle }).status).toBe('HOLD');
    });
    it('not stated, a recording shown, or a live track → FAIL', () => {
        expect(micDeniedVerdict({ deniedAtAcquisition: true, blockedCopyShown: false, tab: idle }).status).toBe('FAIL');
        expect(micDeniedVerdict({ deniedAtAcquisition: true, blockedCopyShown: true, tab: { ...idle, recorderVisible: true } }).status).toBe('FAIL');
        expect(micDeniedVerdict({ deniedAtAcquisition: true, blockedCopyShown: true, tab: { ...idle, liveTracks: 1 } }).status).toBe('FAIL');
    });
    it('J7.a (2026-12-05): a refusal is the blocked SITE SETTING only when that setting reads denied', () => {
        const ok = { deniedAtAcquisition: true, blockedCopyShown: true, tab: idle };
        expect(micDeniedVerdict({ ...ok, siteSetting: 'denied' }).status).toBe('PASS');
        // NEGATIVE: a launch flag can refuse every acquisition whatever the site says; the refusal is then not the block.
        for (const siteSetting of ['prompt', 'granted', null]) {
            const v = micDeniedVerdict({ ...ok, siteSetting });
            expect(v.status).toBe('HOLD');
            expect(v.detail).toMatch(/did not read blocked/);
        }
        // Checked first: an unattributed refusal is never FAIL on the copy either.
        expect(micDeniedVerdict({ ...ok, blockedCopyShown: false, siteSetting: 'prompt' }).status).toBe('HOLD');
    });
});

describe('downloadFailureVerdict — failed, never ready, Retry, still Private', () => {
    const ok = { exercised: true, statuses: ['download-required', 'loading', 'error'], finalStatus: 'error', retryOffered: true, mode: 'private' };
    it('the honest failure → PASS (error and init-failed alike)', () => {
        expect(downloadFailureVerdict(ok).status).toBe('PASS');
        expect(downloadFailureVerdict({ ...ok, finalStatus: 'init-failed' }).status).toBe('PASS');
    });
    it('the fault never reached the download → HOLD', () => {
        expect(downloadFailureVerdict({ ...ok, exercised: false }).status).toBe('HOLD');
    });
    it('a false ready, a non-failed end state, no Retry, or a switch away from Private → FAIL', () => {
        expect(downloadFailureVerdict({ ...ok, statuses: ['loading', 'ready', 'error'] }).detail).toMatch(/claimed the model was ready/);
        expect(downloadFailureVerdict({ ...ok, finalStatus: 'loading' }).status).toBe('FAIL');
        expect(downloadFailureVerdict({ ...ok, retryOffered: false }).status).toBe('FAIL');
        expect(downloadFailureVerdict({ ...ok, mode: 'cloud' }).detail).toMatch(/left Private/);
    });
});

describe('recoveredTakeVerdict — removing the cause recovers by the person\'s own action', () => {
    it('recorded and saved one completed session → PASS', () => {
        expect(recoveredTakeVerdict({ recorded: true, savedId: 's1', savedStatus: 'completed' }).status).toBe('PASS');
    });
    it('no recording, no bound save, or not completed → FAIL', () => {
        expect(recoveredTakeVerdict({ recorded: false, savedId: null, savedStatus: null }).status).toBe('FAIL');
        expect(recoveredTakeVerdict({ recorded: true, savedId: null, savedStatus: null }).status).toBe('FAIL');
        expect(recoveredTakeVerdict({ recorded: true, savedId: 's1', savedStatus: 'failed' }).status).toBe('FAIL');
    });
});

describe('guards — the spec, the acceptance map and the product stay in step', () => {
    // #1593 cases 9–11: the journey lives in helpers/rwtAdverseJourney.ts and the variants in two spec files (mic denied needs
    // its own file-level browser and launch options). Every assertion below reads their union, so none is relaxed.
    const spec = ['tests/live/rwt-adverse-mic-model.live.spec.ts', 'tests/live/rwt-adverse-mic-denied.live.spec.ts',
        'tests/live/helpers/rwtAdverseJourney.ts'].map(src).join('\n');
    const written = `${spec}\n${src('tests/live/helpers/rwtDisposableAccount.ts')}`;

    it('the blocked copy and failed model states are the product\'s own', () => {
        // The live journey matches the blocked copy's opening; the product's copy keeps it verbatim and adds the how-to.
        expect(src('frontend/src/lib/micAccessErrors.ts')).toContain(`'${MIC_BLOCKED_COPY} `);
        expect(src('frontend/src/hooks/useSessionLifecycle.ts')).toContain('MIC_BLOCKED_MESSAGE');
        const card = src('frontend/src/components/session/MicCard.tsx');
        for (const state of MODEL_FAILED_STATES) expect(card).toContain(`privateModelStatus === '${state}'`);
        expect(card).toContain("modelError ? 'mic-retry'");
    });

    it('every suite is known, fully automated, and requires each row the spec writes plus its own cleanup', () => {
        for (const suite of [ADVERSE_MIC_DENIED_SUITE, ADVERSE_DOWNLOAD_FAILS_SUITE, ADVERSE_OFFLINE_SUITE]) {
            expect(suite.startsWith(`${ADVERSE_SUITE}-`)).toBe(true);
            expect(requiredHumanObservations({ suite } as never)).toEqual([]);
            const inv = requiredAutomatedRows(suite)!;
            expect(inv.required).toContain('run-owned cleanup');
            for (const step of inv.product) {
                // J7.a: the no-take row is written through its shared constant (rwtAdverse.ts), so the acceptance and the journey share one name.
                // J7.a same-page recovery: the saved-take row is written through its constant too (rwtMicRecovery.ts).
                const viaConstant = (step === NO_TAKE_SAVED_ROW && spec.includes('receipt.row(NO_TAKE_SAVED_ROW,'))
                    || (step === MIC_RECOVERY_SAVED_ROW && spec.includes('receipt.row(MIC_RECOVERY_SAVED_ROW,'))
                    // Audit Dec 23 (#7): the immediate-review row is written through its constant, in reopenRow, on every path.
                    || (spec.includes(`export const IMMEDIATE_REVIEW_ROW = "${step}";`) && spec.includes('receipt.row(IMMEDIATE_REVIEW_ROW,'));
                expect({ suite, step, written: written.includes(`'${step}'`) || viaConstant || step === 'coaching request budget' }).toEqual({ suite, step, written: true });
            }
        }
        expect(spec).toContain('new RwtReceipt(`${ADVERSE_SUITE}-${variant}`)');
    });

    it('only the model assets or the network are altered, and each fault is removed before recovery', () => {
        // Sam's ACCEPT of PM 731eb5c0: each injection's own outcome is retained (it is awaited as `injected`).
        expect(spec).toContain("injected = await context.route(MODEL_ASSETS, (route) => route.abort('failed')).then(() => true, () => false);");
        // Sam, 2026-11-15 (#1868): going offline runs inside `runBetweenFilesFault`, and its own outcome is retained there too.
        expect(spec).toContain('setOffline: (offline) => context.setOffline(offline).then(() => true, () => false),');
        expect(spec).toContain("if (variant === 'download-fails') await context.unroute(MODEL_ASSETS);");
        expect(spec).toContain('else await context.setOffline(false);');
        // J7.a (2026-12-05 probes): the denial and the allow both come from the SITE SETTING, on full Chromium with every
        // fake-UI flag removed (`=deny` refused even an allowed microphone; the plain flag granted a blocked one).
        expect(spec).toContain(".filter((a) => !a.startsWith('--use-fake-ui-for-media-stream'))");
        expect(spec).not.toContain("'--use-fake-ui-for-media-stream=deny'");
        const journey = src('tests/live/helpers/rwtAdverseJourney.ts');
        const deniedFrom = journey.indexOf("if (variant === 'mic-denied') {");
        const deniedBranch = journey.slice(deniedFrom, journey.indexOf('receipt.meta.samePageRecoveryReason', deniedFrom));
        expect(deniedFrom).toBeGreaterThan(0);
        // No second browser, page or sign-in, and no Playwright grant: the same page, through the site setting only.
        for (const text of [src('tests/live/rwt-adverse-mic-denied.live.spec.ts'), deniedBranch]) {
            expect(text).not.toMatch(/chromium\.launch|grantPermissions\(|permissions: \['microphone'\]|signInOn\(|allowedPage|newPage\(|\.reload\(/);
        }
        // The site-permission session sets only the W3C `microphone` descriptor. Blocking cannot allow; the one allow is a
        // separate helper called exactly once, in the mic-denied branch, after both denial rows and the recording forbid end.
        expect(journey).toContain("permission: { name: 'microphone' }, setting, origin, browserContextId: targetInfo.browserContextId,");
        const fn = (name: string) => journey.slice(journey.indexOf(`async function ${name}(`), journey.indexOf('\n}\n', journey.indexOf(`async function ${name}(`)));
        expect(fn('blockSiteMicrophone')).toContain("return site ? site.set('denied') : 'no-session';");
        expect(fn('blockSiteMicrophone')).not.toContain("'granted'");
        expect(fn('allowSiteMicrophone')).toContain("return site ? site.set('granted') : 'no-session';");
        // Sam (2026-12-05): a browser/permission setup error never throws into the journey; it is captured and the unapplied
        // setting then reads as HOLD (denial row: siteSetting; recovery: G2), never a product FAIL.
        const open = fn('openSitePermissionSession');
        expect(open).toMatch(/try \{[\s\S]*\} catch \(e\) \{\n\s*return \{ session: null, error: setupErrorName\(e\) \};/);
        expect(open).toContain('.then(() => null, (e: unknown) => setupErrorName(e))');
        expect(journey.match(/site\.set\('granted'\)/g)).toHaveLength(1);
        expect(journey.match(/await allowSiteMicrophone\(/g)).toHaveLength(1);
        const allow = deniedBranch.indexOf('const allowError = await allowSiteMicrophone(site);');
        expect(allow).toBeGreaterThan(deniedBranch.indexOf('receipt.row(NO_TAKE_SAVED_ROW,'));
        expect(allow).toBeGreaterThan(deniedBranch.indexOf("receipt.row('blocked microphone is stated truthfully',"));
        expect(allow).toBeGreaterThan(deniedBranch.indexOf('watch.setForbidRecording(false);'));
        expect(spec).not.toMatch(/route\.fulfill|addInitScript/);
    });
});
