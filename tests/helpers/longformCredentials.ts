import { readdirSync } from 'node:fs';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Page } from '@playwright/test';
import { APPROVED_ORIGIN, RWT_ACCOUNT_PREFIX, newDisposableEmail, runOwnedIdentityFailures, signUpDisposableAccount } from '../live/helpers/rwtJourney';
import { cleanupRunOwnedAccount } from '../live/helpers/runOwnedCleanup';
import { trialGrantRow } from '../live/helpers/rwtTrialGrant';
import { captureConsentGate, settleFixedConsentOnPractice, type ChoiceClient } from '../live/helpers/rwtPracticeConsent';

type PrivateBenchmarkProof = 'cache' | 'longform';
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
    beforeCapture(): Promise<void>;
    recordCapture(): void;
}

/** Invoke the receipt producer only after browser shutdown and the vetted zero-residue readback. */
export async function withPrivateBenchmarkAccount<T>(page: Page, proof: PrivateBenchmarkProof,
    body: (account: PrivateBenchmarkAccount) => Promise<T>): Promise<T> {
    const release = privateBenchmarkRelease();
    const admin = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!,
        { auth: { autoRefreshToken: false, persistSession: false } });
    const assertSurface = () => requirePrivateBenchmarkSurface(page, release);
    let email = '';
    let uid = '';
    let stage = 'release';
    let failure: string | null = null;
    let cleanupFailure: string | null = null;
    let result!: T;
    try {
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
        const mode = 'save_on' as const; // The owner opts in to saved takes, not AI coaching.
        const choice = { client: admin as unknown as ChoiceClient, ownerId: uid, mode, record: () => undefined };
        const consent = await settleFixedConsentOnPractice({ page, ...choice, migrationFiles: readdirSync('backend/supabase/migrations') });
        const gate = captureConsentGate({ consent, ...choice });
        stage = proof;
        result = await body({ admin, uid, release, assertSurface, beforeCapture: async () => {
            await assertSurface();
            await gate.confirm();
        }, recordCapture: () => gate.recordPass() });
        stage = 'final-release';
        await assertSurface();
    } catch {
        failure = (stage === proof ? 'FAIL' : 'HOLD') + ' private benchmark: ' + stage;
    } finally {
        try {
            await page.context().close();
        } catch {
            cleanupFailure = 'browser-close-unproven';
        }
        if (!cleanupFailure && email) {
            try {
                if (!(await cleanupRunOwnedAccount({ admin: admin as never, capturedUid: uid, createdEmail: email, runOwnedPrefix: RWT_ACCOUNT_PREFIX }))) {
                    cleanupFailure = 'zero-residue-unproven';
                }
            } catch {
                cleanupFailure = 'zero-residue-unproven';
            }
        }
    }
    if (cleanupFailure) throw new Error(`${failure ?? 'HOLD private benchmark'}; ${cleanupFailure}`);
    if (failure) throw new Error(failure); // Never surface provider, browser or credential-bearing exceptions.
    return result;
}
