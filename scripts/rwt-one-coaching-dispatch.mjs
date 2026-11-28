// This selector only limits provider use; it cannot authorize a hosted write, admit a source mismatch, or count as acceptance.
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const allowedBySpec = Object.freeze({
  'tests/live/rwt-open-mic-first-session.live.spec.ts': ['save_on_coaching_on', 'a new person completes a first Open Mic session end to end'],
  'tests/live/rwt-focus-points-partial.live.spec.ts': ['save_on', 'partial fixture — one paraphrased and one absent point'],
});
// Pin only the runtime pieces that consume the selector and enforce the provider boundary.
// When a candidate changes these files, refuse checkout rather than running the legacy path.
const reviewedConsumers = Object.freeze({
  'tests/live/rwt-open-mic-first-session.live.spec.ts': {
    'tests/live/rwt-open-mic-first-session.live.spec.ts': 'f39c176c1afa6c150a736b6d4e395be2b88ec4dbea64a50e4f57f5a941254c56',
    'tests/live/helpers/rwtSingleCoachingProof.ts': '2c2c73949404bf1a5a27d1b323cb419e0cbdca035ce594475ae8eb5f0e10a0e9',
  },
  'tests/live/rwt-focus-points-partial.live.spec.ts': {
    'tests/live/rwt-focus-points-partial.live.spec.ts': 'dc642302c7e3e846506cf49d585673eaa6e123615e2f5c494bf336d5df8fa18e',
    'tests/live/helpers/rwtFocusPointsJourney.ts': '0ad63b9642cdad4d9898f412da1da81f44673d0226d7404fb1bda3a6d0340999',
    'tests/live/helpers/rwtSingleCoachingProof.ts': '2c2c73949404bf1a5a27d1b323cb419e0cbdca035ce594475ae8eb5f0e10a0e9',
    'tests/live/helpers/rwtSavedTakeCoaching.ts': 'c7ac4d8899923e29c5795ec9d902b03e5e11a91f7cd78171041525c776d1d97a',
  },
});
export function verifyOneCoachingConsumers(spec, read = readFileSync, profiles = reviewedConsumers) {
  const files = profiles[spec];
  if (!files || !Object.hasOwn(files, spec) || Object.keys(files).length < 2) {
    throw new Error('ONE_COACHING_DIAGNOSTIC_CONSUMERS_UNREVIEWED');
  }
  for (const [path, expected] of Object.entries(files)) {
    let actual;
    try { actual = createHash('sha256').update(read(path)).digest('hex'); } catch { actual = null; }
    if (actual !== expected) throw new Error(`ONE_COACHING_DIAGNOSTIC_CONSUMER_DIFFERS: ${path}`);
  }
}
export function oneCoachingDiagnostic(env) {
  const selector = env.ONE_COACHING_DIAGNOSTIC || '';
  if (selector === '') return false;
  const { SELECTED_GATE, DIAGNOSTIC_SPEC, DIAGNOSTIC_GREP, COMPARISON_CELL, PAID_LAUNCH, RWT_PRACTICE_CONSENT, RWT_J1D_LEG, RWT_J8_RUNNER } = env;
  if (selector !== 'ONE-REAL-COACHING-REQUEST' || SELECTED_GATE !== 'gate-3-dast'
      || !Object.hasOwn(allowedBySpec, DIAGNOSTIC_SPEC)
      || RWT_PRACTICE_CONSENT !== allowedBySpec[DIAGNOSTIC_SPEC][0] || DIAGNOSTIC_GREP !== allowedBySpec[DIAGNOSTIC_SPEC][1]
      || (COMPARISON_CELL && COMPARISON_CELL !== 'none') || PAID_LAUNCH || RWT_J1D_LEG || RWT_J8_RUNNER) {
    throw new Error('ONE_COACHING_DIAGNOSTIC_SELECTOR_REFUSED');
  }
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    if (oneCoachingDiagnostic(process.env)) {
      verifyOneCoachingConsumers(process.env.DIAGNOSTIC_SPEC);
      process.stdout.write('1');
    }
  }
  catch (error) { console.error('HOLD: ' + error.message); process.exitCode = 1; }
}
