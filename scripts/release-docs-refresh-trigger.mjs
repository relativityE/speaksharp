// Select a completed same-repository Release record before deciding whether to plan a candidate draft.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { downloadRecord, provenanceProblems } from './save-release-record.mjs';
import { validateReleaseRecordFile } from './lib/releaseRecordFile.mjs';
import { gitRefreshReader } from './lib/releaseDocsRefreshDraft.mjs';

const REPO = 'relativityE/speaksharp';
const HEAD = /^[a-f0-9]{40}$/;
const positive = n => Number.isSafeInteger(n) && n > 0;
const result = (state, reason) => ({ state, reason });
export async function evaluateReleaseDocsTrigger(input, ports) {
    const r = input.event?.workflow_run;
    // Event identity screens eligibility; independently fetched metadata and artifact are authoritative.
    if (input.eventName !== 'workflow_run' || input.repository !== REPO || input.ref !== 'refs/heads/main'
        || input.event?.action !== 'completed' || input.event.repository?.full_name !== REPO
        || r?.name !== 'Release record' || r.event !== 'workflow_run' || r.status !== 'completed' || r.conclusion !== 'success'
        || r.head_branch !== 'main' || r.head_repository?.full_name !== REPO || r.repository?.full_name !== REPO
        || !HEAD.test(r.head_sha ?? '') || !positive(r.id) || !positive(r.run_attempt)) return result('NOOP', 'ineligible_event');
    if (input.checkoutSha !== r.head_sha || await ports.readMainSha() !== r.head_sha) return result('HOLD', 'main_moved');
    const meta = await ports.readRun(r.id, r.run_attempt);
    if (meta?.id !== r.id || meta.run_attempt !== r.run_attempt || meta.head_sha !== r.head_sha
        || meta.status !== 'completed' || meta.conclusion !== 'success' || meta.event !== 'workflow_run'
        || meta.path !== '.github/workflows/release-record.yml' || meta.head_branch !== 'main'
        || meta.repository?.full_name !== REPO || meta.head_repository?.full_name !== REPO) return result('HOLD', 'untrusted_run');
    const bytes = await ports.readArtifact(r.id, r.run_attempt);
    const check = validateReleaseRecordFile(bytes);
    if (!check.ok || check.version !== 'v2') return result('HOLD', 'invalid_record');
    const { record } = JSON.parse(bytes);
    if (record.recordRun.runId !== meta.id || record.recordRun.attempt !== meta.run_attempt) return result('HOLD', 'unbound_record');
    if (record.state !== 'CANDIDATE') return result('NOOP', 'not_candidate');
    if (record.releaseSha !== r.head_sha || record.operation !== 'frontend') return result('HOLD', 'wrong_candidate');
    if (provenanceProblems(record, meta, await ports.readRun(record.ci.runId, record.ci.attempt)).length) return result('HOLD', 'untrusted_candidate');
    const plan = await ports.plan(r.id, r.run_attempt);
    if (!['PLAN', 'NOOP', 'EXISTS'].includes(plan.state) || (plan.state === 'PLAN' && plan.baseSha !== r.head_sha)) return result('HOLD', 'plan_refused');
    if (plan.state !== 'PLAN') return result(plan.state, plan.reason ?? 'draft_exists');
    return { state: 'PLAN', runId: r.id, attempt: r.run_attempt, baseSha: r.head_sha };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
    try {
        const git = gitRefreshReader(process.cwd());
        const run = (bin, args) => execFileSync(bin, args, { encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] });
        const checked = await evaluateReleaseDocsTrigger({
            eventName: process.env.GITHUB_EVENT_NAME, repository: process.env.GITHUB_REPOSITORY, ref: process.env.GITHUB_REF,
            checkoutSha: run('git', ['rev-parse', 'HEAD']).trim(), event: JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')),
        }, {
            readMainSha: git.readMainSha, readRun: git.readRun, readArtifact: downloadRecord,
            plan: (id, attempt) => JSON.parse(run(process.execPath, ['scripts/release-docs-refresh.mjs', '--plan', String(id), String(attempt)])),
        });
        process.stdout.write(JSON.stringify(checked) + '\n');
        appendFileSync(process.env.GITHUB_OUTPUT, 'publish=' + (checked.state === 'PLAN') + '\n'
            + (checked.state === 'PLAN' ? 'run_id=' + checked.runId + '\nattempt=' + checked.attempt + '\nbase_sha=' + checked.baseSha + '\n' : ''));
        if (checked.state === 'HOLD') process.exitCode = 1;
    } catch {
        process.stderr.write('Docs refresh trigger refused: trusted input or current main could not be verified.\n');
        process.exitCode = 1;
    }
}
