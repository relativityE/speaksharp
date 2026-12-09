import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planReleaseDocsRefresh as plan } from '../../scripts/lib/releaseDocsRefreshPlan.mjs';

const read = (file) => readFileSync(new URL(`../../product_release/${file}`, import.meta.url), 'utf8');
const baseline = '8414fb7acebd2b9415792899cd07c2318651539e';
const mainSha = '1fa0c22542d2e8073dfec2ca9dedd5dc9d2792c5';
const candidate = read(`release-records/${baseline}-candidate-run48189231802-1.json`);
// Fixed inputs: publishing a refresh must not change the baseline under these tests.
const releaseStatus = `**Last Verified:** 2026-12-08. Exact CI candidate \`8414fb7a\` ([saved candidate record](./release-records/${baseline}-candidate-run48189231802-1.json)); last verified served frontend \`53d9000f\` (frontend receipt).
**Current candidate:** Five scoped fixes are merged; release acceptance is HOLD.
<!-- CURRENCY-BLOCK
# 2026-12-08: audited source 8414fb7a; historical runtime facts.
baseline: ${baseline}
deployed-release: 53d9000ff0d189966346d7eaa105d6cd3ac2cada
verified-on: 2026-12-07
-->
| Repository \`main\` (audited source, 8 December 2026) | \`${baseline}\` | Prior candidate CI. | No journey acceptance. |
## 19 October 2026 bounded source/coordination addendum (historical)
[Older candidate](./release-records/6fa5ae2f066189b7db91fa387dee2a6b80544524-candidate-run48043990083-1.json)
<!-- CURRENCY-BLOCK
baseline: 6fa5ae2f066189b7db91fa387dee2a6b80544524
-->
`;
const roadmap = `**Last Verified:** 2026-12-08 for the release references only. The audited source-routing baseline is \`8414fb7a\`.
**Current release order:** Qualify, then verify via the deployed checks.
<!-- CURRENCY-BLOCK
# 2026-12-08: audited source 8414fb7a; historical runtime facts.
baseline: ${baseline}
deployed-release: 53d9000ff0d189966346d7eaa105d6cd3ac2cada
verified-on: 2026-12-07
-->
`;
const recordText = candidate.replaceAll(baseline, mainSha);
const repo = { full_name: 'relativityE/speaksharp' };
const trusted = { repository: repo, head_repository: repo, head_branch: 'main', head_sha: mainSha, conclusion: 'success', status: 'completed', run_attempt: 1 };
const args = { releaseStatus, roadmap, mainSha, recordText,
    recordRun: { ...trusted, id: 48189231802, path: '.github/workflows/release-record.yml', event: 'workflow_run' },
    ciRun: { ...trusted, id: 48186575608, path: '.github/workflows/ci.yml', event: 'push' },
    history: { baseline, head: mainSha, isAncestor: true, distance: 3 },
};
const first = () => plan(args);
const no = (fields, expected) => assert.throws(() => plan({ ...args, ...fields }), expected);
const statusKey = 'product_release/RELEASE_STATUS.md';
const roadmapKey = 'product_release/ROADMAP.md';

test('docs one commit behind need no refresh or record', () => {
    assert.deepEqual(plan({ ...args, recordText: undefined, history: { ...args.history, distance: 1 } }),
        { state: 'NOOP', reason: 'below_refresh_threshold', edits: {} });
});
test('three commits behind yields fixed branch, both source references and immutable record bytes only', () => {
    const { state, baseSha, branch, edits } = first();
    assert.equal(state, 'PLAN');
    assert.equal(baseSha, mainSha);
    assert.equal(branch, 'automation/release-docs-refresh');
    const key = `product_release/release-records/${mainSha}-candidate-run48189231802-1.json`;
    assert.deepEqual(Object.keys(edits), [statusKey, roadmapKey, key]);
    assert.equal(edits[key], recordText);
    assert.ok(edits[statusKey].includes(`Repository \`main\` (audited source, 2026-12-08) | \`${mainSha}\` |`));
    assert.ok(edits[statusKey].includes('Exact CI candidate `1fa0c225`'));
    assert.ok(edits[statusKey].includes('Owner’s source snapshot (8414fb7a)'));
    assert.ok(edits[roadmapKey].includes('audited source-routing baseline is `1fa0c225`'));
    for (const doc of [edits[statusKey], edits[roadmapKey]]) {
        assert.ok(doc.includes(`baseline: ${mainSha}`));
        assert.ok(doc.includes('deployed-release: 53d9000ff0d189966346d7eaa105d6cd3ac2cada'));
        assert.ok(doc.includes('verified-on: 2026-12-07'));
    }
    assert.equal(edits[statusKey].split('last verified served frontend ')[1].split('\n')[0],
        releaseStatus.split('last verified served frontend ')[1].split('\n')[0]);
    assert.equal(edits[roadmapKey].split('**Current release order:**')[1].split('\n')[0],
        roadmap.split('**Current release order:**')[1].split('\n')[0]);
});
test('same receipt already persisted means no record rewrite, but a differing immutable file rejects', () => {
    const { edits } = plan({ ...args, existingRecordText: recordText });
    assert.deepEqual(Object.keys(edits), [statusKey, roadmapKey]);
    no({ existingRecordText: recordText + '\n' }, /immutable record collision/);
});
test('stale input, non-main, wrong runs/attempts, unsuccessful CI and untrusted history all reject', () => {
    no({ recordText: candidate }, /exact-main candidate identity/);
    no({ recordRun: { ...args.recordRun, head_branch: 'draft' } }, /provenance/);
    no({ recordRun: { ...args.recordRun, conclusion: 'failure' } }, /provenance/);
    no({ recordRun: { ...args.recordRun, run_attempt: 2 } }, /provenance/);
    no({ ciRun: { ...args.ciRun, id: 1 } }, /provenance/);
    no({ ciRun: { ...args.ciRun, conclusion: 'failure' } }, /provenance/);
    no({ history: { ...args.history, isAncestor: false } }, /ancestry/);
    no({ history: { ...args.history, head: baseline } }, /ancestry/);
});
test('bad structure fails closed and historical occurrences are left alone', () => {
    no({ roadmap: roadmap.replace(`baseline: ${baseline}`, `baseline: ${mainSha}`) }, /paired currency baselines/);
    no({ releaseStatus: releaseStatus.replace('Repository `main` (audited source,', 'A historical row (') }, /current main table row/);
    no({ releaseStatus: releaseStatus.replace('<!-- CURRENCY-BLOCK', '<!-- CURRENCY-BLOCK\nbaseline: ' + baseline + '\n-->\n<!-- CURRENCY-BLOCK') }, /currency block/);
    no({ roadmap: roadmap.replace('audited source 8414fb7a;', 'audited source eeeeeeee;') }, /currency source summary/);
    assert.ok(first().edits[statusKey].includes('6fa5ae2f066189b7db91fa387dee2a6b80544524-candidate-run48043990083-1.json'));
});
test('own squash follow-on is a no-op', () => {
    const { edits } = first();
    const headAfterSquash = 'ab7ab1ca5212536083c34afad76806ad54e99ec7';
    assert.equal(plan({ ...args, releaseStatus: edits[statusKey], roadmap: edits[roadmapKey], mainSha: headAfterSquash,
        history: { baseline: mainSha, head: headAfterSquash, isAncestor: true, distance: 1 },
    }).state, 'NOOP');
});

import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitRefreshReader, prepareReleaseDocsDraft } from '../../scripts/lib/releaseDocsRefreshDraft.mjs';

const event = { repository: 'relativityE/speaksharp', branch: 'main', runId: 48189231802, attempt: 1 };
const branch = 'automation/release-docs-refresh';
const openPr = { state: 'open', number: 123, head: { repo, ref: branch }, base: { repo, ref: 'main' } };
function fakePorts(overrides = {}) {
    const calls = [];
    const wrap = (name, fn) => (...args) => { calls.push([name, ...args]); return fn(...args); };
    return { calls, ports: {
        readMain: wrap('main', () => ({ releaseStatus, roadmap, mainSha, history: args.history })),
        readRun: wrap('run', (id) => id === event.runId ? args.recordRun : args.ciRun),
        readArtifact: wrap('artifact', () => recordText),
        readSaved: wrap('saved', () => undefined),
        readOpenPrs: wrap('prs', () => []),
        readBranch: wrap('branch', () => null),
        readRemoteMainSha: wrap('remote-main', () => mainSha),
        ...overrides,
    } };
}
test('read-only draft command binds a trusted artifact, CI attempt, base SHA and fixed non-existing branch', async () => {
    const fake = fakePorts();
    const p = await prepareReleaseDocsDraft(event, fake.ports);
    assert.equal(p.state, 'PLAN');
    assert.deepEqual(p.opening, { repository: 'relativityE/speaksharp', base: 'main', expectedBaseSha: mainSha, expectedHead: null,
        head: branch, draft: true, title: 'docs(release): refresh candidate currency', body: p.opening.body });
    assert.deepEqual(fake.calls.slice(0, 4), [
        ['main'], ['run', 48189231802, 1], ['artifact', 48189231802, 1], ['run', 48186575608, 1],
    ]);
    assert.deepEqual(fake.calls.slice(-3), [['prs', event.repository, branch, 'main'],
        ['branch', event.repository, branch], ['remote-main', event.repository]]);
});
test('untrusted/non-main event or stale recorder metadata does not download an artifact', async () => {
    const fake = fakePorts();
    assert.equal((await prepareReleaseDocsDraft({ ...event, branch: 'topic' }, fake.ports)).state, 'HOLD');
    assert.deepEqual(fake.calls, []);
    const stale = fakePorts({ readRun: () => ({ ...args.recordRun, head_sha: baseline }) });
    assert.equal((await prepareReleaseDocsDraft(event, stale.ports)).reason, 'untrusted_or_stale_record_run');
    assert.deepEqual(stale.calls, [['main']]);
    const fork = fakePorts({ readRun: () => ({ ...args.recordRun, head_repository: { full_name: 'outside/speaksharp' } }) });
    assert.equal((await prepareReleaseDocsDraft(event, fork.ports)).reason, 'untrusted_or_stale_record_run');
    assert.deepEqual(fork.calls, [['main']]);
});
test('bad or stale artifact is held, with no CI or destination reads', async () => {
    for (const [text, reason] of [['bad json', 'invalid_record'], [candidate, 'not_exact_main_candidate']]) {
        const fake = fakePorts({ readArtifact: () => text });
        assert.equal((await prepareReleaseDocsDraft(event, fake.ports)).reason, reason);
        assert.deepEqual(fake.calls, [['main'], ['run', 48189231802, 1]]);
    }
});
test('an existing matching draft is not duplicated; wrong PR and existing branch are not overwritten', async () => {
    const fake = fakePorts({ readOpenPrs: () => [openPr] });
    assert.deepEqual(await prepareReleaseDocsDraft(event, fake.ports), { state: 'EXISTS', number: 123 });
    assert.ok(!fake.calls.some(([action]) => ['branch', 'remote-main'].includes(action)));
    await assert.rejects(prepareReleaseDocsDraft(event, fakePorts({ readOpenPrs: () => [{
        ...openPr, head: { ...openPr.head, repo: { full_name: 'outside/speaksharp' } },
    }] }).ports), /existing PR identity/);
    assert.equal((await prepareReleaseDocsDraft(event,
        fakePorts({ readBranch: () => baseline }).ports)).reason, 'reserved_branch_already_exists');
});
test('main moving immediately before the planned opening stops the planner', async () => {
    const fake = fakePorts({ readRemoteMainSha: () => baseline });
    assert.deepEqual(await prepareReleaseDocsDraft(event, fake.ports), { state: 'HOLD', reason: 'main_moved_before_open' });
});
test('Git reader derives immutable current docs and ancestry from real Git commits, not the worktree', () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-docs-refresh-git-test-'));
    const git = (...argv) => execFileSync('git', argv, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const put = (path, data) => writeFileSync(join(dir, path), data);
    try {
        git('init', '-q', '-b', 'main');
        git('config', 'user.email', 'fixture@example.invalid');
        git('config', 'user.name', 'Fixture');
        git('commit', '-q', '--allow-empty', '-m', 'baseline');
        const parent = git('rev-parse', 'HEAD');
        mkdirSync(join(dir, 'product_release'), { recursive: true });
        put(statusKey, releaseStatus.replaceAll(baseline, parent));
        put(roadmapKey, roadmap.replaceAll(baseline, parent));
        git('add', 'product_release');
        git('commit', '-q', '-m', 'docs');
        const main = git('rev-parse', 'HEAD');
        git('update-ref', 'refs/remotes/origin/main', main);
        put(statusKey, 'untrusted worktree change');
        const read = gitRefreshReader(dir);
        const info = read.readMain();
        assert.equal(info.mainSha, main);
        assert.deepEqual(info.history, { baseline: parent, head: main, distance: 1, isAncestor: true });
        assert.equal(info.releaseStatus, releaseStatus.replaceAll(baseline, parent));
        assert.equal(read.readSaved(main, `product_release/release-records/${main}-candidate-run1-1.json`), undefined);
        assert.throws(() => read.readSaved(main, 'product_release/ROADMAP.md'), /invalid record read identity/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
});
