#!/usr/bin/env node
// Release record producer. Read-only: it does not set GITHUB_OUTPUT, deploy, merge or authorize operations.
//
// Exit codes: 0 = record written (CANDIDATE or VERIFIED_LIVE). 1 = HOLD record written: evidence missing, stale or
// mismatched, so nothing advances. 2 = usage. 3 = a safety check was NOT held (a defect: the workflow fails).
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { readGithub } from './production-release-policy.mjs';
import {
    generateReleaseRecord, markdownReleaseRecord, recordTrigger, releaseRecordControls,
} from './lib/releaseDocumentationRecord.mjs';

const usage = 'Usage: node scripts/production-release-record.mjs --phase=candidate|live [--format=json|markdown]'
    + ' [--with-controls]\n   (--with-controls is the workflow mode: it reads CONTROL_STALE_SHA, GITHUB_RUN_ID and'
    + ' GITHUB_RUN_ATTEMPT)\n'
    + '       node scripts/production-release-record.mjs --render=<record.json>\n';
const SHA = /^[0-9a-f]{40}$/;

// Markdown for a result this script produced. Never a PASS by default.
export function renderResult(result) {
    if (result?.record && result.state === result.record.state) return markdownReleaseRecord(result.record);
    throw new Error('not a release record result');
}

function parse(args) {
    const options = {};
    for (const arg of args) {
        const [, key, value] = /^--(phase|format|render)=(.+)$/.exec(arg) ?? [];
        if (key && !(key in options)) options[key] = value;
        else if (arg === '--with-controls' && !options.controls) options.controls = true;
        else return null;
    }
    if (options.render) return Object.keys(options).length === 1 ? options : null;
    if (!['candidate', 'live'].includes(options.phase)) return null;
    options.format ??= 'json';
    return ['json', 'markdown'].includes(options.format) ? options : null;
}

export async function runReleaseRecord(args, env, dependencies = { readGithub }) {
    const options = parse(args);
    if (!options) return { exitCode: 2, output: usage };
    if (options.render) {
        try {
            return { exitCode: 0, output: renderResult(JSON.parse(readFileSync(options.render, 'utf8'))) };
        } catch {
            return { exitCode: 2, output: usage };
        }
    }
    const runId = Number(env.GITHUB_RUN_ID);
    const attempt = Number(env.GITHUB_RUN_ATTEMPT);
    if (options.controls && (!SHA.test(env.CONTROL_STALE_SHA ?? '') || !/^\d+$/.test(env.GITHUB_RUN_ID ?? '')
        || !/^\d+$/.test(env.GITHUB_RUN_ATTEMPT ?? '') || !Number.isSafeInteger(runId) || runId < 1
        || !Number.isSafeInteger(attempt) || attempt < 1)) return { exitCode: 2, output: usage };

    const trigger = recordTrigger(env);
    const result = await generateReleaseRecord({ trigger, operation: env.OPERATION, phase: options.phase }, dependencies);
    let exitCode = result.state === 'HOLD' ? 1 : 0;
    if (options.controls) {
        // The record workflow's own run and attempt: the saved file is keyed by it, and the save step binds to it.
        result.record.recordRun = { workflow: 'release-record.yml', runId, attempt };
        result.record.controls = await releaseRecordControls({ trigger, staleSha: env.CONTROL_STALE_SHA }, dependencies);
        if (Object.values(result.record.controls).some(check => check !== 'HELD')) exitCode = 3;
    }
    return {
        exitCode,
        output: options.format === 'markdown' ? renderResult(result) : JSON.stringify(result) + '\n',
    };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const { exitCode, output } = await runReleaseRecord(process.argv.slice(2), process.env);
    process.stdout.write(output);
    process.exitCode = exitCode;
}
