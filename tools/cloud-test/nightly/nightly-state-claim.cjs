"use strict";
const {isAuthorizedManualOccurrence,manualApprovalDigest}=require('./manual-occurrence.cjs');
const {occurrenceKey}=require('./occurrence-key.cjs');
const {verifyPlan}=require('./test-selection.cjs');
const {stateRefConfirmed}=require('./state-ref-confirm.cjs');

const REPO='relativityE/speaksharp';
const WORKFLOW='.github/workflows/nightly-node.yml';
const SHA=/^[a-f0-9]{40}$/;
const DIGEST=/^[a-f0-9]{64}$/;
const REF='refs/heads/nightly-regression-state';
const API=`/repos/${REPO}/git`;
const refused=reason=>({admitted:false,reason});

/**
 * A durable claim on the separately reviewed nightly state ref: once per UTC date for the schedule, once per Actions
 * run for a manual run (occurrence-key.cjs), so a manual run can start whenever the PO asks.
 * The existing AHT state ref has an incompatible single-ledger tree and must never be written here.
 * This module cannot create a branch, force a ref, retry a failed write, or choose an authority URL.
 * Only a dedicated audited parent job may supply api() with contents:write.
 */
async function claimHostedNight({ occurrence, servedSha, policyDigest, pinnedRoot, api, plan, wait } = {}) {
    const slot=occurrence?.slot;
    const runId=occurrence?.runId;
    if (occurrence?.repo!==REPO||occurrence?.workflow!==WORKFLOW||(occurrence?.name!=='schedule'&&!isAuthorizedManualOccurrence(occurrence,servedSha))||
        occurrence?.ref!=='refs/heads/main'||occurrence.refProtected!==true||occurrence.attempt!==1||
        !/^[1-9]\d{0,15}$/.test(runId??'')||!/^\d{4}-\d{2}-\d{2}T03:00:00Z$/.test(slot??'')||
        !Number.isFinite(Date.parse(slot))||new Date(slot).toISOString().replace('.000Z','Z')!==slot||
        ![occurrence.sha,servedSha,pinnedRoot].every(s=>SHA.test(s??''))||!DIGEST.test(policyDigest??'')||typeof api!=='function')
        return refused('nightly-state-scope-unverified');
    const manual=occurrence.name!=='schedule';
    const file=`occurrence/${occurrenceKey({slot,runId,manual})}.json`;
    // A manual approval is one use. Its digest is consumed in the same commit as the claim, so the same approval
    // replayed under another run id finds it already used; a lost race writes neither.
    const approvalSha256=manual?manualApprovalDigest(occurrence):null;
    if(manual&&approvalSha256===null)return refused('nightly-state-scope-unverified');
    const used=manual?`approval/${approvalSha256}.json`:null;
    // Sam 12-17: a subset night persists its exact plan beside the claim, in the same commit, before anything launches, so
    // cleanup and the next admission judge it against that plan. The claim itself stays the unchanged v1 record. A full
    // plan writes nothing extra: the full nightly's state is byte-for-byte what it was.
    if(plan!==undefined&&(!verifyPlan(plan)||plan.run.runId!==runId||plan.run.attempt!==1||plan.run.sourceSha!==occurrence.sha||
        plan.run.servedSha!==servedSha))return refused('nightly-state-plan-unbound');
    const planFile=plan?.scope==='subset'?`plan/${file.slice('occurrence/'.length)}`:null;
    try {
        const before=await api('GET',`${API}/ref/heads/nightly-regression-state`);
        const old=before?.object?.sha;
        if (before?.ref!==REF||before.object?.type!=='commit'||!SHA.test(old??'')) return refused('nightly-state-ref-unverified');
        const cmp=await api('GET',`/repos/${REPO}/compare/${pinnedRoot}...${old}`);
        if (!['ahead','identical'].includes(cmp?.status)||cmp.behind_by!==0||cmp.base_commit?.sha!==pinnedRoot)
            return refused('nightly-state-root-mismatch');
        const parent=await api('GET',`${API}/commits/${old}`);
        const oldTree=parent?.tree?.sha;
        if (parent?.sha!==old||!SHA.test(oldTree??'')) return refused('nightly-state-head-mismatch');
        const listed=await api('GET',`${API}/trees/${oldTree}?recursive=1`);
        if (listed?.sha!==oldTree||listed.truncated!==false||!Array.isArray(listed.tree))
            return refused('nightly-state-tree-unverified');
        if (listed.tree.some(item=>item.path===file)) return refused('nightly-slot-already-claimed');
        if (used!==null&&listed.tree.some(item=>item.path===used)) return refused('nightly-approval-already-used');
        if (planFile!==null&&listed.tree.some(item=>item.path===planFile)) return refused('nightly-slot-already-claimed');
        const claim={schema:'speaksharp-nightly-claim/v1',slot,runId,attempt:1,sourceSha:occurrence.sha,servedSha,policyDigest};
        const entries=[{path:file,mode:'100644',type:'blob',content:`${JSON.stringify(claim)}\n`}];
        if (used!==null) entries.push({path:used,mode:'100644',type:'blob',content:`${JSON.stringify({
            schema:'speaksharp-nightly-approval-use/v1',approvalSha256,runId,slot})}\n`});
        if (planFile!==null) entries.push({path:planFile,mode:'100644',type:'blob',content:`${JSON.stringify(plan)}\n`});
        const tree=await api('POST',`${API}/trees`,{base_tree:oldTree,tree:entries});
        if (!SHA.test(tree?.sha??'')||tree.sha===oldTree) return refused('nightly-state-new-tree-unverified');
        const commit=await api('POST',`${API}/commits`,{message:`Reserve nightly occurrence ${slot}`,tree:tree.sha,parents:[old]});
        if (!SHA.test(commit?.sha??'')||commit.tree?.sha!==tree.sha||
            !Array.isArray(commit.parents)||commit.parents.length!==1||commit.parents[0]?.sha!==old)
            return refused('nightly-state-commit-unverified');
        await api('PATCH',`${API}/refs/heads/nightly-regression-state`,{sha:commit.sha,force:false});
        if (!(await stateRefConfirmed({api,previous:old,commit:commit.sha,wait}))) return refused('nightly-state-claim-readback-unverified');
        return {admitted:true,claim:Object.freeze(claim),stateCommit:commit.sha,planFile};
    } catch {
        // On a lost response or CAS race, never run after an unconfirmed reservation.
        return refused('nightly-state-claim-not-confirmed');
    }
}

module.exports={claimHostedNight};
