// This Management API readback never invokes the coaching endpoint and never emits the bundle itself.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const MAX_BUNDLE_BYTES = 20 * 1024 * 1024;

function requireEvidence(condition, message) {
    if (!condition) throw new Error(message);
}

async function readEszip(response) {
    // The Supabase CLI also requests Accept: */* for raw ESZIP. Multipart source
    // files are an unpacked representation, not the bytes of the deployed bundle.
    const reader = response.body?.getReader();
    requireEvidence(reader, 'missing bundle body');
    const chunks = [];
    let bytes = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            bytes += value.byteLength;
            requireEvidence(bytes <= MAX_BUNDLE_BYTES, 'bundle exceeds readback size limit');
            chunks.push(value);
        }
    } finally {
        await reader.cancel().catch(() => {});
    }
    const data = Buffer.concat(chunks, bytes);
    requireEvidence(bytes > 8 && /^(?:ESZIP_V2|ESZIP2[.][0-9])$/.test(data.subarray(0, 8).toString('ascii')),
        'expected raw ESZIP bundle from Management API');
    return data;
}

export async function buildReceipt({ projectRef, token, sourceSha, sourceTree, reconciliation, runId, runAttempt }, fetchImpl = fetch) {
    requireEvidence(/^[a-z0-9]{20}$/.test(projectRef ?? '') && token, 'missing project identity or readback authorization');
    requireEvidence(/^[a-f0-9]{40}$/.test(sourceSha ?? '') && /^[a-f0-9]{40}$/.test(sourceTree ?? ''),
        'invalid exact source identity');
    requireEvidence(/^[1-9][0-9]*$/.test(runId ?? '') && /^[1-9][0-9]*$/.test(runAttempt ?? ''), 'invalid workflow identity');
    const target = 'get-ai-suggestions';
    const before = reconciliation?.target?.before;
    const after = reconciliation?.target?.after;
    requireEvidence(reconciliation?.operation === 'coaching-only' && reconciliation.published === target &&
        reconciliation.deployOutcome === 'success' && reconciliation.qualified === true &&
        reconciliation.othersUnchanged === true && reconciliation.publishedAdvanced === true &&
        before?.slug === target && before.status === 'ACTIVE' && Number.isSafeInteger(before.version) && before.version > 0 &&
        after?.slug === target && after.status === 'ACTIVE' && Number.isSafeInteger(after.version) && after.version > before.version,
    'a reconciled target advance is required');

    const base = `https://api.supabase.com/v1/projects/${projectRef}/functions/${target}`;
    const read = async (path) => {
        const result = await fetchImpl(base + path, {
            method: 'GET', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(30_000),
            headers: { Authorization: `Bearer ${token}`, Accept: path === '/body' ? '*/*' : 'application/json', 'Cache-Control': 'no-cache' },
        });
        requireEvidence(result.status === 200, 'Supabase readback did not return OK');
        return result;
    };
    const metadata = async () => {
        const row = await (await read('')).json();
        requireEvidence(typeof row?.id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(row.id) &&
            row.slug === target && row.status === after.status && row.version === after.version &&
            row.updated_at === after.updated_at && row.verify_jwt === false,
        'live target identity does not match reconciled deployment');
        return { id: row.id, slug: target, version: row.version, updatedAt: row.updated_at, status: row.status, verifyJwt: false };
    };
    const deployment = await metadata();
    const data = await readEszip(await read('/body'));
    requireEvidence((await metadata()).id === deployment.id, 'deployment changed during bundle readback');
    return {
        schemaVersion: 1, operation: 'coaching-only', sourceSha, supabaseSourceTree: sourceTree, projectRef,
        runId, runAttempt, deployment, bundleSha256: createHash('sha256').update(data).digest('hex'),
        bundleBytes: data.length, bundleFormat: 'eszip', othersUnchanged: true, drainAuthorityInvalidated: true,
        runtimePromptBehaviorVerified: false,
    };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
    const env = process.env;
    try {
        const receipt = await buildReceipt({
            projectRef: env.SUPABASE_PROJECT_ID, token: env.SUPABASE_ACCESS_TOKEN, sourceSha: env.EXPECTED_HEAD_SHA,
            sourceTree: env.SUPABASE_SOURCE_TREE, reconciliation: JSON.parse(readFileSync(process.argv[2], 'utf8')),
            runId: env.GITHUB_RUN_ID, runAttempt: env.GITHUB_RUN_ATTEMPT,
        });
        writeFileSync(process.argv[3], `${JSON.stringify(receipt, null, 2)}\n`, { flag: 'wx' });
    } catch {
        // A malformed upstream body or transport error can contain sensitive bytes. Do not log an exception payload.
        console.error('Coaching Edge receipt could not be verified; do not treat the attempted release as verified.');
        process.exitCode = 1;
    }
}
