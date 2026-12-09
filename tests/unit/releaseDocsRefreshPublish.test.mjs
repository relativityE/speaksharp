import test from 'node:test';
import assert from 'node:assert/strict';
import { publishReleaseDocsDraft } from '../../scripts/lib/releaseDocsRefreshPublish.mjs';
const baseSha = 'a'.repeat(40), tree = 'b'.repeat(40), head = 'c'.repeat(40);
const prefix = 'automation/release-docs-refresh', branch = prefix + '/' + baseSha;
const repo = {full_name:'relativityE/speaksharp'};
const plan = {state:'PLAN',baseSha,edits:{'product_release/RELEASE_STATUS.md':'s','product_release/ROADMAP.md':'r'},
    opening:{repository:repo.full_name,base:'main',expectedBaseSha:baseSha,head:prefix,expectedHead:null,draft:true,title:'docs',body:'candidate'}};
function fake({ open = false, moveAt = 0, invalidReadback = false, branchError = false, failFirstDraft = false, prior = null, returnedBaseSha = baseSha } = {}) {
    let n=0; const writes=[]; let existing=prior; let attempts=0;
    const api={hasOpenRefresh: async p=>{assert.deepEqual(p,[prefix,prefix+'/']);return open;},
        readMain: async()=>({sha:++n===moveAt?'d'.repeat(40):baseSha,tree}),
        createTree: async (base,edits)=>{assert.equal(base,tree);assert.deepEqual(edits,plan.edits);writes.push('tree');return tree;},
        createCommit:async (base,t)=>{assert.equal(base,baseSha);assert.equal(t,tree);writes.push('commit');return head;},
        readBranch:async b=>{assert.equal(b,branch);return existing;},
        createBranch:async (b,sha)=>{assert.equal(b,branch);assert.equal(sha,head);writes.push('branch');if (branchError || existing) throw new Error('branch exists'); existing={sha:head,parents:[baseSha],tree};},
        openDraft:async input=>{assert.equal(input.branch,branch);writes.push('draft');if (failFirstDraft && ++attempts===1) throw new Error('PR request failed');return {draft:!invalidReadback,number:7,base:{repo,ref:'main',sha:returnedBaseSha},head:{repo,ref:branch,sha:head}};}};
    return {api,writes};
}
test('only the tested files reach one create-only branch and draft',async()=>{const f=fake();assert.equal((await publishReleaseDocsDraft(plan,f.api)).state,'OPENED');assert.deepEqual(f.writes,['tree','commit','branch','draft']);});
test('confirm-existing and NOOP perform no writes',async()=>{const f=fake({open:true});assert.equal((await publishReleaseDocsDraft(plan,f.api)).reason,'refresh_already_open');assert.equal((await publishReleaseDocsDraft({state:'NOOP'},f.api)).state,'NOOP');assert.deepEqual(f.writes,[]);});
test('outside-scope edits and an attempt to create a ready PR are refused',async()=>{const f=fake();assert.equal((await publishReleaseDocsDraft({...plan,edits:{...plan.edits,'AGENTS.md':'x'}},f.api)).reason,'invalid_edit_scope');assert.equal((await publishReleaseDocsDraft({...plan,opening:{...plan.opening,draft:false}},f.api)).reason,'invalid_opening_scope');assert.deepEqual(f.writes,[]);});
test('main drift stops before branch or PR creation',async()=>{for(const [moveAt,want] of [[1,[]],[2,['tree','commit']],[3,['tree','commit','branch']]]){const f=fake({moveAt});assert.equal((await publishReleaseDocsDraft(plan,f.api)).state,'HOLD');assert.deepEqual(f.writes,want);}});
test('branch collision never updates, removes, or opens a pull request',async()=>{const f=fake({branchError:true});await assert.rejects(publishReleaseDocsDraft(plan,f.api),/branch exists/);assert.deepEqual(f.writes,['tree','commit','branch']);});
test('non-draft result cannot claim success',async()=>{const f=fake({invalidReadback:true});assert.equal((await publishReleaseDocsDraft(plan,f.api)).reason,'draft_readback_unverified');});

test('a failed PR write resumes only its exact, already-created branch',async()=>{
    const f=fake({failFirstDraft:true});
    await assert.rejects(publishReleaseDocsDraft(plan,f.api),/PR request failed/);
    assert.equal((await publishReleaseDocsDraft(plan,f.api)).state,'OPENED');
    assert.equal(f.writes.filter(x=>x==='branch').length,1);
    assert.equal(f.writes.filter(x=>x==='draft').length,2);
});
test('existing branch with mismatched content or ancestry is never used or replaced',async()=>{
    for(const prior of [{sha:head,parents:[baseSha],tree:'f'.repeat(40)},{sha:head,parents:[baseSha,head],tree}]){
        const f=fake({prior});
        assert.equal((await publishReleaseDocsDraft(plan,f.api)).reason,'reserved_branch_does_not_match');
        assert.deepEqual(f.writes,['tree']);
    }
});

test('wrong or absent base SHA in the opened draft holds instead of claiming exact-main success',async()=>{
    for(const returnedBaseSha of ['d'.repeat(40), null]) {
        const f=fake({ returnedBaseSha });
        assert.deepEqual(await publishReleaseDocsDraft(plan,f.api),{state:'HOLD',reason:'draft_readback_unverified'});
        assert.deepEqual(f.writes,['tree','commit','branch','draft']);
    }
});
