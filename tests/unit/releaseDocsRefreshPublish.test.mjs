import test from 'node:test';
import assert from 'node:assert/strict';
import { publishReleaseDocsDraft } from '../../scripts/lib/releaseDocsRefreshPublish.mjs';
const baseSha = 'a'.repeat(40), tree = 'b'.repeat(40), head = 'c'.repeat(40);
const prefix = 'automation/release-docs-refresh', branch = prefix + '/' + baseSha;
const repo = {full_name:'relativityE/speaksharp'};
const plan = {state:'PLAN',baseSha,edits:{'product_release/RELEASE_STATUS.md':'s','product_release/ROADMAP.md':'r'},
    opening:{repository:repo.full_name,base:'main',expectedBaseSha:baseSha,head:prefix,expectedHead:null,draft:true,title:'docs',body:'candidate'}};
function fake({ open = false, moveAt = 0, invalidReadback = false, branchError = false } = {}) {
    let n=0; const writes=[];
    const api={hasOpenRefresh: async p=>{assert.deepEqual(p,[prefix,prefix+'/']);return open;},
        readMain: async()=>({sha:++n===moveAt?'d'.repeat(40):baseSha,tree}),
        createTree: async (base,edits)=>{assert.equal(base,tree);assert.deepEqual(edits,plan.edits);writes.push('tree');return tree;},
        createCommit:async (base,t)=>{assert.equal(base,baseSha);assert.equal(t,tree);writes.push('commit');return head;},
        createBranch:async (b,sha)=>{assert.equal(b,branch);assert.equal(sha,head);writes.push('branch');if (branchError) throw new Error('branch exists');},
        openDraft:async input=>{assert.equal(input.branch,branch);writes.push('draft');return {draft:!invalidReadback,number:7,base:{repo,ref:'main'},head:{repo,ref:branch,sha:head}};}};
    return {api,writes};
}
test('only the tested files reach one create-only branch and draft',async()=>{const f=fake();assert.equal((await publishReleaseDocsDraft(plan,f.api)).state,'OPENED');assert.deepEqual(f.writes,['tree','commit','branch','draft']);});
test('confirm-existing and NOOP perform no writes',async()=>{const f=fake({open:true});assert.equal((await publishReleaseDocsDraft(plan,f.api)).reason,'refresh_already_open');assert.equal((await publishReleaseDocsDraft({state:'NOOP'},f.api)).state,'NOOP');assert.deepEqual(f.writes,[]);});
test('outside-scope edits and an attempt to create a ready PR are refused',async()=>{const f=fake();assert.equal((await publishReleaseDocsDraft({...plan,edits:{...plan.edits,'AGENTS.md':'x'}},f.api)).reason,'invalid_edit_scope');assert.equal((await publishReleaseDocsDraft({...plan,opening:{...plan.opening,draft:false}},f.api)).reason,'invalid_opening_scope');assert.deepEqual(f.writes,[]);});
test('main drift stops before branch or PR creation',async()=>{for(const [moveAt,want] of [[1,[]],[2,['tree','commit']],[3,['tree','commit','branch']]]){const f=fake({moveAt});assert.equal((await publishReleaseDocsDraft(plan,f.api)).state,'HOLD');assert.deepEqual(f.writes,want);}});
test('branch collision never updates, removes, or opens a pull request',async()=>{const f=fake({branchError:true});await assert.rejects(publishReleaseDocsDraft(plan,f.api),/branch exists/);assert.deepEqual(f.writes,['tree','commit','branch']);});
test('non-draft result cannot claim success',async()=>{const f=fake({invalidReadback:true});assert.equal((await publishReleaseDocsDraft(plan,f.api)).reason,'draft_readback_unverified');});
