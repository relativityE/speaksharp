"use strict";
// Content-free failing-row diagnostics for the nightly coaching disposition (#2154 follow-up, shakeout 49002004878).
//
// The uploaded disposition must never carry receipt text, so it names a non-passing row only through this reviewed map:
// suite -> exact receipt step -> { id, leg }. The id is a fixed identifier written here, never derived from the step text.
// A step the map does not list is counted as `unlisted`, never named. A row on `shared` (cross-cutting checks such as
// budgets, telemetry and fences) is reported, but it never proves that any one leg ran.
//
// Leg ownership follows the reviewed catalog homes in journey-plan.cjs (CATALOG_ROW_HOMES: grounded coaching, review
// reopen and PDF on J1.a; same-target repeat, repeat gates and next Start on J1.b; short Stop and probe isolation on J1.c).
// Rows the catalog does not home are placed by where the journey runs them (first take: J1.a; repeat and next take:
// J1.b; short Stop: J1.c). Anything cross-cutting or ambiguous is `shared`.
const SHARED = 'shared';
const FILLERS = Object.freeze([['um', 'um'], ['uh', 'uh'], ['ah', 'ah'], ['you know', 'you-know']]);
const COUNTED = Object.freeze([['um', 'um'], ['uh', 'uh'], ['ah', 'ah'], ['you_know', 'you-know']]);

const OPEN_MIC = [
    ['base_q4 primary', 'model-primary', SHARED],
    ['signup', 'signup', 'J1.a'],
    ['new account starts a 30-day trial', 'trial-thirty-days', 'J1.a'],
    ['session bears canary claim', 'canary-claim', 'J1.a'],
    ['sign-in', 'sign-in', 'J1.a'],
    ['Products → Open Mic', 'products-open-mic', 'J1.a'],
    ['no mic on navigation', 'no-mic-on-navigation', 'J1.a'],
    ['practice privacy choice', 'privacy-choice', 'J1.a'],
    ['model identity', 'model-identity', SHARED],
    ['new-account entitlement', 'new-account-entitlement', 'J1.a'],
    ['live filler highlighting', 'live-filler-highlighting', 'J1.a'],
    ['session saved', 'session-saved', 'J1.a'],
    ['saved exactly once', 'saved-once', 'J1.a'],
    ['coaching rendered', 'coaching-rendered', 'J1.a'],
    ['coaching request bound to this take', 'coaching-bound-to-take', 'J1.a'],
    ['coaching length', 'coaching-length', 'J1.a'],
    ['coaching phrases distinct', 'coaching-distinct', 'J1.a'],
    ['coaching within the character ceiling', 'coaching-character-ceiling', 'J1.a'],
    ['coaching visible = saved', 'coaching-visible-saved', 'J1.a'],
    ['human: coaching is about this speech', 'human-coaching-about-speech', 'J1.a'],
    ['coaching server receipt', 'coaching-server-receipt', 'J1.a'],
    ...FILLERS.map(([word, id]) => [`filler "${word}": transcript / display / saved`, `filler-${id}-saved`, 'J1.a']),
    ['filler display matches saved (all words)', 'filler-display-saved', 'J1.a'],
    ['coachable filler headline', 'coachable-filler-headline', 'J1.a'],
    ['coaching consistent with saved fillers', 'coaching-filler-consistent', 'J1.a'],
    ['human: spoken "uh" detected and saved (human speech)', 'human-uh-detected', 'J1.a'],
    ...FILLERS.map(([word, id]) => [`filler "${word}" vs corpus`, `filler-${id}-corpus`, 'J1.a']),
    ...COUNTED.map(([word, id]) => [`filler count reference vs product (${word})`, `filler-${id}-reference-count`, 'J1.a']),
    ['Products menu opened in the session', 'products-menu-in-session', 'J1.a'],
    ['Back from Progress restores the session', 'back-from-progress', 'J1.a'],
    ['restored review', 'restored-review', 'J1.a'],
    ['Back requests no coaching', 'back-no-coaching', 'J1.a'],
    ['session PDF', 'session-pdf', 'J1.a'],
    ['Analytics action', 'analytics-action', 'J1.a'],
    ['analytics session detail', 'analytics-session-detail', 'J1.a'],
    ['reopen after reload', 'reopen-after-reload', 'J1.a'],
    ['analytics detail shows both AI suggestions', 'analytics-both-suggestions', 'J1.a'],
    ['saved review is the first block', 'saved-review-first-block', 'J1.a'],
    ['"From this session" evidence', 'from-this-session-evidence', 'J1.a'],
    ['one practice action', 'one-practice-action', 'J1.a'],
    ['Analytics generates no coaching', 'analytics-no-coaching', 'J1.a'],
    ['feedback fence open', 'feedback-fence-open', SHARED],
    ['feedback', 'feedback', SHARED],
    ['feedback diagnostic chain', 'feedback-diagnostic-chain', SHARED],
    ['Progress evaluation', 'progress-evaluation', SHARED],
    ['Progress debt', 'progress-debt', SHARED],
    ['Analytics Practice again opens the product', 'analytics-practice-again', 'J1.b'],
    ['review Practice again starts after the gate clears', 'review-practice-again-gate', 'J1.b'],
    ['repeated take stopped, microphone off', 'repeat-take-stopped', 'J1.b'],
    ['coaching differs between takes', 'coaching-differs-between-takes', 'J1.b'],
    ['saved product marker', 'saved-product-marker', 'J1.b'],
    ['next Start', 'next-start', 'J1.b'],
    ['next take stopped, microphone off', 'next-take-stopped', 'J1.b'],
    ['interrupted take coaching saved and shown in its saved review', 'interrupted-take-coaching', 'J1.b'],
    ['coaching prompt binding', 'coaching-prompt-binding', 'J1.b'],
    ['repeat result names the measured metric', 'repeat-names-metric', 'J1.b'],
    ['saved and displayed comparison numbers match', 'comparison-numbers-match', 'J1.b'],
    ['short-stop-no-save', 'short-stop-no-save', 'J1.c'],
    ['probe saves isolated', 'probe-saves-isolated', 'J1.c'],
    ['fail-early watchdog', 'fail-early-watchdog', SHARED],
    ['coaching request budget', 'coaching-request-budget', SHARED],
    ['telemetry decodable', 'telemetry-decodable', SHARED],
    ['signup-stage telemetry (user class)', 'signup-telemetry-user-class', SHARED],
    ['signup-stage telemetry received', 'signup-telemetry-received', SHARED],
    ['journey telemetry (canary class)', 'journey-telemetry-canary-class', SHARED],
    ['journey telemetry received', 'journey-telemetry-received', SHARED],
    ['telemetry sent', 'telemetry-sent', SHARED],
    ['Practice again press → arrival (sent)', 'practice-again-arrival-sent', SHARED],
    ['feedback outcome (sent)', 'feedback-outcome-sent', SHARED],
    ['coaching telemetry sent', 'coaching-telemetry-sent', SHARED],
    ['inventory events sent', 'inventory-events-sent', SHARED],
    ['model download vs setup timing', 'model-download-timing', SHARED],
    ['no Cloud speech-to-text request', 'no-cloud-stt', SHARED],
    ['Start presses within budget', 'start-press-budget', SHARED],
    ['owned pages closed', 'owned-pages-closed', SHARED],
    ['feedback fence close', 'feedback-fence-close', SHARED],
    ['feedback retention', 'feedback-retention', SHARED],
    ['feedback fence cleanup', 'feedback-fence-cleanup', SHARED],
];

const J1D = ['history-preserved', 'switches-mic-off', 'signed-out', 'return-owner-preserved', 'no-recording-or-session-write',
    'return-entry-mic-off', 'deep-link-exact-return', 'deep-link-rendered-own-detail', 'deep-link-mic-off', 'return-signed-out',
    'signout-no-unauthorized-read', 'signout-no-stale-request'].map((id) => [`J1.d:${id}`, id, 'J1.d']);

function freezeSuite(rows) {
    const map = new Map();
    for (const [step, id, leg] of rows) {
        if (map.has(step)) throw new Error(`coaching-row-allowlist: duplicate step ${step}`);
        map.set(step, Object.freeze({ id, leg }));
    }
    return map;
}

/** suite -> Map(exact receipt step -> { id, leg }). Only these suites get diagnostics or mapped execution. */
const ROW_ALLOWLIST = new Map([
    ['open-mic-first-session', freezeSuite(OPEN_MIC)],
    ['returning-signout-j1d', freezeSuite(J1D)],
]);
const VERDICTS = new Set(['FAIL', 'HOLD', 'HUMAN', 'NOT RUN', 'NOT_RUN', 'EXTERNAL']);
const MAX_IDS = 20;

/**
 * Content-free diagnostics for mapped suites: per owner (leg or `shared`), the fixed ids of non-passing rows with a fixed
 * verdict word (at most 20, the rest counted as `truncated`), plus one count of non-passing rows the map does not list.
 * Reads only `assertion` and `verdict`; never `reason`, `detail`, `evidence` or any other row field.
 */
function rowDiagnostics(suites) {
    const out = { byOwner: {}, unlisted: 0 };
    const bucket = (owner) => (out.byOwner[owner] ??= { notPassing: [], truncated: 0 });
    for (const suite of Array.isArray(suites) ? suites : []) {
        const map = ROW_ALLOWLIST.get(suite?.suite);
        if (!map) continue;
        for (const row of Array.isArray(suite.assertions) ? suite.assertions : []) {
            if (row?.verdict === 'PASS') continue;
            const verdict = VERDICTS.has(row?.verdict) ? row.verdict : 'FAIL';
            const hit = typeof row?.assertion === 'string' ? map.get(row.assertion) : undefined;
            if (!hit) { out.unlisted += 1; continue; }
            const b = bucket(hit.leg);
            if (b.notPassing.length < MAX_IDS) b.notPassing.push({ id: hit.id, verdict });
            else b.truncated += 1;
        }
    }
    return out;
}

/** Legs with at least one PASS/FAIL row the map owns to that leg. `shared` and unlisted rows never prove a leg ran. */
function mappedExecutedLegs(suites) {
    const legs = new Set();
    for (const suite of Array.isArray(suites) ? suites : []) {
        const map = ROW_ALLOWLIST.get(suite?.suite);
        if (!map) continue;
        for (const row of Array.isArray(suite.assertions) ? suite.assertions : []) {
            if (!['PASS', 'FAIL'].includes(row?.verdict) || typeof row?.assertion !== 'string') continue;
            const hit = map.get(row.assertion);
            if (hit && hit.leg !== SHARED) legs.add(hit.leg);
        }
    }
    return legs;
}

module.exports = { ROW_ALLOWLIST, SHARED, rowDiagnostics, mappedExecutedLegs };
