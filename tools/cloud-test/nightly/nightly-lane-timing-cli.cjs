"use strict";
// Report-only: prints this run's lane timing and coaching peak (nightly-lane-timing.cjs) as Markdown, and writes the JSON
// to the path in argv[2]. Always exits 0: timing never decides a nightly, and an unreadable input reads as unavailable.
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { laneTiming, readCoachingMinutes, renderLaneTiming } = require('./nightly-lane-timing.cjs');

function main() {
    const runId = process.env.GITHUB_RUN_ID ?? '';
    const repo = process.env.GITHUB_REPOSITORY ?? '';
    // An unreadable job list is null, never empty: a missing coaching disposition is then unavailable, not zero.
    let jobs = null;
    if (/^[1-9]\d{0,15}$/.test(runId) && /^[\w.-]+\/[\w.-]+$/.test(repo)) {
        try {
            const out = execFileSync('gh', ['api', '--paginate', `repos/${repo}/actions/runs/${runId}/attempts/1/jobs?per_page=100`,
                '--jq', '.jobs[] | {name, conclusion, started_at, completed_at}'], { encoding: 'utf8', timeout: 30_000, maxBuffer: 4 << 20 });
            jobs = out.split('\n').filter(Boolean).map(l => JSON.parse(l));
        } catch { jobs = null; }
    }
    const root = process.env.NIGHTLY_DISPOSITIONS_DIRECTORY ?? '';
    const timing = laneTiming({ jobs, minutes: root ? readCoachingMinutes(root, runId, jobs) : null });
    if (process.argv[2]) fs.writeFileSync(process.argv[2], `${JSON.stringify(timing)}\n`);
    console.log(renderLaneTiming(timing));
}
try { main(); } catch { console.log('### Lane timing (report only)\n\nunavailable'); }
