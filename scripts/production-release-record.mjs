#!/usr/bin/env node
// Release record producer. Read-only: it does not set GITHUB_OUTPUT, deploy, merge or authorize operations.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { readGithub } from './production-release-policy.mjs';
import { generateReleaseRecord, markdownReleaseRecord, recordTrigger } from './lib/releaseDocumentationRecord.mjs';

const usage = 'Usage: node scripts/production-release-record.mjs --phase=candidate|live [--format=json|markdown]\n'
    + '       node scripts/production-release-record.mjs --render=<record.json>\n';
const HOLD_MARKDOWN = '# Release record\n\n- State: HOLD. The evidence is missing, stale or mismatched, so nothing was '
    + 'recorded as verified.\n';

// Markdown for a result this script produced: the record itself, or the HOLD notice. Never a PASS by default.
export function renderResult(result) {
    if (result?.state === 'HOLD' && result.record === null) return HOLD_MARKDOWN;
    if (result?.record && result.state === result.record.state) return markdownReleaseRecord(result.record);
    throw new Error('not a release record result');
}

export async function runReleaseRecord(args, env, dependencies = { readGithub }) {
    const render = /^--render=(.+)$/.exec(args[0] ?? '')?.[1];
    if (render && args.length === 1) {
        try {
            return { exitCode: 0, output: renderResult(JSON.parse(readFileSync(render, 'utf8'))) };
        } catch {
            return { exitCode: 2, output: usage };
        }
    }
    const phase = /^--phase=(candidate|live)$/.exec(args[0] ?? '')?.[1];
    const format = args.length === 1 ? 'json' : /^--format=(json|markdown)$/.exec(args[1] ?? '')?.[1];
    if (!phase || !format || args.length > 2) return { exitCode: 2, output: usage };

    const result = await generateReleaseRecord({
        trigger: recordTrigger(env), operation: env.OPERATION, phase,
    }, dependencies);
    return {
        exitCode: result.state === 'HOLD' ? 1 : 0,
        output: format === 'markdown' ? renderResult(result) : JSON.stringify(result) + '\n',
    };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const { exitCode, output } = await runReleaseRecord(process.argv.slice(2), process.env);
    process.stdout.write(output);
    process.exitCode = exitCode;
}
