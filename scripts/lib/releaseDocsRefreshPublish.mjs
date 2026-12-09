// The caller supplies an authenticated, narrowly scoped repository identity. No token is read or printed here.
const REPO = 'relativityE/speaksharp';
const PREFIX = 'automation/release-docs-refresh';
const SHA = /^[0-9a-f]{40}$/;
const DOCS = ['product_release/RELEASE_STATUS.md', 'product_release/ROADMAP.md'];
const hold = reason => ({ state: 'HOLD', reason });

export async function publishReleaseDocsDraft(plan, api) {
    if (plan?.state !== 'PLAN') return plan;
    const { opening, baseSha, edits } = plan;
    if (!SHA.test(baseSha) || opening?.repository !== REPO || opening?.base !== 'main'
        || opening?.expectedBaseSha !== baseSha || opening?.head !== PREFIX || opening?.expectedHead !== null || opening?.draft !== true) {
        return hold('invalid_opening_scope');
    }
    const paths = Object.keys(edits ?? {});
    const recordName = new RegExp('^product_release/release-records/' + baseSha + '-candidate-run[1-9]\\d*-[1-9]\\d*\\.json$');
    if (!DOCS.every(p => typeof edits?.[p] === 'string' && edits[p].length > 0)
        || paths.length > 3 || paths.some(p => !DOCS.includes(p) && (!recordName.test(p) || typeof edits[p] !== 'string' || !edits[p]))) {
        return hold('invalid_edit_scope');
    }
    const branch = PREFIX + '/' + baseSha;
    // Keep the first planned refresh open rather than writing over a draft somebody is reviewing.
    if (await api.hasOpenRefresh(PR_PREFIXES())) return hold('refresh_already_open');
    const base = await api.readMain();
    if (base?.sha !== baseSha || !SHA.test(base?.tree ?? '')) return hold('main_moved_before_publish');
    const tree = await api.createTree(base.tree, edits);
    if (!SHA.test(tree ?? '')) return hold('invalid_created_tree');
    const existing = await api.readBranch(branch);
    let commit;
    if (existing !== null) {
        if (!SHA.test(existing?.sha ?? '') || existing.tree !== tree
            || existing.parents?.length !== 1 || existing.parents[0] !== baseSha) return hold('reserved_branch_does_not_match');
        commit = existing.sha;
    } else {
        commit = await api.createCommit(baseSha, tree);
        if (!SHA.test(commit ?? '')) return hold('invalid_created_commit');
        if ((await api.readMain())?.sha !== baseSha) return hold('main_moved_before_branch');
        await api.createBranch(branch, commit); // create-only, never update, force or delete.
    }
    if ((await api.readMain())?.sha !== baseSha) return hold('main_moved_before_open');
    const pr = await api.openDraft({ branch, title: opening.title, body: opening.body });
    if (pr?.draft !== true || pr?.base?.repo?.full_name !== REPO || pr?.base?.ref !== 'main' || pr?.base?.sha !== baseSha
        || pr?.head?.repo?.full_name !== REPO || pr?.head?.ref !== branch || pr?.head?.sha !== commit
        || !Number.isSafeInteger(pr?.number) || pr.number <= 0) return hold('draft_readback_unverified');
    return { state: 'OPENED', number: pr.number, baseSha, headSha: commit };
}
const PR_PREFIXES = () => [PREFIX, PREFIX + '/'];
