// @vitest-environment node
/**
 * #1258 R3 (row 17) — the adverse microphone/model live spec's verdicts, each with the failing controls a real run could
 * produce, and the guards that keep the spec, the acceptance map and the product copy in step.
 */
import { readdirSync, readFileSync } from 'node:fs';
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
import { COACHING_OFF_LINK_ROW_J7B, coachingOffLinkVerdict, type PrivacyCardRead, privacyCardInPage, readPrivacyCard } from '../live/helpers/rwtCoachingOffLink';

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
                    || (spec.includes(`export const IMMEDIATE_REVIEW_ROW = "${step}";`) && spec.includes('receipt.row(IMMEDIATE_REVIEW_ROW,'))
                    // Audit Dec 24 (M2): the review-numbers row is written through its constant (rwtReviewNumbers.ts), in reopenRow, on every path.
                    || (src('tests/live/helpers/rwtReviewNumbers.ts').includes(`export const REVIEW_NUMBERS_ROW_J7 = "${step}";`) && spec.includes('receipt.row(REVIEW_NUMBERS_ROW_J7,'))
                    // Audit Dec 24 (M15): J7.b's coaching-off link row, through its constant (rwtCoachingOffLink.ts), in reopenRow.
                    || (src('tests/live/helpers/rwtCoachingOffLink.ts').includes(`export const COACHING_OFF_LINK_ROW_J7B = '${step}';`) && spec.includes('receipt.row(COACHING_OFF_LINK_ROW_J7B,'));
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

// Moved from tests/unit/rwtCoachingOffLink.test.ts (Dec 24, Vitest execution ceiling of 12 batches of 8): rwtCoachingOffLink.ts's helper contract runs this file, whose J7 guards name its row.
describe('rwtCoachingOffLink.ts (M15): the J7.b coaching-off link and Privacy & data', () => {
    const SAVED = { transcriptSave: true, aiCoaching: false };
    /** PrivacySettingsCard as a fake document: the card and its two Radix switches. */
    const doc = (o: { cards?: number; status?: string; save?: string; ai?: string; aiDisabled?: boolean; noAi?: boolean }) => {
        const sw = (checked: string, disabled: boolean) => ({ getAttribute: (n: string) => (n === 'aria-checked' ? checked : null), hasAttribute: (n: string) => n === 'disabled' && disabled });
        return {
            querySelectorAll: (sel: string) => (sel === '[data-testid="privacy-settings"]'
                ? Array.from({ length: o.cards ?? 1 }, () => ({ getAttribute: (n: string) => (n === 'data-status' ? o.status ?? 'known' : null) })) : []),
            querySelector: (sel: string) => (sel === '[data-testid="privacy-save-switch"]' ? sw(o.save ?? 'true', false)
                : sel === '[data-testid="privacy-ai-switch"]' && !o.noAi ? sw(o.ai ?? 'false', o.aiDisabled ?? false) : null),
        } as unknown as Pick<Document, 'querySelector' | 'querySelectorAll'>;
    };
    const card = (o: Parameters<typeof doc>[0] = {}, path = '/account'): PrivacyCardRead => privacyCardInPage(doc(o), { pathname: path });
    const LINK = 'Turn on AI coaching';

    describe('J7.b: the coaching-off link opens Privacy & data showing the saved choice (nightly audit Dec 24, M15)', () => {
        it('names the J7.b row and reads the card in the page', () => {
            expect(COACHING_OFF_LINK_ROW_J7B).toBe('the coaching-off link opens Privacy & data showing the saved choice');
            expect(card()).toEqual({ path: '/account', cards: 1, status: 'known', save: { checked: 'true', disabled: false }, ai: { checked: 'false', disabled: false } });
        });
        it("PASS on today's link: Account, saving on, coaching off and ready to turn on", () => {
            expect(coachingOffLinkVerdict({ link: LINK, pressed: true, card: card(), saved: SAVED })).toMatchObject({ status: 'PASS' });
        });
        it('fail-before: a link that lands nowhere (another page) FAILs', () => {
            expect(coachingOffLinkVerdict({ link: LINK, pressed: true, card: card({}, '/session'), saved: SAVED })).toMatchObject({ status: 'FAIL', reason: 'landed_elsewhere' });
        });
        it.each([
            ['no link on a Coaching No review', null, card(), 'link_missing'],
            ['the saving-off link while saving is on', 'Change in Privacy & data', card(), 'link_wrong_for_choice'],
            ['a switch showing coaching on', LINK, card({ ai: 'true' }), 'switch_not_saved_choice'],
            ['a switch showing saving off', LINK, card({ save: 'false' }), 'switch_not_saved_choice'],
            ['an AI switch that cannot be turned on', LINK, card({ aiDisabled: true }), 'ai_switch_unusable'],
            ['the card still loading', LINK, card({ status: 'loading' }), 'card_not_settled'],
            ['the card unavailable', LINK, card({ status: 'unavailable' }), 'card_not_settled'],
            ['no card', LINK, card({ cards: 0 }), 'card_not_once'],
            ['no AI switch', LINK, card({ noAi: true }), 'switch_missing'],
        ])('FAILs %s', (_n, link, read, reason) => {
            expect(coachingOffLinkVerdict({ link, pressed: true, card: read, saved: SAVED })).toMatchObject({ status: 'FAIL', reason });
        });
        it('the card is read by a function the browser can run: only its own source crosses to the page', async () => {
            // Playwright sends fn.toString(). An arrow naming an imported reader throws there, which held this row on every run.
            const g = globalThis as Record<string, unknown>;
            const inBrowser = { evaluate: async (fn: (d?: undefined) => unknown, arg: undefined) => {
                g.document = doc({}); g.location = { pathname: '/account' };
                try { return (new Function(`return (${fn.toString()})`)() as (d?: undefined) => unknown)(arg); } finally { delete g.document; delete g.location; }
            } };
            expect(await readPrivacyCard(inBrowser as never)).toEqual(card());
            await expect(inBrowser.evaluate(() => privacyCardInPage(), undefined)).rejects.toThrow(); // the old call
            const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? files(`${dir}/${e.name}`) : /\.ts$/.test(e.name) ? [`${dir}/${e.name}`] : []);
            expect(files('tests/live').filter((f) => /evaluate\(\(\)\s*=>\s*\w+InPage\(/.test(readFileSync(f, 'utf8')))).toEqual([]);
        });
        it('HOLDs on unread evidence', () => {
            expect(coachingOffLinkVerdict({ link: LINK, pressed: false, card: null, saved: SAVED }).reason).toBe('link_not_pressed');
            expect(coachingOffLinkVerdict({ link: LINK, pressed: true, card: null, saved: SAVED }).reason).toBe('card_unread');
            expect(coachingOffLinkVerdict({ link: LINK, pressed: true, card: card(), saved: null }).reason).toBe('choice_unread');
            expect(coachingOffLinkVerdict({ link: LINK, pressed: true, card: card(), saved: { transcriptSave: true, aiCoaching: true } }).reason).toBe('coaching_on');
        });
    });
});
