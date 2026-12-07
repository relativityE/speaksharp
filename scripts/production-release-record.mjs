#!/usr/bin/env node
// Local/CI shadow producer only. It does not set GITHUB_OUTPUT or authorize operations.
import { pathToFileURL } from 'node:url';
import { inputFromEnvironment, readGithub } from './production-release-policy.mjs';
import { generateReleaseRecord, markdownReleaseRecord } from './lib/releaseDocumentationRecord.mjs';

const usage = 'Usage: node scripts/production-release-record.mjs --phase=candidate|live [--format=json|markdown]\n';
export async function runReleaseRecordShadow(args, env, dependencies = { readGithub }) {
    const phase = /^--phase=(candidate|live)$/.exec(args[0] ?? '')?.[1];
    const format = args.length === 1 ? 'json' : /^--format=(json|markdown)$/.exec(args[1] ?? '')?.[1];
    if (!phase || !format || args.length > 2) return { exitCode: 2, output: usage };

    const result = await generateReleaseRecord({
        intent: inputFromEnvironment(env), operation: env.OPERATION, phase,
    }, dependencies);
    return {
        exitCode: result.state === 'HOLD' ? 1 : 0,
        output: format === 'markdown' && result.record
            ? markdownReleaseRecord(result.record) : JSON.stringify(result) + '\n',
    };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const { exitCode, output } = await runReleaseRecordShadow(process.argv.slice(2), process.env);
    process.stdout.write(output);
    process.exitCode = exitCode;
}
