"use strict";
/**
 * Nightly test selection and evidence, pure (PO 12-17: "configurable full test, subsets, subtests or any combination of
 * however many tests we have, providing flexibility if we add or remove tests in the future"; Sam 12-17 design).
 *
 * - The catalog is DERIVED from journey-plan.cjs: every leg and every one of its rows (individual tests, `LEG::row`).
 *   Adding a compatible test to an existing leg/adapter is a journey-plan or selections-config change only. A new adapter
 *   or leg type still needs its implementation and a workflow job: this module never invents a runner for it.
 * - A selection (full | named | custom ids/tags) resolves to the REQUESTED legs/tests and, separately, the PREREQUISITES
 *   that must run with them (a leg's `needs`, and every leg sharing its runner job). Prerequisites are never added
 *   silently: a plan is refused unless the caller's authorized scope covers requested + prerequisites.
 * - The plan is bound to one run/attempt and source/served SHAs and carries its own digest. Results are reconciled only
 *   against THAT plan: wrong-run, duplicate, unknown-launch and missing results are never green, and only a Full plan of
 *   every enabled leg can produce a Full pass.
 * - A legacy (v1) claim has no plan: it is judged against a pinned literal snapshot of the reviewed leg set, never
 *   against today's mutable catalog.
 * No network and no default authority. The one read is the failed-legs reference copy, pinned by digest
 * (failed-legs-reference.cjs).
 */
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { resolveReviewedRerun } = require('./failed-legs-reference.cjs');

const PLAN_SCHEMA = 'speaksharp-nightly-plan/v1';
const SHA = /^[a-f0-9]{40}$/;
const RUN = /^[1-9]\d{0,15}$/;
const LEG_ID = /^J[1-9](\.[a-z])?$/;
const TEST_SEP = '::';
const OUTCOMES = new Set(['PASS', 'FAIL', 'HOLD', 'NOT RUN']);
const CLEARED = new Set(['complete', 'no-effects']);
/** Legs that are never selectable by this runner (post-MVP live-paid proof). */
const NEVER_SELECTABLE = Object.freeze(['J9.b']);
/**
 * The reviewed v1 leg set, as a literal: the 23 legs every Dec 13–17 nightly record was written against. A legacy claim is
 * judged against THIS list, so adding or removing a leg in today's catalog never changes how an old night is read.
 */
const LEGACY_V1_LEGS = Object.freeze(['J1.a', 'J1.b', 'J1.c', 'J1.d', 'J1.e', 'J1.f', 'J2', 'J3.a', 'J3.b', 'J4.a', 'J4.b',
    'J5.a', 'J5.b', 'J5.c', 'J6', 'J7.a', 'J7.b', 'J7.c', 'J7.d', 'J8.a', 'J8.b', 'J8.c', 'J9.a']);

/**
 * The reviewed diagnostic selection (Dec 25 15:41Z product decision: after fixes merge, rerun ONLY the legs that failed in a full run). The
 * plan is exactly the listed whole legs, each with every one of its catalog tests (the same subtests the full nightly plans),
 * and no prerequisite is ever added: a leg named without a leg it needs, or without the other legs of its runner job, is
 * refused. It is always a subset: its result is diagnostic and never a full-nightly (23/23) or release qualification.
 */
const FAILED_LEGS = 'failed-legs';
/**
 * A catalog need that is journey order only. J1.f follows J1.e in the user journey, but its job builds its own
 * disposable stack and creates its own accounts there (billing-local-stack-journey.yml, job `deletion`): it reads nothing J1.e leaves,
 * and the full nightly runs it whatever J1.e's result was (#2312). Every other need is still required.
 */
/**
 * Legs that share one job but are separate tests on separate accounts, so a selected nightly may launch either one alone (deletionReceipt.mjs
 * deletionLegsFor). The catalog still lists them as one runner group, so the full nightly's plan and digest are unchanged, and the reviewed
 * failed-legs diagnostic still asks for both.
 */
const SEPARABLE_LEGS = Object.freeze(['J1.f', 'J7.d']);
const sharedRunner = (catalog, id) => (SEPARABLE_LEGS.includes(id) ? [] : catalog.groups.find(g => g.includes(id)) ?? []);
const ORDER_ONLY_NEEDS = Object.freeze({ 'J1.f': Object.freeze(['J1.e']) });
const fail = (reason, extra) => ({ ok: false, reason, ...extra });
const sorted = (xs) => [...new Set(xs)].sort();
const plainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
/** Canonical JSON: keys sorted at every level, so a digest never depends on insertion order. */
function canonical(v) {
    if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
    if (v && typeof v === 'object') return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
    return JSON.stringify(v);
}

/**
 * The catalog from a journey plan ({ALL_LEGS, rowsForLeg}) plus the selections config's runner groups and tags.
 * `config.runnerGroups`: legs that one runner job executes together (they always launch together).
 * `config.disabled`: legs switched off without a code change. `config.tags`: feature tag -> leg or test ids.
 */
function buildCatalog(plan, config = {}) {
    if (!plan || !Array.isArray(plan.ALL_LEGS) || typeof plan.rowsForLeg !== 'function') return fail('catalog-plan-invalid');
    const disabled = new Set(config.disabled ?? []);
    const legs = {};
    for (const l of plan.ALL_LEGS) {
        if (!LEG_ID.test(l?.id ?? '') || legs[l.id]) return fail('catalog-leg-invalid', { leg: l?.id });
        if (NEVER_SELECTABLE.includes(l.id)) continue;
        const rows = plan.rowsForLeg(l.id);
        if (!Array.isArray(rows) || rows.length === 0 || rows.some(r => typeof r !== 'string' || r.length === 0 || r.includes(TEST_SEP)))
            return fail('catalog-rows-invalid', { leg: l.id });
        const extra = config.subtests?.[l.id] ?? [];
        if (!Array.isArray(extra) || extra.some(r => typeof r !== 'string' || !/^[a-z][A-Za-z0-9:-]{0,63}$/.test(r) || rows.includes(r)))
            return fail('catalog-subtests-invalid', { leg: l.id });
        legs[l.id] = { id: l.id, journey: l.journey, needs: sorted(l.needs ?? []), enabled: !disabled.has(l.id),
            tests: sorted([...rows, ...extra]).map(r => `${l.id}${TEST_SEP}${r}`) };
    }
    for (const id of disabled) if (!legs[id]) return fail('catalog-unknown-disabled', { id });
    for (const id of Object.keys(config.subtests ?? {})) if (!legs[id]) return fail('catalog-unknown-subtest-leg', { id });
    for (const l of Object.values(legs)) for (const n of l.needs) if (!legs[n]) return fail('catalog-unknown-need', { leg: l.id, need: n });
    const groups = [];
    const inGroup = new Set();
    for (const g of config.runnerGroups ?? []) {
        if (!Array.isArray(g) || g.length < 2 || g.some(id => !legs[id] || inGroup.has(id))) return fail('catalog-group-invalid');
        g.forEach(id => inGroup.add(id));
        groups.push(sorted(g));
    }
    const tags = {};
    for (const [tag, ids] of Object.entries(config.tags ?? {})) {
        if (!/^[a-z][a-z0-9-]{0,31}$/.test(tag) || !Array.isArray(ids) || ids.length === 0) return fail('catalog-tag-invalid', { tag });
        for (const id of ids) if (!knownId(legs, id)) return fail('catalog-tag-unknown-id', { tag, id });
        tags[tag] = sorted(ids);
    }
    const body = { legs, groups, tags };
    return { ok: true, catalog: { ...body, digest: sha256(canonical(body)) } };
}

function knownId(legs, id) {
    if (typeof id !== 'string') return false;
    const [leg, row] = id.split(TEST_SEP);
    return Boolean(legs[leg]) && (row === undefined ? !id.includes(TEST_SEP) : legs[leg].tests.includes(id));
}

/**
 * Resolve a request against the catalog. `request`: {mode:'full'} | {mode:'named', name} | {mode:'custom', ids, tags}.
 * Returns the requested legs/tests and, separately, the prerequisite legs (needs closure + shared runner group).
 * An unknown id, tag or name, a disabled leg, or an empty selection is refused; nothing is ever silently dropped.
 */
function resolveSelection(catalog, request, named = {}) {
    if (!catalog?.legs) return fail('selection-catalog-missing');
    const legs = catalog.legs;
    let ids;
    if (request?.mode === 'full') ids = Object.keys(legs).filter(id => legs[id].enabled);
    else if (request?.mode === 'named') {
        const n = named[request.name];
        if (!Object.hasOwn(named, request.name ?? '') || (!Array.isArray(n?.ids) && !Array.isArray(n?.tags)))
            return fail('selection-unknown-name', { name: request.name });
        const r = resolveSelection(catalog, { mode: 'custom', ids: n.ids ?? [], tags: n.tags ?? [] });
        return r.ok ? { ...r, mode: 'named', name: request.name } : r;
    } else if (request?.mode === 'custom') {
        ids = [];
        for (const t of request.tags ?? []) {
            if (!catalog.tags[t]) return fail('selection-unknown-tag', { tag: t });
            ids.push(...catalog.tags[t]);
        }
        for (const id of request.ids ?? []) {
            if (!knownId(legs, id)) return fail('selection-unknown-id', { id });
            ids.push(id);
        }
    } else if (request?.mode === FAILED_LEGS) return resolveFailedLegs(catalog, request);
    else return fail('selection-mode-invalid');
    if (ids.length === 0) return fail('selection-empty');
    const reqLegs = new Set();
    const reqTests = new Set();
    for (const id of ids) {
        const leg = id.split(TEST_SEP)[0];
        if (!legs[leg].enabled) return fail('selection-leg-disabled', { leg });
        reqLegs.add(leg);
        if (id.includes(TEST_SEP)) reqTests.add(id); else legs[leg].tests.forEach(t => reqTests.add(t));
    }
    // Prerequisites: the transitive `needs` of every requested leg, and every other leg of a runner group it is in.
    const closure = (from, next) => {
        const all = new Set(from);
        for (const id of all) for (const a of next(id)) {
            if (!legs[a].enabled) return { ok: false, leg: id, prerequisite: a };
            all.add(a); // A Set visits what is added while it is walked, so this is the transitive closure.
        }
        return { ok: true, all };
    };
    const needsOf = id => legs[id].needs.filter(n => !ORDER_ONLY_NEEDS[id]?.includes(n));
    const launched = closure(reqLegs, id => [...needsOf(id), ...sharedRunner(catalog, id)]);
    if (!launched.ok) return fail('selection-prerequisite-disabled', { leg: launched.leg, prerequisite: launched.prerequisite });
    const all = launched.all;
    const prerequisites = sorted([...all].filter(id => !reqLegs.has(id)));
    // A companion launches only because it shares a runner job with a leg that is needed. Nothing requested rests on its result.
    const needed = closure(reqLegs, needsOf).all;
    const companions = prerequisites.filter(id => !needed.has(id));
    // A requested leg with only some of its rows picked is a REPORT FILTER: the adapter still runs its whole test.
    const reportFilters = sorted([...reqLegs].filter(id => legs[id].tests.some(t => !reqTests.has(t))));
    return { ok: true, mode: request.mode, ...(request.mode === 'named' ? { name: request.name } : {}),
        requested: { legs: sorted(reqLegs), tests: sorted(reqTests) }, prerequisites, ...(companions.length ? { companions } : {}), reportFilters, launch: sorted(all) };
}

/**
 * `{mode:'failed-legs', legs, rerunOf, report}`: whole leg ids only (no `LEG::row` filters, no tags), each once, the run id
 * of the full nightly whose failed legs these are, and that run's report identity. Every prerequisite of a listed leg must
 * itself be listed (journey order alone is not one: ORDER_ONLY_NEEDS); nothing is added silently and nothing is dropped. Then the request must be bound to the prior
 * immutable report (failed-legs-reference.cjs): the prior run reviewed, `report` exactly its committed identity, the leg
 * set exactly one reviewed selection (no other subset, superset or union), and no listed leg PASS in that report.
 */
function resolveFailedLegs(catalog, request) {
    const legs = catalog.legs;
    const invalid = () => fail('selection-failed-legs-request-invalid');
    if (Object.keys(request).sort().join(',') !== 'legs,mode,report,rerunOf' || !RUN.test(request.rerunOf ?? '')) return invalid();
    const ids = request.legs;
    if (!Array.isArray(ids) || ids.length === 0 || new Set(ids).size !== ids.length) return invalid();
    for (const id of ids) {
        if (typeof id !== 'string' || id.includes(TEST_SEP) || !legs[id]) return fail('selection-unknown-id', { id });
        if (!legs[id].enabled) return fail('selection-leg-disabled', { leg: id });
    }
    for (const id of ids) {
        const needs = legs[id].needs.filter(n => !ORDER_ONLY_NEEDS[id]?.includes(n));
        for (const need of [...needs, ...(catalog.groups.find(g => g.includes(id)) ?? [])]) {
            if (!ids.includes(need)) return fail('selection-failed-legs-prerequisite-missing', { leg: id, prerequisite: need });
        }
    }
    const bound = resolveReviewedRerun({ rerunOf: request.rerunOf, legs: ids, report: request.report });
    if (!bound.ok) { const { ok: _ok, reason, ...extra } = bound; return fail(reason, extra); }
    const launch = sorted(ids);
    return { ok: true, mode: FAILED_LEGS, rerunOf: request.rerunOf, rerunReport: bound.identity, reviewedSelection: bound.selection,
        requested: { legs: launch, tests: sorted(launch.flatMap(id => legs[id].tests)) }, prerequisites: [], reportFilters: [], launch };
}

/**
 * Bind a resolved selection to one run. `authorized` is the caller's explicit launch scope (leg ids); it must cover every
 * leg that will launch, prerequisites included, or the plan is refused (no silent extra production writes).
 */
function buildPlan({ catalog, selection, run, authorized, runs } = {}) {
    if (!catalog?.digest || !selection?.ok) return fail('plan-input-invalid');
    // Sam 12-17: the plan binds WHAT launches, in WHAT order, on WHICH runner/spec. Reordering or re-pointing a run is a
    // different plan (a different digest), never the same plan releasing a different first job.
    if (!runsValid(runs, selection.launch)) return fail('plan-runs-invalid');
    if (!RUN.test(run?.runId ?? '') || run.attempt !== 1 || !SHA.test(run.sourceSha ?? '') || !SHA.test(run.servedSha ?? ''))
        return fail('plan-run-invalid');
    if (!Array.isArray(authorized)) return fail('plan-authorization-missing');
    const diagnostic = selection.mode === FAILED_LEGS;
    if (diagnostic && (!RUN.test(selection.rerunOf ?? '') || selection.rerunOf === run.runId || !plainObject(selection.rerunReport)
        || !plainObject(selection.reviewedSelection))) return fail('plan-failed-legs-rerun-invalid');
    const missing = selection.launch.filter(id => !authorized.includes(id));
    if (missing.length) return fail('plan-scope-not-authorized', { legs: missing });
    const enabled = Object.keys(catalog.legs).filter(id => catalog.legs[id].enabled).sort();
    // Only a full selection whose launch set is EVERY enabled leg is a full plan; anything else is a subset by construction.
    const full = selection.mode === 'full' && isDeepStrictEqual(selection.launch, enabled) && selection.prerequisites.length === 0;
    const body = { schema: PLAN_SCHEMA, scope: full ? 'full' : 'subset', mode: selection.mode, name: selection.name ?? null,
        // Only a failed-legs plan carries these fields, so every other plan's bytes and digest are unchanged. The prior
        // report's identity and the reviewed selection are bound by the plan digest.
        ...(diagnostic ? { diagnostic: FAILED_LEGS, rerunOf: selection.rerunOf, rerunReport: { ...selection.rerunReport },
            reviewedSelection: { ...selection.reviewedSelection } } : {}),
        run: { runId: run.runId, attempt: 1, sourceSha: run.sourceSha, servedSha: run.servedSha },
        catalogDigest: catalog.digest, requested: selection.requested, prerequisites: selection.prerequisites,
        // Present only when a launched leg is there for its shared runner alone, so every other plan's bytes are unchanged.
        ...(selection.companions?.length ? { companions: [...selection.companions] } : {}),
        // `legs` = every leg that launches (cleanup is owed for all of them). `tests` = ONLY the requested tests: the
        // only ones a result can be credited to. `incidental` = every other row the launched runner jobs execute (sibling
        // assertions in one Playwright test, prerequisite and same-runner legs): they run, but never earn credit.
        legs: selection.launch, requestedLegs: selection.requested.legs, tests: selection.requested.tests,
        reportFilters: selection.reportFilters, runs: runs.map(r => ({ ...r, legs: [...r.legs] })),
        incidental: sorted(selection.launch.flatMap(id => catalog.legs[id].tests).filter(t => !selection.requested.tests.includes(t))) };
    return { ok: true, plan: Object.freeze({ ...body, digest: sha256(canonical(body)) }) };
}

/**
 * What will actually run, shown before launch for authorization: every Playwright test (spec + title) of every dispatch
 * that a launched leg belongs to, the legs each one covers, and which requested legs are report filters only. `dispatches`
 * is regression-sequence.cjs's DISPATCHES (injected, so this stays pure). A launched leg with no dispatch is refused
 * (a new leg type needs its adapter and workflow job first), and so is a dispatch that would run an unplanned leg.
 */
function previewLaunch(selection, dispatches) {
    if (!selection?.ok || !Array.isArray(dispatches)) return fail('preview-input-invalid');
    const legsOf = (d) => Object.values(d.suites ?? {}).flat();
    const used = dispatches.filter(d => legsOf(d).some(id => selection.launch.includes(id)));
    const covered = new Set(used.flatMap(legsOf));
    const unrunnable = selection.launch.filter(id => !covered.has(id));
    if (unrunnable.length) return fail('preview-leg-has-no-runner', { legs: unrunnable });
    const extra = sorted([...covered].filter(id => !selection.launch.includes(id)));
    if (extra.length) return fail('preview-runner-covers-unplanned-legs', { legs: extra });
    return { ok: true, authorize: selection.launch,
        runs: used.map(d => ({ job: d.job ?? d.id, dispatch: d.id, kind: d.kind ?? 'deployed-browser', spec: d.spec, tests: [...d.tests],
            legs: sorted(legsOf(d)), ...(d.bundle ? { bundle: [...d.bundle] } : {}) })),
        requested: selection.requested.legs, alsoRuns: selection.prerequisites, companions: selection.companions ?? [], reportFilters: selection.reportFilters };
}

/**
 * The ordered coordinator's one decision (Sam 12-17). Inputs: the plan, its ordered `runs` (from previewLaunch), the
 * coordinator's own RELEASE ledger, and the exact RECEIPTS received. Every release and receipt is bound to the run, attempt,
 * plan digest and dispatch id. Dispatch i is released only when every earlier dispatch was released AND has a receipt with
 * `nextSafe === true`. A released dispatch with no receipt is UNKNOWN (launch/cleanup unproven): the chain stops and it is
 * never re-released and never called NOT RUN. Only dispatches the ledger proves were never released are `neverLaunched`.
 * It only decides whether to release; each runner keeps its own permissions and credentials.
 */
function nextRelease(plan, runs, releases, receipts) {
    const stop = (reason, extra) => ({ release: null, stop: reason, ...extra });
    if (!verifyPlan(plan) || !Array.isArray(runs) || runs.length === 0 || !Array.isArray(releases) || !Array.isArray(receipts))
        return stop('coordinator-input-invalid');
    if (!isDeepStrictEqual(runs, plan.runs)) return stop('coordinator-runs-differ-from-plan');
    const ids = runs.map(r => r.job);
    const bound = (x) => x?.runId === plan.run.runId && x.attempt === plan.run.attempt && x.planDigest === plan.digest &&
        ids.includes(x.dispatch);
    const released = new Set();
    for (const r of releases) {
        if (!bound(r)) return stop('coordinator-release-unbound');
        if (released.has(r.dispatch)) return stop('coordinator-duplicate-release');
        released.add(r.dispatch);
    }
    const got = new Map();
    for (const r of receipts) {
        if (!bound(r)) return stop('coordinator-receipt-unbound');
        if (!released.has(r.dispatch)) return stop('coordinator-receipt-without-release');
        if (got.has(r.dispatch)) return stop('coordinator-duplicate-receipt');
        got.set(r.dispatch, r);
    }
    // The ledger must be a prefix of the order: nothing released after an unreleased dispatch.
    const firstUnreleased = ids.findIndex(id => !released.has(id));
    if (firstUnreleased !== -1 && ids.slice(firstUnreleased).some(id => released.has(id))) return stop('coordinator-out-of-order');
    for (let i = 0; i < ids.length; i += 1) {
        const later = ids.slice(i + 1);
        if (!released.has(ids[i])) return { release: ids[i], index: i, bind: { runId: plan.run.runId, attempt: plan.run.attempt,
            planDigest: plan.digest, dispatch: ids[i] } };
        const r = got.get(ids[i]);
        if (!r) return stop('coordinator-receipt-missing', { unknown: [ids[i]], neverLaunched: later });
        if (r.nextSafe !== true) return stop('coordinator-prior-unsafe', { after: ids[i], neverLaunched: later });
    }
    return { release: null, done: true };
}

/**
 * Ordered runs: each names its workflow job, kind and legs (plus spec/tests for a dispatched browser run). Together they
 * launch exactly the plan's legs, each leg once, and no job twice.
 */
function runsValid(runs, launch) {
    if (!Array.isArray(runs) || runs.length === 0 || !Array.isArray(launch)) return false;
    const legs = runs.flatMap(r => (Array.isArray(r?.legs) ? r.legs : [null]));
    return runs.every(r => typeof r.job === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(r.job) && typeof r.kind === 'string' &&
            r.legs.length > 0 && r.legs.every(id => LEG_ID.test(id ?? ''))) &&
        new Set(runs.map(r => r.job)).size === runs.length && new Set(legs).size === legs.length &&
        isDeepStrictEqual(sorted(legs), [...launch].sort());
}

/** A plan read back from storage is trusted only when its digest recomputes and its shape is exact. */
function verifyPlan(plan) {
    if (!plan || plan.schema !== PLAN_SCHEMA || !['full', 'subset'].includes(plan.scope) || !Array.isArray(plan.legs) ||
        !Array.isArray(plan.tests) || !Array.isArray(plan.incidental) || !Array.isArray(plan.reportFilters) || !Array.isArray(plan.requestedLegs) || plan.legs.length === 0 ||
        plan.tests.length === 0 || plan.requestedLegs.some(id => !plan.legs.includes(id)) ||
        plan.tests.some(t => plan.incidental.includes(t) || !plan.requestedLegs.includes(t.split(TEST_SEP)[0])) ||
        !runsValid(plan.runs, plan.legs)) return false;
    if (!failedLegsShapeValid(plan)) return false;
    if (plan.companions !== undefined && (plan.scope !== 'subset' || !Array.isArray(plan.companions) || plan.companions.length === 0 ||
        !isDeepStrictEqual(plan.companions, sorted(plan.companions)) || plan.companions.some(id => !plan.prerequisites?.includes(id)))) return false;
    const { digest, ...body } = plan;
    return typeof digest === 'string' && digest === sha256(canonical(body));
}

/**
 * A failed-legs plan is exactly its whole legs: a subset, no prerequisite, no row filter, no incidental row, and a rerunOf
 * that names another run. Any other plan carries neither diagnostic field, so the label can never be added to, or dropped
 * from, a plan whose digest was computed without it.
 */
function failedLegsShapeValid(plan) {
    if (plan.mode !== FAILED_LEGS) return ['diagnostic', 'rerunOf', 'rerunReport', 'reviewedSelection'].every(k => !Object.hasOwn(plan, k));
    return plan.diagnostic === FAILED_LEGS && plan.scope === 'subset' && RUN.test(plan.rerunOf ?? '') &&
        plainObject(plan.rerunReport) && plainObject(plan.reviewedSelection) &&
        plan.rerunOf !== plan.run?.runId && Array.isArray(plan.prerequisites) && plan.prerequisites.length === 0 &&
        plan.reportFilters.length === 0 && plan.incidental.length === 0 &&
        isDeepStrictEqual(sorted(plan.requestedLegs), sorted(plan.legs)) && plan.requestedLegs.length === plan.legs.length;
}
const isFailedLegsPlan = (plan) => verifyPlan(plan) && plan.mode === FAILED_LEGS;

/**
 * The legs a stored night must account for. The claim itself stays the unchanged v1 record; a subset night also stores its
 * plan beside the claim (`plan/<key>.json`, written in the same commit). No plan file: the pinned legacy/full snapshot.
 * A plan file that does not verify, or is bound to another run, attempt or SHA pair, is null: HOLD, never the full set.
 */
function expectedLegsFor(claim, storedPlan) {
    if (claim?.schema !== 'speaksharp-nightly-claim/v1') return null;
    if (storedPlan === undefined) return [...LEGACY_V1_LEGS];
    if (!verifyPlan(storedPlan) || storedPlan.scope !== 'subset' || storedPlan.run.runId !== claim.runId ||
        storedPlan.run.attempt !== claim.attempt || storedPlan.run.sourceSha !== claim.sourceSha ||
        storedPlan.run.servedSha !== claim.servedSha) return null;
    return [...storedPlan.legs];
}

/**
 * Reconcile results with the plan they claim to belong to. `results`: [{runId, attempt, leg, test?, outcome, cleanup?,
 * neverLaunched?}]. Every planned test gets exactly one status. A FULL pass needs a full plan, every planned test PASS,
 * every leg's cleanup cleared, and no anomaly; a subset can at most be a subset pass.
 */
function reconcile(plan, results) {
    if (!verifyPlan(plan)) return fail('reconcile-plan-unverified');
    if (!Array.isArray(results)) return fail('reconcile-results-invalid');
    const anomalies = [];
    const legSeen = new Map();
    const testSeen = new Map();
    for (const r of results) {
        if (r?.runId !== plan.run.runId || r.attempt !== plan.run.attempt) { anomalies.push({ kind: 'wrong-run', leg: r?.leg }); continue; }
        if (!OUTCOMES.has(r.outcome)) { anomalies.push({ kind: 'outcome-invalid', leg: r.leg }); continue; }
        if (!plan.legs.includes(r.leg)) { anomalies.push({ kind: 'unknown-launch', leg: r.leg }); continue; }
        if (r.test !== undefined) {
            if (r.test.split(TEST_SEP)[0] !== r.leg || (!plan.tests.includes(r.test) && !plan.incidental.includes(r.test))) {
                anomalies.push({ kind: 'unknown-test', leg: r.leg, test: r.test }); continue;
            }
            if (testSeen.has(r.test)) { anomalies.push({ kind: 'duplicate', leg: r.leg, test: r.test }); continue; }
            testSeen.set(r.test, r.outcome);
        } else {
            if (legSeen.has(r.leg)) { anomalies.push({ kind: 'duplicate', leg: r.leg }); continue; }
            legSeen.set(r.leg, r);
        }
    }
    const legs = {};
    for (const id of plan.legs) {
        const r = legSeen.get(id);
        if (!r) { anomalies.push({ kind: 'missing', leg: id }); legs[id] = { outcome: 'MISSING', cleanup: 'unknown' }; continue; }
        if (r.outcome === 'NOT RUN' && r.neverLaunched !== true) anomalies.push({ kind: 'not-run-unproven', leg: id });
        legs[id] = { outcome: r.outcome, cleanup: r.outcome === 'NOT RUN' && r.neverLaunched === true ? 'no-effects' : (r.cleanup ?? 'unknown') };
    }
    const tests = {};
    for (const t of plan.tests) {
        const legId = t.split(TEST_SEP)[0];
        const leg = legs[legId];
        // A requested WHOLE leg: its rows carry the leg's outcome (one Playwright test asserts every row of its leg, and a
        // leg PASS needs every row to pass), marked as leg-level evidence. An INDIVIDUALLY requested subtest (its leg is
        // only partly requested: reportFilters) never takes a leg PASS (Sam 12-17 19:22): without its own receipt it is
        // HOLD once the leg ran. A leg outcome never upgrades a recorded test.
        const individual = plan.reportFilters.includes(legId);
        tests[t] = testSeen.has(t) ? { outcome: testSeen.get(t), evidence: 'test' }
            : leg.outcome === 'MISSING' || leg.outcome === 'NOT RUN' ? { outcome: leg.outcome, evidence: 'leg' }
            : individual ? { outcome: 'HOLD', evidence: 'none' }
            : { outcome: leg.outcome, evidence: 'leg' };
    }
    // Credit is decided ONLY by requested tests and requested legs. Incidental rows and prerequisite legs ran, so their
    // cleanup is owed, and a failure in them blocks a pass (the requested result may be invalid), but they are never
    // reported as passed.
    const requested = plan.requestedLegs.map(id => legs[id]);
    const incidentalLegs = plan.legs.filter(id => !plan.requestedLegs.includes(id));
    const outcomes = Object.values(tests).map(t => t.outcome);
    const cleaned = Object.values(legs).every(l => CLEARED.has(l.cleanup));
    // A companion need not PASS: no requested check rests on its result. It still owes its own receipt and its own cleanup, like
    // any launched leg (above), and any failure seen in it blocks the pass: the legs of one job share an account, a page or a
    // stack, and their steps interleave (J1.a's last step runs after J1.b's), so no failure there is known to be unrelated.
    const companions = plan.companions ?? [];
    const legOk = id => legs[id].outcome === 'PASS' || (companions.includes(id) && legs[id].outcome === 'HOLD');
    const rowOk = t => [undefined, 'PASS'].includes(testSeen.get(t)) || (companions.includes(t.split(TEST_SEP)[0]) && testSeen.get(t) === 'HOLD');
    const incidentalOk = incidentalLegs.every(legOk) && plan.incidental.every(rowOk);
    // A leg asked for by some of its rows is held whenever its other rows are not all there, so its picked rows decide: each
    // needs its own recorded PASS (never the leg's), and an observed FAIL of the leg still fails the plan.
    const pickedOnly = id => plan.reportFilters.includes(id) && legs[id].outcome === 'HOLD' &&
        plan.tests.filter(t => t.split(TEST_SEP)[0] === id).every(t => tests[t].evidence === 'test');
    const allPass = outcomes.every(o => o === 'PASS') && plan.requestedLegs.every(id => legs[id].outcome === 'PASS' || pickedOnly(id));
    const failed = outcomes.includes('FAIL') || requested.some(l => l.outcome === 'FAIL');
    const outcome = anomalies.length || !cleaned ? 'HOLD' : failed ? 'FAIL' : allPass && incidentalOk ? 'PASS' : 'HOLD';
    const credited = Object.fromEntries(plan.requestedLegs.map(id => [id, legs[id]]));
    const incidental = Object.fromEntries(incidentalLegs.map(id => [id, { ...legs[id], credited: false }]));
    return { ok: true, scope: plan.scope, outcome, fullPass: plan.scope === 'full' && outcome === 'PASS',
        legs: credited, incidental, tests, anomalies };
}

module.exports = { FAILED_LEGS, ORDER_ONLY_NEEDS, SEPARABLE_LEGS, isFailedLegsPlan, runsValid, PLAN_SCHEMA, LEGACY_V1_LEGS, NEVER_SELECTABLE, TEST_SEP, canonical, buildCatalog, resolveSelection,
    previewLaunch, nextRelease, buildPlan, verifyPlan, expectedLegsFor, reconcile };
