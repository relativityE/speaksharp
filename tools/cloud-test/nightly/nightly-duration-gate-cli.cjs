"use strict";
// Prints this run's duration verdict (nightly-duration-gate.cjs) as Markdown and exits 0 only when it is WITHIN the limit.
// GitHub's own run record and job list for attempt 1 are read; nothing is written. Anything unreadable is not proven.
const { execFileSync } = require('node:child_process');
const { runDuration, renderRunDuration } = require('./nightly-duration-gate.cjs');

function main() {
    const runId = process.env.GITHUB_RUN_ID ?? '';
    const repo = process.env.GITHUB_REPOSITORY ?? '';
    let createdAt = null, jobs = null;
    if (/^[1-9]\d{0,15}$/.test(runId) && /^[\w.-]+\/[\w.-]+$/.test(repo) && process.env.GITHUB_RUN_ATTEMPT === '1') {
        try {
            createdAt = execFileSync('gh', ['api', `repos/${repo}/actions/runs/${runId}`, '--jq', '.created_at'],
                { encoding: 'utf8', timeout: 30_000, maxBuffer: 1 << 20 }).trim();
            const out = execFileSync('gh', ['api', '--paginate', `repos/${repo}/actions/runs/${runId}/attempts/1/jobs?per_page=100`,
                '--jq', '.jobs[] | {name, conclusion, started_at, completed_at}'], { encoding: 'utf8', timeout: 30_000, maxBuffer: 4 << 20 });
            jobs = out.split('\n').filter(Boolean).map(l => JSON.parse(l));
        } catch { createdAt = null; jobs = null; }
    }
    const d = runDuration({ createdAt, jobs });
    console.log(renderRunDuration(d));
    return d.verdict === 'WITHIN' ? 0 : 1;
}
let code = 1;
try { code = main(); } catch { console.log(renderRunDuration(runDuration({}))); }
process.exitCode = code;
