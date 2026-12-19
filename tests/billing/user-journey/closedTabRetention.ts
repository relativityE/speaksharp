/**
 * J5.c's two isolated checks (BROWSER-CASES C1 and C3) on the DISPOSABLE local stack: the statements that move ONE run-owned
 * take to its checkpoint's keep and run the real expiry function there, and the content-free receipt. No network here.
 *
 * The keep is an hour, so the take's own clocks are moved back instead of waiting (Sam: direct expiry proves the boundary, not
 * that the schedule fired, so the receipt says the schedule was not exercised). Only the clocks move, with the table triggers
 * off for that one update; the expiry function then runs with every trigger on, in the same transaction, so `now()` is one
 * instant and "1 s before the keep" and "at the keep" are exact.
 */
import type { LateRetrySaveFacts, NeverReturnFacts, RecoveryEnforcement } from '../../live/helpers/rwtAbandonTakeover';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = (id: string): string => {
  if (!UUID.test(id)) throw new Error('closed-tab retention: not a run-owned uuid');
  return id.toLowerCase();
};

/** `offline`: the take's page is closed, so its app-instance slot ages too. A page that stays open keeps renewing its slot. */
export function keepBoundarySql(uid: string, take: string, offline: boolean): string {
  const u = uuid(uid); const t = uuid(take);
  const keep = `SELECT public._ss_take_checkpoint_kept_until_j5c(s.expires_at, l.heartbeat_at, s.updated_at) AS kept_until, s.lease_id
    FROM public.sessions s LEFT JOIN public.active_recording_lease l ON l.user_id = s.user_id AND l.lease_id = s.lease_id
    WHERE s.id = '${t}'::uuid AND s.user_id = '${u}'::uuid AND s.status = 'active' AND s.take_checkpoint IS NOT NULL`;
  return `BEGIN;
CREATE TEMP TABLE j5c_age ON COMMIT DROP AS SELECT k.kept_until - now() - interval '1 second' AS by, k.lease_id FROM (${keep}) k;
ALTER TABLE public.sessions DISABLE TRIGGER USER;
ALTER TABLE public.active_recording_lease DISABLE TRIGGER USER;
UPDATE public.active_recording_lease l SET heartbeat_at = l.heartbeat_at - a.by FROM j5c_age a
  WHERE l.user_id = '${u}'::uuid AND l.lease_id = a.lease_id;
UPDATE public.sessions s SET expires_at = s.expires_at - a.by, updated_at = s.updated_at - a.by FROM j5c_age a WHERE s.id = '${t}'::uuid;
${offline ? `UPDATE public.active_app_instance i SET deadline = i.deadline - a.by FROM j5c_age a WHERE i.user_id = '${u}'::uuid;` : ''}
ALTER TABLE public.active_recording_lease ENABLE TRIGGER USER;
ALTER TABLE public.sessions ENABLE TRIGGER USER;
SELECT 'bound|' || count(*) FROM j5c_age WHERE by > interval '0';
SELECT 'ran_before|' || (public.expire_take_checkpoints_j5c() >= 0);
SELECT 'kept|' || (take_checkpoint IS NOT NULL) FROM public.sessions WHERE id = '${t}'::uuid;
ALTER TABLE public.sessions DISABLE TRIGGER USER;
ALTER TABLE public.active_recording_lease DISABLE TRIGGER USER;
UPDATE public.active_recording_lease l SET heartbeat_at = l.heartbeat_at - interval '1 second' FROM j5c_age a
  WHERE l.user_id = '${u}'::uuid AND l.lease_id = a.lease_id;
UPDATE public.sessions SET expires_at = expires_at - interval '1 second', updated_at = updated_at - interval '1 second' WHERE id = '${t}'::uuid;
ALTER TABLE public.active_recording_lease ENABLE TRIGGER USER;
ALTER TABLE public.sessions ENABLE TRIGGER USER;
CREATE TEMP TABLE j5c_row ON COMMIT DROP AS SELECT to_jsonb(s) AS r FROM public.sessions s WHERE s.id = '${t}'::uuid;
SELECT 'ran_at|' || (public.expire_take_checkpoints_j5c() >= 0);
SELECT 'gone|' || (take_checkpoint IS NULL) FROM public.sessions WHERE id = '${t}'::uuid;
SELECT 'changed|' || coalesce(string_agg(n.key, ',' ORDER BY n.key), '') FROM public.sessions s, j5c_row b,
  LATERAL jsonb_each(to_jsonb(s)) n WHERE s.id = '${t}'::uuid AND n.value IS DISTINCT FROM b.r -> n.key;
COMMIT;`;
}

export interface KeepBoundary { keptBefore: boolean; goneAt: boolean; onlyCheckpointChanged: boolean }
/** Null unless every statement answered exactly once, for a take that was really moved: an unread boundary is never a fact. */
export function keepBoundaryOf(out: string): KeepBoundary | null {
  const lines = out.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => l.split('|'));
  const read = new Map(lines.map(([k, v]) => [k, v]));
  const names = ['bound', 'ran_before', 'kept', 'ran_at', 'gone', 'changed'];
  if (lines.length !== names.length || names.some((n) => !read.has(n))) return null;
  if (read.get('bound') !== '1' || read.get('ran_before') !== 'true' || read.get('ran_at') !== 'true') return null;
  return { keptBefore: read.get('kept') === 'true', goneAt: read.get('gone') === 'true',
    onlyCheckpointChanged: read.get('changed') === 'take_checkpoint,take_checkpoint_instance' };
}

/** The account's usage counters and billing beats as one digest: equal before and after means nothing was charged. */
export const chargeSql = (uid: string): string => `SELECT md5(jsonb_build_object(
  'profile', (SELECT jsonb_build_object('total', p.usage_seconds, 'daily', p.daily_usage_seconds, 'native', p.native_usage_seconds,
    'cloud', p.cloud_usage_seconds) FROM public.user_profiles p WHERE p.id = '${uuid(uid)}'::uuid),
  'beats', (SELECT count(*) FROM public.usage_checkpoints c WHERE c.user_id = '${uuid(uid)}'::uuid),
  'billed', (SELECT coalesce(sum(c.incremental_seconds), 0) FROM public.usage_checkpoints c WHERE c.user_id = '${uuid(uid)}'::uuid))::text);`;

/** One-instance enforcement on this stack, set and read back. The switch is the database operator's own function. */
export const ENFORCE_SQL = `SELECT public.set_app_instance_enforcement(true);
SELECT 'enforced|' || enforced FROM public.app_instance_rollout WHERE singleton;`;

export const RETENTION_SCHEMA = 'closed-tab-retention/v1';
export type RetentionCase = 'late_retry_save' | 'never_return';
export interface RetentionReceipt {
  schema: typeof RETENTION_SCHEMA; case: RetentionCase; status: 'PASS' | 'FAIL' | 'HOLD'; stage: string; reason: string | null;
  enforcement: RecoveryEnforcement | null; enforcementOff: 'NOT_EXERCISED'; schedule: 'NOT_EXERCISED';
  facts: Record<string, boolean | number | string> | null;
  release: string | null; stackRun: string | null; run: string | null; attempt: string | null;
}
/** Facts are yes/no answers and counts only. No facts means the case did not finish reading: HOLD, never a pass or a zero. */
export function retentionReceipt(which: RetentionCase, stage: string, reason: string | null, facts: LateRetrySaveFacts | NeverReturnFacts | null,
  status: 'PASS' | 'FAIL' | 'HOLD', env: Record<string, string | undefined>): RetentionReceipt {
  const exact = (value: string | undefined, shape: RegExp) => value?.match(shape)?.[0] ?? null;
  return { schema: RETENTION_SCHEMA, case: which, status: facts ? status : 'HOLD', stage, reason,
    enforcement: facts?.enforcement ?? null, enforcementOff: 'NOT_EXERCISED', schedule: 'NOT_EXERCISED',
    facts: facts ? { ...facts } : null,
    release: exact(env.BILLING_SANDBOX_RELEASE_SHA, /^[a-f0-9]{40}$/),
    stackRun: exact(env.LOCAL_STACK_PROJECT, /^billing-local-stack-[0-9]{1,20}-[0-9]{1,6}$/),
    run: exact(env.GITHUB_RUN_ID, /^[0-9]{1,20}$/), attempt: exact(env.GITHUB_RUN_ATTEMPT, /^[0-9]{1,6}$/) };
}
