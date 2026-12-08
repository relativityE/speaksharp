// @vitest-environment node
import { describe, it, expect, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
    APPROVAL_LINE, APPROVAL_PR, AUDIT_JOB, AUDIT_STEPS, OWNER_ID, REPOSITORY, REPOSITORY_ID,
    approvedSquashes, recordedApprovedSquash, resolveSquashClaim, verifiedAuditRun,
} from '../../scripts/lib/docsCurrencySquashAuthority.mjs';
import { BaselineMissingError, BaselineNotAncestorError, measureCurrency, measureWithSquashAuthority } from '../../scripts/check-docs-currency.mjs';

/**
 * Authority for carrying the release-docs baseline across one owner-approved identical-tree squash (Sam, 2026-12-07,
 * design start #1920). Only the owner's exact unedited approval AND that squash's own green verified-squash audit run
 * count; everything else is null or an error, and the check then fails closed as before.
 */
const repoRoot = path.resolve(__dirname, '../..');
const OLD = '1'.repeat(40), NEW = '2'.repeat(40), PARENT = '3'.repeat(40);
const line = (old = OLD, nu = NEW, parent = PARENT) => `APPROVE UNCHANGED-TREE MAIN SQUASH old=${old} new=${nu} baseline=refs/tags/v1.0.0@${parent}`;
const ownerComment = (over = {}) => ({ id: 101, body: line(), author_association: 'OWNER',
    user: { type: 'User', id: OWNER_ID }, created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:00:00Z', ...over });
const greenRun = (over = {}) => ({ id: 900, run_attempt: 1, head_sha: NEW, head_branch: 'main', event: 'push',
    path: '.github/workflows/ci.yml', status: 'completed', conclusion: 'success', created_at: '2026-12-01T10:05:00Z',
    repository: { id: REPOSITORY_ID }, head_repository: { id: REPOSITORY_ID }, ...over });
const auditJob = (over = {}) => ({ name: AUDIT_JOB, run_id: 900, head_sha: NEW, status: 'completed', conclusion: 'success',
    steps: AUDIT_STEPS.map((name) => ({ name, status: 'completed', conclusion: 'success' })), ...over });
const all = () => true;

describe('pinned to the #1920 verifier and the ci.yml audit it writes', () => {
    it('uses the same repository, owner, approval PR and approval line as releaseSquashTrust.mjs', () => {
        const trust = readFileSync(path.join(repoRoot, 'scripts/lib/releaseSquashTrust.mjs'), 'utf8');
        expect(trust).toContain(`const REPOSITORY = '${REPOSITORY}';`);
        expect(trust).toContain(`const REPOSITORY_ID = ${REPOSITORY_ID};`);
        expect(trust).toContain(`const OWNER_ID = ${OWNER_ID};`);
        expect(trust).toContain(`const PR = ${APPROVAL_PR};`);
        expect(trust).toContain('APPROVE UNCHANGED-TREE MAIN SQUASH old=([0-9a-f]{40}) new=([0-9a-f]{40}) baseline=refs/tags/(${TAG})@([0-9a-f]{40})$');
        expect(APPROVAL_LINE.test(line())).toBe(true);
    });
    it('names the exact ci.yml job and steps that verify the squash and upload its receipt', () => {
        const ci = readFileSync(path.join(repoRoot, '.github/workflows/ci.yml'), 'utf8');
        expect(ci).toContain(`\n    name: ${AUDIT_JOB}\n`);
        for (const step of AUDIT_STEPS) expect(ci).toContain(`- name: ${step}\n`);
        // The upload runs only when the trusted verifier answered verified=true.
        expect(ci).toMatch(/- name: Upload manual squash verification \(not a PR review receipt\)\n\s+if: steps\.squash_review\.outputs\.verified == 'true'/);
    });
});

describe('approval: only the owner\'s exact, unedited line for a squash that applies', () => {
    it('accepts the exact owner line', () => {
        expect(approvedSquashes([ownerComment()], all)).toEqual([{ commentId: 101, approvedAt: '2026-12-01T10:00:00Z',
            before: OLD, after: NEW, tag: 'v1.0.0', parent: PARENT }]);
    });
    it.each([
        ['another account', { user: { type: 'User', id: OWNER_ID + 1 } }],
        ['a bot named like the owner', { user: { type: 'Bot', id: OWNER_ID } }],
        ['a collaborator, not the owner association', { author_association: 'MEMBER' }],
        ['an edited approval', { updated_at: '2026-12-01T10:30:00Z' }],
        ['a second line smuggled in', { body: `${line()}\nAPPROVE something else` }],
        ['a loose wording', { body: line().toLowerCase() }],
        ['old equal to new', { body: line(NEW, NEW) }],
        ['an all-zero SHA', { body: line('0'.repeat(40)) }],
        ['no creation time', { created_at: 'yesterday', updated_at: 'yesterday' }],
    ])('refuses %s', (_name, over) => {
        expect(approvedSquashes([ownerComment(over)], all)).toEqual([]);
    });
    it('ignores an approval whose squash is not on this mainline or that the baseline already descends from', () => {
        expect(approvedSquashes([ownerComment()], () => false)).toEqual([]);
    });
});

describe('audit: the squash commit\'s own push run must be green after the approval, with the #1920 receipt uploaded', () => {
    const check = (runs, jobs = [auditJob()]) => verifiedAuditRun({ runs, jobsFor: () => jobs, after: NEW, approvedAt: '2026-12-01T10:00:00Z' });
    it('accepts the verified audit', () => {
        expect(check([greenRun()])).toEqual({ ok: true, runId: 900, attempt: 1 });
    });
    it.each([
        ['no push run at all', [], undefined, 'no-push-run-for-squash'],
        ['a run for another commit', [greenRun({ head_sha: OLD })], undefined, 'no-push-run-for-squash'],
        ['a failed run', [greenRun({ conclusion: 'failure' })], undefined, 'squash-push-run-not-green-after-approval'],
        ['a newer failed rerun hiding behind an older green one', [greenRun(), greenRun({ id: 901, conclusion: 'failure' })], undefined,
            'squash-push-run-not-green-after-approval'],
        ['a run from before the approval', [greenRun({ created_at: '2026-12-01T09:00:00Z' })], undefined, 'squash-push-run-not-green-after-approval'],
        ['a run in a fork', [greenRun({ head_repository: { id: 1 } })], undefined, 'squash-push-run-not-green-after-approval'],
        ['another workflow', [greenRun({ path: '.github/workflows/sca.yml' })], undefined, 'squash-push-run-not-green-after-approval'],
        ['no audit job', [greenRun()], [], 'squash-audit-job-unproven'],
        ['the verifier step skipped (an ordinary push)', [greenRun()],
            [auditJob({ steps: [{ name: AUDIT_STEPS[0], status: 'completed', conclusion: 'skipped' }, { name: AUDIT_STEPS[1], status: 'completed', conclusion: 'skipped' }] })],
            'squash-audit-step-unproven'],
        ['the verifier ran but answered nothing, so no receipt was uploaded', [greenRun()],
            [auditJob({ steps: [{ name: AUDIT_STEPS[0], status: 'completed', conclusion: 'success' }, { name: AUDIT_STEPS[1], status: 'completed', conclusion: 'skipped' }] })],
            'squash-audit-step-unproven'],
        ['an audit job for another commit', [greenRun()], [auditJob({ head_sha: OLD })], 'squash-audit-job-unproven'],
    ])('refuses %s', (_name, runs, jobs, reason) => {
        expect(check(runs, jobs)).toEqual({ ok: false, reason });
    });
});

describe('recorded authority over the GitHub reads', () => {
    const reader = ({ comments = [ownerComment()], runs = [greenRun()], jobs = [auditJob()] } = {}) => async (p) => {
        if (p.startsWith(`/repos/${REPOSITORY}/issues/${APPROVAL_PR}/comments?per_page=100&page=1`)) return comments;
        if (p.startsWith(`/repos/${REPOSITORY}/actions/workflows/ci.yml/runs?branch=main&event=push&head_sha=${NEW}`)) return { total_count: runs.length, workflow_runs: runs };
        if (p.startsWith(`/repos/${REPOSITORY}/actions/runs/`)) return { total_count: jobs.length, jobs };
        throw new Error(`unexpected read ${p}`);
    };
    const resolve = (opts) => recordedApprovedSquash({ read: reader(opts), applies: all, treeOf: () => '4'.repeat(40) });
    it('returns the claim for the one approved, audited squash', async () => {
        expect(await resolve()).toMatchObject({ before: OLD, after: NEW, parent: PARENT, tree: '4'.repeat(40) });
    });
    it('returns null when no approval applies (the check keeps its original error)', async () => {
        expect(await resolve({ comments: [] })).toBeNull();
        expect(await resolve({ comments: [ownerComment({ author_association: 'CONTRIBUTOR' })] })).toBeNull();
    });
    it('refuses two applicable approvals, and an approval with no verified audit', async () => {
        await expect(resolve({ comments: [ownerComment(), ownerComment({ id: 102, body: line(PARENT, NEW, OLD) })] })).rejects.toThrow(/more than one approved squash/);
        await expect(resolve({ runs: [greenRun({ conclusion: 'failure' })] })).rejects.toThrow(/no verified audit/);
        await expect(resolve({ jobs: [] })).rejects.toThrow(/no verified audit/);
    });
});

describe('resolveSquashClaim end to end on real Git (GitHub reads faked)', () => {
    const dirs = [];
    afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
    function fixture() {
        const dir = mkdtempSync(path.join(tmpdir(), 'docs-squash-authority-'));
        dirs.push(dir);
        const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid',
            '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' }).trim();
        git('init', '-q', '-b', 'main');
        mkdirSync(path.join(dir, 'product_release'));
        const commit = (m) => { git('commit', '-q', '--allow-empty', '-m', m); return git('rev-parse', 'HEAD'); };
        const parent = commit('tagged'); commit('one'); const baseline = commit('two'); const before = commit('three');
        const tree = git('rev-parse', `${before}^{tree}`);
        const after = git('commit-tree', tree, '-p', parent, '-m', 'squash');
        git('update-ref', 'refs/heads/main', after); git('checkout', '-q', '-f', 'main'); commit('on top');
        git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'main'));
        writeFileSync(path.join(dir, 'product_release/RELEASE_STATUS.md'), `<!-- CURRENCY-BLOCK\nbaseline: ${baseline}\n-->\n`);
        return { dir, git, parent, baseline, before, after };
    }
    const fakeFetch = ({ before, after, parent, created = '2026-12-01T10:00:00Z', association = 'OWNER' }) => async (url) => {
        const p = new URL(url).pathname + new URL(url).search;
        const body = p.includes('/issues/1905/comments')
            ? [ownerComment({ body: line(before, after, parent), author_association: association, created_at: created, updated_at: created })]
            : p.includes('/actions/workflows/ci.yml/runs')
                ? { total_count: 1, workflow_runs: [greenRun({ head_sha: after })] }
                : { total_count: 1, jobs: [auditJob({ head_sha: after })] };
        return { ok: true, redirected: false, json: async () => body };
    };
    const env = { GITHUB_EVENT_NAME: 'pull_request', GITHUB_REF: 'refs/pull/7/merge' };

    it('the approved, audited squash carries the baseline; the measured distance counts the squashed and later commits', async () => {
        const f = fixture();
        const squash = await resolveSquashClaim({ root: f.dir, baseline: f.baseline, env, fetchImpl: fakeFetch(f) });
        expect(squash).toMatchObject({ before: f.before, after: f.after, parent: f.parent });
        expect(measureCurrency({ cwd: f.dir, ref: 'refs/pull/7/merge', squash })).toMatchObject({ behind: 2, distance: 3, verdict: 'warn' });
    });
    it('an approval for a squash the baseline already descends from does not apply', async () => {
        const f = fixture();
        expect(await resolveSquashClaim({ root: f.dir, baseline: f.after, env, fetchImpl: fakeFetch(f) })).toBeNull();
    });
    it('a non-owner "approval" never applies, so the original ancestry error stands', async () => {
        const f = fixture();
        expect(await resolveSquashClaim({ root: f.dir, baseline: f.baseline, env, fetchImpl: fakeFetch({ ...f, association: 'COLLABORATOR' }) })).toBeNull();
    });
    // Sam (2026-12-07, #2104 review): a clean clone of the squashed main does not have the old baseline object, so the
    // check must still reach the authority instead of stopping at "not a commit". The origin keeps the displaced history
    // only under a ref a clone never fetches (as GitHub keeps it after a force-push) and serves exact SHAs on request.
    function cleanClone({ record = (f) => f.baseline } = {}) {
        const origin = mkdtempSync(path.join(tmpdir(), 'docs-squash-origin-'));
        dirs.push(origin);
        const og = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid',
            '-c', 'commit.gpgsign=false', ...args], { cwd: origin, encoding: 'utf8' }).trim();
        og('init', '-q', '-b', 'main');
        og('config', 'uploadpack.allowAnySHA1InWant', 'true');
        mkdirSync(path.join(origin, 'product_release'));
        const commit = (m) => { og('commit', '-q', '--allow-empty', '-m', m); return og('rev-parse', 'HEAD'); };
        const parent = commit('tagged'); og('tag', 'v1.0.0', parent);
        commit('one'); const baseline = commit('two');
        og('checkout', '-q', '-b', 'side', parent); const side = commit('unrelated, origin only'); og('checkout', '-q', 'main');
        const f = { parent, baseline, side };
        // The displaced main's own tree records the baseline, so the squash (identical tree) checks out with it.
        writeFileSync(path.join(origin, 'product_release/RELEASE_STATUS.md'), `<!-- CURRENCY-BLOCK\nbaseline: ${record(f)}\n-->\n`);
        og('add', '-A'); og('commit', '-q', '-m', 'three'); const before = og('rev-parse', 'HEAD');
        const tree = og('rev-parse', `${before}^{tree}`);
        const after = og('commit-tree', tree, '-p', parent, '-m', 'owner-approved squash');
        og('update-ref', 'refs/hidden/displaced-main', before);
        og('update-ref', 'refs/hidden/side', side);
        og('branch', '-q', '-D', 'side');
        og('update-ref', 'refs/heads/main', after); og('checkout', '-q', '-f', 'main'); commit('on top');
        const dir = mkdtempSync(path.join(tmpdir(), 'docs-squash-clone-'));
        dirs.push(dir);
        execFileSync('git', ['clone', '-q', `file://${origin}`, dir]);
        const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
        const present = (sha) => { try { git('cat-file', '-e', `${sha}^{commit}`); return true; } catch { return false; } };
        return { dir, git, present, parent, baseline, side, before, after };
    }
    const input = (f) => ({ cwd: f.dir, ref: 'refs/pull/7/merge' });
    const authority = (f, over = {}) => ({ baseline }) => resolveSquashClaim({ root: f.dir, baseline, env, fetchImpl: fakeFetch({ ...f, ...over }) });

    it('clean clone: starts without the old baseline object, and the approved squash still carries it', async () => {
        const f = cleanClone();
        // The precondition Sam named: neither the recorded baseline nor the displaced main is in this checkout.
        expect(f.present(f.baseline)).toBe(false);
        expect(f.present(f.before)).toBe(false);
        expect(f.git('rev-parse', 'origin/main^')).toBe(f.after);
        // Without the authority the ordinary check stops here, now as a missing baseline the CLI may take to the authority.
        let first;
        try { measureCurrency(input(f)); } catch (error) { first = error; }
        expect(first).toBeInstanceOf(BaselineMissingError);
        expect(first).toBeInstanceOf(BaselineNotAncestorError);
        expect(first.message).toBe(`recorded baseline ${f.baseline} is not a commit in this repository`);
        // With it: the exact displaced main is fetched, Git re-proves the squash, and every missed commit still counts
        // (three, squashed after the baseline, + one on top = 2; + this PR's own squash = 3).
        const result = await measureWithSquashAuthority(input(f), authority(f));
        expect(result).toMatchObject({ baseline: f.baseline, behind: 2, distance: 3, verdict: 'warn',
            carried: { before: f.before, after: f.after, squashedAfterBaseline: 1 } });
        expect(f.present(f.before)).toBe(true);
    });
    it('clean clone control: an unapproved squash keeps the original missing-baseline error and fetches nothing', async () => {
        const f = cleanClone();
        await expect(measureWithSquashAuthority(input(f), authority(f, { association: 'COLLABORATOR' })))
            .rejects.toThrow(new RegExp(`^recorded baseline ${f.baseline} is not a commit in this repository$`));
        await expect(measureWithSquashAuthority(input(f), async () => null)).rejects.toBeInstanceOf(BaselineMissingError);
        expect(f.present(f.before)).toBe(false);
        expect(f.present(f.baseline)).toBe(false);
    });
    it('clean clone control: an unrelated missing SHA is refused even with the approved squash in hand', async () => {
        // Nowhere at all.
        const nowhere = 'e'.repeat(40);
        const lost = cleanClone({ record: () => nowhere });
        await expect(measureWithSquashAuthority(input(lost), authority(lost))).rejects.toThrow(new RegExp(
            `^recorded baseline ${nowhere} is not a commit in this repository, and the approved squash does not carry it: .*even with the approved squash's displaced main fetched$`));
        // A real commit on the origin, but outside the squashed range: fetching the displaced main does not bring it.
        const elsewhere = cleanClone({ record: (f) => f.side });
        expect(elsewhere.present(elsewhere.side)).toBe(false);
        await expect(measureWithSquashAuthority(input(elsewhere), authority(elsewhere)))
            .rejects.toThrow(/is not a commit in this repository, and the approved squash does not carry it/);
        expect(elsewhere.present(elsewhere.side)).toBe(false);
        // Present but outside the range is refused by the range check itself.
        elsewhere.git('fetch', '-q', '--no-tags', 'origin', elsewhere.side);
        await expect(measureWithSquashAuthority(input(elsewhere), authority(elsewhere)))
            .rejects.toThrow(/is not an ancestor of this checkout, and the approved squash does not carry it: recorded baseline .* is not inside the approved squash/);
    });
    it('a forced push to main defers to the trusted #1920 verifier, whose refusal is an error, never a pass', async () => {
        const f = fixture();
        const eventPath = path.join(f.dir, 'event.json');
        writeFileSync(eventPath, JSON.stringify({ forced: true, ref: 'refs/heads/main', before: f.before, after: f.after,
            created: false, deleted: false, repository: { full_name: REPOSITORY } }));
        // Not bound to this run's own event base and SHA: #1920 refuses it.
        await expect(resolveSquashClaim({ root: f.dir, baseline: f.baseline, fetchImpl: fakeFetch(f),
            env: { GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main', GITHUB_REPOSITORY: REPOSITORY, GITHUB_EVENT_PATH: eventPath,
                GITHUB_SHA: f.after, TEST_EFFICACY_EVENT_BASE: OLD } })).rejects.toThrow(/Unbound forced-main push/);
    });
});
