// Read-only catalog attestation for the six reviewed T2 migrations. This never
// calls an application RPC, activates deletion, or treats migration history as
// proof that the deployed implementation matches its reviewed source.
import { createHash } from 'node:crypto';
import { readFileSync, lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { ACCOUNT_CLOSURE_REPLAY_RETENTION_MIGRATION, ACCOUNT_COMPLETION_QUALIFICATION_MIGRATION, CLAUDE_PROVIDER_MIGRATION, COACHING_CHECKS_MIGRATION, COACHING_FALLBACK_MIGRATION, COACHING_READINESS_MIGRATION, EXACT_MIGRATION_ALLOWLIST, FOCUS_PARTIAL_MIGRATION, resolveExactMigrationConfig, REVIEW_EVIDENCE_MIGRATION, STRICT_APP_INSTANCE_MIGRATION, TAKE_CROSSES_EXPIRY_MIGRATION, AT_CAP_LEASE_MIGRATION, AT_CAP_FIRST_COMPLETION_MIGRATION, CLOSED_TAB_CHECKPOINT_MIGRATION, CANARY_READINESS_OBSERVER_MIGRATION } from './exactMigrationGate.mjs';
import { APP_INSTANCE_RELOAD_HANDOFF_MIGRATION, FEEDBACK_FENCE_OPEN_LOCK_MIGRATION,
  RUN_OWNED_START_RECOVERY_MIGRATION, RUN_OWNED_START_RECOVERY_REPIN_MIGRATION,
  RUN_OWNED_START_RECOVERY_REPIN_TYPED_MIGRATION, CANARY_READINESS_REFRESH_MIGRATION, J1E_COMPLETED_TAKE_RECOVERY_MIGRATION,
  REFUSED_SAVE_MIGRATION, NEVER_BILLED_DELETION_MIGRATION, DELETION_ADMISSION_MIGRATION, GOAL_SYNC_MIGRATION, TRIAL_RETRY_SAVE_MIGRATION,
  ONE_COACHING_GENERATION_MIGRATION, COACHING_CHARGED_DAY_MIGRATION, FOCUS_DECIDED_BY_MIGRATION, TRANSCRIPT_POINTS_MIGRATION,
  FEEDBACK_REPLY_EMAIL_MIGRATION, PAID_ACCOUNT_DELETION_MIGRATION, STRIPE_REFUND_FOLLOWUPS_MIGRATION, SERVICE_ONLY_RPC_GRANTS_MIGRATION,
  FINISHED_ZERO_FILLER_MIGRATION, COACHING_CHARGE_ONCE_MIGRATION, ONE_PACE_METHOD_MIGRATION, REMOVE_SAVED_TRANSCRIPT_MIGRATION } from './exactMigrationGate.mjs';
import { CLOSED_TAB_FUNCTIONS, closedTabSourceFunctions } from './closedTabTakeCheckpointMigrationPostflight.mjs';
import { completionSettlementContract, completionSettlementSnapshotQuery } from './completionSettlementMigrationPostflight.mjs';
import { C1_VERSIONS, c1Contract, c1CatalogQuery, functionDefinitions } from './c1MigrationPostflight.mjs';
import { RETIREMENT_CATALOG_DELTA } from './retirementCatalogPins.mjs';
import { ABANDONMENT_CATALOG_DELTA } from './abandonmentCatalogPins.mjs';
import { FEEDBACK_FENCE_CATALOG_DELTA } from './feedbackFenceCatalogPins.mjs';
import { PAYMENT_WALL_T2_CATALOG_DELTA, PRACTICE_PRIVACY_T2_CATALOG_DELTA } from './paymentWallPrivacyT2CatalogPins.mjs';

export const RETIREMENT_VERSION = '20261110173548';
export const RETIREMENT_FUNCTIONS = Object.freeze(['fence_account_coaching_expired_v1', 'finish_account_coaching_local_v1']);
export const RETIREMENT_TABLES = Object.freeze(['account_coaching_expiry_fences', 'account_coaching_local_fences']);
// #1643 start abandonment (ledger 10): replaces the two save-obligation bodies and adds one RPC and its table.
export const ABANDONMENT_VERSION = '20261112133000';
export const ABANDONMENT_FUNCTIONS = Object.freeze(['abandon_recording_start_v1']);
export const ABANDONMENT_TABLES = Object.freeze(['recording_start_abandonments']);
// #1811 AHT-01/02/07/08 feedback fence (ledger 11): one table, a write trigger on user_issue_reports and six functions.
export const FEEDBACK_FENCE_VERSION = '20261114100000';
export const FEEDBACK_FENCE_FUNCTIONS = Object.freeze(['_rwt_feedback_fence_v1', 'clean_rwt_feedback_fence_v1',
  'close_rwt_feedback_fence_v1', 'list_unresolved_rwt_feedback_fences_v1', 'open_rwt_feedback_fence_v1', 'verify_rwt_feedback_fence_v1']);
export const FEEDBACK_FENCE_TABLES = Object.freeze(['rwt_feedback_fences']);
// #1863 payment wall (ledger 12) and #1835 practice privacy (ledger 13). Their own new objects are proved by their exact-apply
// postflights; here each stage pins only the existing T2-inventoried objects it changes (paymentWallPrivacyT2CatalogPins.mjs).
export const PAYMENT_WALL_VERSION = '20261114170000';
export const PRACTICE_PRIVACY_VERSION = '20261117105700';
// #1827 outcome 4 D2 (ledger 14): no T2-inventoried object changes (its helpers, triggers and attempt columns are outside the
// release inventory), so the stage carries an EMPTY catalog delta. The native full-chain profile main-repeat-tip-134 proves it.
export const REPEAT_TIP_VERSION = '20261119120000';
// #1906 (ledger 15) adds only a private claims table and six service-role RPCs; no T2 inventory delta.
export const SAVE_JOURNAL_CLEANUP_VERSION = '20261119200000';

export const T2_VERSIONS = Object.freeze([
  '20261018090000', '20261018170000', '20261019010000',
  '20261019055102', '20261019202856', '20261020230653',
]);
const literal = value => `'${value.replaceAll("'", "''")}'`;

export const T2_INVENTORY = Object.freeze({
"functions": [
    "_account_completion_lock_v1",
    "_account_completion_receipt_v1",
    "_account_completion_status_owner_v1",
    "_account_save_delete_guard_v1",
    "_account_save_lease_obligation_v1",
    "_account_save_session_obligation_v1",
    "_finish_account_closure_legacy_v1",
    "_ss_acquire_recording_lease_1476",
    "_ss_recording_admission_1643",
    "account_closure_pending_status",
    "acknowledge_account_completion_status_v1",
    "acquire_recording_lease",
    "apply_account_checkout_snapshot",
    "begin_account_checkout",
    "begin_account_closure_pending",
    "begin_account_coaching_v1",
    "begin_account_completion_stage_v1",
    "bind_account_closure_recovery_authority",
    "claim_account_closure_token",
    "claim_account_closure_token_with_drain",
    "claim_account_pending_completion_v1",
    "complete_account_pending_completion_v1",
    "confirm_account_checkout_reuse",
    "ensure_trial_profile_for_new_user",
    "finish_account_closure_attempt",
    "finish_account_coaching_failure_v1",
    "finish_account_completion_stage_v1",
    "get_analytics_summary",
    "guard_account_closure_billing",
    "guard_unsettled_account_coaching_delete_v1",
    "heartbeat_session",
    "inspect_account_checkout",
    "inspect_account_closure_authority",
    "inspect_account_closure_checkouts",
    "inspect_account_closure_drain_generation",
    "inspect_account_closure_pending",
    "inspect_account_pending_completion_v1",
    "inspect_rejected_account_checkout",
    "invalidate_account_closure_drain_attestations",
    "issue_account_closure_pending_token",
    "issue_account_closure_token",
    "issue_account_closure_token_with_drain",
    "issue_account_completion_status_v1",
    "list_account_closure_storage",
    "persist_account_coaching_v1",
    "persist_ai_suggestion_with_authority_v1",
    "preserve_account_trial_email",
    "read_account_completion_status_v1",
    "read_ai_suggestion_authority_v1",
    "reconcile_account_checkout_expiry",
    "reconcile_account_closure_checkout_with_drain",
    "reconcile_expired_account_checkout",
    "reconcile_rejected_account_checkout",
    "record_account_checkout",
    "record_account_closure_auth_state",
    "record_account_closure_auth_state_with_drain",
    "record_account_closure_drain_attestation",
    "record_ai_suggestion_cache_read_v1",
    "require_account_closure_drain",
    "require_account_closure_request_authority",
    "revoke_account_closure_token",
    "settle_account_checkout",
    "settle_account_closure_billing",
    "settle_account_closure_billing_with_drain",
    "verify_account_closure_residue",
    "verify_account_closure_residue_with_drain"
  ],
  "tables": [
    "account_billing_coordination",
    "account_billing_fences",
    "account_checkout_operations",
    "account_checkout_rejections",
    "account_checkout_snapshot_permits",
    "account_closure_attempts",
    "account_closure_attestation_state",
    "account_closure_billing_permits",
    "account_closure_drain_attestations",
    "account_closure_tokens",
    "account_coaching_operations",
    "account_completion_configuration",
    "account_completion_coverage",
    "account_completion_executions",
    "account_completion_stages",
    "account_completion_status_capabilities",
    "account_save_obligations",
    "ai_suggestion_authority_receipts"
  ],
  "triggers": [
    "account_closure_billing_guard",
    "account_save_delete_guard",
    "guard_unsettled_account_coaching_delete",
    "ss_recording_admission_1643",
    "zz_account_save_obligation",
    "zz_account_save_session_obligation"
  ]
});

export function assertT2Sources(sources) {
  for (const version of T2_VERSIONS) {
    const entry = EXACT_MIGRATION_ALLOWLIST.find(row => row.version === version);
    if (!entry || typeof sources[version] !== 'string' ||
      createHash('sha256').update(sources[version]).digest('hex') !== entry.sha256) {
      throw new Error(`T2 migration source mismatch: ${version}`);
    }
  }
}

// Stable logical identity: no OIDs, role names of the installer, customer rows,
// timestamps, token hashes or other capability values enter the result.
export function t2CatalogQuery(inventory) {
  const names = key => inventory[key].map(literal).join(',');
  return `WITH objects AS (
    SELECT 'function:'||n.nspname||'.'||p.proname||'('||oidvectortypes(p.proargtypes)||')' AS name,
      md5(jsonb_build_object('body',p.prosrc,'result',pg_get_function_result(p.oid),
        'args',p.proargnames,'defaults',pg_get_expr(p.proargdefaults,0),'language',l.lanname,
        'security_definer',p.prosecdef,'volatility',p.provolatile,'strict',p.proisstrict,
        'parallel',p.proparallel,'leakproof',p.proleakproof,'kind',p.prokind,'config',p.proconfig,
        'owner_matches',p.proowner=(SELECT relowner FROM pg_class WHERE oid='public.account_closure_attempts'::regclass),
        'acl',(SELECT jsonb_agg(jsonb_build_array(CASE WHEN a.grantee=p.proowner THEN 'OWNER'
          WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,a.privilege_type,a.is_grantable)
          ORDER BY CASE WHEN a.grantee=p.proowner THEN 'OWNER' WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,a.privilege_type,a.is_grantable)
          FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a))::text) AS digest
      FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_language l ON l.oid=p.prolang
      WHERE n.nspname='public' AND p.proname IN (${names('functions')})
    UNION ALL
    SELECT 'table:public.'||c.relname,md5(jsonb_build_object('kind',c.relkind,'rls',c.relrowsecurity,'force_rls',c.relforcerowsecurity,
      'owner_matches',c.relowner=(SELECT relowner FROM pg_class WHERE oid='public.account_closure_attempts'::regclass),
      'columns',(SELECT jsonb_agg(jsonb_build_array(a.attname,format_type(a.atttypid,a.atttypmod),a.attnotnull,
        a.attidentity,a.attgenerated,pg_get_expr(d.adbin,d.adrelid),
        (SELECT jsonb_agg(jsonb_build_array(CASE WHEN x.grantee=c.relowner THEN 'OWNER' WHEN x.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(x.grantee) END,x.privilege_type,x.is_grantable) ORDER BY x.grantee,x.privilege_type)
          FROM aclexplode(a.attacl) x)) ORDER BY a.attnum)
        FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
        WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped),
      -- Key columns by ORDERED NAME on both sides, never physical attnums: the same logical reference must hash the
      -- same whatever ordinal the column has (production auth.users stores id at a different position than fixtures).
      'constraints',(SELECT jsonb_agg(jsonb_build_array(k.conname,k.contype,
        (SELECT jsonb_agg(ka.attname ORDER BY kk.ord) FROM unnest(k.conkey) WITH ORDINALITY kk(attnum,ord)
          JOIN pg_attribute ka ON ka.attrelid=k.conrelid AND ka.attnum=kk.attnum),
        n.nspname,t.relname,
        (SELECT jsonb_agg(fa.attname ORDER BY fk.ord) FROM unnest(k.confkey) WITH ORDINALITY fk(attnum,ord)
          JOIN pg_attribute fa ON fa.attrelid=k.confrelid AND fa.attnum=fk.attnum),
        k.confupdtype,k.confdeltype,k.confmatchtype,k.condeferrable,k.condeferred,k.convalidated,
        CASE WHEN k.contype='c' THEN pg_get_expr(k.conbin,k.conrelid) ELSE NULL END) ORDER BY k.conname)
        FROM pg_constraint k LEFT JOIN pg_class t ON t.oid=k.confrelid LEFT JOIN pg_namespace n ON n.oid=t.relnamespace
        WHERE k.conrelid=c.oid AND k.contype<>'n'),
      'indexes',(SELECT jsonb_agg(jsonb_build_array(pg_get_indexdef(i.indexrelid),i.indisvalid,i.indisready) ORDER BY pg_get_indexdef(i.indexrelid)) FROM pg_index i WHERE i.indrelid=c.oid),
      'triggers',(SELECT jsonb_agg(jsonb_build_array(pg_get_triggerdef(t.oid),t.tgenabled,t.tgtype,t.tgdeferrable,t.tginitdeferred) ORDER BY t.tgname)
        FROM pg_trigger t WHERE t.tgrelid=c.oid AND NOT t.tgisinternal),
      'policies',(SELECT jsonb_agg(jsonb_build_array(p.polname,p.polcmd,p.polpermissive,pg_get_expr(p.polqual,p.polrelid),pg_get_expr(p.polwithcheck,p.polrelid),
        (SELECT jsonb_agg(CASE WHEN r=0 THEN 'PUBLIC' ELSE pg_get_userbyid(r) END ORDER BY r) FROM unnest(p.polroles) r)) ORDER BY p.polname) FROM pg_policy p WHERE p.polrelid=c.oid),
      'acl',(SELECT jsonb_agg(jsonb_build_array(CASE WHEN a.grantee=c.relowner THEN 'OWNER' WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,a.privilege_type,a.is_grantable)
        ORDER BY CASE WHEN a.grantee=c.relowner THEN 'OWNER' WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,a.privilege_type,a.is_grantable)
        FROM aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a))::text)
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname IN (${names('tables')})
    UNION ALL
    SELECT 'trigger:'||n.nspname||'.'||c.relname||'.'||t.tgname,
      md5(jsonb_build_array(pg_get_triggerdef(t.oid),t.tgenabled,t.tgtype,t.tgdeferrable,t.tginitdeferred)::text)
      FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE NOT t.tgisinternal AND t.tgname IN (${names('triggers')})
  ) SELECT coalesce(json_object_agg(name,digest ORDER BY name),'{}'::json)::text FROM objects;`;
}

export function assertT2Catalog(actual, expected) {
  const value = typeof actual === 'string' ? JSON.parse(actual) : actual;
  if (!value || Array.isArray(value) || typeof value !== 'object' || !expected || Object.keys(expected).length === 0) {
    throw new Error('T2 catalog evidence absent');
  }
  const keys = new Set([...Object.keys(expected), ...Object.keys(value)]);
  for (const key of keys) {
    if (!/^[a-f0-9]{32}$/.test(value[key] || '') || value[key] !== expected[key]) {
      throw new Error(`T2 catalog mismatch: ${key}`);
    }
  }
  return { passed: true, objects: keys.size };
}

// Immutable logical catalog identities, recomputed from the checked-in SQL in
// the bounded fixture tests. Native126 must independently confirm these on the
// receiving source before operational use. Stage0 is the pre-T2 schema; stageN
// includes all earlier targets. A final verify uses stage6, never the obsolete
// pending-stage finish_account_closure_attempt after completion replaces it.
const T2_CATALOG_DELTAS = Object.freeze([
  {
    "function:public.reconcile_account_checkout_expiry(uuid, uuid, text)": "28ac0c3352be15f02d50948e91eaedfe",
    "function:public.record_account_checkout(uuid, uuid, text)": "a284e61c605610c89a964984d2c74b87",
    "function:public.heartbeat_session(uuid, integer)": "f876d8d1b85914eddd3ca6e4b9c12068",
    "function:public.inspect_account_checkout(uuid)": "74ef5865f0555c6e5d57575d2eff1e42",
    "function:public.guard_account_closure_billing()": "56f236797ebfee91836afa889e3bf43f",
    "function:public.ensure_trial_profile_for_new_user()": "9d96f1ff6e4949e2ecde48a9db3b97f3",
    "function:public.revoke_account_closure_token(uuid, text)": "f930d51462fdd6f40cd378e99ebb8e15",
    "function:public.begin_account_checkout(uuid)": "099d7a487885f68781907b10257d73c0",
    "function:public.confirm_account_checkout_reuse(uuid, uuid, text)": "9c450ec42ac2a7b47c9574e3392ce5a1",
    "function:public.settle_account_checkout(uuid, text, text, text, uuid)": "942a886dd9ab296d2f48f2a59222df2f",
    "function:public.inspect_account_closure_checkouts(uuid, text)": "e55b317243b4407cd13558d3b6e0c80c",
    "function:public.reconcile_expired_account_checkout(uuid, text, uuid, text)": "166241269098fb4f9e36b31c12b1b2ce",
    "function:public.issue_account_closure_token(uuid, text)": "0eaeb329700dcebff3b5104c5c3fd031",
    "function:public.claim_account_closure_token(uuid, text)": "f3cda314d80182d83b28dec2e17633fb",
    "function:public.finish_account_closure_attempt(uuid, uuid)": "205b1136a73b76180aac722e74264c8c",
    "function:public.record_account_closure_auth_state(uuid, uuid, text)": "ed1bbf8716b36913049666585af653f4",
    "function:public.preserve_account_trial_email(uuid)": "6157abc951040b79ae07733cde23323c",
    "function:public.settle_account_closure_billing(uuid, uuid, text, jsonb)": "9516d3f32b3e6e71693df2442f7c38c1",
    "function:public.verify_account_closure_residue(uuid, text)": "26bafb87355a7e7f8b783ad32dcaa1b8",
    "function:public.list_account_closure_storage(uuid)": "88b0437de30097464014386440db8935",
    "function:public.invalidate_account_closure_drain_attestations(bigint, text, text)": "1610e1ca9b531bb199fe4a0ba7606741",
    "function:public.record_account_closure_drain_attestation(uuid, bigint, jsonb, jsonb)": "9ec7e19cfeae20ce3f7bf74961c6c748",
    "function:public.require_account_closure_drain(uuid, bigint, text, jsonb)": "5dd12df14c782e156e3db5d8b4579eae",
    "function:public.require_account_closure_request_authority(uuid, uuid, uuid, bigint, text, jsonb)": "d68855f46ee71fb99fc56ffd273ced4e",
    "function:public.claim_account_closure_token_with_drain(uuid, text, uuid, bigint, text, jsonb)": "8732142e525a4390d038211ab30014c2",
    "function:public.inspect_account_closure_drain_generation()": "07fc034e863f291a5fa9dc3b446f8bf9",
    "function:public.issue_account_closure_token_with_drain(uuid, text, uuid, bigint, text, jsonb)": "64aec064a8e1dded488d1225544f0cce",
    "function:public.reconcile_account_closure_checkout_with_drain(uuid, text, uuid, text, text, text, uuid, bigint, text, jsonb)": "8c218faadd7e355630b22a1885c68cf4",
    "function:public.inspect_account_closure_authority(uuid, uuid, uuid, bigint, text, jsonb)": "b5b9426ccdeb7cefae75c34c2175585e",
    "function:public.bind_account_closure_recovery_authority(uuid, uuid, uuid, bigint, text, jsonb)": "00c8c194438686bbd14b3e750de8cca5",
    "function:public.record_account_closure_auth_state_with_drain(uuid, uuid, text, uuid, bigint, text, jsonb)": "728805c5925c0e0852cd832d69f20cd6",
    "function:public.settle_account_closure_billing_with_drain(uuid, uuid, text, jsonb, uuid, bigint, text, jsonb)": "7f7fe92423b247b641044f0319ec2f71",
    "function:public.verify_account_closure_residue_with_drain(uuid, uuid, uuid, bigint, text, jsonb)": "68e9c49ded181fe445a4c759244e251b",
    "function:public.reconcile_rejected_account_checkout(uuid, uuid, text, text, text)": "e4d7b8662639a9e4356977586c11bf28",
    "function:public.inspect_rejected_account_checkout(uuid, uuid)": "d0b5221fc31e4736f5d54ca2a3580864",
    "function:public.read_ai_suggestion_authority_v1(uuid[])": "5609d13dcaf8c44b524a3f147694bdf8",
    "function:public.get_analytics_summary(uuid)": "bb15cab65201762eb30c385e3013d879",
    "function:public.persist_ai_suggestion_with_authority_v1(uuid, uuid, jsonb, text, text, text, date, integer, integer)": "b27043ba146090b17f08046f4d7a8287",
    "function:public.record_ai_suggestion_cache_read_v1(uuid, uuid)": "5fca643c381f527c86b768485a00c997",
    "function:public.acquire_recording_lease(uuid, text, boolean)": "0cb6965169d3e819f101dfb4f9954942",
    "table:public.account_closure_tokens": "bfdd168a1d52e50be94281fb6b711579",
    "table:public.account_closure_attempts": "7969e4558754e8e60207fd1d969381e4",
    "table:public.account_closure_billing_permits": "5fea88087fc5573c159020092cf92fe1",
    "table:public.account_billing_fences": "700bdb1a54b786b57f2b64cad4d24dbb",
    "table:public.account_checkout_operations": "da8ec4a6dac3b5bb952bcc9ae19f0164",
    "table:public.account_billing_coordination": "7a16ec8a22aabe47653a435120b422da",
    "table:public.account_checkout_rejections": "48d9ce6680a25d852d831dc3c083f5c1",
    "table:public.account_closure_attestation_state": "63c485b47356e35836906773b898386e",
    "table:public.account_closure_drain_attestations": "dedb393d92ce9f268d69a1e9632f5d61",
    "table:public.ai_suggestion_authority_receipts": "e594e3da4ed4bd3cb5c8bfb4b8c88c74",
    "trigger:public.user_profiles.account_closure_billing_guard": "e025d20da3a872a23a7160a4c6373020"
  },
  {
    "function:public.get_analytics_summary(uuid)": "6239e46a4fe6ed7d91e18f1469a985d6"
  },
  {
    "function:public.guard_account_closure_billing()": "15cc9135e6196ea05be343e8af1c2359",
    "function:public.settle_account_checkout(uuid, text, text, text, uuid)": "63298763ad1fabd0fe047f1811c7afbc",
    "function:public.finish_account_closure_attempt(uuid, uuid)": "c46bab063c224dec33207c31e20915ff",
    "function:public.reconcile_rejected_account_checkout(uuid, uuid, text, text, text)": "4579287ba667acf6e68a546f646c463f",
    "function:public.apply_account_checkout_snapshot(uuid, uuid, text, text, text, text, text, boolean, boolean, bigint, bigint)": "57d5411be34f1493447d4d3ca953dc04",
    "function:public.account_closure_pending_status()": "fb6d1fb9899a9978eca59f169c3cfd4e",
    "function:public.issue_account_closure_pending_token(uuid, text)": "bf91f23a8d54c93a7c04e94af69b42b8",
    "function:public.inspect_account_closure_pending(uuid)": "d67254996971abb7ffd202a187d0ac25",
    "function:public.reconcile_account_checkout_expiry(uuid, uuid, text)": "afb30d394e397444b9596259a45e0754",
    "function:public.begin_account_closure_pending(uuid, text, boolean)": "36c64175b123523b29f396118c6953bd",
    "table:public.account_closure_attempts": "66361c1bd3895ec778bad8ea37cca8c6",
    "table:public.account_billing_fences": "3cf9fa34a4e6d68223c478cb91444800",
    "table:public.account_checkout_operations": "c28318eb7ccf561720c67b1e01e8714b",
    "table:public.account_checkout_snapshot_permits": "65e6b088fc4da28869cc88361fdb7cd8"
  },
  {
    "function:public.heartbeat_session(uuid, integer)": "c3f851ad796d006fe3d8002ecb79e896"
  },
  {
    "function:public._ss_acquire_recording_lease_1476(uuid, text, boolean)": "1935ac05f070f869861261c7526d6ddf",
    "function:public.acquire_recording_lease(uuid, text, boolean)": "168027bea87783360840e880ac91a09a",
    "function:public._ss_recording_admission_1643()": "86fab61c94c8289e32244854a66e3218",
    "trigger:public.active_recording_lease.ss_recording_admission_1643": "5049ce715343f221332180f753e41f50"
  },
  {
    "function:public.guard_unsettled_account_coaching_delete_v1()": "d51ed4445c5a67e5f10fb689f09b847f",
    "function:public.begin_account_coaching_v1(uuid, uuid, uuid)": "edcfc63cffbcbf73c4932749e0bcd6c8",
    "function:public.finish_account_coaching_failure_v1(uuid, uuid, uuid, text)": "80bfbd8b899a24865fc39af34af386e8",
    "function:public.persist_account_coaching_v1(uuid, boolean, uuid, uuid, jsonb, text, text, text, date, integer, integer)": "c9b2e77bade20b68263d529c99ea3711",
    "table:public.account_coaching_operations": "065ce7b1d5e5609fe233497bd28482cc",
    "trigger:public.account_coaching_operations.guard_unsettled_account_coaching_delete": "6910ba024693398b37f34ff137ce7ea2"
  },
  {
    "function:public._account_completion_receipt_v1(uuid, uuid, uuid, text, text, text)": "a21b5a51153619fcaaa599c703a9d954",
    "function:public._finish_account_closure_legacy_v1(uuid, uuid)": "e7a7a4d70cf51ccb349a4f7fcfeeb205",
    "function:public._account_save_lease_obligation_v1()": "063c8a132c6a1c6a83cfe8e04de57de0",
    "function:public._account_save_session_obligation_v1()": "3c7f65406f5112d79d7a9024fe732532",
    "function:public._account_save_delete_guard_v1()": "49d93c186e20f9f5574890af8142c428",
    "function:public._account_completion_lock_v1(uuid, uuid, uuid, text)": "589b7041cf7dd2443f573a09f654ccea",
    "function:public.inspect_account_pending_completion_v1(uuid, uuid, uuid, text)": "1f2386a05ece1485943e251a9086b168",
    "function:public.claim_account_pending_completion_v1(uuid, uuid, text)": "73c6f9fdb5feae6f9b00ee3d4d6f2ea8",
    "function:public.begin_account_completion_stage_v1(uuid, uuid, uuid, text, text)": "530217b5795eac74ba41275e897a8086",
    "function:public.finish_account_completion_stage_v1(uuid, uuid, uuid, text, text, text)": "8aa6e7ac4456fe4b7445de8f5f8da897",
    "function:public.complete_account_pending_completion_v1(uuid, uuid, uuid, text)": "41762ad97c0e815324ed82eef8a178e9",
    "function:public.finish_account_closure_attempt(uuid, uuid)": "9b26b3e3972583c63a30b9e8874f3fbb",
    "function:public._account_completion_status_owner_v1(uuid, uuid, text)": "07e37fbce9d67eb21e1349106a82e7b8",
    "function:public.read_account_completion_status_v1(uuid, text, text)": "20e241ad3b8d4fa2d3a4c8a244865c8e",
    "function:public.issue_account_completion_status_v1(uuid, uuid, text, text)": "0d2525d2fb624e8d0fae6adc136bd674",
    "function:public.acknowledge_account_completion_status_v1(uuid, uuid, text, text)": "bc14b1410675fcede485c03a3627c2b3",
    "table:public.account_completion_configuration": "139e90a6afcd6964cecfdc24d0c29892",
    "table:public.account_completion_coverage": "eec77da40c7255910d948711e93ffd56",
    "table:public.account_save_obligations": "a2a5f712bb948f25cda83d0be4fcada9",
    "table:public.account_completion_executions": "072e94be84ba323a1b5477950cce8b12",
    "table:public.account_completion_stages": "c46341deacb4ae03e044c83f4b128abf",
    "table:public.account_completion_status_capabilities": "a3409a44227495343149739d49856c83",
    "trigger:auth.users.account_save_delete_guard": "bdca1f67ec23b0d8c9c7e62ec303a023",
    "trigger:public.sessions.zz_account_save_session_obligation": "4412df75c096a907afcb0327544c0fb2",
    "trigger:public.active_recording_lease.zz_account_save_obligation": "c026b47e3c8d91ab48cb5bf5619b49f2"
  }
]);
export const T2_CATALOG_STATES = Object.freeze(T2_CATALOG_DELTAS.reduce((states, delta) => {
  states.push(Object.freeze({ ...(states.at(-1) || {}), ...delta }));
  return states;
}, []));

// Separate forward release identities derived by executing the immutable C1 SQL.
// Historical stage0..6 above is never rewritten. Native replay must confirm these.
const T2_C1_RELEASE_DELTAS = Object.freeze([
  {
    "function:public.persist_ai_suggestion_with_authority_v1(uuid, uuid, jsonb, text, text, text, date, integer, integer)": "6ffe645c11f78b6c791b75a25599b36e",
    "function:public.record_ai_suggestion_cache_read_v1(uuid, uuid)": "b34511cc78472f292fc6551e4ef68021",
    "function:public.guard_unsettled_account_coaching_delete_v1()": "113e17795bee25f7f45024a43f0079c4",
    "function:public.persist_account_coaching_v1(uuid, boolean, uuid, uuid, jsonb, text, text, text, date, integer, integer)": "cb462f9515c1e98dfa4783c43583cb4f",
    "function:public.claim_account_pending_completion_v1(uuid, uuid, text)": "c56518f7af715dbcb77de3dbf585264b",
    "function:public.read_account_completion_status_v1(uuid, text, text)": "89284690dc031017e44bd06aabab8591",
    "function:public.fence_account_coaching_unknown_v1(uuid, uuid, uuid, uuid, text, text)": "274640d3e6b75cdb5b0be3af73a8ef45",
    "function:public.guard_account_coaching_ai_suggestions_write_v1()": "ee00356a3ebc8745fe83b84713656611",
    "table:public.account_coaching_fences": "dc85ef37535a4a5ee97dc01a3cd0afc3",
    "table:public.account_coaching_operations": "8fe20db2fff83ec60ac618ddcd627610",
    "table:public.ai_suggestion_authority_receipts": "8a930630dfb9928c7f88722432ffe3b7",
    "trigger:public.sessions.a_guard_account_coaching_ai_suggestions_update": "29e4d8a5d12c82c53a8868742c910253",
    "trigger:public.sessions.a_guard_account_coaching_ai_suggestions_insert": "9c7612f6b52ae2cf7c54a409783acff7"
  },
  {
    "function:public.record_progress_evaluation(uuid)": "3d08b1874d4202a727e8c67d7c5b6378",
    "function:public.converge_transcript_retention(uuid)": "5eaaa68a4f4749d51f358e76b29ada1b",
    "function:public.spe_converge_retention()": "323ffda94b366fee86ce443d3925dd02",
    "function:public._ss_retention_expired_derived_guard()": "d8031a066da2c6b99f9e8593f77ae3b9",
    "function:public._ss_retention_recovery_write_guard()": "59d52c569c611786333e0b54b80089e3",
    "function:public.complete_session_v2(uuid, text, integer, text, jsonb, integer, double precision, double precision, jsonb, jsonb, text)": "d4d5fa9ee94fddf6634acea7acf0f3ad",
    "function:public.sessions_set_transcript_state()": "aba4daf9abae1970987f36eaf8bf7d23",
    "function:public.arm_transcript_retention_for_save(uuid, uuid)": "dd34ab1692f7f65b92c8056357e58d48",
    "function:public.expire_transcripts_newest_one(uuid, integer)": "47abf83648384ae575060bc2c78369dd",
    "function:public.create_session_and_update_usage(jsonb, text, uuid, text, text, text)": "1b328206df8c69c34be7fe5f406ed3bd",
    "function:public._ss_retention_content_cohort(sessions)": "e04819fcd39355e7ec430a44ef002d76",
    "function:public.retention_content_free_compatible()": "8409c2c6c4154d9312cab6cdc534e571",
    "function:public._ss_retention_content_statement_lock()": "95fbbbfc161ca329413e13b3af4da520",
    "function:public._ss_retention_content_row_guard()": "44b51b9dc40454218e9652d605f14181",
    "table:public.transcript_retention_expiry_grants": "a8ca33f1b581b779e43e09b97da96745",
    "table:public.session_progress_content_evidence": "fda946aa0841b143d02a49c135fbaa7a",
    "table:public.transcript_retention_replacement_context": "897b8ae45db7fdf23f463139671193f5",
    "table:public.transcript_retention_function_pins": "a115db920f2d9045ee05a8e8b596da9e",
    "trigger:public.sessions.aa_retention_expired_derived_guard": "b17f6160ab9b40fd0d13e61bcdb34110",
    "trigger:public.sessions.aa_retention_content_row_guard": "941ddb6e392c02d3604881e2f0f2b4c5",
    "trigger:public.sessions.aa_retention_content_statement_lock": "0a4c5feeee5d71c44df4cf549dc70088",
    "trigger:public.transcript_retention_tombstones.aa_retention_recovery_write_guard": "dc3637c01a38f2262ab1028e5245b99c"
  }
].map(Object.freeze));

// Both identities are independently reproduced by the same pinned migration
// sources with their declared pre-existing function-default context. Expanded
// Production/native comparison found ONLY these inherited ACL differences.
// Never choose a context from an observed digest: the operational executable
// explicitly selects retained-production; disposable replay selects native.
const RETAINED_PRODUCTION_POST128 = Object.freeze({
  'function:public.record_progress_evaluation(uuid)': '05303c002e98a6d7e74653464c3374fa',
  'function:public.sessions_set_transcript_state()': '9f8558a346fc95825d9e6d2fbcef8c1f',
});

// Reviewed source is present in the release tree, but its installation is NOT
// admitted by these profiles. Absence covers the family, not just one overload.
const NEXT_RELEASE_SOURCE = Object.freeze({ version: '20261027192550',
  file: '20261027192550_account_completion_billing_settlement.sql',
  sha256: '398aa50b8db168acc0cee68a11a433b40bd3101af03e3051dcdc2c87b2bef45d' });

export function t2ExpectedCatalog(mode, version) {
  if (mode === 'verify' && version === 'release') return T2_CATALOG_STATES.at(-1);
  const index = T2_VERSIONS.indexOf(version);
  if (index < 0 || !['before', 'after'].includes(mode)) throw new Error('invalid T2 target/mode');
  return T2_CATALOG_STATES[index + (mode === 'after' ? 1 : 0)];
}

// Deliberately emits only booleans; no drain/capability/token values are read
// back. Enabling either authority needs its own reviewed operational procedure.
export function t2DisabledQuery(completionPresent) {
  return `SELECT json_build_object('billing_disabled',
    (SELECT count(*)=1 AND bool_and(singleton AND NOT checkout_workers_drained AND evidence_reference IS NULL)
      FROM public.account_billing_coordination)
    ${completionPresent ? ", 'completion_disabled',(SELECT count(*)=1 AND bool_and(singleton AND NOT enabled AND scope_digest IS NULL) FROM public.account_completion_configuration)" : ''})::text;`;
}

export function assertT2Disabled(actual, completionPresent) {
  const value = typeof actual === 'string' ? JSON.parse(actual) : actual;
  const keys = completionPresent ? ['billing_disabled', 'completion_disabled'] : ['billing_disabled'];
  if (!value || Object.keys(value).length !== keys.length || keys.some(key => value[key] !== true)) {
    throw new Error('T2 inactive authority prerequisite failed');
  }
  return { passed: true, checks: keys };
}

export function t2LedgerQuery(mode, version) {
  t2ExpectedCatalog(mode, version);
  const count = version === 'release' ? T2_VERSIONS.length
    : T2_VERSIONS.indexOf(version) + (mode === 'after' ? 1 : 0);
  const required = T2_VERSIONS.slice(0, count);
  const absent = T2_VERSIONS.slice(count);
  return `SELECT ((SELECT count(*) FROM supabase_migrations.schema_migrations
    WHERE version IN (${required.length ? required.map(literal).join(',') : "''"}))=${required.length}
    AND NOT EXISTS(SELECT 1 FROM supabase_migrations.schema_migrations
      WHERE version IN (${absent.length ? absent.map(literal).join(',') : "''"})))::text;`;
}

export function t2AdmissionQuery(enforced) {
  return `SELECT (EXISTS(SELECT 1 FROM pg_class c WHERE c.oid=to_regclass('public.active_recording_lease') AND c.relrowsecurity)
    AND (SELECT count(*) FROM pg_attribute WHERE attrelid=to_regclass('public.active_recording_lease')
      AND attname IN ('user_id','lease_id') AND atttypid='uuid'::regtype AND attnotnull AND NOT attisdropped)=2
    AND NOT EXISTS(SELECT 1 FROM pg_attribute a,LATERAL aclexplode(a.attacl) acl
      WHERE a.attrelid=to_regclass('public.active_recording_lease') AND acl.privilege_type IN ('INSERT','UPDATE','REFERENCES')
        AND acl.grantee<>(SELECT relowner FROM pg_class WHERE oid=a.attrelid)
        AND acl.grantee IS DISTINCT FROM (SELECT oid FROM pg_roles WHERE rolname='service_role'))
    ${enforced ? `AND has_table_privilege('authenticated','public.active_recording_lease','SELECT')
      AND NOT EXISTS(SELECT 1 FROM (VALUES('anon'),('authenticated')) roles(name),
        (VALUES('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE'),('REFERENCES'),('TRIGGER')) privileges(name)
        WHERE has_table_privilege(roles.name,'public.active_recording_lease',privileges.name))` : ''})::text;`;
}

// The first read selects a candidate only. The executable repeats this ledger in
// the SAME read-only snapshot as the actual catalog and rejects any drift.
export function t2ReleaseLedgerQuery() {
  return `SELECT coalesce(json_agg(version ORDER BY version),'[]'::json)::text
    FROM supabase_migrations.schema_migrations WHERE version >= '${T2_VERSIONS[0]}';`;
}

// PO 2026-11-29 (Claude path): 20261129230000 widens the receipts provider CHECK to anthropic_claude and replaces the
// persist body's provider check. Exactly these two fingerprinted objects change; every pre-Claude pin stays as it was.
// Derived from the exact release ledger's checked-in sources (tests/unit/t2MigrationPostflight.test.js proves both ways).
export const CLAUDE_PROVIDER_CATALOG_DELTA = Object.freeze({
  "function:public.persist_ai_suggestion_with_authority_v1(uuid, uuid, jsonb, text, text, text, date, integer, integer)": "db77253a8c2f44cf912bf7e3a9f6e0ce",
  "table:public.ai_suggestion_authority_receipts": "7572482610fe7a602ba7f3ab437b99e8",
});

export const COMPLETION_QUALIFICATION_CATALOG_DELTA = Object.freeze({
  "function:public.grant_account_completion_qualification_v1(text, uuid, uuid, text, text, text)": "f0ee1c1d47f931adb049168dc464c69e",
  "function:public.revoke_account_completion_qualification_v1(text, uuid)": "033a88b18af8b1eb6525742e2adb5399",
  "table:public.account_completion_qualification_grants": "95d06b3b0ab18844936e159d88c07532",
  "function:public.claim_account_pending_completion_v1(uuid, uuid, text)": "e0de0bea761070b0df583f482c373b3d",
  "function:public.complete_account_pending_completion_v1(uuid, uuid, uuid, text)": "bfd9d457ef1df3c50e5b99683a837633",
  "function:public.read_account_completion_status_v1(uuid, text, text)": "3e955172737569c4462b1ebf7ad91bf9",
  "function:public._account_completion_lock_v1(uuid, uuid, uuid, text)": "70dc0c952eee25da39081398f5143fa1",
  "table:public.account_completion_coverage": "7c943c0c87791c3d87aa8d9851c5aba6",
});
export const CLOSURE_REPLAY_RETENTION_CATALOG_DELTA = Object.freeze({
  "function:public._account_closure_attempt_email_v1(account_closure_attempts)": "bf592f750d41c980f19b8a6f3f51e0ab",
  "function:public._drop_terminal_account_completion_coverage_v1()": "9d9caa90a6efb1ba90f9d980d419c58a",
  "function:public._keep_closure_trial_binding_v1()": "10238876400e379ac668269205e4bf43",
  "function:public._minimize_terminal_account_closure_email_v1()": "cadc477d844f0a310500be3073df4b49",
  "table:public.account_completion_qualification_grants": "1816f62143d3e22cfc368ed081561950",
  "table:public.trial_entitlements": "be661cb178baa7aa4934173392768da6",
  "function:public.purge_expired_account_closure_replay_v1()": "24695a30147fa64f3b32514796bdc457",
  "function:public.record_account_closure_auth_state(uuid, uuid, text)": "46cdd6231df6508fd6cc2cee76b63be1",
  "function:public.verify_account_closure_residue_with_drain(uuid, uuid, uuid, bigint, text, jsonb)": "3af3988ba66ad766ab93a3830dfe0a39",
  "function:public.read_account_completion_status_v1(uuid, text, text)": "a15b518c9896a52bc1024cee9b9775bf",
  "function:public.inspect_account_closure_authority(uuid, uuid, uuid, bigint, text, jsonb)": "51f1cb15f0df5359412cb201f47d891c",
  "table:public.account_closure_attempts": "8ae204566d7d0709659e12811997196b",
});

// #1900 / J1.e (20261205030000): of the T2 inventory only complete_session_v2 changes (its #1900 trial-take line). Derived by
// executing the exact release ledger's checked-in sources with and without the migration (PGlite, retained-production context;
// tests/unit/t2MigrationPostflightTakeCrossesExpiry.test.js reproduces it). CREATE OR REPLACE keeps the owner and ACL, so the
// native and retained-production identities are the same.
export const TAKE_CROSSES_EXPIRY_CATALOG_DELTA = Object.freeze({
  "function:public.complete_session_v2(uuid, text, integer, text, jsonb, integer, double precision, double precision, jsonb, jsonb, text)": "0529ea7e5237303726150c3f81abc268",
});
// The functions 20261205030000 defines, each checked by its source body: the two owner-only helpers (no API role may execute
// either) and the two replaced functions outside the T2 inventory. complete_session_v2 is checked by the C1 row and the catalog.
const TAKE_CROSSES_EXPIRY_HELPERS = Object.freeze(['public._ss_take_admitted_in_trial_1900(uuid,uuid)', 'public._ss_product_access_at_clock_1900(uuid)']);
const TAKE_CROSSES_EXPIRY_REPLACED = Object.freeze(['public.update_user_usage(integer,text,uuid)',
  'public.persist_account_coaching_with_consent_v1(uuid,boolean,uuid,uuid,jsonb,text,text,text,date,integer,integer,integer)']);
const TAKE_CROSSES_EXPIRY_C1 = 'public.complete_session_v2(uuid,text,integer,text,jsonb,integer,double precision,double precision,jsonb,jsonb,text)';
// #2079 (20261205160000): of the T2 inventory, create_session_and_update_usage changes (its at-cap lease), and the
// save-obligation lease trigger function and account_save_obligations change (the lease's start, kept past release). Derived
// the same way as #1900's delta (tests/unit/t2MigrationPostflightAtCapLease.test.js reproduces it). create_session_and_update_usage
// is also a C1 function, so the C1 checker expects its #2079 body; #1900's admission helper, which #2079 also replaces, is
// checked by #1900's catalog row against its #2079 body.
export const AT_CAP_LEASE_CATALOG_DELTA = Object.freeze({
  "function:public._account_save_lease_obligation_v1()": "23615ebc54231353ce85efc77e0428da",
  "table:public.account_save_obligations": "9ebabe17b5e350856f582cbf669cf2a2",
  "function:public.create_session_and_update_usage(jsonb, text, uuid, text, text, text)": "41e33b1f31359fb51164fd27823b4e7c",
});
const AT_CAP_LEASE_C1 = 'public.create_session_and_update_usage(jsonb,text,uuid,text,text,text)';
// Every function 20261205160000 defines, in source order: the C1 function, the T2 lease trigger function, #1900's helper.
const AT_CAP_LEASE_DEFINED = Object.freeze([AT_CAP_LEASE_C1, 'public._account_save_lease_obligation_v1()',
  'public._ss_take_admitted_in_trial_1900(uuid,uuid)']);
// #2090 (20261207140000): of the T2 inventory only complete_session_v2 changes again (its at-cap first completion). Derived the
// same way as #1900's delta (tests/unit/t2MigrationPostflightAtCapFirstCompletion.test.js reproduces it). complete_session_v2 is a
// C1 function, so the C1 checker expects its #2090 body. The migration defines nothing else.
export const AT_CAP_FIRST_COMPLETION_CATALOG_DELTA = Object.freeze({
  "function:public.complete_session_v2(uuid, text, integer, text, jsonb, integer, double precision, double precision, jsonb, jsonb, text)": "15eff6a2f4b83cf284afbbe7c426f344",
});
const AT_CAP_FIRST_COMPLETION_DEFINED = Object.freeze([TAKE_CROSSES_EXPIRY_C1]);
// J5.c (20261208010000): of the T2 inventory nothing changes. Its seven functions, three sessions columns, two CHECKs, two sessions
// triggers and its Supabase Cron job are all new and outside the T2 catalog (its own exact postflight proves each of them), and it
// replaces no T2 or C1 function. tests/unit/t2MigrationPostflightClosedTabCheckpoint.test.js reproduces the empty delta on PGlite.
export const CLOSED_TAB_CHECKPOINT_CATALOG_DELTA = Object.freeze({});
// #2062: exact postflight fingerprints reproduced by replaying the checked-in schema on a disposable PostgreSQL catalog.
// This includes the wrapped lease RPC, its now-private predecessor, every added RPC, the private tables and both write guards.
export const STRICT_APP_INSTANCE_CATALOG_DELTA = Object.freeze({
  "function:public.check_app_instance(uuid)": "e0322c57125b95e20ad9cdac01e1f3e4",
  "function:public.renew_app_instance(uuid)": "56ae3541f183b4cd0b9bf2beef0fb9b1",
  "function:public._ss_acquire_recording_lease_before_app_instance(uuid, text, boolean)": "97959cd2ef99da5d60ab752597c6225e",
  "function:public.open_app_instance(uuid)": "c14b5553b6907ac26a3e6d0929eb931f",
  "function:public.close_app_instance(uuid)": "c932916cfc69fd48fb8a8dbeb049e693",
  "function:public.set_app_instance_enforcement(boolean)": "0016b4060fd44272f43b2f57befdf518",
  "function:public._ss_app_instance_enforced()": "cab743ab51803fa0ec0510e30dca53df",
  "function:public._ss_app_auth_session()": "38150d2df9c52394ead54fd65c6b46c0",
  "function:public._ss_app_instance_request_id()": "ba275fcf9aa1686ada96ecd5cfdf442d",
  "function:public._ss_app_instance_holds(uuid, boolean)": "4fb8f658bc496ef0d7329801e22643bf",
  "function:public._ss_admitted_app_write()": "bf176d09365401bf7544197409e87d15",
  "function:public.acquire_recording_lease(uuid, text, boolean)": "eaf52dd06838468ce11ae2cdca9647e8",
  "table:public.app_instance_rollout": "a1ac8be170098a8ba0c76e21b7687706",
  "table:public.active_app_instance": "e5176669ae998dcd7ac1827a8f1c79a2",
  "trigger:public.sessions.ss_admitted_app_write": "689448e157f3e9fb281cebd6550e8905",
  "trigger:public.active_recording_lease.ss_admitted_app_recording_write": "01ff3b9278c7730d961d104502d1c616"
});
const strictAppInstanceNames = (kind) => Object.keys(STRICT_APP_INSTANCE_CATALOG_DELTA)
  .filter(key => key.startsWith(kind + ':public.'))
  .map(key => kind === 'trigger' ? key.split('.').at(-1) : key.split(':public.')[1].split('(')[0]);

// The C1 functions 20261222160000 replaces, sorted. The source checker follows exactly these two.
const NEVER_BILLED_C1 = ['public.claim_account_pending_completion_v1(uuid,uuid,text)',
  'public.read_account_completion_status_v1(uuid,text,text)'];
// Pinned logical catalog changes from replaying each reviewed successor SQL.
const OBSERVER_SUCCESSORS = [
  [APP_INSTANCE_RELOAD_HANDOFF_MIGRATION, {
    'function:public.renew_app_instance(uuid)': 'a06728415d61d86650cc0ed6d78c9273',
    'function:public.release_app_instance(uuid)': '59ce4987dab14ff8f76a4f6c423626f3',
    'function:public.handoff_app_instance(uuid, uuid)': '9c7de00926c49a0d108ff0088ccc420f',
    'table:public.active_app_instance': 'c7acfc055fedefd75750b94db3125dd3',
  }],
  [FEEDBACK_FENCE_OPEN_LOCK_MIGRATION, {
    'function:public.open_rwt_feedback_fence_v1(uuid, jsonb, text, integer)': '2edcdea70322cba9654c4d6b06d6cb39',
  }],
  [RUN_OWNED_START_RECOVERY_MIGRATION, {
    'function:public.recover_run_owned_interrupted_start_v1(text, text)': '4dc3fc6fce50492ee60c78d77c561637',
    'function:public.register_run_owned_start_recovery_pin_v1(text, text)': '65fd48c156fddbe2dcf22f281f13087d',
    'function:public.read_run_owned_start_recovery_v1(text)': '43e92358d910bf26187050bdad637662',
    'function:public.read_run_owned_start_recovery_account_v1(text, text)': '7ab089784de74bfbead49ea184b01289',
    'table:public.run_owned_start_recovery_targets': 'fd6e633efb6dc90797be99b60317c7f0',
  }],
  [RUN_OWNED_START_RECOVERY_REPIN_MIGRATION, {
    'function:public.repin_run_owned_start_recovery_j7c_v1(text)': '33a0ead6c3305634d6ba24af80eff0d2',
  }],
  [RUN_OWNED_START_RECOVERY_REPIN_TYPED_MIGRATION, {
    'function:public.repin_run_owned_start_recovery_j7c_v1(text)': 'e24e9a139eda0ccb84108464d6d537cd',
  }],
  // The observer projection is proved by its own exact postflight, outside the T2 inventory.
  [CANARY_READINESS_REFRESH_MIGRATION, {}],
  // #2255: the J1.e recovery adds no T2 object; its refused-save correction replaces the save function in one dispatch.
  [J1E_COMPLETED_TAKE_RECOVERY_MIGRATION, {}],
  [REFUSED_SAVE_MIGRATION, {
    'function:public.create_session_and_update_usage(jsonb, text, uuid, text, text, text)': 'da7e198eeab5cfc5fd29d8a18ed00436',
  }],
  // Never-billed deletion replaces exactly these six inventoried functions (the claim and the stage begin carry the superseded-
  // execution recheck); every other pin (the configuration table included)
  // is unchanged. The first four fingerprints were reproduced natively by replaying the checked-in chain, whose pre-candidate
  // values equal the current pins. The claim and stage-begin fingerprints are PostgreSQL WASM-derived (the same replay reproduces
  // the four native values exactly) and stay labelled so until the hosted native replay confirms them.
  [NEVER_BILLED_DELETION_MIGRATION, {
    'function:public.begin_account_checkout(uuid)': 'ded6b407483522761dedb3fe9292a5e3',
    'function:public._account_completion_lock_v1(uuid, uuid, uuid, text)': '467ac480f6223269927a9313a293c01a',
    'function:public.acknowledge_account_completion_status_v1(uuid, uuid, text, text)': '729dded9b4d14c6047204db387f52a2d',
    'function:public.read_account_completion_status_v1(uuid, text, text)': '5c334e4904dc230fe4ef4c6b8c45d6d5',
    'function:public.claim_account_pending_completion_v1(uuid, uuid, text)': '3b618bfcdee8ea148189343ec4ec6acb',
    'function:public.begin_account_completion_stage_v1(uuid, uuid, uuid, text, text)': '1bb00ca1e3a7eb81e3c436f548612eca',
  }],
  // Deletion admission replaces the two pending-request entry points with scope-carrying signatures (the old ones are dropped, so
  // null removes their pins) and adds one private helper. PostgreSQL WASM-derived, labelled so until the hosted native replay
  // confirms them.
  [DELETION_ADMISSION_MIGRATION, {
    'function:public.issue_account_closure_pending_token(uuid, text)': null,
    'function:public.begin_account_closure_pending(uuid, text, boolean)': null,
    'function:public.issue_account_closure_pending_token(uuid, text, text)': '8fb8c09c5c5864edecfbfbe6d347a1a6',
    'function:public.begin_account_closure_pending(uuid, text, boolean, text)': '528b26b23d6816176d8e5f0ba36eba4e',
    'function:public._account_closure_admission_v1(uuid, text)': '92cb1bd24839a33a4ae1469d68e450ea',
  }],
  // #29 changes only column ACLs on user_goals, outside the T2 inventory; its exact postflight proves those ACLs.
  [GOAL_SYNC_MIGRATION, {}],
  // PGlite replay reproduced the exact predecessor fingerprint, then this new catalog fingerprint.
  [TRIAL_RETRY_SAVE_MIGRATION, {
    'function:public.create_session_and_update_usage(jsonb, text, uuid, text, text, text)': '61120816813a280038f8d5e0663e9841',
    'function:public._ss_take_admitted_in_trial_1900(uuid, uuid)': '7ce8f083398afa55948969f5f1a71c7d',
    'table:public.trial_expiry_save_admissions': '027967d229c4051eef0902a7a1973776',
  }],
];

// One coaching generation per take replaces only the coaching admission and adds its one index, after checking its exact predecessor body. It is
// independent of the rows above, so it is admitted only as the ledger's last row, after any successor prefix admitted without it.
// The fingerprints are what the PGlite replay of the installed chain plus this exact file produces, and a local native
// PostgreSQL 17 replay of the same chain reproduced them. The hosted native matrix withholds this migration, so it has not run there.
const ONE_COACHING_GENERATION_SUCCESSOR = [ONE_COACHING_GENERATION_MIGRATION, {
  'function:public.begin_account_coaching_v1(uuid, uuid, uuid)': '5ddeee36133bad6506a4b8c453f81e02',
  'table:public.account_coaching_operations': 'a9f5bd6c12702b01928a293094241497',
}];

// The charged coaching day replaces only the allowance's counting function, after checking its exact predecessor body. It is just as
// independent, so it too is admitted only as the ledger's last row, with or without one coaching generation per take before it.
// PGlite replay reproduced the exact predecessor fingerprint, then this one; the hosted native matrix withholds this migration.
const COACHING_CHARGED_DAY_SUCCESSOR = [COACHING_CHARGED_DAY_MIGRATION, {
  'function:public.consume_ai_suggestion_quota__unguarded(integer)': 'f77b5396887be3a9447f0e6c7849160e',
}];

// The deciding check of each Focus point adds one optional evidence field and replaces only the finalize body behind the wrapper, after
// checking its exact predecessor. It is as independent, so it too is admitted only as the ledger's last row, after either of those two.
// Only the function is fingerprinted: the table predates the pinned chain and carries the platform's default grants, which a replay does
// not reproduce, so its field, constraint and row security are proven by the migration's own postflight instead.
const FOCUS_DECIDED_BY_SUCCESSOR = [FOCUS_DECIDED_BY_MIGRATION, {
  'function:public.objective_finalize_evidence_v1__unguarded(uuid, jsonb)': 'b55c9651a311130835591247ffbb75b6',
}];

// Transcript points add one sessions column with its write guard, and one service-only function. They replace nothing, so they too are
// admitted only as the ledger's last row, after any of those three. The column and its triggers are proven by the migration's own postflight.
const TRANSCRIPT_POINTS_SUCCESSOR = [TRANSCRIPT_POINTS_MIGRATION, {
  'function:public.guard_transcript_points_write_v1()': 'acaf1952b6ab1f9b8fad7ee9ed71f36f',
  'function:public.save_transcript_points_v1(uuid, uuid, integer, jsonb, jsonb)': 'fd617fc4032faaee7083c3eb547f7992',
}];

// The feedback reply address replaces only the report ownership trigger's function and adds one column, proven by its own postflight.
// It is independent, so it too is admitted only as the ledger's last row.
const FEEDBACK_REPLY_EMAIL_SUCCESSOR = [FEEDBACK_REPLY_EMAIL_MIGRATION, {
  'function:public.enforce_report_session_ownership()': 'a005e56eb76f077c1280545ad1a179a0',
}];

// Deletion for paying customers replaces the never-billed rule and the activation, recovery and checkout functions, and adds the record of
// each portal opening. It is admitted only as the ledger's last row, and only with both never-billed deletion and deletion admission
// installed. It redefines none of the C1 functions. PostgreSQL WASM-derived, labelled so until the hosted native replay confirms them.
const PAID_ACCOUNT_DELETION_SUCCESSOR = [PAID_ACCOUNT_DELETION_MIGRATION, {
  'function:public._account_closure_admission_v1(uuid, text)': '77c48138af0959465874305f09970d3a',
  'function:public._account_completion_activation_refusal_v1()': 'd43ce194b6a47f18c16c675ef6f3cb19',
  'function:public._account_completion_lock_v1(uuid, uuid, uuid, text)': 'c59f2dc03f56eabbc11ae8c2c29931e4',
  'function:public._account_completion_unbegun_v1(uuid, uuid)': '81a1d7d576533bc1888cad56d11b1126',
  'function:public._account_deletion_eligible_v1(uuid, uuid)': '358b30eed36e02479511d8dd8499602a',
  'function:public._account_workers_settled_v1(jsonb)': '8f19f6af1a9a2fafad08151e1f9f0f72',
  'function:public.acknowledge_account_completion_status_v1(uuid, uuid, text, text)': '3162c8637ae192e07cc1bbfd99a5fb7c',
  'function:public.begin_account_checkout(uuid)': '7d458e936f63fc0b9ab96b021f7ec249',
  'function:public.begin_account_portal_v1(uuid, jsonb)': '0672c6691a02e6f3500252d19512207d',
  'function:public.confirm_account_completion_activation_v1(uuid, text, text)': '809aec1ffe014b0a05cbfce5ab7eecd1',
  'function:public.finish_account_portal_v1(uuid, uuid)': '6585116f0994292cf67c64843bfcd3ba',
  'function:public.inspect_account_portal_v1(uuid)': '3bd1ee25fe57c26bedeaa063a6883b55',
  'function:public.propose_account_completion_activation_v2(text, text, text, jsonb)': 'c233359a5d5bd036105c878bf2df1ba6',
  'function:public.reconcile_interrupted_account_completion_v2(uuid, text)': '571f6fb067fdac848a652e9e2e208488',
  'function:public.release_unstarted_account_completion_v2(uuid, text)': '5a7cb72a60190ffd1f7408b0f02e1817',
  'function:public.resume_interrupted_account_completion_v2(uuid, text)': '2f5243fe9d675322bd92cac9604eab91',
  'function:public.retire_disabled_account_completion_coverage_v2(uuid, text)': 'fcba69b229a8434206c3432530847913',
  'table:public.account_completion_activations': 'f70dc60c548abd5585394748339c5298',
  'table:public.account_portal_operations': '03a983523add8b9b38c6bc3ae630b48a',
}];

// The refund follow-up signal adds one table and two functions and replaces nothing. It sorts early but is applied last, so it is admitted in
// its version place only on a ledger that ends with paying-customer deletion and holds this release's other rows. The functions and the
// table's closed grants are fingerprinted here; its own postflight proves its rules. Confirmed on native PostgreSQL 17
// (tests/db/account-closure-admission-realpg.test.mjs).
const STRIPE_REFUND_FOLLOWUPS_SUCCESSOR = [STRIPE_REFUND_FOLLOWUPS_MIGRATION, {
  'function:public.reconcile_stripe_refund_followup(text, text, text, text)': '84db0d4efc2c801548b90575cd2de6da',
  'function:public.record_stripe_refund_followup(text, text, boolean, text)': '7f1f9c81aed518611d2df401623b05ad',
  'table:public.stripe_refund_followups': 'ad638beed8acff0682c23bbeb2d4a025',
}];

// The service-only grants change permissions on seven functions, none of them in this catalog, so no fingerprint moves here; the exact
// apply's own before/after check proves those permissions. Admitted only as the ledger's last row, directly after paid account deletion.
const SERVICE_ONLY_RPC_GRANTS_SUCCESSOR = [SERVICE_ONLY_RPC_GRANTS_MIGRATION, {}];

// A finished zero filler count (#1472) replaces only the Progress evaluation, whose inherited default grants differ between the two declared
// contexts exactly as they already do after 128. Admitted only as the ledger's last row, directly after the service-only grants. Both
// fingerprints come from a PGlite replay that first reproduced both predecessors.
const FINISHED_ZERO_FILLER_SUCCESSOR = [FINISHED_ZERO_FILLER_MIGRATION, {
  'function:public.record_progress_evaluation(uuid)': '910ef469a38ed1b6714c11556ef1eebe',
}];
// The one-operation coaching charge adds one column to the coaching operations and one function, and replaces nothing. Admitted only as the
// ledger's last row, directly after the finished zero filler count. Both fingerprints come from the same PGlite replay, which first
// reproduced the operations table's fingerprint before it.
const COACHING_CHARGE_ONCE_SUCCESSOR = [COACHING_CHARGE_ONCE_MIGRATION, {
  'function:public.consume_ai_suggestion_quota_once_v1(uuid, uuid, integer)': 'd1e9531e08afae83dccb72bfaf3af7cd',
  'table:public.account_coaching_operations': '790e44cf3590946ae989d638e7a6827e',
}];
// The one-method average pace replaces only the body behind the payment-wall wrapper, so that body joins the catalog here. Admitted only as
// the ledger's last row, directly after the one-operation coaching charge. Its fingerprint comes from the same PGlite replay.
const ONE_PACE_METHOD_SUCCESSOR = [ONE_PACE_METHOD_MIGRATION, {
  'function:public.get_analytics_summary__unguarded(uuid)': 'e91634d34afb3c1d83aa2e1d5fae5fcf',
}];
// Removing one saved transcript adds one function and replaces nothing. Admitted only as the ledger's last row, directly after the
// one-method average pace. Its fingerprint comes from the same PGlite replay.
const REMOVE_SAVED_TRANSCRIPT_SUCCESSOR = [REMOVE_SAVED_TRANSCRIPT_MIGRATION, {
  'function:public.remove_saved_transcript_v1(uuid)': 'dc1bc5c9cad38606300d864c850ec34a',
}];
const RETAINED_PRODUCTION_FINISHED_ZERO = Object.freeze({
  'function:public.record_progress_evaluation(uuid)': '804032a3923a99c212a7550eefc15511',
});

export function t2ReleaseContract(root, installed, options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)
    || Object.keys(options).some(key => key !== 'catalogContext')) {
    throw new Error('T2 release catalog context unknown');
  }
  const catalogContext = Object.hasOwn(options, 'catalogContext') ? options.catalogContext : 'native-replay';
  if (!['native-replay', 'retained-production'].includes(catalogContext)) {
    throw new Error('T2 release catalog context unknown');
  }
  const originalLedger = typeof installed === 'string' ? JSON.parse(installed) : installed;
  // The history query sorts by version, not by wall-clock apply order. Admit this one exact row in its version place,
  // then validate every earlier/later migration with the same existing contract. Reject disorder and duplicate rows.
  const instanceVersion = STRICT_APP_INSTANCE_MIGRATION.version;
  const strictAppInstance = Array.isArray(originalLedger) && originalLedger.includes(instanceVersion);
  const instanceMessage = 'T2 strict app-instance migration source, predecessor or ledger mismatch';
  if (strictAppInstance && JSON.stringify(originalLedger) !== JSON.stringify([...new Set(originalLedger)].sort())) {
    throw new Error(instanceMessage);
  }
  // Without every one of the four before it, the refund row stays in place and is refused below like any unknown row.
  const refundFollowups = strictAppInstance && originalLedger.includes(STRIPE_REFUND_FOLLOWUPS_MIGRATION.version)
    && [DELETION_ADMISSION_MIGRATION, TRANSCRIPT_POINTS_MIGRATION, FEEDBACK_REPLY_EMAIL_MIGRATION, PAID_ACCOUNT_DELETION_MIGRATION]
      .every(({ version }) => originalLedger.includes(version));
  const ledgerWithObserver = strictAppInstance ? originalLedger.filter(version => version !== instanceVersion
    && !(refundFollowups && version === STRIPE_REFUND_FOLLOWUPS_MIGRATION.version)) : originalLedger;
  // PO 2026-11-29 (Claude path): the review evidence table (20261129190000) follows Focus partial coverage, and the Claude
  // provider migration (20261129230000) follows it. Each is admitted only with its predecessor and its exact reviewed bytes.
  const exactSource = (migration, message) => {
    const file = join(root, 'backend/supabase/migrations', migration.file);
    if (!lstatSync(file).isFile() || realpathSync(file) !== file
      || createHash('sha256').update(readFileSync(file)).digest('hex') !== migration.sha256) throw new Error(message);
  };
  // The observer still directly follows J5.c. Only a contiguous prefix of its reviewed
  // successors may follow it. Keep every row in the exact snapshot and verify all sources.
  const observer = CANARY_READINESS_OBSERVER_MIGRATION;
  const observerIndex = Array.isArray(ledgerWithObserver) ? ledgerWithObserver.indexOf(observer.version) : -1;
  const canaryReadinessObserver = observerIndex !== -1;
  const observerMessage = 'T2 canary readiness observer migration source or predecessor mismatch';
  const observedAfter = canaryReadinessObserver ? ledgerWithObserver.slice(observerIndex + 1) : [];
  const removeSavedTranscript = observedAfter.at(-1) === REMOVE_SAVED_TRANSCRIPT_MIGRATION.version;
  const beforeRemove = removeSavedTranscript ? observedAfter.slice(0, -1) : observedAfter;
  const onePaceMethod = beforeRemove.at(-1) === ONE_PACE_METHOD_MIGRATION.version;
  const beforeOnePace = onePaceMethod ? beforeRemove.slice(0, -1) : beforeRemove;
  const coachingChargeOnce = beforeOnePace.at(-1) === COACHING_CHARGE_ONCE_MIGRATION.version;
  const beforeChargeOnce = coachingChargeOnce ? beforeOnePace.slice(0, -1) : beforeOnePace;
  const finishedZeroFiller = beforeChargeOnce.at(-1) === FINISHED_ZERO_FILLER_MIGRATION.version;
  const beforeFinishedZero = finishedZeroFiller ? beforeChargeOnce.slice(0, -1) : beforeChargeOnce;
  const serviceOnlyGrants = beforeFinishedZero.at(-1) === SERVICE_ONLY_RPC_GRANTS_MIGRATION.version;
  const beforeGrants = serviceOnlyGrants ? beforeFinishedZero.slice(0, -1) : beforeFinishedZero;
  const paidDeletion = beforeGrants.at(-1) === PAID_ACCOUNT_DELETION_MIGRATION.version;
  const beforePaid = paidDeletion ? beforeGrants.slice(0, -1) : beforeGrants;
  const feedbackReply = beforePaid.at(-1) === FEEDBACK_REPLY_EMAIL_MIGRATION.version;
  const beforeReply = feedbackReply ? beforePaid.slice(0, -1) : beforePaid;
  const transcriptPoints = beforeReply.at(-1) === TRANSCRIPT_POINTS_MIGRATION.version;
  const beforePoints = transcriptPoints ? beforeReply.slice(0, -1) : beforeReply;
  const focusDecidedBy = beforePoints.at(-1) === FOCUS_DECIDED_BY_MIGRATION.version;
  const beforeDecidedBy = focusDecidedBy ? beforePoints.slice(0, -1) : beforePoints;
  const coachingChargedDay = beforeDecidedBy.at(-1) === COACHING_CHARGED_DAY_MIGRATION.version;
  const beforeChargedDay = coachingChargedDay ? beforeDecidedBy.slice(0, -1) : beforeDecidedBy;
  const oneCoachingGeneration = beforeChargedDay.at(-1) === ONE_COACHING_GENERATION_MIGRATION.version;
  const observedSuccessors = oneCoachingGeneration ? beforeChargedDay.slice(0, -1) : beforeChargedDay;
  // The separately approved goal grant may install before deletion admission. Admit only that exact terminal row
  // on the already admitted never-billed predecessor, not a general hole in the successor chain. The full original
  // ledger is still compared in the snapshot, and the goal source pin is still checked below.
  const goalBeforeAdmission = observedSuccessors.at(-1) === GOAL_SYNC_MIGRATION.version
    && !observedSuccessors.includes(DELETION_ADMISSION_MIGRATION.version);
  const retryInstalled = observedSuccessors.at(-1) === TRIAL_RETRY_SAVE_MIGRATION.version;
  // Only the three independent later rows are optional when the exact retry migration is installed.
  // The refused-save pair and every earlier required successor still have to be present in order.
  const optionalRetry = new Set([NEVER_BILLED_DELETION_MIGRATION, DELETION_ADMISSION_MIGRATION, GOAL_SYNC_MIGRATION]);
  const admittedSuccessors = retryInstalled
    ? OBSERVER_SUCCESSORS.filter(([migration]) => !optionalRetry.has(migration) || observedSuccessors.includes(migration.version))
    : goalBeforeAdmission
      ? OBSERVER_SUCCESSORS.filter(([migration]) => migration !== DELETION_ADMISSION_MIGRATION)
      : OBSERVER_SUCCESSORS;
  if (canaryReadinessObserver && (observerIndex === 0
    || ledgerWithObserver[observerIndex - 1] !== CLOSED_TAB_CHECKPOINT_MIGRATION.version
    || (retryInstalled && observedSuccessors.includes(DELETION_ADMISSION_MIGRATION.version) && !observedSuccessors.includes(NEVER_BILLED_DELETION_MIGRATION.version))
    || (removeSavedTranscript && !onePaceMethod)
    || (onePaceMethod && !coachingChargeOnce)
    || (coachingChargeOnce && !finishedZeroFiller)
    || (finishedZeroFiller && !serviceOnlyGrants)
    || (serviceOnlyGrants && !paidDeletion)
    || (paidDeletion && [NEVER_BILLED_DELETION_MIGRATION, DELETION_ADMISSION_MIGRATION].some(({ version }) => !observedSuccessors.includes(version)))
    || observedSuccessors.some((version, index) => admittedSuccessors[index]?.[0].version !== version))) {
    throw new Error(observerMessage);
  }
  const successors = [...admittedSuccessors.slice(0, observedSuccessors.length),
    ...(oneCoachingGeneration ? [ONE_COACHING_GENERATION_SUCCESSOR] : []),
    ...(coachingChargedDay ? [COACHING_CHARGED_DAY_SUCCESSOR] : []),
    ...(focusDecidedBy ? [FOCUS_DECIDED_BY_SUCCESSOR] : []),
    ...(transcriptPoints ? [TRANSCRIPT_POINTS_SUCCESSOR] : []),
    ...(feedbackReply ? [FEEDBACK_REPLY_EMAIL_SUCCESSOR] : []),
    ...(paidDeletion ? [PAID_ACCOUNT_DELETION_SUCCESSOR] : []),
    ...(serviceOnlyGrants ? [SERVICE_ONLY_RPC_GRANTS_SUCCESSOR] : []),
    ...(finishedZeroFiller ? [FINISHED_ZERO_FILLER_SUCCESSOR] : []),
    ...(coachingChargeOnce ? [COACHING_CHARGE_ONCE_SUCCESSOR] : []),
    ...(onePaceMethod ? [ONE_PACE_METHOD_SUCCESSOR] : []),
    ...(removeSavedTranscript ? [REMOVE_SAVED_TRANSCRIPT_SUCCESSOR] : []),
    ...(refundFollowups ? [STRIPE_REFUND_FOLLOWUPS_SUCCESSOR] : [])];
  // #2255's exact-apply allowlist approves the recovery only together with its refused-save correction, in one dispatch, so
  // release qualification refuses a ledger that ends between them.
  if (successors.some(([migration]) => migration === J1E_COMPLETED_TAKE_RECOVERY_MIGRATION)
    && !successors.some(([migration]) => migration === REFUSED_SAVE_MIGRATION)) {
    throw new Error(`T2 observer successor pair incomplete: ${J1E_COMPLETED_TAKE_RECOVERY_MIGRATION.version}`);
  }
  if (canaryReadinessObserver) exactSource(observer, observerMessage);
  for (const [migration] of successors) {
    exactSource(migration, `T2 observer successor source mismatch: ${migration.version}`);
  }
  const successorDelta = Object.assign({}, ...successors.map(([, delta]) => delta));
  // A null pin is a signature a successor dropped: it leaves the expected catalog rather than holding a fingerprint.
  const successorNames = kind => Object.keys(successorDelta).filter(key => key.startsWith(kind + ':public.') && successorDelta[key] !== null)
    .map(key => key.slice(kind.length + ':public.'.length).split('(')[0]);
  const ledgerFull = canaryReadinessObserver ? ledgerWithObserver.slice(0, observerIndex) : ledgerWithObserver;
  // J5.c (20261208010000) sorts after #2090, so it is admitted only as the ledger's last row, only directly after #2090's row
  // (which then must be admitted as below), only with #2062 installed (its settle path reads the one-instance admission, and the
  // exact apply gate requires #2062 first) and only with its exact reviewed bytes.
  const closedTabMessage = 'T2 closed-tab checkpoint migration source or predecessor mismatch';
  const closedTabCheckpoint = Array.isArray(ledgerFull) && ledgerFull.includes(CLOSED_TAB_CHECKPOINT_MIGRATION.version);
  if (closedTabCheckpoint && (ledgerFull.at(-1) !== CLOSED_TAB_CHECKPOINT_MIGRATION.version
    || ledgerFull.at(-2) !== AT_CAP_FIRST_COMPLETION_MIGRATION.version || !strictAppInstance)) throw new Error(closedTabMessage);
  const ledgerFirst = closedTabCheckpoint ? ledgerFull.slice(0, -1) : ledgerFull;
  // #2090 (20261207140000) sorts after #2079, so it is admitted only as the ledger's last row (before J5.c's, if installed), only
  // directly after #2079's row (which then must be admitted as below) and only with its exact reviewed bytes.
  const firstCompletionMessage = 'T2 at-cap first-completion migration source or predecessor mismatch';
  const atCapFirstCompletion = Array.isArray(ledgerFirst) && ledgerFirst.includes(AT_CAP_FIRST_COMPLETION_MIGRATION.version);
  if (atCapFirstCompletion && (ledgerFirst.at(-1) !== AT_CAP_FIRST_COMPLETION_MIGRATION.version
    || ledgerFirst.at(-2) !== AT_CAP_LEASE_MIGRATION.version)) throw new Error(firstCompletionMessage);
  const ledgerRaw = atCapFirstCompletion ? ledgerFirst.slice(0, -1) : ledgerFirst;
  // #2079 (20261205160000) sorts after #1900, so it is admitted only as the ledger's last row, only directly after #1900's row
  // (which then must be admitted as below) and only with its exact reviewed bytes.
  const atCapMessage = 'T2 at-cap lease migration source or predecessor mismatch';
  const atCapLease = Array.isArray(ledgerRaw) && ledgerRaw.includes(AT_CAP_LEASE_MIGRATION.version);
  if (atCapLease && (ledgerRaw.at(-1) !== AT_CAP_LEASE_MIGRATION.version
    || ledgerRaw.at(-2) !== TAKE_CROSSES_EXPIRY_MIGRATION.version)) throw new Error(atCapMessage);
  const ledgerIn = atCapLease ? ledgerRaw.slice(0, -1) : ledgerRaw;
  // #1900 / J1.e (20261205030000) sorts after every other release row, so it is admitted only as the ledger's last row, only on
  // a ledger this contract admits without it that holds every release row the exact apply gate requires before it (through
  // the #1906 save-journal cleanup, stage 9, checked below), and only with its exact reviewed bytes. The coaching chain and the
  // privacy rollout may be present or absent beneath it: the migration replaces none of their objects. (The exact apply gate
  // still requires the chain, as Production holds it; the native full-chain proof replays it on the closure chain, which
  // withholds the coaching chain.)
  const takeMessage = 'T2 take-crosses-expiry migration source or predecessor mismatch';
  const takeCrossesExpiry = Array.isArray(ledgerIn) && ledgerIn.includes(TAKE_CROSSES_EXPIRY_MIGRATION.version);
  if (takeCrossesExpiry && ledgerIn.at(-1) !== TAKE_CROSSES_EXPIRY_MIGRATION.version) throw new Error(takeMessage);
  const ledgerAll = takeCrossesExpiry ? ledgerIn.slice(0, -1) : ledgerIn;
  // PO 2026-12-04 (coaching fallback): 20261204120000 sorts after every privacy entry, so it is admitted only as the ledger's
  // last row (before #1900's, if installed), only after the Claude provider (checked below) and only with its exact reviewed
  // bytes. The privacy entries before it may be present or absent: the fallback neither requires nor withholds them.
  const fallbackMessage = 'T2 coaching fallback migration source or predecessor mismatch';
  const coachingFallback = Array.isArray(ledgerAll) && ledgerAll.includes(COACHING_FALLBACK_MIGRATION.version);
  if (coachingFallback && ledgerAll.at(-1) !== COACHING_FALLBACK_MIGRATION.version) throw new Error(fallbackMessage);
  const ledgerCore = coachingFallback ? ledgerAll.slice(0, -1) : ledgerAll;
  const qualificationVersion = ACCOUNT_COMPLETION_QUALIFICATION_MIGRATION.version;
  const retentionVersion = ACCOUNT_CLOSURE_REPLAY_RETENTION_MIGRATION.version;
  const closureReplayRetention = Array.isArray(ledgerCore) && ledgerCore.includes(retentionVersion);
  const completionQualification = Array.isArray(ledgerCore) && ledgerCore.includes(qualificationVersion);
  if (closureReplayRetention && !completionQualification) throw new Error('T2 replay retention requires completion qualification');
  const beforePrivacy = completionQualification
    ? ledgerCore.filter(version => version !== qualificationVersion && version !== retentionVersion) : ledgerCore;
  if (completionQualification) {
    const admitted = [...beforePrivacy, qualificationVersion, ...(closureReplayRetention ? [retentionVersion] : [])].sort();
    if (JSON.stringify(ledgerCore) !== JSON.stringify(admitted)
      || beforePrivacy.at(-1) !== CLAUDE_PROVIDER_MIGRATION.version
      || !beforePrivacy.includes(NEXT_RELEASE_SOURCE.version)) {
      throw new Error('T2 completion qualification predecessor or ledger order mismatch');
    }
    exactSource(ACCOUNT_COMPLETION_QUALIFICATION_MIGRATION, 'T2 completion qualification migration source mismatch');
    if (closureReplayRetention) exactSource(ACCOUNT_CLOSURE_REPLAY_RETENTION_MIGRATION, 'T2 replay retention migration source mismatch');
  }
  const claudeProvider = Array.isArray(beforePrivacy) && beforePrivacy.at(-1) === CLAUDE_PROVIDER_MIGRATION.version;
  const beforeClaude = claudeProvider ? beforePrivacy.slice(0, -1) : beforePrivacy;
  const reviewEvidence = Array.isArray(beforeClaude) && beforeClaude.at(-1) === REVIEW_EVIDENCE_MIGRATION.version;
  if (claudeProvider) {
    if (!reviewEvidence) throw new Error('T2 Claude provider migration source or predecessor mismatch');
    exactSource(CLAUDE_PROVIDER_MIGRATION, 'T2 Claude provider migration source or predecessor mismatch');
  }
  if (coachingFallback) {
    if (!claudeProvider) throw new Error(fallbackMessage);
    exactSource(COACHING_FALLBACK_MIGRATION, fallbackMessage);
  }
  const observed = reviewEvidence ? beforeClaude.slice(0, -1) : beforeClaude;
  // Focus Points partial coverage (20261127210000) sits after the coaching checks on the production ledger.
  const focusPartial = Array.isArray(observed) && observed.at(-1) === FOCUS_PARTIAL_MIGRATION.version;
  if (reviewEvidence) {
    if (!focusPartial) throw new Error('T2 review evidence migration source or predecessor mismatch');
    exactSource(REVIEW_EVIDENCE_MIGRATION, 'T2 review evidence migration source or predecessor mismatch');
  }
  const beforePartial = focusPartial ? observed.slice(0, -1) : observed;
  const coachingChecks = Array.isArray(beforePartial) && beforePartial.at(-1) === COACHING_CHECKS_MIGRATION.version;
  if (focusPartial) {
    const file = join(root, 'backend/supabase/migrations', FOCUS_PARTIAL_MIGRATION.file);
    if (!coachingChecks || !lstatSync(file).isFile() || realpathSync(file) !== file
      || createHash('sha256').update(readFileSync(file)).digest('hex') !== FOCUS_PARTIAL_MIGRATION.sha256) {
      throw new Error('T2 Focus Points partial coverage migration source or predecessor mismatch');
    }
  }
  const beforeChecks = coachingChecks ? beforePartial.slice(0, -1) : beforePartial;
  const readiness = Array.isArray(beforeChecks) && beforeChecks.at(-1) === COACHING_READINESS_MIGRATION.version;
  if (coachingChecks) {
    const file = join(root, 'backend/supabase/migrations', COACHING_CHECKS_MIGRATION.file);
    if (!readiness || !lstatSync(file).isFile() || realpathSync(file) !== file
      || createHash('sha256').update(readFileSync(file)).digest('hex') !== COACHING_CHECKS_MIGRATION.sha256) {
      throw new Error('T2 coaching checks migration source or predecessor mismatch');
    }
  }
  const prior = readiness ? beforeChecks.slice(0, -1) : beforeChecks;
  if (readiness) {
    const file = join(root, 'backend/supabase/migrations', COACHING_READINESS_MIGRATION.file);
    if (!prior.includes(SAVE_JOURNAL_CLEANUP_VERSION) || !lstatSync(file).isFile() || realpathSync(file) !== file
      || createHash('sha256').update(readFileSync(file)).digest('hex') !== COACHING_READINESS_MIGRATION.sha256) {
      throw new Error('T2 coaching readiness migration source or predecessor mismatch');
    }
  }
  // Migration 129 sorts INSIDE this window. The post-129 order is DERIVED from the observed ledger: without 129 it must
  // be a release ledger this contract already admits (validated below, by identity), and with 129 exactly that ledger
  // with 129 at its version-ordered position. No count of later migrations is assumed.
  const settled = Array.isArray(prior) && prior.includes(NEXT_RELEASE_SOURCE.version);
  const ledger = settled ? prior.filter(version => version !== NEXT_RELEASE_SOURCE.version) : prior;
  // 129 is admitted only where its exact apply could have produced it: every version the exact gate requires before
  // 129 that falls in this window must be present (identity from the gate, not a count). Earlier ledgers stay refused.
  const settlementPrerequisites = settled ? resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: NEXT_RELEASE_SOURCE.version })
    .requiredAppliedVersions.filter(version => version >= T2_VERSIONS[0]) : [];
  if (settled && (JSON.stringify(prior) !== JSON.stringify([...ledger, NEXT_RELEASE_SOURCE.version].sort())
    || settlementPrerequisites.some(version => !ledger.includes(version)))) {
    throw new Error('T2 release ledger unknown, mixed or incomplete');
  }
  const versions = [...T2_VERSIONS, ...C1_VERSIONS, ...(ledger?.length >= 9 ? [RETIREMENT_VERSION] : []),
    ...(ledger?.length >= 10 ? [ABANDONMENT_VERSION] : []), ...(ledger?.length >= 11 ? [FEEDBACK_FENCE_VERSION] : []),
    ...(ledger?.length >= 12 ? [PAYMENT_WALL_VERSION] : []), ...(ledger?.length >= 13 ? [PRACTICE_PRIVACY_VERSION] : []),
    ...(ledger?.length >= 14 ? [REPEAT_TIP_VERSION] : []),
    ...(ledger?.length === 15 ? [SAVE_JOURNAL_CLEANUP_VERSION] : [])];
  if (!Array.isArray(ledger) || ![6, 7, 8, 9, 10, 11, 12, 13, 14, 15].includes(ledger.length)
    || ledger.some((version, index) => version !== versions[index])) {
    throw new Error('T2 release ledger unknown, mixed or incomplete');
  }
  const stage = ledger.length - T2_VERSIONS.length;
  if (strictAppInstance) {
    const required = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: instanceVersion })
      .requiredAppliedVersions.filter(version => version >= T2_VERSIONS[0]);
    if (stage < 9 || required.some(version => !ledgerIn.includes(version))) throw new Error(instanceMessage);
    exactSource(STRICT_APP_INSTANCE_MIGRATION, instanceMessage);
  }
  let takeCrossesExpiryContract = null;
  if (takeCrossesExpiry) {
    if (stage < 9) throw new Error(takeMessage);
    exactSource(TAKE_CROSSES_EXPIRY_MIGRATION, takeMessage);
    const defined = functionDefinitions(readFileSync(join(root, 'backend/supabase/migrations', TAKE_CROSSES_EXPIRY_MIGRATION.file), 'utf8'));
    const pick = signature => {
      const found = defined.filter(fn => fn.signature === signature);
      if (found.length !== 1) throw new Error(takeMessage);
      return found[0];
    };
    takeCrossesExpiryContract = { helpers: TAKE_CROSSES_EXPIRY_HELPERS.map(pick), replaced: TAKE_CROSSES_EXPIRY_REPLACED.map(pick),
      c1: pick(TAKE_CROSSES_EXPIRY_C1) };
  }
  let atCapLeaseC1 = null;
  if (atCapLease) {
    exactSource(AT_CAP_LEASE_MIGRATION, atCapMessage);
    const defined = functionDefinitions(readFileSync(join(root, 'backend/supabase/migrations', AT_CAP_LEASE_MIGRATION.file), 'utf8'));
    if (JSON.stringify(defined.map(fn => fn.signature)) !== JSON.stringify(AT_CAP_LEASE_DEFINED)) throw new Error(atCapMessage);
    atCapLeaseC1 = defined[0];
    // #2079 replaces #1900's admission helper: #1900's catalog row now expects the #2079 body.
    const helper = defined[2];
    if (!takeCrossesExpiryContract || !takeCrossesExpiryContract.helpers.some(fn => fn.signature === helper.signature)) {
      throw new Error(atCapMessage);
    }
    takeCrossesExpiryContract.helpers = takeCrossesExpiryContract.helpers.map(fn => fn.signature === helper.signature ? helper : fn);
  }
  let atCapFirstCompletionC1 = null;
  if (atCapFirstCompletion) {
    if (!atCapLease) throw new Error(firstCompletionMessage);
    exactSource(AT_CAP_FIRST_COMPLETION_MIGRATION, firstCompletionMessage);
    const defined = functionDefinitions(readFileSync(join(root, 'backend/supabase/migrations', AT_CAP_FIRST_COMPLETION_MIGRATION.file), 'utf8'));
    if (JSON.stringify(defined.map(fn => fn.signature)) !== JSON.stringify(AT_CAP_FIRST_COMPLETION_DEFINED)) {
      throw new Error(firstCompletionMessage);
    }
    [atCapFirstCompletionC1] = defined;
  }
  if (closedTabCheckpoint) {
    exactSource(CLOSED_TAB_CHECKPOINT_MIGRATION, closedTabMessage);
    // Exactly the seven reviewed new functions: none of them is a T2 or C1 function, so no T2 expectation moves.
    const defined = closedTabSourceFunctions(readFileSync(join(root, 'backend/supabase/migrations', CLOSED_TAB_CHECKPOINT_MIGRATION.file), 'utf8'))
      .map(row => `${row[0]}(${row[1]})`).sort();
    if (JSON.stringify(defined) !== JSON.stringify(CLOSED_TAB_FUNCTIONS.map(fn => `${fn.name}(${fn.args})`).sort())
      || CLOSED_TAB_FUNCTIONS.some(fn => T2_INVENTORY.functions.includes(fn.name))) throw new Error(closedTabMessage);
  }
  // Bind every local source of this ledger, including absent successors. Installed state
  // is proved independently by catalogs; the local source is not installation.
  const sources = {};
  const pins = versions.map(version => {
    const pin = EXACT_MIGRATION_ALLOWLIST.find(row => row.version === version);
    if (!pin) throw new Error('T2 release source pin absent');
    const file = join(root, 'backend/supabase/migrations', pin.file);
    if (!lstatSync(file).isFile() || realpathSync(file) !== file) throw new Error('T2 release source alias');
    sources[version] = readFileSync(file, 'utf8');
    if (createHash('sha256').update(sources[version]).digest('hex') !== pin.sha256) {
      throw new Error(`T2 release source mismatch: ${version}`);
    }
    return { version, sha256: pin.sha256 };
  });
  if (completionQualification) {
    for (const { version, sha256 } of [ACCOUNT_COMPLETION_QUALIFICATION_MIGRATION,
      ...(closureReplayRetention ? [ACCOUNT_CLOSURE_REPLAY_RETENTION_MIGRATION] : [])]) {
      pins.push({ version, sha256 });
    }
  }
  if (strictAppInstance) pins.push({ version: instanceVersion, sha256: STRICT_APP_INSTANCE_MIGRATION.sha256 });
  if (takeCrossesExpiry) pins.push({ version: TAKE_CROSSES_EXPIRY_MIGRATION.version, sha256: TAKE_CROSSES_EXPIRY_MIGRATION.sha256 });
  if (atCapLease) pins.push({ version: AT_CAP_LEASE_MIGRATION.version, sha256: AT_CAP_LEASE_MIGRATION.sha256 });
  if (atCapFirstCompletion) pins.push({ version: AT_CAP_FIRST_COMPLETION_MIGRATION.version, sha256: AT_CAP_FIRST_COMPLETION_MIGRATION.sha256 });
  if (closedTabCheckpoint) pins.push({ version: CLOSED_TAB_CHECKPOINT_MIGRATION.version, sha256: CLOSED_TAB_CHECKPOINT_MIGRATION.sha256 });
  if (canaryReadinessObserver) pins.push({ version: observer.version, sha256: observer.sha256 });
  for (const [{ version, sha256 }] of successors) pins.push({ version, sha256 });
  const c1Sources = [...C1_VERSIONS.slice(0, stage), ...(stage >= 3 ? [RETIREMENT_VERSION] : []),
    ...(stage >= 4 ? [ABANDONMENT_VERSION] : []), ...(stage >= 5 ? [FEEDBACK_FENCE_VERSION] : [])].map(version => sources[version]);
  const inventory = {
    functions: [...new Set([...T2_INVENTORY.functions, ...successorNames('function'), ...(strictAppInstance ? strictAppInstanceNames('function') : []),
      ...(completionQualification ? ['grant_account_completion_qualification_v1', 'revoke_account_completion_qualification_v1'] : []),
      ...(closureReplayRetention ? ['_account_closure_attempt_email_v1', '_drop_terminal_account_completion_coverage_v1',
        '_keep_closure_trial_binding_v1', '_minimize_terminal_account_closure_email_v1',
        'purge_expired_account_closure_replay_v1'] : []), ...c1Sources.flatMap(source =>
      functionDefinitions(source).map(fn => fn.signature.split('(')[0].slice(7)))])].sort(),
    tables: [...new Set([...T2_INVENTORY.tables, ...successorNames('table'), ...(strictAppInstance ? strictAppInstanceNames('table') : []), ...c1Sources.flatMap(source =>
      [...source.matchAll(/CREATE TABLE public\.([a-z_0-9]+)/g)].map(match => match[1])),
      ...(stage >= 2 ? ['transcript_retention_expiry_grants'] : []),
      ...(completionQualification ? ['account_completion_qualification_grants'] : []),
      ...(closureReplayRetention ? ['trial_entitlements'] : [])])].sort(),
    triggers: [...new Set([...T2_INVENTORY.triggers, ...(strictAppInstance ? strictAppInstanceNames('trigger') : []), ...c1Sources.flatMap(source =>
      [...source.matchAll(/CREATE TRIGGER ([a-z_0-9]+)/g)].map(match => match[1]))])].sort(),
  };
  const expected = Object.assign({}, T2_CATALOG_STATES.at(-1), ...T2_C1_RELEASE_DELTAS.slice(0, stage),
    stage >= 2 && catalogContext === 'retained-production' ? RETAINED_PRODUCTION_POST128 : {},
    stage >= 3 ? RETIREMENT_CATALOG_DELTA : {}, stage >= 4 ? ABANDONMENT_CATALOG_DELTA : {},
    stage >= 5 ? FEEDBACK_FENCE_CATALOG_DELTA : {}, stage >= 6 ? PAYMENT_WALL_T2_CATALOG_DELTA : {},
    stage >= 7 ? PRACTICE_PRIVACY_T2_CATALOG_DELTA : {}, claudeProvider ? CLAUDE_PROVIDER_CATALOG_DELTA : {},
    completionQualification ? COMPLETION_QUALIFICATION_CATALOG_DELTA : {},
    closureReplayRetention ? CLOSURE_REPLAY_RETENTION_CATALOG_DELTA : {},
    strictAppInstance ? STRICT_APP_INSTANCE_CATALOG_DELTA : {},
    takeCrossesExpiry ? TAKE_CROSSES_EXPIRY_CATALOG_DELTA : {}, atCapLease ? AT_CAP_LEASE_CATALOG_DELTA : {},
    atCapFirstCompletion ? AT_CAP_FIRST_COMPLETION_CATALOG_DELTA : {}, closedTabCheckpoint ? CLOSED_TAB_CHECKPOINT_CATALOG_DELTA : {},
    successorDelta, finishedZeroFiller && catalogContext === 'retained-production' ? RETAINED_PRODUCTION_FINISHED_ZERO : {});
  for (const [key, value] of Object.entries(expected)) if (value === null) delete expected[key];
  // The independent source-derived C1 checker also refuses future/partial
  // objects and old body/ACL/trigger shapes, even before their ledger entry.
  const c1 = stage >= 2 ? c1Contract(root, 'after', C1_VERSIONS[1])
    : c1Contract(root, 'before', C1_VERSIONS[stage]);
  if (stage >= 3) {
    const replacement = new Map(functionDefinitions(sources[RETIREMENT_VERSION]).map(fn => [fn.signature, fn]));
    if (replacement.size !== 6) throw new Error('T2 retirement function source shape unavailable');
    c1.functions = c1.functions.map(fn => replacement.has(fn.signature)
      ? { signature: fn.signature, expected: replacement.get(fn.signature) } : fn);
  }
  if (completionQualification) {
    const privacySources = [ACCOUNT_COMPLETION_QUALIFICATION_MIGRATION,
      ...(closureReplayRetention ? [ACCOUNT_CLOSURE_REPLAY_RETENTION_MIGRATION] : [])];
    const replacements = new Map(privacySources.flatMap(migration =>
      functionDefinitions(readFileSync(join(root, 'backend/supabase/migrations', migration.file), 'utf8'))
        .map(fn => [fn.signature, fn])));
    c1.functions = c1.functions.map(fn => replacements.has(fn.signature)
      ? { signature: fn.signature, expected: replacements.get(fn.signature) } : fn);
  }
  // #1900 replaces complete_session_v2 (one of the C1 functions): its source checker now expects the #1900 definition.
  if (takeCrossesExpiryContract) {
    const { c1: replacement } = takeCrossesExpiryContract;
    if (!c1.functions.some(fn => fn.signature === replacement.signature)) throw new Error(takeMessage);
    c1.functions = c1.functions.map(fn => fn.signature === replacement.signature ? { signature: fn.signature, expected: replacement } : fn);
  }
  // #2079 replaces create_session_and_update_usage (one of the C1 functions): its source checker now expects the #2079 definition.
  if (atCapLeaseC1) {
    if (!c1.functions.some(fn => fn.signature === atCapLeaseC1.signature)) throw new Error(atCapMessage);
    c1.functions = c1.functions.map(fn => fn.signature === atCapLeaseC1.signature ? { signature: fn.signature, expected: atCapLeaseC1 } : fn);
  }
  // #2090 replaces complete_session_v2 again (after #1900): its source checker now expects the #2090 definition.
  if (atCapFirstCompletionC1) {
    if (!c1.functions.some(fn => fn.signature === atCapFirstCompletionC1.signature)) throw new Error(firstCompletionMessage);
    c1.functions = c1.functions.map(fn => fn.signature === atCapFirstCompletionC1.signature
      ? { signature: fn.signature, expected: atCapFirstCompletionC1 } : fn);
  }
  // #2255 replaces create_session_and_update_usage again (after #2079): once its refused-save correction is installed, the
  // source checker expects that exact definition. Its other two functions are outside C1 and the T2 inventory.
  if (successors.some(([migration]) => migration === REFUSED_SAVE_MIGRATION)) {
    const refusedMessage = `T2 observer successor source mismatch: ${REFUSED_SAVE_MIGRATION.version}`;
    const saveSignature = 'public.create_session_and_update_usage(jsonb,text,uuid,text,text,text)';
    const refusedSave = functionDefinitions(readFileSync(join(root, 'backend/supabase/migrations', REFUSED_SAVE_MIGRATION.file), 'utf8'))
      .filter(fn => fn.signature === saveSignature);
    if (refusedSave.length !== 1 || !c1.functions.some(fn => fn.signature === saveSignature)) throw new Error(refusedMessage);
    c1.functions = c1.functions.map(fn => fn.signature === saveSignature ? { signature: fn.signature, expected: refusedSave[0] } : fn);
  }
  if (retryInstalled) {
    const signature = 'public.create_session_and_update_usage(jsonb,text,uuid,text,text,text)';
    const defined = functionDefinitions(readFileSync(join(root, 'backend/supabase/migrations', TRIAL_RETRY_SAVE_MIGRATION.file), 'utf8'));
    const save = defined.find(fn => fn.signature === signature);
    const claim = defined.find(fn => fn.signature === 'public._ss_take_admitted_in_trial_1900(uuid,uuid)');
    if (defined.length !== 2 || !save || !claim || !c1.functions.some(fn => fn.signature === signature)) {
      throw new Error('T2 retry-save successor source mismatch');
    }
    c1.functions = c1.functions.map(fn => fn.signature === signature ? { signature, expected: save } : fn);
    if (!takeCrossesExpiryContract || !takeCrossesExpiryContract.helpers.some(fn => fn.signature === claim.signature)) {
      throw new Error('T2 retry-save expiry admission source mismatch');
    }
    takeCrossesExpiryContract.helpers = takeCrossesExpiryContract.helpers.map(fn => fn.signature === claim.signature ? claim : fn);
  }
  // Never-billed deletion replaces two C1 functions (the claim and the status read, after qualification and replay retention):
  // once it is installed, the source checker expects those exact definitions. It defines no other C1 function, and the
  // deletion admission migration after it defines none.
  if (successors.some(([migration]) => migration === NEVER_BILLED_DELETION_MIGRATION)) {
    const neverBilledMessage = `T2 observer successor source mismatch: ${NEVER_BILLED_DELETION_MIGRATION.version}`;
    const defined = functionDefinitions(readFileSync(join(root, 'backend/supabase/migrations', NEVER_BILLED_DELETION_MIGRATION.file), 'utf8'));
    const replaced = defined.filter(fn => c1.functions.some(({ signature }) => signature === fn.signature));
    if (JSON.stringify(replaced.map(fn => fn.signature).sort()) !== JSON.stringify(NEVER_BILLED_C1)) throw new Error(neverBilledMessage);
    const replacements = new Map(replaced.map(fn => [fn.signature, fn]));
    c1.functions = c1.functions.map(fn => replacements.has(fn.signature)
      ? { signature: fn.signature, expected: replacements.get(fn.signature) } : fn);
  }
  // A finished zero filler count (#1472) replaces the Progress evaluation, one of the C1 functions, and defines nothing else.
  if (finishedZeroFiller) {
    const evaluation = functionDefinitions(readFileSync(join(root, 'backend/supabase/migrations', FINISHED_ZERO_FILLER_MIGRATION.file), 'utf8'));
    if (evaluation.length !== 1 || evaluation[0].signature !== 'public.record_progress_evaluation(uuid)'
      || !c1.functions.some(fn => fn.signature === evaluation[0].signature)) {
      throw new Error(`T2 observer successor source mismatch: ${FINISHED_ZERO_FILLER_MIGRATION.version}`);
    }
    c1.functions = c1.functions.map(fn => fn.signature === evaluation[0].signature ? { signature: fn.signature, expected: evaluation[0] } : fn);
  }
  const futureFile = join(root, 'backend/supabase/migrations', NEXT_RELEASE_SOURCE.file);
  if (!lstatSync(futureFile).isFile() || realpathSync(futureFile) !== futureFile) throw new Error('T2 release source alias');
  const futureSource = readFileSync(futureFile, 'utf8');
  if (createHash('sha256').update(futureSource).digest('hex') !== NEXT_RELEASE_SOURCE.sha256) {
    throw new Error('T2 release future source mismatch');
  }
  const futureFunctions = functionDefinitions(futureSource);
  if (futureFunctions.length !== 1
    || futureFunctions[0].signature !== 'public.settle_account_completion_billing_v1(uuid,uuid,uuid,text,jsonb)') {
    throw new Error('T2 release future function shape unavailable');
  }
  const absentFamilies = settled ? [] : futureFunctions.map(fn => fn.signature.split('(')[0].slice(7));
  const profile = settled ? 'post-129-completion-settlement' : stage === 9 ? 'post-1906-save-journal-cleanup' : stage === 8 ? 'post-1827-repeat-tip' : stage === 7 ? 'post-1835-practice-privacy' : stage === 6 ? 'post-1863-payment-wall'
    : stage === 5 ? 'post-1811-feedback-fence' : stage === 4 ? 'post-1643-abandonment'
    : stage === 3 ? 'post-128-retirement' : `post-${126 + stage}`;
  // Post-129 the settle family is no longer known-absent: it must be present and exact, with completion OFF/unbound.
  const settlement = settled ? completionSettlementContract(root, 'after', NEXT_RELEASE_SOURCE.version).expectedFunction : null;
  return { profile, catalogContext, stage, ledger: [...originalLedger], pins, inventory, expected, c1, settlement, ...strictAppInstance && { strictAppInstance }, ...readiness && { readiness }, ...coachingChecks && { coachingChecks }, ...focusPartial && { focusPartial },
    ...reviewEvidence && { reviewEvidence }, ...claudeProvider && { claudeProvider }, ...coachingFallback && { coachingFallback },
    ...completionQualification && { completionQualification }, ...closureReplayRetention && { closureReplayRetention },
    ...takeCrossesExpiryContract && { takeCrossesExpiry: takeCrossesExpiryContract }, ...atCapLease && { atCapLease: true },
    ...atCapFirstCompletion && { atCapFirstCompletion: true }, ...closedTabCheckpoint && { closedTabCheckpoint: true },
    knownAbsent: { ...NEXT_RELEASE_SOURCE, families: [...absentFamilies, ...(stage < 3 ? RETIREMENT_FUNCTIONS : []),
      ...(stage < 4 ? ABANDONMENT_FUNCTIONS : []), ...(stage < 5 ? FEEDBACK_FENCE_FUNCTIONS : [])],
      tables: [...(stage < 3 ? RETIREMENT_TABLES : []), ...(stage < 4 ? ABANDONMENT_TABLES : []),
        ...(stage < 5 ? FEEDBACK_FENCE_TABLES : [])] } };
}

export function t2KnownAbsentQuery(contract) {
  return `SELECT (NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname IN (${contract.knownAbsent.families.map(literal).join(',') || "''"}))
    AND NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relname IN (${(contract.knownAbsent.tables || []).map(literal).join(',') || "''"})))::text;`;
}

// This checked-out Edge release calls finish_account_coaching_local_v1. Its
// schema requirement is explicit, never inferred from whichever old catalog is
// installed. Keep verify/release available for historical read-only diagnostics.
export function t2EdgeReleaseContract(root, installed) {
  const contract = t2ReleaseContract(root, installed, { catalogContext: 'retained-production' });
  // The retirement successor is required; the later #1643 start-abandonment (10), #1811 feedback-fence (11), #1863
  // payment-wall (12), #1835 practice-privacy (13) and #1827 repeat-tip (14) ledgers still include it.
  if (!['post-128-retirement', 'post-1643-abandonment', 'post-1811-feedback-fence', 'post-1863-payment-wall',
    'post-1835-practice-privacy', 'post-1827-repeat-tip', 'post-1906-save-journal-cleanup',
    'post-129-completion-settlement'].includes(contract.profile)) {
    throw new Error('T2 Edge release requires installed coaching retirement successor');
  }
  return contract;
}

/** The strict snapshot plus one word for the completion row, read in the same transaction: `on`, `off` or `invalid`. Never its scope. */
export function t2BeforeDeletionOffQuery(contract) {
  const snapshot = t2ReleaseSnapshotQuery(contract);
  if (!snapshot.endsWith('\nCOMMIT;')) throw new Error('invalid T2 release snapshot');
  return `${snapshot.slice(0, -'COMMIT;'.length)}SELECT CASE
    WHEN count(*)=1 AND bool_and(singleton AND enabled AND scope_digest IS NOT NULL) THEN 'on'
    WHEN count(*)=1 AND bool_and(singleton AND NOT enabled AND scope_digest IS NULL) THEN 'off'
    ELSE 'invalid' END FROM public.account_completion_configuration;
COMMIT;`;
}

/**
 * Everything the strict release check proves, for the moment just before an Edge release switches account deletion off: the one
 * completion row is either on and bound, or off and unbound, and every read of it agrees. A missing, repeated or half-set row is
 * refused, and billing authority must still be off. Never release evidence: the strict check follows the switch-off.
 */
export function assertT2BeforeDeletionOff(contract, rows) {
  if (!Array.isArray(rows) || rows.length < (contract.settlement ? 8 : 7)) throw new Error('incomplete T2 release evidence');
  const deletion = rows.at(-1), strict = rows.slice(0, -1);
  if (!['on', 'off'].includes(deletion)) throw new Error('T2 account deletion state is not one coherent on or off row');
  const authority = JSON.parse(strict[2]), settlement = contract.settlement ? JSON.parse(strict[6]) : null;
  if (authority?.completion_disabled !== (deletion === 'off')
    || (settlement && JSON.stringify(settlement.completion) !== JSON.stringify({ rows: 1, disabledUnbound: deletion === 'off' }))) {
    throw new Error('T2 account deletion state reads disagree');
  }
  // With the row's state established, every other rule is the strict one.
  strict[2] = JSON.stringify({ ...authority, completion_disabled: true });
  if (settlement) strict[6] = JSON.stringify({ ...settlement, completion: { rows: 1, disabledUnbound: true } });
  const { profile, catalogContext, catalog, c1Checks, passed } = assertT2ReleaseSnapshot(contract, strict);
  return { profile, catalogContext, catalog, disabled: { passed: true, checks: ['billing_disabled'] }, deletion, c1Checks, passed };
}

export function assertT2ReleaseSnapshot(contract, rows) {
  if (!Array.isArray(rows) || rows.length < 1) throw new Error('incomplete T2 release evidence');
  // The ledger row is judged first, so another stage's rows (post-129 adds a settlement row) read as a ledger change.
  const ledger = JSON.parse(rows[0]);
  if (JSON.stringify(ledger) !== JSON.stringify(contract.ledger)) throw new Error('T2 release ledger changed');
  // The coaching chain's catalog rows trail the snapshot in ledger order, one per installed member.
  const chain = [['readiness', 'T2 coaching readiness catalog or ACL mismatch'], ['coachingChecks', 'T2 coaching checks catalog or ACL mismatch'],
    ['focusPartial', 'T2 Focus Points partial coverage catalog or ACL mismatch'], ['reviewEvidence', 'T2 review evidence catalog or ACL mismatch'],
    ['claudeProvider', 'T2 Claude provider catalog or ACL mismatch'],
    ['coachingFallback', 'T2 coaching fallback catalog or ACL mismatch'],
    ['takeCrossesExpiry', 'T2 take-crosses-expiry catalog or ACL mismatch'],
    ['strictAppInstance', 'T2 strict app-instance rollout row missing or malformed']].filter(([key]) => contract[key]);
  if (rows.length !== 6 + Number(Boolean(contract.settlement)) + chain.length) throw new Error('incomplete T2 release evidence');
  chain.forEach(([, message], index) => { if (rows.at(index - chain.length) !== 'true') throw new Error(message); });
  if (rows[5] !== 'true') throw new Error('T2 release known129 function family must be absent');
  if (contract.settlement) {
    const settlement = JSON.parse(rows[6]);
    if (JSON.stringify(settlement?.functions) !== JSON.stringify([contract.settlement])) {
      throw new Error('T2 release post-129 settlement catalog mismatch');
    }
    if (JSON.stringify(settlement?.completion) !== JSON.stringify({ rows: 1, disabledUnbound: true })) {
      throw new Error('T2 release post-129 catalog mismatch: completion is not OFF and unbound');
    }
  }
  const catalog = assertT2Catalog(rows[1], contract.expected);
  const disabled = assertT2Disabled(rows[2], true);
  if (rows[3] !== 'true') throw new Error('T2 recording admission prerequisite failed');
  const c1 = JSON.parse(rows[4]);
  const names = c1CatalogQuery(contract.c1).names.sort();
  if (!c1 || !Array.isArray(c1.checks)
    || JSON.stringify(c1.checks.map(row => row.name).sort()) !== JSON.stringify(names)) {
    throw new Error('T2 release C1 evidence incomplete');
  }
  for (const check of c1.checks) if (check.ok !== true) throw new Error(`T2 release C1 mismatch: ${check.name}`);
  // Verification reads the existing retention policy; it neither enables it nor
  // pretends to have a before-apply receipt. Completion/billing remain disabled.
  if (!Array.isArray(c1.activation) || c1.activation.length !== 1
    || c1.activation[0].policy_version !== 'newest_one_v1'
    || !Object.hasOwn(c1.activation[0], 'activated_at')
    || (c1.activation[0].activated_at !== null && (typeof c1.activation[0].activated_at !== 'string'
      || !Number.isFinite(Date.parse(c1.activation[0].activated_at))))) {
    throw new Error('T2 release retention state unavailable');
  }
  return { profile: contract.profile, catalogContext: contract.catalogContext, catalog, disabled, c1Checks: names.length, passed: true };
}

export function coachingReadinessCatalogQuery() {
  return `SELECT ((
    EXISTS (SELECT 1 FROM pg_class
      WHERE oid = to_regclass('public.coaching_model_selection') AND relkind = 'r' AND relrowsecurity)
    AND EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.coaching_model_selection')
      AND attname = 'checked' AND atttypid = 'boolean'::regtype AND attnotnull AND NOT attisdropped)
    AND has_table_privilege('service_role', to_regclass('public.coaching_model_selection'), 'SELECT')
    AND has_table_privilege('service_role', to_regclass('public.coaching_model_selection'), 'INSERT')
    AND has_table_privilege('service_role', to_regclass('public.coaching_model_selection'), 'UPDATE')
    AND NOT EXISTS (SELECT 1 FROM (VALUES ('anon'), ('authenticated')) roles(role_name)
      CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) acl(privilege)
      WHERE has_table_privilege(roles.role_name, to_regclass('public.coaching_model_selection'), acl.privilege))
    AND 2 = (SELECT count(*) FROM pg_proc p WHERE p.oid IN (
      to_regprocedure('public.claim_coaching_model_probe_v1(text)'),
      to_regprocedure('public.finish_coaching_model_probe_v1(integer,uuid,boolean,text,integer)'))
      AND NOT p.prosecdef
      AND has_function_privilege('service_role', p.oid, 'EXECUTE')
      AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
      AND NOT has_function_privilege('anon', p.oid, 'EXECUTE'))
  ) IS TRUE)::text AS ok;`;
}

export function coachingChecksCatalogQuery() {
  return `SELECT ((
    9 = (SELECT count(*) FROM pg_attribute WHERE attrelid = to_regclass('public.coaching_model_selection')
      AND attnum > 0 AND NOT attisdropped AND attname IN ('user_check_interval_seconds','user_next_check_at',
        'provider_check_after','user_retry_pending','probe_admin','probe_is_extra_attempt','last_check_id','last_check_at','last_check_outcome'))
    AND 2 = (SELECT count(*) FROM pg_proc p WHERE p.oid IN (
      to_regprocedure('public.claim_coaching_model_probe_v2(text,boolean)'),
      to_regprocedure('public.finish_coaching_model_probe_v2(integer,uuid,boolean,text,integer,text)'))
      AND NOT p.prosecdef
      AND has_function_privilege('service_role', p.oid, 'EXECUTE')
      AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
      AND NOT has_function_privilege('anon', p.oid, 'EXECUTE'))
  ) IS TRUE)::text AS ok;`;
}

/** 20261127210000: the closed coverage column and the unguarded finalize body that writes it, still out of every API role's reach. */
export function focusPartialCatalogQuery() {
  return `SELECT ((
    1 = (SELECT count(*) FROM pg_attribute WHERE attrelid = to_regclass('public.objective_evidence')
      AND attname = 'coverage' AND NOT attisdropped AND atttypid = 'text'::regtype AND NOT attnotnull)
    AND 1 = (SELECT count(*) FROM pg_constraint WHERE conrelid = to_regclass('public.objective_evidence')
      AND conname = 'objective_evidence_coverage_closed' AND contype = 'c')
    AND 1 = (SELECT count(*) FROM pg_proc p WHERE p.oid = to_regprocedure('public.objective_finalize_evidence_v1__unguarded(uuid,jsonb)')
      AND p.prosecdef AND position('coverage' IN p.prosrc) > 0
      AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
      AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
      AND NOT has_function_privilege('service_role', p.oid, 'EXECUTE'))
    AND has_function_privilege('authenticated', to_regprocedure('public.objective_finalize_evidence_v1(uuid,jsonb)'), 'EXECUTE')
  ) IS TRUE)::text AS ok;`;
}

/** 20261129190000: the synthetic-run review evidence table — RLS on, no client access, service-role reader/purge only. */
export function reviewEvidenceCatalogQuery() {
  return `SELECT ((
    1 = (SELECT count(*) FROM pg_class WHERE oid = to_regclass('public.coaching_review_evidence') AND relrowsecurity)
    AND NOT has_table_privilege('anon', 'public.coaching_review_evidence', 'SELECT')
    AND NOT has_table_privilege('authenticated', 'public.coaching_review_evidence', 'SELECT')
    AND NOT has_table_privilege('authenticated', 'public.coaching_review_evidence', 'INSERT')
    AND has_table_privilege('service_role', 'public.coaching_review_evidence', 'INSERT')
    AND has_function_privilege('service_role', to_regprocedure('public.read_coaching_review_evidence_v1(uuid,uuid,text)'), 'EXECUTE')
    AND NOT has_function_privilege('authenticated', to_regprocedure('public.read_coaching_review_evidence_v1(uuid,uuid,text)'), 'EXECUTE')
    AND NOT has_function_privilege('anon', to_regprocedure('public.purge_expired_coaching_review_evidence_v1()'), 'EXECUTE')
  ) IS TRUE)::text AS ok;`;
}

/** 20261129230000: the Claude provider — receipt provider widened, the pin and spend tables READ-ONLY to the service role
 * (no inherited writes), the reserve/settle/read RPCs service-role only, and the setup owner-only. */
export function claudeProviderCatalogQuery() {
  const tables = ['coaching_model_pin', 'provider_spend_grants', 'provider_spend_grant_runs', 'provider_spend_attempts'];
  const readOnly = tables.map((t) => `1 = (SELECT count(*) FROM pg_class WHERE oid = to_regclass('public.${t}') AND relrowsecurity AND relforcerowsecurity)
    AND has_table_privilege('service_role', 'public.${t}', 'SELECT')
    AND NOT has_table_privilege('service_role', 'public.${t}', 'INSERT') AND NOT has_table_privilege('service_role', 'public.${t}', 'UPDATE')
    AND NOT has_table_privilege('service_role', 'public.${t}', 'DELETE') AND NOT has_table_privilege('service_role', 'public.${t}', 'TRUNCATE')
    AND NOT has_table_privilege('authenticated', 'public.${t}', 'SELECT') AND NOT has_table_privilege('anon', 'public.${t}', 'SELECT')`).join('\n    AND ');
  return `SELECT ((
    ${readOnly}
    AND position('anthropic_claude' IN (SELECT pg_get_constraintdef(oid) FROM pg_constraint
      WHERE conrelid = to_regclass('public.ai_suggestion_authority_receipts') AND conname = 'ai_suggestion_authority_receipts_provider_check')) > 0
    AND has_function_privilege('service_role', to_regprocedure('public.reserve_provider_spend_v1(uuid,uuid,text,text,uuid,text,text,uuid,bigint)'), 'EXECUTE')
    AND NOT has_function_privilege('authenticated', to_regprocedure('public.reserve_provider_spend_v1(uuid,uuid,text,text,uuid,text,text,uuid,bigint)'), 'EXECUTE')
    AND has_function_privilege('service_role', to_regprocedure('public.settle_provider_spend_v1(uuid,text,text,integer,integer,integer,integer,bigint)'), 'EXECUTE')
    AND has_function_privilege('service_role', to_regprocedure('public.read_provider_spend_v1(uuid)'), 'EXECUTE')
    AND NOT has_function_privilege('service_role', to_regprocedure('public.setup_claude_test_grant_v1(text,text)'), 'EXECUTE')
    AND NOT has_function_privilege('authenticated', to_regprocedure('public.setup_claude_test_grant_v1(text,text)'), 'EXECUTE')
    AND NOT has_function_privilege('anon', to_regprocedure('public.setup_claude_test_grant_v1(text,text)'), 'EXECUTE')
  ) IS TRUE)::text AS ok;`;
}

/** 20261204120000: the coaching fallback — override, state, month and attempt tables READ-ONLY to the service role (no
 * inherited writes) with forced RLS and no client access; every RPC service-role only; the override can name only an
 * approved Claude pair for at most ten minutes. */
export const COACHING_FALLBACK_APPROVED_PAIR_CHECK = "CHECK ((((provider = 'anthropic_claude'::text) AND (model = 'claude-sonnet-5-5'::text)) OR ((provider = 'anthropic_claude'::text) AND (model = 'claude-haiku-5-5'::text))))";
export const COACHING_FALLBACK_WINDOW_CHECK = "CHECK (((expires_at > set_at) AND (expires_at <= (set_at + '00:10:00'::interval))))";
const sqlLiteral = (text) => `'${String(text).replaceAll("'", "''")}'`;

export function coachingFallbackCatalogQuery() {
  const tables = ['coaching_fallback_override', 'coaching_fallback_state', 'coaching_fallback_months', 'coaching_fallback_attempts'];
  const readOnly = tables.map((t) => `1 = (SELECT count(*) FROM pg_class WHERE oid = to_regclass('public.${t}') AND relrowsecurity AND relforcerowsecurity)
    AND has_table_privilege('service_role', 'public.${t}', 'SELECT')
    AND NOT has_table_privilege('service_role', 'public.${t}', 'INSERT') AND NOT has_table_privilege('service_role', 'public.${t}', 'UPDATE')
    AND NOT has_table_privilege('service_role', 'public.${t}', 'DELETE') AND NOT has_table_privilege('service_role', 'public.${t}', 'TRUNCATE')
    AND NOT has_table_privilege('authenticated', 'public.${t}', 'SELECT') AND NOT has_table_privilege('anon', 'public.${t}', 'SELECT')`).join('\n    AND ');
  const functions = ['reserve_coaching_fallback_spend_v1(uuid,uuid,text,text,bigint,bigint)',
    'settle_coaching_fallback_spend_v1(uuid,text,text,integer,integer,integer,integer,bigint)', 'read_coaching_fallback_state_v1()',
    // Sam on #2059: a clear names the override it saw (its id) and, for readiness, the Gemini that passed.
    'set_coaching_fallback_override_v1(text,text,text,text,integer)', 'clear_coaching_fallback_override_v1(uuid,text,text)',
    'record_coaching_fallback_ranking_v1(text[])'];
  const serviceOnly = functions.map((f) => `1 = (SELECT count(*) FROM pg_proc p WHERE p.oid = to_regprocedure('public.${f}') AND p.prosecdef
      AND has_function_privilege('service_role', p.oid, 'EXECUTE')
      AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE'))`).join('\n    AND ');
  // Exactly one function by each name: an older overload left beside the reviewed one (an unbound clear that ends whichever
  // override exists) fails closed.
  const oneOverload = functions.map((f) => `1 = (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
      AND proname = ${sqlLiteral(f.slice(0, f.indexOf('(')))})`).join('\n    AND ');
  return `SELECT ((
    ${readOnly}
    AND ${serviceOnly}
    AND ${oneOverload}
    -- Every override carries the id a clear must name.
    AND EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.coaching_fallback_override') AND attname = 'id'
      AND atttypid = 'uuid'::regtype AND attnotnull AND NOT attisdropped)
    -- The override can only name an approved Claude pair (the two the Claude provider migration approved) for at most 10 minutes:
    -- both CHECKs must read back exactly as reviewed, so a widened pair list or window fails closed.
    AND (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = to_regclass('public.coaching_fallback_override')
      AND conname = 'coaching_fallback_override_approved_pair') = ${sqlLiteral(COACHING_FALLBACK_APPROVED_PAIR_CHECK)}
    AND (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = to_regclass('public.coaching_fallback_override')
      AND conname = 'coaching_fallback_override_window') = ${sqlLiteral(COACHING_FALLBACK_WINDOW_CHECK)}
  ) IS TRUE)::text AS ok;`;
}

/** #1900 / J1.e: one boolean row. Each helper exists once, exactly as its source (body, SECURITY DEFINER, search_path, volatility)
 * with no API role able to execute it; the two replaced functions outside the T2 inventory carry exactly their #1900 bodies; and
 * the content-free retention pins (complete_session_v2's re-pinned) still hold. ACLs of the replaced functions are not restated
 * here: CREATE OR REPLACE keeps them, and the migration's own postflight proves them unchanged against its before receipt. */
export function takeCrossesExpiryCatalogQuery(expected) {
  const body = fn => `md5(p.prosrc) = ${sqlLiteral(fn.bodyMd5)}`;
  const helpers = expected.helpers.map(fn => `1 = (SELECT count(*) FROM pg_proc p WHERE p.oid = to_regprocedure(${sqlLiteral(fn.signature)})
      AND ${body(fn)} AND p.prosecdef = ${fn.securityDefiner} AND p.provolatile = ${sqlLiteral(fn.volatility)}
      AND p.proconfig IS NOT DISTINCT FROM ${fn.config ? `ARRAY[${fn.config.map(sqlLiteral).join(',')}]::text[]` : 'NULL::text[]'}
      AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
      AND NOT has_function_privilege('service_role', p.oid, 'EXECUTE'))
    AND 1 = (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
      AND proname = ${sqlLiteral(fn.signature.slice('public.'.length, fn.signature.indexOf('(')))})`).join('\n    AND ');
  const replaced = expected.replaced.map(fn => `1 = (SELECT count(*) FROM pg_proc p WHERE p.oid = to_regprocedure(${sqlLiteral(fn.signature)})
      AND ${body(fn)})`).join('\n    AND ');
  return `SELECT ((
    ${helpers}
    AND ${replaced}
    AND public.retention_content_free_compatible()
  ) IS TRUE)::text AS ok;`;
}

export function t2ReleaseSnapshotQuery(contract) {
  return `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL search_path=public,pg_temp;
${t2ReleaseLedgerQuery()}
${t2CatalogQuery(contract.inventory)}
${t2DisabledQuery(true)}
${t2AdmissionQuery(true)}
${c1CatalogQuery(contract.c1).sql}
${t2KnownAbsentQuery(contract)}
${contract.settlement ? completionSettlementSnapshotQuery() : ''}
${contract.readiness ? coachingReadinessCatalogQuery() : ''}
${contract.coachingChecks ? coachingChecksCatalogQuery() : ''}
${contract.focusPartial ? focusPartialCatalogQuery() : ''}
${contract.reviewEvidence ? reviewEvidenceCatalogQuery() : ''}
${contract.claudeProvider ? claudeProviderCatalogQuery() : ''}
${contract.coachingFallback ? coachingFallbackCatalogQuery() : ''}
${contract.takeCrossesExpiry ? takeCrossesExpiryCatalogQuery(contract.takeCrossesExpiry) : ''}
${contract.strictAppInstance ? "SELECT ((SELECT count(*) = 1 AND bool_and(singleton AND enforced IS NOT NULL) FROM public.app_instance_rollout) IS TRUE)::text;" : ''}
COMMIT;`;
}
