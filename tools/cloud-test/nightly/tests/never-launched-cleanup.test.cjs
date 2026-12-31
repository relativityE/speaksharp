"use strict";
// Run 52993514030 (12-31): the claim landed, one read back did not confirm it, the issuer refused, and nothing ran. Its claim
// then blocked every later nightly. Here: the read back is repeated (never the write), and the next issuer writes that run's
// ordinary cleanup record only from GitHub's own proof that nothing started. Every doubt still refuses.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');
const { stateRefConfirmed, WAITS_MS } = require('../state-ref-confirm.cjs');
const { RUN_JOBS, neverLaunched } = require('../never-launched-cleanup.cjs');
const { admitAfterPriorCleanup, pinStateHead } = require('../prior-cleanup-read.cjs');
const { claimHostedNight } = require('../nightly-state-claim.cjs');
const { selectionRecord } = require('../nightly-plan.cjs');
const { WRITER_JOBS } = require('../nightly-cleanup-writer-cli.cjs');

const REPO = 'relativityE/speaksharp', STATE = 'refs/heads/nightly-regression-state';
const sha = (c) => c.repeat(40);
const BASE = sha('a'), SERVED = sha('b'), SOURCE = sha('c');
const RUN = '52993514030', KEY = `2026-12-31-run-${RUN}`, SLOT = '2026-12-31T03:00:00Z';
const claim = { schema: 'speaksharp-nightly-claim/v1', slot: SLOT, runId: RUN, attempt: 1, sourceSha: SOURCE, servedSha: SERVED,
    policyDigest: '1'.repeat(64) };
const planned = (runId) => selectionRecord({ binding: { state: 'MATCH', servedSha: SERVED }, checkoutSha: SOURCE, input: { runId, attempt: 1,
    request: { mode: 'custom', ids: ['J3.a::AHT-02:same-target-numeric', 'J3.b::AHT-03:same-target-numeric'] }, authorized: ['J3.a', 'J3.b'] } }).plan;
const env = { NIGHTLY_CLEANUP_BASELINE_COMMIT: BASE, NIGHTLY_CLEANUP_BASELINE_DATE: '2026-12-13' };
// GitHub's job list for that run: the issuer failed, the other 26 were skipped with no step.
const OTHERS = ['preflight', 'weekly-billing-single-account', 'local-j5c-retention', 'playwright-cache-warm', 'nightly-journey-report',
    'nightly-duration-gate', 'nightly-cleanup-writer', ...WRITER_JOBS.map(row => row.job)];
let jobId = 0;
const job = (name, conclusion, steps) => ({ id: (jobId += 1), name, run_id: Number(RUN), run_attempt: 1, head_sha: SOURCE, status: 'completed', conclusion, steps });

/** A state ref with real fast-forward rules and stored content, beside GitHub's record of the refused run. */
function github({ plan = planned(RUN), staleReads = 0, failedReads = 0 } = {}) {
    const g = { blobs: new Map(), trees: new Map(), commits: new Map(), head: null, calls: [], stale: null };
    let n = 0;
    const id = () => (n += 1).toString(16).padStart(40, '0');
    const put = (content) => { const s = id(); g.blobs.set(s, Buffer.from(content)); return s; };
    const root = id(), first = id();
    g.files = { [`occurrence/${KEY}.json`]: claim, ...(plan ? { [`plan/${KEY}.json`]: plan } : {}) };
    g.trees.set(root, Object.entries(g.files).map(([path, v]) => ({ path, type: 'blob', sha: put(`${JSON.stringify(v)}\n`) })));
    g.commits.set(first, { tree: root, parent: BASE });
    g.head = first;
    g.run = { id: Number(RUN), run_attempt: 1, event: 'workflow_dispatch', path: '.github/workflows/nightly-node.yml', repository: { full_name: REPO },
        head_repository: { full_name: REPO }, head_branch: 'main', head_sha: SOURCE, status: 'completed', conclusion: 'failure' };
    g.jobs = [job('reviewed-browser-issuer', 'failure', [{}, {}]), ...OTHERS.map(name => job(name, 'skipped', []))];
    g.paths = () => g.trees.get(g.commits.get(g.head).tree).map(e => e.path);
    g.read = (path) => JSON.parse(g.blobs.get(g.trees.get(g.commits.get(g.head).tree).find(e => e.path === path).sha).toString());
    g.writes = () => g.calls.filter(([m]) => m !== 'GET').map(([m]) => m);
    g.land = (path, value) => { const t = id(), c = id();
        g.trees.set(t, [...g.trees.get(g.commits.get(g.head).tree), { path, type: 'blob', sha: put(JSON.stringify(value)) }]);
        g.commits.set(c, { tree: t, parent: g.head }); g.head = c; };
    g.api = async (method, endpoint, body) => {
        g.calls.push([method, endpoint]);
        const p = endpoint.replace(`/repos/${REPO}`, '');
        let m;
        if (method === 'GET' && p === `/actions/runs/${RUN}`) return g.runLater && g.calls.filter(c => c[1] === endpoint).length > 1 ? g.runLater : g.run;
        if (method === 'GET' && p === `/actions/runs/${RUN}/attempts/1/jobs?per_page=100`) { g.onJobs?.(); return { total_count: g.total ?? g.jobs.length, jobs: g.jobs }; }
        if (method === 'GET' && p === '/git/ref/heads/nightly-regression-state') {
            if (g.after && failedReads-- > 0) throw Error('read failed');
            const seen = g.after && staleReads-- > 0 ? g.after : g.third && g.after ? g.third : g.head;
            return { ref: STATE, object: { type: 'commit', sha: seen } };
        }
        if (method === 'GET' && p.startsWith('/compare/')) return { status: 'ahead', behind_by: 0, base_commit: { sha: BASE } };
        if (method === 'GET' && (m = /^\/git\/commits\/(\w+)$/.exec(p))) return { sha: m[1], tree: { sha: g.commits.get(m[1]).tree } };
        if (method === 'GET' && (m = /^\/git\/trees\/(\w+)\?recursive=1$/.exec(p))) return { sha: m[1], truncated: false, tree: g.trees.get(m[1]) };
        if (method === 'GET' && (m = /^\/git\/blobs\/(\w+)$/.exec(p))) { const b = g.blobs.get(m[1]); return { sha: m[1], encoding: 'base64', size: b.length, content: b.toString('base64') }; }
        if (method === 'POST' && p === '/git/trees') { const t = id(); g.trees.set(t, [...g.trees.get(body.base_tree), ...body.tree.map(e => ({ path: e.path, type: 'blob', sha: put(e.content) }))]); return { sha: t }; }
        if (method === 'POST' && p === '/git/commits') { const c = id(); g.commits.set(c, { tree: body.tree, parent: body.parents[0] }); return { sha: c, tree: { sha: body.tree }, parents: [{ sha: body.parents[0] }] }; }
        if (method === 'PATCH') { assert.equal(body.force, false); if (g.commits.get(body.sha)?.parent !== g.head) throw Error('non-fast-forward'); g.after = g.head; g.head = body.sha; return {}; }
        throw Error(`unexpected ${method} ${endpoint}`);
    };
    g.admit = () => admitAfterPriorCleanup({ api: g.api, env, wait: async () => {} });
    return g;
}
const MISSING = { admitted: false, reason: 'nightly-prior-cleanup-record-missing' };

test('a run that reserved its slot and started nothing gets its ordinary no-effects record once, and the unchanged gate admits', async () => {
    const g = github();
    assert.equal(await neverLaunched({ key: KEY, claim, api: g.api }), true);
    assert.deepEqual(g.writes(), [], 'the proof itself only reads');
    assert.deepEqual(await g.admit(), { admitted: true, stateHead: g.head });
    assert.deepEqual(g.read(`cleanup/${KEY}.json`), { schema: 'speaksharp-nightly-cleanup/v1', slot: SLOT, runId: RUN, attempt: 1, sourceSha: SOURCE,
        servedSha: SERVED, legs: { 'J3.a': { mayHaveLaunched: false, cleanup: 'no-effects' }, 'J3.b': { mayHaveLaunched: false, cleanup: 'no-effects' } } });
    assert.deepEqual(g.writes(), ['POST', 'POST', 'PATCH']);
    // The claim and plan are untouched, and a second admission writes nothing more.
    assert.deepEqual([g.read(`occurrence/${KEY}.json`), g.read(`plan/${KEY}.json`)], [claim, JSON.parse(JSON.stringify(planned(RUN)))]);
    assert.equal((await g.admit()).admitted, true);
    assert.equal(g.writes().length, 3);
});

test('a full night that started nothing records every leg', async () => {
    const g = github({ plan: null });
    assert.equal((await g.admit()).admitted, true);
    assert.deepEqual(Object.keys(g.read(`cleanup/${KEY}.json`).legs).sort(), WRITER_JOBS.flatMap(row => row.legs).sort());
});

const REFUSED = {
    'a leg job that ran': g => { g.jobs.find(j => j.name === 'coaching-j3-a').conclusion = 'failure'; },
    'a leg job outside the plan that ran': g => { g.jobs.find(j => j.name === 'ordinary-j6').conclusion = 'success'; },
    'a cancelled leg job': g => { g.jobs.find(j => j.name === 'coaching-j3-b').conclusion = 'cancelled'; },
    'a skipped job with a step': g => { g.jobs.find(j => j.name === 'coaching-j3-a').steps = [{}]; },
    'an auxiliary job that ran': g => { g.jobs.find(j => j.name === 'playwright-cache-warm').conclusion = 'success'; },
    'a job this workflow does not have': g => { g.jobs.push(job('extra', 'skipped', [])); },
    'a renamed job': g => { g.jobs.at(-1).name = 'extra'; },
    'two jobs with one id': g => { g.jobs.at(-1).id = g.jobs[0].id; },
    'a job without an id': g => { delete g.jobs.at(-1).id; },
    'a scheduled run under a manual key': g => { g.run.event = 'schedule'; },
    'a list cut short': g => { g.total = 99; },
    'a job listed twice': g => { g.jobs.push(g.jobs.at(-1)); },
    'a job without steps recorded': g => { delete g.jobs.at(-1).steps; },
    'a job of another run': g => { g.jobs.at(-1).run_id = 7; },
    'a job of another attempt': g => { g.jobs.at(-1).run_attempt = 2; },
    'a job of another commit': g => { g.jobs.at(-1).head_sha = BASE; },
    'a job still running': g => { Object.assign(g.jobs.at(-1), { status: 'in_progress', conclusion: null }); },
    'an issuer that passed': g => { g.jobs[0].conclusion = 'success'; },
    'no issuer': g => { g.jobs.shift(); },
    'a re-run': g => { g.run.run_attempt = 2; },
    'a re-run started while it was read': g => { g.runLater = { ...g.run, run_attempt: 2, status: 'queued', conclusion: null }; },
    'a run still going': g => { Object.assign(g.run, { status: 'in_progress', conclusion: null }); },
    'a cancelled run': g => { g.run.conclusion = 'cancelled'; },
    'another commit': g => { g.run.head_sha = BASE; },
    'another branch': g => { g.run.head_branch = 'x'; },
    'another workflow': g => { g.run.path = '.github/workflows/ci.yml'; },
    'a fork': g => { g.run.head_repository = { full_name: 'x/y' }; },
    'an unreadable run': g => { const api = g.api; g.api = async (m, p, b) => { if (p.includes('/actions/')) throw Error('down'); return api(m, p, b); }; },
};
for (const name of OTHERS) REFUSED[`no ${name} in the list`] = g => { g.jobs = g.jobs.filter(j => j.name !== name); };
for (const [name, change] of Object.entries(REFUSED)) test(`${name}: nothing is written and the gate still refuses`, async () => {
    const g = github(); change(g);
    assert.deepEqual(await g.admit(), MISSING);
    assert.deepEqual(g.writes(), []);
});

test('the job list is exactly the workflow\'s, and the claim key decides how the run must have started', async () => {
    const workflow = yaml.load(fs.readFileSync(path.join(__dirname, '../../../../.github/workflows/nightly-node.yml'), 'utf8'));
    assert.deepEqual(Object.values(workflow.jobs).filter(j => j.name !== undefined || j.strategy !== undefined), [], 'GitHub lists each job by its id');
    assert.deepEqual([...RUN_JOBS].sort(), Object.keys(workflow.jobs).sort());
    assert.deepEqual([...RUN_JOBS].sort(), ['reviewed-browser-issuer', ...OTHERS].sort());
    // A date key is the scheduled night; a run key is a manual run of exactly that id.
    for (const [key, event, proven] of [['2026-12-31', 'schedule', true], ['2026-12-31', 'workflow_dispatch', false],
        [KEY, 'schedule', false], ['2026-12-31-run-7', 'workflow_dispatch', false], ['x', 'schedule', false]]) {
        const g = github(); g.run.event = event;
        assert.equal(await neverLaunched({ key, claim, api: g.api }), proven, `${key} ${event}`);
    }
});

test('a plan bound to another run is refused before anything is read about the run', async () => {
    const g = github({ plan: planned('700') });
    assert.deepEqual(await g.admit(), { admitted: false, reason: 'nightly-prior-plan-unverified' });
    assert.deepEqual(g.calls.filter(([m, p]) => m !== 'GET' || p.includes('/actions/')), []);
});

test('the state ref moved after it was read: nothing is written on the newer state', async () => {
    const g = github();
    g.onJobs = () => { g.onJobs = null; g.land('occurrence/2026-12-31-run-800.json', { ...claim, runId: '800' }); };
    assert.deepEqual(await g.admit(), MISSING);
    assert.deepEqual(g.writes(), []);
});

test('a cleanup record already there is never rewritten, even an unproven one', async () => {
    const g = github();
    g.land(`cleanup/${KEY}.json`, { schema: 'speaksharp-nightly-cleanup/v1', slot: SLOT, runId: RUN, attempt: 1, sourceSha: SOURCE, servedSha: SERVED,
        legs: { 'J3.a': { mayHaveLaunched: true, cleanup: 'unproven' }, 'J3.b': { mayHaveLaunched: true, cleanup: 'no-effects' } } });
    assert.deepEqual(await g.admit(), { admitted: false, reason: 'nightly-prior-cleanup-unproven' });
    assert.deepEqual(g.writes(), []);
});

test('the read back: old or failed reads are read again within a bound; a third commit refuses at once; the write is never repeated', async () => {
    const seen = async (answers, type = 'commit') => {
        let reads = 0; const waits = [];
        const api = async (method) => { assert.equal(method, 'GET'); const a = answers[Math.min(reads, answers.length - 1)]; reads += 1;
            if (a === 'fail') throw Error('down'); return a === 'other-ref' ? { ref: 'refs/heads/main', object: { type, sha: sha('2') } } : { ref: STATE, object: { type, sha: a } }; };
        return [await stateRefConfirmed({ api, previous: sha('1'), commit: sha('2'), wait: async ms => { waits.push(ms); } }), reads, waits.length];
    };
    assert.deepEqual(await seen([sha('2')]), [true, 1, 0]);
    assert.deepEqual(await seen([sha('1'), 'fail', sha('2')]), [true, 3, 2]);
    assert.deepEqual(await seen([sha('1')]), [false, WAITS_MS.length, WAITS_MS.length - 1]);
    assert.deepEqual(await seen(['fail']), [false, WAITS_MS.length, WAITS_MS.length - 1]);
    assert.deepEqual(await seen([sha('3'), sha('2')]), [false, 1, 0]);
    assert.deepEqual(await seen(['other-ref', sha('2')]), [false, 1, 0]);
    for (const type of ['tag', undefined]) assert.deepEqual(await seen([sha('2')], type ?? null), [false, 1, 0], 'only a commit confirms');
});

test('the claim that failed on 12-31 is now admitted after an old and a failed read, with one write', async () => {
    const occurrence = { repo: REPO, workflow: '.github/workflows/nightly-node.yml', name: 'schedule', ref: 'refs/heads/main', refProtected: true,
        attempt: 1, runId: '900', slot: '2027-01-01T03:00:00Z', sha: SOURCE };
    const claimOn = (g) => claimHostedNight({ occurrence, servedSha: SERVED, policyDigest: '1'.repeat(64), pinnedRoot: BASE,
        api: pinStateHead(g.api, g.head), wait: async () => {} });
    const late = github({ failedReads: 1, staleReads: 1 });
    assert.equal((await claimOn(late)).admitted, true);
    assert.equal(late.writes().filter(m => m === 'PATCH').length, 1);
    const never = github({ staleReads: 99 });
    assert.deepEqual(await claimOn(never), { admitted: false, reason: 'nightly-state-claim-readback-unverified' });
    const raced = github(); raced.third = sha('9');
    assert.deepEqual(await claimOn(raced), { admitted: false, reason: 'nightly-state-claim-readback-unverified' });
    for (const g of [never, raced]) assert.equal(g.writes().filter(m => m === 'PATCH').length, 1);
});
