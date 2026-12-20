import type { Page } from '@playwright/test';
import { RENEW_RPC, requestInstance } from './rwtOneInstance';

type ProbePlan = {
    origin: string;
    owner: string;
    release: string;
    start: { path: '/rest/v1/rpc/check_usage_limit'; body: Record<string, never> };
    save: { path: '/rest/v1/rpc/create_session_and_update_usage'; body: Record<string, unknown> };
    coaching: { path: '/functions/v1/get-ai-suggestions'; body: Record<string, unknown>; requiresBoundProviderProbeGrant: true };
};

type Observation = { status: number; body: Record<string, unknown> };
type ExpiryObservations = { start: Observation | null; save: Observation | null; coaching: Observation | null };

/**
 * The page's own admitted app instance, from its next renewal the server answered true (one every 15 s), or null. The save and
 * coaching boundaries first refuse a caller that names no admitted instance, so without it neither answer is about the trial.
 */
export async function admittedInstance(page: Pick<Page, 'waitForResponse'>, timeout = 35_000): Promise<string | null> {
    const renewed = await page.waitForResponse(async (r) => RENEW_RPC.test(new URL(r.url()).pathname) && r.status() === 200
        && requestInstance(r.request().postData()) !== null && await r.json().catch(() => null) === true, { timeout }).catch(() => null);
    return renewed && requestInstance(renewed.request().postData());
}

/**
 * Return only closed refusal facts from an already admitted, verified and expired run-owned account.
 * The bearer token lives only in this browser, is used only with the exact Supabase project, and is never returned.
 * `appInstance` is the page's own admitted instance: the save and coaching calls name it, as the app's do, and are not sent without it.
 * The caller must separately verify before/after product release, account residue and the one-probe spending scope.
 */
export async function observeOwnedExpiryRefusals({
    page, plan, anonKey, appInstance, saveAuthorized, coachingAuthorized,
}: { page: Pick<Page, 'evaluate'>; plan: ProbePlan; anonKey: string; appInstance: string | null; saveAuthorized: boolean; coachingAuthorized: boolean }): Promise<ExpiryObservations> {
    return page.evaluate(async ({ plan, anonKey, appInstance, saveAuthorized, coachingAuthorized }) => {
        const empty = { start: null, save: null, coaching: null };
        const has = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);
        if (location.origin !== 'https://speaksharp-public.vercel.app' || plan.origin !== 'https://yxlapjuovrsvjswkwnrk.supabase.co' || !anonKey)
            return empty;
        let auth: { access_token?: unknown; user?: { id?: unknown } } | null;
        try {
            auth = JSON.parse(localStorage.getItem('sb-yxlapjuovrsvjswkwnrk-auth-token') ?? 'null');
        } catch { return empty; }
        if (auth?.user?.id !== plan.owner || typeof auth.access_token !== 'string' || !auth.access_token) return empty;
        const headers: Record<string, string> = { authorization: 'Bearer ' + auth.access_token, apikey: anonKey, 'content-type': 'application/json' };
        const call = async (path: string, body: unknown, keys: string[]) => {
            if (!['/rest/v1/rpc/check_usage_limit', '/rest/v1/rpc/create_session_and_update_usage', '/functions/v1/get-ai-suggestions'].includes(path)) return null;
            try {
                const r = await fetch(plan.origin + path, {
                    method: 'POST', headers, body: JSON.stringify(body), cache: 'no-store', redirect: 'error',
                    signal: AbortSignal.timeout(12_000),
                });
                const parsed: Record<string, unknown> = await r.json();
                if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
                const scrubbed: Record<string, unknown> = {};
                for (const key of keys) {
                    if (key === 'new_session' && has(parsed, key)) scrubbed[key] = parsed[key] === null ? null : 'present';
                    else if (key === 'diagnostics' && parsed[key] && typeof parsed[key] === 'object') {
                        const d = parsed[key] as Record<string, unknown>;
                        scrubbed[key] = Object.fromEntries(['schema_version', 'request_id', 'client_release_id', 'status',
                            'phase', 'reason', 'provider_attempts', 'provider', 'outcome'].filter(k => has(d, k)).map(k => [k, d[k]]));
                    } else if (typeof parsed[key] === 'boolean') scrubbed[key] = parsed[key];
                    else if (typeof parsed[key] === 'string') {
                        scrubbed[key] = ['trial_expired', 'access_denied', 'session_not_found'].includes(parsed[key] as string) ? parsed[key] : 'other';
                    }
                }
                return { status: r.status, body: scrubbed };
            } catch { return null; }
        };
        const start = await call(plan.start.path, plan.start.body, ['can_start', 'error']);
        // A missing or newly allowed account cannot authorize a write-path probe or an analysis request.
        if (start?.status !== 200 || start.body.can_start !== false || start.body.error !== 'trial_expired')
            return { ...empty, start };
        if (!appInstance) return { ...empty, start };
        headers['x-speaksharp-app-instance'] = appInstance;
        const save = saveAuthorized === true ? await call(plan.save.path, plan.save.body, ['new_session', 'usage_exceeded', 'error']) : null;
        const coaching = coachingAuthorized === true && plan.coaching.requiresBoundProviderProbeGrant
            ? await call(plan.coaching.path, plan.coaching.body, ['code', 'diagnostics']) : null;
        return { start, save, coaching };
    }, { plan, anonKey, appInstance, saveAuthorized, coachingAuthorized });
}
