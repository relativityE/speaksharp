"use strict";
// Reads a downloaded rc-gates artifact directory into the Map the J1–J9 scorer takes (file name → exact text).
// Its own module so both the runner (regression-run.cjs) and the live executor can require it without a cycle: when the
// runner is the main module it requires the executor before its own exports exist (Codex P1 on c85ff7fe).
const fs = require('node:fs');
const path = require('node:path');

/** The J8 parent runner's summary log in the rwt-j8-runner artifact (rc-gates j8-runner job). */
const J8_RUNNER_LOG = 'j8-runner.result.log';
const EVIDENCE = /\.(receipt|final|readback-verdicts|automated)\.json$/;

/** Only evidence files: receipts, bound final/settlement files, readback verdicts and the J8 runner summary. */
function readArtifactDir(dir) {
    const files = new Map();
    for (const f of fs.readdirSync(dir)) if (EVIDENCE.test(f) || f === J8_RUNNER_LOG) files.set(f, fs.readFileSync(path.join(dir, f), 'utf8'));
    return files;
}

module.exports = { J8_RUNNER_LOG, readArtifactDir };
