import { execFileSync } from 'node:child_process';
import { gitRefreshReader, prepareReleaseDocsDraft } from './lib/releaseDocsRefreshDraft.mjs';
import { publishReleaseDocsDraft } from './lib/releaseDocsRefreshPublish.mjs';

const repository = 'relativityE/speaksharp';
const [mode, runIdRaw, attemptRaw, ...rest] = process.argv.slice(2);
if (!['--plan', '--publish'].includes(mode) || rest.length || !/^[1-9]\d*$/.test(runIdRaw ?? '')
    || !/^[1-9]\d*$/.test(attemptRaw ?? '')) {
    process.stderr.write('Usage: release-docs-refresh.mjs --plan|--publish <record-run-id> <attempt>\n');
    process.exit(2);
}

function gh(args, payload) {
    return JSON.parse(execFileSync('gh', ['api', ...args, ...(payload ? ['--input', '-'] : [])], {
        encoding: 'utf8', input: payload ? JSON.stringify(payload) : undefined, timeout: 30_000, stdio: ['pipe', 'pipe', 'pipe'],
    }));
}

const read = path => gh(['repos/' + repository + '/' + path]);
const write = (path, body) => gh(['--method', 'POST', 'repos/' + repository + '/' + path], body);
const readRemoteMainSha = () => read('git/ref/heads/main').object.sha;
const openRefreshes = prefixes => gh(['--paginate', '--slurp', 'repos/' + repository + '/pulls?state=open&base=main&per_page=100'])
    .flat().filter(p => p.head?.repo?.full_name === repository
        && prefixes.some(x => x.endsWith('/') ? p.head.ref.startsWith(x) : p.head.ref === x));
const legacy = 'automation/release-docs-refresh';
const ports = {
    ...gitRefreshReader(process.cwd()),
    readRemoteMainSha,
    readOpenPrs: () => openRefreshes([legacy]),
    // Only the per-candidate branch is ever created. A pre-existing legacy branch stops the planner.
    readBranch: () => gh(['--paginate', '--slurp', 'repos/' + repository + '/branches?per_page=100'])
        .flat().some(branch => branch.name === legacy) ? legacy : null,
};
const api = {
    hasOpenRefresh: prefixes => openRefreshes(prefixes).length > 0,
    readMain: async () => {
        const sha = readRemoteMainSha();
        return { sha, tree: read('git/commits/' + sha).tree.sha };
    },
    readBranch: async branch => {
        // matching-refs returns an empty list for absence; errors are never treated as missing.
        const rows = read('git/matching-refs/heads/' + branch);
        if (!Array.isArray(rows)) throw new Error('invalid branch lookup');
        const exact = rows.find(x => x.ref === 'refs/heads/' + branch);
        if (!exact) return null;
        const sha = exact.object?.sha;
        if (!/^[0-9a-f]{40}$/.test(sha ?? '')) throw new Error('invalid reserved branch identity');
        const obj = read('git/commits/' + sha);
        return { sha, tree: obj.tree.sha, parents: obj.parents.map(parent => parent.sha) };
    },
    createTree: async (base_tree, edits) => write('git/trees', { base_tree, tree: Object.entries(edits)
        .map(([path, content]) => ({ path, content, type: 'blob', mode: '100644' })) }).sha,
    createCommit: async (parent, tree) => write('git/commits', { message: 'docs(release): refresh candidate currency', parents: [parent], tree }).sha,
    createBranch: async (branch, sha) => write('git/refs', { ref: 'refs/heads/' + branch, sha }),
    openDraft: async ({ branch, title, body }) => write('pulls', { base: 'main', head: branch, draft: true, title, body }),
};
try {
    const plan = await prepareReleaseDocsDraft({ repository, branch: 'main', runId: Number(runIdRaw), attempt: Number(attemptRaw) }, ports);
    const result = mode === '--publish' ? await publishReleaseDocsDraft(plan, api) : plan;
    // Never echo document contents, credentials, or artifact bytes.
    console.log(JSON.stringify({ state: result.state, reason: result.reason, baseSha: result.baseSha, headSha: result.headSha, number: result.number }));
    if (result.state === 'HOLD') process.exitCode = 1;
} catch {
    process.stderr.write('Docs refresh refused: trusted inputs, exact GitHub state, or publisher permission could not be verified.\n');
    process.exitCode = 1;
}
