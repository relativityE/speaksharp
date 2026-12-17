"use strict";
// #2225: an in-memory git object store (blobs, flat trees, commits, ONE ref) behind the GitHub REST shape the nightly state
// writers use. The ref update is non-forced: only a fast-forward from the current head lands (compare-and-swap).
const { createHash } = require('node:crypto');
const { UNREADABLE } = require('../prior-cleanup-gate.cjs');

/** A minimal git object store: blobs, trees (flat path -> blob), commits and one ref, behind the GitHub REST shape. */
function gitStore(initial) {
    let n = 0; const id = (p) => `${p}${(++n).toString(16)}`.padEnd(40, '0').slice(0, 40);
    const blobs = new Map(), trees = new Map(), commits = new Map();
    const putBlob = (text) => { const sha = createHash('sha1').update(text).digest('hex'); blobs.set(sha, text); return sha; };
    const putTree = (entries) => { const sha = id('a'); trees.set(sha, new Map(entries)); return sha; };
    const t0 = putTree(Object.entries(initial).map(([p, text]) => [p, putBlob(text)]));
    const c0 = id('c'); commits.set(c0, { tree: t0, parents: [] });
    let ref = c0; const calls = [];
    const api = async (method, endpoint, body) => {
        calls.push({ method, endpoint, body });
        const path = endpoint.replace('/repos/relativityE/speaksharp/git', '');
        if (method === 'GET' && path === '/ref/heads/nightly-regression-state')
            return { ref: 'refs/heads/nightly-regression-state', object: { type: 'commit', sha: ref } };
        let m;
        if (method === 'GET' && (m = path.match(/^\/commits\/(\w+)$/))) return { sha: m[1], tree: { sha: commits.get(m[1]).tree } };
        if (method === 'GET' && (m = path.match(/^\/trees\/(\w+)\?recursive=1$/)))
            return { sha: m[1], truncated: false, tree: [...trees.get(m[1])].map(([p, sha]) => ({ path: p, type: 'blob', sha })) };
        if (method === 'GET' && (m = path.match(/^\/blobs\/(\w+)$/)))
            return { sha: m[1], encoding: 'base64', size: Buffer.byteLength(blobs.get(m[1])), content: Buffer.from(blobs.get(m[1])).toString('base64') };
        if (method === 'GET' && (m = endpoint.match(/^\/repos\/relativityE\/speaksharp\/compare\/(\w+)\.\.\.(\w+)$/))) {
            // Ancestry along first parents: the reader requires the head to descend from the baseline commit.
            let at = m[2], ahead = 0;
            while (at && at !== m[1]) { at = commits.get(at)?.parents[0]; ahead += 1; }
            return at === m[1] ? { status: ahead ? 'ahead' : 'identical', behind_by: 0, base_commit: { sha: m[1] } }
                : { status: 'diverged', behind_by: 1, base_commit: { sha: 'f'.repeat(40) } };
        }
        if (method === 'POST' && path === '/trees') {
            const next = new Map(trees.get(body.base_tree));
            for (const e of body.tree) next.set(e.path, putBlob(e.content));
            return { sha: putTree(next) };
        }
        if (method === 'POST' && path === '/commits') {
            const sha = id('c'); commits.set(sha, { tree: body.tree, parents: body.parents }); return { sha, tree: { sha: body.tree }, parents: body.parents.map(s => ({ sha: s })) };
        }
        if (method === 'PATCH' && path === '/refs/heads/nightly-regression-state') {
            // Non-forced: only a fast-forward from the current head (compare-and-swap).
            if (body.force !== false || commits.get(body.sha)?.parents[0] !== ref) throw Error('422 not a fast forward');
            ref = body.sha; return {};
        }
        throw Error(`unexpected ${method} ${endpoint}`);
    };
    const files = () => Object.fromEntries([...trees.get(commits.get(ref).tree)].map(([p, sha]) => {
        try { return [p, JSON.parse(blobs.get(sha))]; } catch { return [p, UNREADABLE]; }
    }));
    const text = (p) => { const sha = trees.get(commits.get(ref).tree).get(p); return sha && blobs.get(sha); };
    return { api, calls, files, text, base: c0, head: () => ref, writes: () => calls.filter(c => c.method !== 'GET').length };
}

module.exports = { gitStore };
