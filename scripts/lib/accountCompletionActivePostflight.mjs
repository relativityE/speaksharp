// Read-only postflights for the operator step, derived from the ONE reviewed install postflight so the routine pins, grants
// and table checks can never drift between them. Only the final state assertion differs:
//   install  (the file as written) — nothing enabled and no activation has ever existed;
//   pre-enable                     — nothing enabled and no OPEN activation. Closed history is fine, and so is an unconfirmed
//                                    proposal past its window: it can no longer be confirmed and the next proposal ends it;
//   active                         — enabled for exactly this scope by exactly this confirmed, open activation, and live.
// The two values interpolated into the active variant are validated as a UUID and a 64-hex digest before use.
import { readFileSync } from 'node:fs';

const INSTALL = new URL('../never-billed-deletion-db-postflight.sql', import.meta.url);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HEX64 = /^[a-f0-9]{64}$/;
const EMPTY_HISTORY = `  IF EXISTS (SELECT 1 FROM public.account_completion_superseded_executions)
    OR EXISTS (SELECT 1 FROM public.account_completion_retired_coverage)
  THEN RAISE EXCEPTION 'superseded history is not empty after apply'; END IF;
`;
const DORMANT = `  IF EXISTS (SELECT 1 FROM public.account_completion_configuration WHERE enabled)
    OR EXISTS (SELECT 1 FROM public.account_completion_activations)
  THEN RAISE EXCEPTION 'deletion is not dormant after apply'; END IF;
END $$;
SELECT 'never-billed deletion installed and dormant; nothing was proposed, activated or changed';
`;
function stop(code) { throw new Error(`ACCOUNT_COMPLETION_POSTFLIGHT_${code}`); }

function derive(replacement, source) {
  const sql = source ?? readFileSync(INSTALL, 'utf8');
  // Each block must be present exactly once and the dormant block must end the file: a reworded install postflight fails
  // here instead of silently producing a variant that no longer checks state.
  if (sql.split(EMPTY_HISTORY).length !== 2 || sql.split(DORMANT).length !== 2 || !sql.endsWith(DORMANT)) stop('SOURCE_CHANGED');
  // Function replacers: a string replacement would read the dollar pair of the DO block as an escape and emit one dollar.
  return sql.replace(EMPTY_HISTORY, () => '').replace(DORMANT, () => replacement);
}

export function buildPreEnablePostflightSql(source) {
  return derive(`  IF (SELECT count(*) FROM public.account_completion_configuration) <> 1
    OR EXISTS (SELECT 1 FROM public.account_completion_configuration WHERE enabled OR scope_digest IS NOT NULL)
    OR EXISTS (SELECT 1 FROM public.account_completion_activations WHERE deactivated_at IS NULL
      AND NOT (confirmed_at IS NULL AND confirm_by <= clock_timestamp()))
  THEN RAISE EXCEPTION 'deletion is not dormant before enable'; END IF;
END $$;
SELECT 'never-billed deletion installed and dormant; no activation is open';
`, source);
}

export function buildActivePostflightSql({ activationId, scopeDigest }, source) {
  if (!UUID.test(String(activationId)) || !HEX64.test(String(scopeDigest))) stop('INPUT_INVALID');
  return derive(`  IF (SELECT count(*) FROM public.account_completion_configuration) <> 1
    OR NOT EXISTS (SELECT 1 FROM public.account_completion_configuration WHERE singleton AND enabled AND scope_digest = '${scopeDigest}')
  THEN RAISE EXCEPTION 'deletion is not enabled for the expected scope'; END IF;
  IF (SELECT count(*) FROM public.account_completion_activations WHERE deactivated_at IS NULL) <> 1
    OR NOT EXISTS (SELECT 1 FROM public.account_completion_activations WHERE activation_id = '${activationId}'
      AND deactivated_at IS NULL AND confirmed_at IS NOT NULL AND confirmed_at >= proposed_at AND confirmed_at < confirm_by
      AND scope_digest = '${scopeDigest}')
  THEN RAISE EXCEPTION 'the expected activation is not the one confirmed open activation'; END IF;
  IF NOT public._account_completion_general_live_v1('${scopeDigest}')
  THEN RAISE EXCEPTION 'general deletion is not live for the expected scope'; END IF;
END $$;
SELECT 'never-billed deletion active for the expected scope and activation';
`, source);
}
