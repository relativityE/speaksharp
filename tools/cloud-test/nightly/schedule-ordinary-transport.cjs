"use strict";
const { isDeepStrictEqual } = require('node:util');
const { createHash } = require('node:crypto');
const { NIGHTLY, STRICT, preflightMatches } = require('./release-binding-policy.cjs');
const { createLiveExecutor, REPO, WORKFLOW_PATH } = require('./regression-live-executor.cjs');
const { DISPATCHES, dispatchArgv } = require('./regression-sequence.cjs');

const SHA = /^[a-f0-9]{40}$/;
const MODE = 'offline-disposable-contract';
const CHILD = /^https:\/\/github\.com\/relativityE\/speaksharp\/actions\/runs\/([1-9][0-9]{0,19})$/;
const FIXTURE_GRANT = '00000000-0000-4000-8000-000000000000'; // not a real provider grant
const HASH = bytes => createHash('sha256').update(bytes).digest('hex');

/**
 * The parent transport uses the existing GitHub executor, but must get an explicitly
 * injected fixture-only GitHub/runtime boundary. There are no default mutation,
 * runtime, or spend ports, and this does not register or authorize a real schedule.
 */
function createScheduledOrdinaryTransport({ event, authorization, pinnedScopeDigest, ports, workDir, releasePolicy = STRICT } = {}) {
    const descriptor = {
        mode: MODE, repository: REPO, workflow: WORKFLOW_PATH, releaseSha: event?.sha, slot: event?.slot, attempt: 1,
        ...(releasePolicy === NIGHTLY ? { orchestrationSha: event?.orchestrationSha } : {}),
        dispatches: DISPATCHES.map(d => d.id), provider: 'stub-only',
    };
    if (![STRICT, NIGHTLY].includes(releasePolicy) || event?.name !== 'schedule' || event?.ref !== 'refs/heads/main' || event.attempt !== 1 ||
        (releasePolicy === NIGHTLY && !SHA.test(event.orchestrationSha ?? '')) || !SHA.test(event.sha ?? '') || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}T03:00:00Z$/.test(event.slot ?? '') ||
        !Buffer.isBuffer(authorization) || authorization.length > 8192 || HASH(authorization) !== pinnedScopeDigest ||
        ports?.kind !== 'in-process-disposable' || !['gh','readServed','finalize','settle','sleep'].every(key => typeof ports[key] === 'function')) {
        return { admitted: false, reason: 'ordinary-transport-scope-unverified' };
    }
    try {
        if (!isDeepStrictEqual(JSON.parse(authorization.toString('utf8')), descriptor)) {
            return { admitted: false, reason: 'ordinary-transport-scope-unverified' };
        }
        // Do not allow a later supplied event or provider property to change the admitted run.
        const scope = Object.freeze({ releaseSha: descriptor.releaseSha, slot: descriptor.slot, attempt: 1 });
        const provider = ports.gh;
        const used = new Set();
        const executor = createLiveExecutor({
            expectedSha: scope.releaseSha, orchestrationSha: descriptor.orchestrationSha ?? scope.releaseSha, releasePolicy, workDir, readServed: ports.readServed, finalize: ports.finalize,
            settle: ports.settle, sleep: ports.sleep,
            async gh(args, options) {
                const result = await provider(args, options);
                if (args[0] === 'workflow' && args[1] === 'run' && result?.code === 0) {
                    const links = new Set(`${result.stdout ?? ''}\n${result.stderr ?? ''}`.split(/\r?\n/).map(l => CHILD.exec(l.trim())?.[1]).filter(Boolean));
                    const [id] = links;
                    if (links.size !== 1 || used.has(id)) throw new Error('ordinary transport child id missing or already bound');
                    used.add(id); // Before reading or downloading any evidence for this child.
                }
                return result;
            },
        });
        const replay = async (context, dispatchId) => {
            if (!isDeepStrictEqual(context, scope)) throw new Error('ordinary transport occurrence mismatch');
            const d = DISPATCHES.find(candidate => candidate.id === dispatchId);
            if (!d) throw new Error('ordinary transport child outside exact scope');
            const { served, main } = await executor.preflight();
            if (!preflightMatches(releasePolicy, { served, main }, scope.releaseSha)) throw new Error('ordinary transport release mismatch');
            const child = await executor.run(d, dispatchArgv(d, { expectedSha: scope.releaseSha, claudeGrant: FIXTURE_GRANT }));
            const match = CHILD.exec(child.runUrl);
            if (!match || !used.has(match[1])) throw new Error('ordinary transport child run not bound');
            return { context: scope, dispatchId: d.id, files: child.files };
        };
        return { admitted: true, ordinaryArtifact: replay };
    } catch {
        return { admitted: false, reason: 'ordinary-transport-runtime-unverified' };
    }
}

module.exports = { createScheduledOrdinaryTransport };
