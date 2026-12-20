import { readdirSync } from 'node:fs';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { APPROVED_ORIGIN, RWT_ACCOUNT_PREFIX, newDisposableEmail, runOwnedIdentityFailures, signUpDisposableAccount } from '../live/helpers/rwtJourney';
import { HarnessParityTap } from '../live/helpers/rwtHarnessParity';
import { cleanupRunOwnedAccount, type StoppedTakeProof } from '../live/helpers/runOwnedCleanup';
import { trialGrantRow } from '../live/helpers/rwtTrialGrant';
import { captureConsentGate, settleFixedConsentOnPractice, type ChoiceClient } from '../live/helpers/rwtPracticeConsent';

type PrivateBenchmarkProof = 'cache' | 'longform';
const PROOF_STAGES = {"cache":["session","cold-model","cache-witness","cold-save","warm-ready","warm-save","warm-network"],"longform":["session","start","partial","save","timing","coverage"]} as const;
type PrivateBenchmarkStage = typeof PROOF_STAGES[PrivateBenchmarkProof][number];
const SHA = /^[a-f0-9]{40}$/;
const SAFE_DOMAIN = /^(?=.{1,253}$)[a-z0-9]+(?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9]+(?:[a-z0-9-]*[a-z0-9])?)+$/;

/** No standing account and no default activation: only a reviewed, exact-SHA dispatch can supply this acknowledgment. */
export function privateBenchmarkRelease(env: NodeJS.ProcessEnv = process.env): string {
    const release = env.EXPECT_RELEASE_SHA;
    if (!release || !SHA.test(release) || env.GITHUB_SHA !== release
        || env.GITHUB_REF !== 'refs/heads/main' || env.GITHUB_RUN_ATTEMPT !== '1'
        || env.GITHUB_ACTIONS !== 'true' || env.GITHUB_EVENT_NAME !== 'workflow_dispatch'
        || env.GITHUB_WORKFLOW_REF !== 'relativityE/speaksharp/.github/workflows/specialized-release-proofs.yml@refs/heads/main'
        || env.PRIVATE_BENCHMARK_WRITES_ACK !== 'PRIVATE-BENCHMARK-RUN-OWNED@' + release
        || env.BASE_URL?.replace(/\/$/, '') !== APPROVED_ORIGIN
        || !SAFE_DOMAIN.test(env.LIVE_TEST_EMAIL_DOMAIN ?? '')
        || !env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
        throw new Error('HOLD private benchmark: exact authorized run capability required');
    }
    return release;
}

async function requirePrivateBenchmarkSurface(page: Page, release: string): Promise<void> {
    const valid = await page.evaluate(({ expected, origin }) => {
        const w = window as typeof window & { __APP_RELEASE__?: string; __APP_RUNTIME_CONFIG__?: { testMode?: boolean } };
        return location.origin === origin && w.__APP_RELEASE__ === expected && w.__APP_RUNTIME_CONFIG__?.testMode !== true
            && !Object.keys(w).some(key => /^(?:__E2E|__MOCK|__MSW|__FORCE_TRANSFORMERS_JS__|TEST_MODE)/i.test(key));
    }, { expected: release, origin: APPROVED_ORIGIN });
    if (!valid) throw new Error('HOLD private benchmark: exact production surface not proven');
}

export interface PrivateBenchmarkAccount {
    admin: SupabaseClient;
    uid: string;
    release: string;
    assertSurface(): Promise<void>;
    markStage(stage: PrivateBenchmarkStage): void;
    beforeCapture(): Promise<void>;
    recordCapture(): void;
}

type PrivateBenchmarkBody = (account: PrivateBenchmarkAccount) => Promise<Record<string, unknown>>;
type WithPrivateBenchmarkAccount = (page: Page, proof: PrivateBenchmarkProof, body: PrivateBenchmarkBody) => Promise<void>;
const RECEIPTS = { cache: 'LIVE_PRIVATE_CACHE_EVIDENCE ', longform: 'PRIVATE_LONGFORM_TIMING_EVIDENCE ' } as const;

/** Playwright gives this teardown its own bounded timeout even when the test body has timed out. */
export const privateBenchmarkTest = test.extend<{ withPrivateBenchmarkAccount: WithPrivateBenchmarkAccount }>({
    withPrivateBenchmarkAccount: [async ({ page }, use, testInfo) => {
        let admin: SupabaseClient | undefined;
        let email = '';
        let uid = '';
        const parity = new HarnessParityTap();
        let receipt: { proof: PrivateBenchmarkProof; data: Record<string, unknown> } | undefined;
        try {
            await use(async (activePage, proof, body) => {
                if (activePage !== page || admin) throw new Error('HOLD private benchmark: account branch already used');
                const release = privateBenchmarkRelease();
                admin = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!,
                    { auth: { autoRefreshToken: false, persistSession: false } });
                const assertSurface = () => requirePrivateBenchmarkSurface(page, release);
                let stage = 'release';
                let substage: PrivateBenchmarkStage | 'unknown' = 'unknown';
                try {
                    await parity.attach(page.context());
                    await page.goto('/auth/signup');
                    await assertSurface();
                    stage = 'signup';
                    email = newDisposableEmail('private-' + proof);
                    const signupAt = Date.now();
                    uid = (await signUpDisposableAccount(page, email)).uid;
                    if ((await runOwnedIdentityFailures(admin as never, uid, email)).length !== 0) throw new Error('identity');
                    stage = 'trial';
                    const trial = await trialGrantRow({ row: () => undefined }, admin as never, uid, signupAt);
                    if (trial.status !== 'PASS') throw new Error('trial');
                    stage = 'consent';
                    await page.goto('/practice');
                    await assertSurface();
                    const mode = 'save_on' as const;
                    const choice = { client: admin as unknown as ChoiceClient, ownerId: uid, mode, record: () => undefined };
                    const consent = await settleFixedConsentOnPractice({ page, ...choice, migrationFiles: readdirSync('backend/supabase/migrations') });
                    const gate = captureConsentGate({ consent, ...choice });
                    stage = proof;
                    const data = await body({ admin, uid, release, assertSurface, markStage: (value) => {
                        substage = (PROOF_STAGES[proof] as readonly string[]).includes(value) ? value : 'unknown';
                    }, beforeCapture: async () => {
                        await assertSurface();
                        await gate.confirm();
                    }, recordCapture: () => gate.recordPass() });
                    stage = 'final-release';
                    await assertSurface();
                    receipt = { proof, data };
                } catch {
                    throw new Error(stage === proof ? `FAIL private benchmark: ${proof}/${substage}` : `HOLD private benchmark: ${stage}`);
                }
            });
        } finally {
            if (email && admin) {
                const cleanupAdmin = admin;
                await closeAndCleanPrivateBenchmark(page.context(), parity, async stoppedTakes => Boolean(await cleanupRunOwnedAccount({
                    admin: cleanupAdmin as never, capturedUid: uid, createdEmail: email, runOwnedPrefix: RWT_ACCOUNT_PREFIX, stoppedTakes,
                })));
            }
        }
        if (testInfo.status === 'passed') {
            if (!receipt || !email) throw new Error('HOLD private benchmark: receipt-unavailable');
            console.log(RECEIPTS[receipt.proof] + JSON.stringify(receipt.data));
        }
    }, { timeout: 150_000 }],
});

export async function closeAndCleanPrivateBenchmark(context: Pick<BrowserContext, 'close'>,
    parity: Pick<HarnessParityTap, 'ownedPagesClosedRow' | 'ownedPagesClosedAt' | 'unsettledSaves'>,
    cleanup: (stopped: StoppedTakeProof) => Promise<boolean>): Promise<void> {
    try {
        await parity.ownedPagesClosedRow({ row: () => undefined });
        await context.close();
        if (parity.ownedPagesClosedAt === null) throw new Error('unverified close');
    } catch {
        throw new Error('HOLD private benchmark: browser-close-unproven');
    }
    try {
        if (!(await cleanup({ writersClosedAt: () => parity.ownedPagesClosedAt, unsettledSaves: () => parity.unsettledSaves }))) {
            throw new Error('cleanup-readback');
        }
    } catch {
        throw new Error('HOLD private benchmark: zero-residue-unproven');
    }
}

/** Require the new completed Private row identified by this browser's own persisted marker. */
export async function readPrivateBenchmarkTake(page: Page, account: PrivateBenchmarkAccount, previousTakeId: string | null = null) {
    let takeId: string | null = null;
    await expect.poll(async () => {
        const candidate = await page.evaluate(() => {
            const html = document.documentElement;
            return html.getAttribute('data-session-persisted') === 'true' ? html.getAttribute('data-session-persisted-id') : null;
        });
        takeId = candidate;
        return candidate !== null && candidate !== previousTakeId && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(candidate);
    }, { timeout: 120_000, message: 'new persisted take marker' }).toBe(true);
    if (!takeId) throw new Error('persisted take identity missing');
    const saved = await account.admin.from('sessions').select('id, user_id, transcript, status, engine')
        .eq('id', takeId).eq('user_id', account.uid).single();
    const row = saved.data;
    if (saved.error || !row || row.id !== takeId || row.user_id !== account.uid || row.status !== 'completed'
        || row.engine !== 'private' || typeof row.transcript !== 'string' || !/\p{L}/u.test(row.transcript)) {
        throw new Error('completed Private transcript unavailable');
    }
    return { takeId, transcript: row.transcript as string };
}
