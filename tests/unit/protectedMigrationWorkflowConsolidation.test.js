// @vitest-environment node
import { projectReviewedActionPins } from '../../scripts/lib/workflowConsolidationSourceEvidence.mjs';
import {readFileSync, existsSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {runInNewContext} from 'node:vm';
import {parse} from 'yaml';
import {describe, expect, it} from 'vitest';

const active = '.github/workflows/';
const archive = 'product_release/evidence/retained/workflow-contracts/';
const reviewedPins = JSON.parse(readFileSync('.github/action-pins.json', 'utf8'));
const read = (file) => {
    const parsed = parse(readFileSync(file, 'utf8'));
    return file.startsWith('product_release/evidence/') ? projectReviewedActionPins(parsed, reviewedPins) : parsed;
};
const carrier = read(active + 'apply-exact-allowlisted-migration.yml');
const oldWebhook = read(archive + 'apply-webhook-db-prerequisite.yml');
const oldPostflight = read(archive + 'postflight-only-1314.yml');
const oldRetention = read(archive + 'three-session-retention-proof.yml');
const modes = {
    'apply-selected-migration': 'apply-one-allowlisted-migration',
    'apply-legacy-webhook-prerequisite': 'apply-exact-webhook-prerequisite',
    'postflight-1314': 'postflight-only',
    'retention-proof-1306': 'three-session-retention-proof',
};
const isWrite = mode => mode !== 'postflight-1314';
const sha = 'e'.repeat(40);
const phrases = {
    'apply-selected-migration': 'core exact phrase verified by original downstream gate',
    'apply-legacy-webhook-prerequisite': 'APPLY 20260812002000 AT ' + sha,
    'postflight-1314': 'POSTFLIGHT 20260819120000_complete_session_v2_atomic_retention_1314.sql AT ' + sha,
    'retention-proof-1306': 'AUTHORIZE #1306 THREE-SESSION PRODUCTION PROOF AT ' + sha + ' WITH RUN-OWNED SYNTHETIC DATA AND MANDATORY ZERO-RESIDUE CLEANUP',
};
const body = job => Object.fromEntries(Object.entries(job).filter(([key]) => key !== 'if' && key !== 'needs'));
const condition = (text, context) => runInNewContext(
    text.slice(3, -2).replace(/needs\.([\w-]+)\./g, 'needs["$1"].'), context, {timeout:100}
);
const runLocal = (script, vars) => spawnSync('bash', ['-c', script], {
    env: {PATH:'/usr/bin:/bin', ...vars}, encoding:'utf8', timeout:3000,
});

describe('one protected migration carrier: manual only and no fallback authority', () => {
    it('uses the same production concurrency and archived recipes, with no extra credentials', () => {
        expect(Object.keys(carrier.on)).toEqual(['workflow_dispatch']);
        const inputs = carrier.on.workflow_dispatch.inputs;
        expect(inputs.operation).toMatchObject({required:true, default:'select-explicit-operation'});
        expect(inputs.deploy_production).toMatchObject({type:'boolean',default:false});
        expect(carrier.env).toBeUndefined();
        // Since archived, one more read: every production change first checks that no earlier frontend upload is unproven.
        expect(carrier.permissions).toEqual({...oldWebhook.permissions, deployments:'read'});
        expect(carrier.permissions).toEqual({...oldPostflight.permissions, deployments:'read'});
        for (const wf of [oldWebhook, oldPostflight, oldRetention, read(active+'deploy-supabase-migrations.yml')]) {
            expect(carrier.concurrency).toEqual(wf.concurrency);
        }
        expect(carrier.concurrency).toEqual({group:'production-database-migrations','cancel-in-progress':false});
        expect(read(active+'migrations-preflight.yml').name).toBe('Migrations Preflight (read-only)');
        for (const path of ['apply-webhook-db-prerequisite.yml','postflight-only-1314.yml','three-session-retention-proof.yml']) expect(existsSync(active+path)).toBe(false);
        expect(carrier.jobs['exact-operation-admission'].permissions).toEqual({contents:'read'});
        expect(carrier.jobs['exact-operation-admission'].environment).toBeUndefined();
        expect(JSON.stringify(carrier.jobs['exact-operation-admission'])).not.toContain('secrets.');
        expect(body(carrier.jobs['production-policy'])).toEqual(body(oldWebhook.jobs['production-policy']));
        expect(body(carrier.jobs['apply-exact-webhook-prerequisite'])).toEqual(body(oldWebhook.jobs['apply-exact-webhook-prerequisite']));
        const post = body(oldPostflight.jobs['postflight-only']);
        expect(body(carrier.jobs['postflight-only'])).toEqual({...post,env:{...oldPostflight.env,...post.env}});
        const ret = JSON.parse(JSON.stringify(body(oldRetention.jobs['three-session-retention-proof'])).replaceAll('inputs.expect_sha','inputs.expected_head_sha'));
        expect(body(carrier.jobs['three-session-retention-proof'])).toEqual({...ret,permissions:oldRetention.permissions});
        expect(Object.values(modes).map(id=>carrier.jobs[id].environment)).toEqual(Array(4).fill('production-db'));
    });

    function admit(mode, override={}) {
        return runLocal(carrier.jobs['exact-operation-admission'].steps[0].run, {
            GITHUB_REF:'refs/heads/main', GITHUB_SHA:sha, EXPECTED_SHA:sha,
            OPERATION:mode, CONFIRM:phrases[mode], MUTATION_AUTHORIZED:String(isWrite(mode)),
            TARGET_VERSION:'20261208010000', ...override,
        }).status;
    }

    it.each(Object.keys(modes))('%s selects only its matching authorized job', mode => {
        expect(admit(mode)).toBe(0);
        for (const override of [
            {GITHUB_REF:'refs/heads/topic'}, {GITHUB_SHA:'a'.repeat(40)}, {EXPECTED_SHA:''},
            {MUTATION_AUTHORIZED:String(!isWrite(mode))},
            ...(mode === 'apply-selected-migration' ? [{TARGET_VERSION:''}] : [{CONFIRM:''},{CONFIRM:'wrong authorization'}]),
        ]) expect(admit(mode,override)).not.toBe(0);
        const context = {inputs:{operation:mode,deploy_production:isWrite(mode)},needs:{'production-policy':{outputs:{allowed:'true'}}}};
        const selected=Object.values(modes).filter(id=>condition(carrier.jobs[id].if,context));
        expect(selected).toEqual([modes[mode]]);
        for (const id of selected) expect(carrier.jobs[id].needs).toBe(mode.startsWith('apply-')?'production-policy':'exact-operation-admission');
    });

    it.each(['', 'select-explicit-operation', 'not-a-mode'])('missing/invalid selector %s refuses every protected job', mode => {
        expect(admit(mode)).not.toBe(0);
        const context={inputs:{operation:mode,deploy_production:true},needs:{'production-policy':{outputs:{allowed:'true'}}}};
        expect(Object.values(modes).filter(id=>condition(carrier.jobs[id].if,context))).toEqual([]);
    });

    it.each(['apply-one-allowlisted-migration','apply-exact-webhook-prerequisite','postflight-only'])('%s keeps exact, fail-closed concurrent operation detection', id => {
        const step = carrier.jobs[id].steps.find(value => value.run?.includes('for status in in_progress queued waiting pending requested; do'));
        const guard = step.run.match(/for status in in_progress[\s\S]*?\n\s*done/)?.[0];
        expect(guard).toBeDefined();
        // Execute only the original overlap decision with a local mock that cannot contact GitHub.
        const check = (otherName, runId='17', status='waiting', failure=false) => runLocal(
            'set -euo pipefail\ngh() { case "$2" in *status="$TEST_STATUS"*) if [ "$TEST_FAILURE" = true ]; then return 2; fi; printf "%s\\n" "$TEST_JSON";; *) printf "%s\\n" "$EMPTY_JSON";; esac; }\n'+guard,
            {GITHUB_RUN_ID:'42',GITHUB_REPOSITORY:'example/test',TEST_STATUS:status,TEST_FAILURE:String(failure),
                EMPTY_JSON:'{"workflow_runs":[]}', TEST_JSON:JSON.stringify({workflow_runs:[{id:Number(runId),name:otherName}]})}
        ).status;
        expect(check('Apply one allowlisted migration (exact)')).not.toBe(0);
        expect(check('Deploy Supabase','17','queued')).not.toBe(0);
        expect(check('Migrations Preflight (read-only)','17','in_progress')).not.toBe(0);
        expect(check('Migrations Preflight (read-only)','17','waiting',true)).not.toBe(0);
        expect(check('Migrations Preflight (read-only)','42')).toBe(0);
        expect(check('Unrelated test workflow')).toBe(0);
    });
});
