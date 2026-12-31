import { projectReviewedActionPins } from '../../scripts/lib/workflowConsolidationSourceEvidence.mjs';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { CANDIDATES } from '../../frontend/src/services/transcription/candidateRegistry';

const reviewedPins = JSON.parse(readFileSync('.github/action-pins.json', 'utf8'));
const read = (path) => {
    const parsed = parse(readFileSync(path, 'utf8'));
    return path.startsWith('product_release/evidence/') ? projectReviewedActionPins(parsed, reviewedPins) : parsed;
};
const rc = read('.github/workflows/specialized-release-proofs.yml');
const admission = rc.jobs['specialized-proof-admission'];
const sha = 'a'.repeat(40);
// The exact-site evidence a passing cache receipt must carry, derived here from the same config, registry and shipped bytes.
const configuredCandidate = JSON.parse(readFileSync('frontend/src/config/private-stt.config.json', 'utf8')).candidate;
const servedFrom = CANDIDATES[configuredCandidate].assets.servedFrom;
const verifiedFiles = CANDIDATES[configuredCandidate].execution.cacheFiles
    .map((file) => ({ path: `${servedFrom}/${file}`, sha256: createHash('sha256').update(readFileSync(`frontend/public${servedFrom}/${file}`)).digest('hex') }))
    .sort((a, b) => (a.path < b.path ? -1 : 1));
const exactSite = () => ({
    candidate: configuredCandidate,
    cold: { ok: true, mode: 'cold', bytes: 'network-response', required: verifiedFiles.length, fetchedVerified: structuredClone(verifiedFiles), cachedVerified: [], modelRequests: 9, violations: [] },
    warm: { ok: true, mode: 'warm', bytes: 'cache-storage', required: verifiedFiles.length, fetchedVerified: [], cachedVerified: structuredClone(verifiedFiles), modelRequests: 1, violations: [] },
    offSiteControl: { pageOk: true, workerOk: true, paths: ['/page/whisper-base.en/config.json', '/worker/whisper-base.en/onnx/encoder_model_quantized.onnx'] },
});

describe('specialized release proofs consolidated without running on ordinary CI', () => {
    it('retains exact legacy proof steps and replies, with explicit isolated dispatch gates', () => {
        expect(Object.keys(rc.on)).toEqual(['workflow_dispatch']);
        expect(Object.keys(rc.on.workflow_dispatch.inputs).length).toBeLessThanOrEqual(25);
        expect(rc.on.workflow_dispatch.inputs.gate.default).toBe('select-proof');
        expect(rc.on.workflow_dispatch.inputs.skip_existing_account_smoke).toMatchObject({ type: 'boolean', default: false });
        expect(rc.on.workflow_dispatch.inputs.gate.options).toContain('private-recording-proof');
        expect(rc.on.workflow_dispatch.inputs.gate.options).toContain('live-release-matrix');
        expect(admission.if).toBeUndefined();
        expect(rc.permissions).toEqual({ contents: 'read' });
        expect(admission.permissions ?? rc.permissions).toEqual({ contents: 'read' });
        expect(read('.github/workflows/rc-gates.yml').jobs['specialized-proof-admission']).toBeUndefined();
        const privateProof = rc.jobs['private-benchmark-proof'];
        expect(privateProof.if).toBe("${{ inputs.gate == 'private-benchmark-proof' }}");
        expect(privateProof.needs).toBe('specialized-proof-admission');
        expect(privateProof.environment).toBe('trusted-main-credentials');
        const runner = privateProof.steps.at(-1);
        expect(Object.keys(runner.env).sort()).toEqual(['BASE_URL', 'EXPECT_RELEASE_SHA', 'LIVE_TEST_EMAIL_DOMAIN',
            'PRIVATE_BENCHMARK_WRITES_ACK', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_URL', 'VITE_SKIP_MSW', 'VITE_USE_LIVE_DB']);
        expect(runner.run).toContain('playwright test tests/live/private-cache.live.spec.ts tests/live/private-longform-timing.live.spec.ts');
        expect(runner.run).toContain('--config=playwright.deployed-live.config.ts --project=deployed-live-chromium --workers=1 --retries=0');
        const dir = mkdtempSync(path.join(os.tmpdir(), 'private-receipt-contract-'));
        try {
            const report = path.join(dir, 'report.json');
            const source = runner.run.split("<<'PRIVATE_RECEIPT'\n")[1].split('\nPRIVATE_RECEIPT')[0];
            const fromReceipt = (file, title, line) => ({ file, title, ok:true, tests:[{
                projectName:'deployed-live-chromium', expectedStatus:'passed', status:'expected',
                results:[{status:'passed', retry:0, stdout:[{text:'RUN_OWNED_CLEANUP cleanup_verified residue=0 tables_verified=12\n'}, {text:line}]}],
            }] });
            const cache = 'LIVE_PRIVATE_CACHE_EVIDENCE ' + JSON.stringify({release:sha,models:[{cachePersisted:true,
                secondStartReadyWithoutDownloadPrompt:true,warmModelRequests:0,coldPersistedPrivateTakeWithWords:true,warmPersistedPrivateTakeWithWords:true,
                exactSite:exactSite()}],
                redactionProbe:'MUST_NOT_PRINT'});
            const longform = 'PRIVATE_LONGFORM_TIMING_EVIDENCE ' + JSON.stringify({release:sha,fixture:'washington_01',fixtureSeconds:65.81,
                scoringTrack:'track_a',coverage:{verdict:'PASS',ordered:true,openingMatches:1,middleMatches:1,tailMatches:1},finalizeDecodeMs:5,wer:0});
            const fixtures = {
                errors:[],stats:{expected:2,unexpected:0,flaky:0,skipped:0},suites:[{ specs:[
                    fromReceipt('live/private-cache.live.spec.ts','Configured Private model records after reload without a model network request',cache),
                    fromReceipt('live/private-longform-timing.live.spec.ts','captures __PRIVATE_TIMING__ on washington_01 65.8s speech',longform),
                ] }],
            };
            const execute = (data, browserExit = '0') => {
                writeFileSync(report, JSON.stringify(data));
                return spawnSync(process.execPath, ['--experimental-strip-types','--input-type=module','-',report,sha,browserExit], {input:source,encoding:'utf8'});
            };
            const good = execute(fixtures);
            expect(good.status).toBe(0);
            expect(good.stdout).toContain('PRIVATE_BENCHMARK_QUALIFIED ');
            expect(good.stdout + good.stderr).not.toContain('MUST_NOT_PRINT');
            expect(good.stdout).toContain(`"exactSiteModelFiles":${verifiedFiles.length},"exactSiteBytes":"cold-network-and-warm-cache"`);
            // Exact-site model loading is required and verified independently of the receipt's own verdict: a missing
            // receipt, an OK status over incomplete, unreadable, wrong-candidate or wrong-byte evidence, a warm result
            // that is only key presence, or an off-site control not seen from both page and worker is never qualified.
            const exactSiteVariant = (edit) => {
                const variant = structuredClone(fixtures);
                const line = variant.suites[0].specs[0].tests[0].results[0].stdout[1];
                const receipt = JSON.parse(line.text.slice('LIVE_PRIVATE_CACHE_EVIDENCE '.length));
                edit(receipt.models[0]);
                line.text = 'LIVE_PRIVATE_CACHE_EVIDENCE ' + JSON.stringify(receipt);
                return execute(variant);
            };
            for (const edit of [
                (m) => { delete m.exactSite; },
                (m) => { m.exactSite.candidate = 'v4:base:q4'; },
                (m) => { m.exactSite.cold.ok = false; },
                (m) => { m.exactSite.warm.ok = false; },
                (m) => { m.exactSite.cold.violations = [{ code: 'off-site-model-asset' }]; },
                (m) => { delete m.exactSite.warm.violations; },
                (m) => { m.exactSite.cold.fetchedVerified.pop(); },
                (m) => { m.exactSite.warm.cachedVerified.pop(); },
                (m) => { m.exactSite.cold.fetchedVerified[0].sha256 = 'unreadable'; },
                (m) => { m.exactSite.warm.cachedVerified[1].sha256 = '0'.repeat(64); },
                (m) => { m.exactSite.cold.fetchedVerified.push({ path: `${servedFrom}/extra.onnx`, sha256: '0'.repeat(64) }); },
                (m) => { m.exactSite.cold.fetchedVerified[0].extra = true; },
                (m) => { m.exactSite.cold.fetchedVerified.reverse(); },
                (m) => { m.exactSite.cold.required = 0; m.exactSite.cold.fetchedVerified = []; m.exactSite.warm.required = 0; m.exactSite.warm.cachedVerified = []; },
                (m) => { m.exactSite.warm.bytes = 'network-response'; },
                (m) => { m.exactSite.warm.cachedVerified = []; m.exactSite.warm.fetchedVerified = structuredClone(verifiedFiles); },
                (m) => { m.exactSite.cold.mode = 'warm'; },
                (m) => { m.exactSite.offSiteControl.workerOk = false; },
                (m) => { m.exactSite.offSiteControl.paths = m.exactSite.offSiteControl.paths.slice(0, 1); },
            ]) {
                const refused = exactSiteVariant(edit);
                expect(refused.status).toBe(1);
                expect(refused.stdout).not.toContain('PRIVATE_BENCHMARK_QUALIFIED');
            }
            const timeout = structuredClone(fixtures);
            timeout.suites[0].specs[0].tests[0].results[0].status = 'timedOut';
            expect(execute(timeout, '1').stderr).toContain('failed: timeout');
            timeout.suites[0].specs[0].tests[0].results[0].stdout.shift();
            expect(execute(timeout, '1').stderr).toContain('failed: timeout-and-cleanup-unproven');
            const residue = structuredClone(fixtures);
            residue.suites[0].specs[0].tests[0].results[0].stdout.shift();
            expect(execute(residue, '1').stderr).toContain('failed: cleanup-unproven');
            expect(execute(fixtures, '1').stderr).toContain('failed: execution-failed');
            const failed = structuredClone(fixtures);
            const [cacheSpec, longformSpec] = failed.suites[0].specs;
            const [cacheTest] = cacheSpec.tests;
            const [cacheResult] = cacheTest.results;
            const [longformResult] = longformSpec.tests[0].results;
            // The real Playwright 1.57 JSON shape (run 50674045781): `errors[0].message` is formatted with a snippet and
            // stack; the raw structured `error.message` is the bare message.
            const setFailure = (result, message) => {
                result.status = 'failed';
                result.errors = [{message: message + '\n\n  1 | MUST_NOT_PRINT\n    at MUST_NOT_PRINT'}];
                result.error = {message, stack:'MUST_NOT_PRINT', snippet:'MUST_NOT_PRINT'};
            };
            setFailure(cacheResult, 'Error: FAIL private benchmark: cache/cold-save');
            setFailure(longformResult, 'FAIL private benchmark: longform/coverage');
            const known = execute(failed, '1');
            expect(known.status).toBe(1);
            expect(known.stderr).toContain('PRIVATE_BENCHMARK_DIAGNOSTIC cache cold-save');
            expect(known.stderr).toContain('PRIVATE_BENCHMARK_DIAGNOSTIC longform coverage');
            expect(known.stderr).toContain('PRIVATE_BENCHMARK_RECORDED 2/2');
            expect(known.stdout + known.stderr).not.toContain('MUST_NOT_PRINT');
            for (const bad of ['FAIL private benchmark: longform/coverage', 'FAIL private benchmark: cache/unknown', 'FAIL private benchmark: cache/cold-save MUST_NOT_PRINT', 'FAIL private benchmark: cache/cold-save\nMUST_NOT_PRINT']) {
                setFailure(cacheResult, bad);
                const result = execute(failed, '1');
                expect(result.stderr).toContain('PRIVATE_BENCHMARK_DIAGNOSTIC cache unknown');
                expect(result.stdout + result.stderr).not.toContain('MUST_NOT_PRINT');
            }
            // #2262 review items 2–3: a settled model start failure is a FAIL stage; unsettled setup and a missing cold witness
            // are named HOLD codes. Each is reported by its fixed code only.
            for (const [message, line] of [['FAIL private benchmark: cache/model-start-failed', 'cache model-start-failed'],
                ['FAIL private benchmark: longform/model-start-failed', 'cache unknown'],
                ['HOLD private benchmark: setup-deadline', 'cache setup-deadline'], ['HOLD private benchmark: setup-unobserved', 'cache setup-unobserved'],
                ['HOLD private benchmark: setup-ambiguous', 'cache setup-ambiguous'], ['HOLD private benchmark: cold-unproven', 'cache cold-unproven'],
                ['HOLD private benchmark: setup-PLANTED', 'cache unknown']]) {
                setFailure(cacheResult, message);
                const result = execute(failed, '1');
                expect(result.stderr).toContain('PRIVATE_BENCHMARK_DIAGNOSTIC ' + line);
                expect(result.stdout + result.stderr).not.toContain('MUST_NOT_PRINT');
            }
            // #2272 item 3: the warm take reports which of its own steps ended the proof, by fixed code only. The retired
            // coarse `warm-save`, a warm step under the wrong proof, and any other text stay `unknown`.
            for (const [message, line] of [['FAIL private benchmark: cache/warm-start', 'cache warm-start'],
                ['FAIL private benchmark: cache/warm-recording', 'cache warm-recording'], ['FAIL private benchmark: cache/warm-stop', 'cache warm-stop'],
                ['FAIL private benchmark: cache/warm-readback', 'cache warm-readback'], ['FAIL private benchmark: cache/warm-save', 'cache unknown'],
                ['FAIL private benchmark: longform/warm-start', 'cache unknown'], ['FAIL private benchmark: cache/warm-readback MUST_NOT_PRINT', 'cache unknown']]) {
                setFailure(cacheResult, message);
                const result = execute(failed, '1');
                expect(result.stderr).toContain('PRIVATE_BENCHMARK_DIAGNOSTIC ' + line);
                expect(result.stdout + result.stderr).not.toContain('MUST_NOT_PRINT');
            }
            // #2272: after a warm-stage failure, the spec's one content-free warm observation is surfaced exactly; any
            // malformed, duplicated, missing or extended line reads `unknown`, and it never appears for a non-warm stage.
            const cacheStdout = structuredClone(cacheResult.stdout);
            const withWarmNotes = (...notes) => { cacheResult.stdout = [...structuredClone(cacheStdout), ...notes.map(text => ({ text: text + '\n' }))]; };
            setFailure(cacheResult, 'FAIL private benchmark: cache/warm-start');
            for (const [notes, line] of [[['PRIVATE_WARM_OBSERVATION attempted=3 readiness=download-required'], 'attempted=3 readiness=download-required'],
                [['PRIVATE_WARM_OBSERVATION attempted=0 readiness=ready'], 'attempted=0 readiness=ready'],
                [['PRIVATE_WARM_OBSERVATION attempted=unknown readiness=missing'], 'attempted=unknown readiness=missing'],
                [[], 'unknown'], [['PRIVATE_WARM_OBSERVATION attempted=1 readiness=ready', 'PRIVATE_WARM_OBSERVATION attempted=2 readiness=ready'], 'unknown'],
                [['PRIVATE_WARM_OBSERVATION attempted=1 readiness=ready MUST_NOT_PRINT'], 'unknown'], [['PRIVATE_WARM_OBSERVATION attempted=1000 readiness=ready'], 'unknown'],
                [['PRIVATE_WARM_OBSERVATION attempted=01 readiness=ready'], 'unknown'], [['PRIVATE_WARM_OBSERVATION attempted=1 readiness=MUST_NOT_PRINT'], 'unknown'],
                [['PRIVATE_WARM_OBSERVATION attempted=/models/MUST_NOT_PRINT readiness=ready'], 'unknown']]) {
                withWarmNotes(...notes);
                const result = execute(failed, '1');
                expect(result.stderr).toContain('PRIVATE_BENCHMARK_DIAGNOSTIC cache warm-start');
                expect(result.stderr).toContain('PRIVATE_BENCHMARK_WARM_OBSERVATION ' + line + '\n');
                expect(result.stdout + result.stderr).not.toContain('MUST_NOT_PRINT');
            }
            // Report-only cached-Start capture: surfaced exactly when it is one closed line; anything else reads `unknown`. It
            // never changes the verdict (still execution-failed, exit 1) and never prints outside a warm-stage failure.
            const ok = 'PRIVATE_WARM_START_OBSERVATION probe=ok control=start enabled=no notice=gate enabled_after=8to20s pressed=yes press_to_fail=lt8s recording=no';
            for (const [notes, line] of [[[ok], ok.slice('PRIVATE_WARM_START_OBSERVATION '.length)],
                [['PRIVATE_WARM_START_OBSERVATION probe=unavailable control=recording enabled=none notice=none enabled_after=unavailable pressed=no press_to_fail=unavailable recording=yes'],
                    'probe=unavailable control=recording enabled=none notice=none enabled_after=unavailable pressed=no press_to_fail=unavailable recording=yes'],
                [[], 'unknown'], [[ok, ok], 'unknown'], [[ok + ' MUST_NOT_PRINT'], 'unknown'],
                [[ok.replace('control=start', 'control=MUST_NOT_PRINT')], 'unknown'],
                [[ok.replace('enabled_after=8to20s', 'enabled_after=12345')], 'unknown'],
                [['PRIVATE_WARM_START_OBSERVATION control=start enabled=no notice=gate enabled_after=8to20s recording=no'], 'unknown']]) {
                withWarmNotes('PRIVATE_WARM_OBSERVATION attempted=0 readiness=ready', ...notes);
                const result = execute(failed, '1');
                expect(result.stderr).toContain('PRIVATE_BENCHMARK_WARM_START ' + line + '\n');
                expect(result.stderr).toContain('Private benchmark receipt qualification failed: execution-failed');
                expect(result.status).not.toBe(0);
                expect(result.stdout + result.stderr).not.toContain('MUST_NOT_PRINT');
            }
            setFailure(cacheResult, 'FAIL private benchmark: cache/cold-save');
            withWarmNotes('PRIVATE_WARM_OBSERVATION attempted=3 readiness=ready', ok);
            expect(execute(failed, '1').stderr).not.toContain('PRIVATE_BENCHMARK_WARM_OBSERVATION');
            expect(execute(failed, '1').stderr).not.toContain('PRIVATE_BENCHMARK_WARM_START');
            cacheResult.stdout = cacheStdout;
            setFailure(longformResult, 'FAIL private benchmark: longform/model-start-failed');
            expect(execute(failed, '1').stderr).toContain('PRIVATE_BENCHMARK_DIAGNOSTIC longform model-start-failed');
            setFailure(longformResult, 'FAIL private benchmark: longform/coverage');
            // A coded raw error stays unknown when the raw error is missing or more than one error was recorded.
            const coded = 'Error: FAIL private benchmark: cache/cold-save';
            for (const shape of [(r) => { delete r.error; }, (r) => { r.error = {stack:'MUST_NOT_PRINT'}; },
                (r) => { r.errors.push({message: coded}); }, (r) => { r.errors = []; }]) {
                setFailure(cacheResult, coded);
                shape(cacheResult);
                const result = execute(failed, '1');
                expect(result.stderr).toContain('PRIVATE_BENCHMARK_DIAGNOSTIC cache unknown');
                expect(result.stdout + result.stderr).not.toContain('MUST_NOT_PRINT');
            }
            for (const stage of ['origin', 'release', 'test-mode', 'mock-flag', 'unreadable']) {
                setFailure(longformResult, `Error: HOLD private benchmark: final-surface-${stage}`);
                const result = execute(failed, '1');
                expect(result.status).toBe(1);
                expect(result.stderr).toContain(`PRIVATE_BENCHMARK_DIAGNOSTIC longform final-surface-${stage}`);
                expect(result.stdout + result.stderr).not.toContain('PRIVATE_BENCHMARK_QUALIFIED');
                expect(result.stdout + result.stderr).not.toContain('MUST_NOT_PRINT');
            }
            setFailure(longformResult, 'HOLD private benchmark: final-surface-origin PLANTED');
            expect(execute(failed, '1').stderr).toContain('PRIVATE_BENCHMARK_DIAGNOSTIC longform unknown');
            expect(execute(failed, '1').stderr).not.toContain('PLANTED');
            setFailure(cacheResult, coded);
            cacheTest.projectName = 'other';
            expect(execute(failed, '1').stderr).not.toContain('PRIVATE_BENCHMARK_DIAGNOSTIC cache');
            cacheTest.projectName = 'deployed-live-chromium';
            failed.suites[0].specs.push(structuredClone(cacheSpec));
            expect(execute(failed, '1').stderr).not.toContain('PRIVATE_BENCHMARK_DIAGNOSTIC cache');
            failed.suites[0].specs.pop();
            cacheTest.results = [];
            expect(execute(failed, '1').stderr).toContain('PRIVATE_BENCHMARK_RECORDED 1/2');
            for (const mutate of [
                x => { x.stats.skipped = 1; },
                x => { x.suites[0].specs[0].tests[0].results[0].stdout[1].text = cache.replace('"warmPersistedPrivateTakeWithWords":true','"warmPersistedPrivateTakeWithWords":false'); }, x => { x.suites[0].specs.pop(); },
                x => { x.suites[0].specs[0].tests[0].results[0].retry = 1; },
                x => { x.suites[0].specs[0].tests[0].results[0].stdout.shift(); },
                x => { x.suites[0].specs[0].tests[0].results[0].stdout.push({text:cache}); },
                x => { x.suites[0].specs[0].tests[0].results[0].stdout[1].text = cache.replace('"warmModelRequests":0','"warmModelRequests":1'); },
                x => { x.suites[0].specs[1].tests[0].results[0].stdout[1].text = longform.replaceAll(sha,'b'.repeat(40)); },
                x => { x.suites[0].specs[1].tests[0].results[0].stdout[1].text = longform.replace('"tailMatches":1','"tailMatches":0'); },
            ]) {
                const variant = structuredClone(fixtures); mutate(variant);
                const refused = execute(variant);
                expect(refused.status).toBe(1);
                expect(refused.stdout).not.toContain('PRIVATE_BENCHMARK_QUALIFIED');
                expect(refused.stdout + refused.stderr).not.toContain('MUST_NOT_PRINT');
            }
        } finally { rmSync(dir, { recursive: true, force: true }); }
        for (const mode of ['private-recording-proof', 'live-release-matrix', 'service-level-evidence']) {
            expect(existsSync('.github/workflows/' + mode + '.yml')).toBe(false);
            const original = read('product_release/evidence/retained/workflow-contracts/' + mode + '.yml');
            for (const [id, source] of Object.entries(original.jobs)) {
                const { if: oldGuard, 'runs-on': oldRunner, permissions: oldPermissions, ...oldJob } = source;
                // Intentionally project only the historical nonsecret price-ID binding onto the
                // owner-selected repository variable. Keep all other retained proof fields exact.
                if (id === 'service-level-evidence') {
                    const snapshot = oldJob.steps.find(step => step.name === 'Collect ops health snapshot');
                    if (snapshot?.env?.STRIPE_PRO_PRICE_ID !== '${{ secrets.STRIPE_LIVE_PRO_PRICE_ID }}') {
                        throw new Error('Historical service-level price binding differs from reviewed input');
                    }
                    snapshot.env.STRIPE_PRO_PRICE_ID = '${{ vars.STRIPE_LIVE_PRICE_ID }}';
                }
                const { if: guard, needs, permissions, concurrency, ...activeJob } = structuredClone(rc.jobs[id]);
                // R8: the one step a dispatch may leave out is the shared-account smoke, and only when asked.
                const optional = activeJob.steps.filter((step) => 'FREE_TEST_EMAIL' in (step.env ?? {}) && id === 'private-recording-proof');
                for (const step of optional) {
                    expect(step.if).toBe('${{ !inputs.skip_existing_account_smoke }}');
                    delete step.if;
                }
                expect(optional).toHaveLength(id === 'private-recording-proof' ? 1 : 0);
                // Added since: when main carried its tests from the pull request, say how to get metrics made on this SHA.
                const added = /# Main may have carried its test evidence[\s\S]*?\nfi\n\n/;
                const fetchStep = activeJob.steps.find((step) => step.name === 'Fetch software quality evidence from CI');
                expect(added.test(fetchStep?.run)).toBe(id === 'service-level-evidence');
                if (fetchStep) fetchStep.run = fetchStep.run.replace(added, '');
                expect(activeJob).toEqual({ ...oldJob, 'runs-on': id === 'live-stripe-price-audit' ? oldRunner : 'ubuntu-24.04',
                    // R8: three takes on one new account, with time left to delete it.
                    ...(id === 'private-recording-proof' ? { 'timeout-minutes': 40 } : {}) });
                expect(needs).toBe('specialized-proof-admission');
                expect(permissions ?? rc.permissions).toEqual(oldPermissions ?? original.permissions);
                const condition = oldGuard ? " && (" + oldGuard.slice(4, -3) + ")" : '';
                expect(guard).toBe("${{ inputs.gate == '" + mode + "'" + condition + " }}");
                const serialization = ['private-recording-proof', 'service-level-evidence'].includes(id) ? original.concurrency : undefined;
                // R8: a second dispatch waits, because cancelling a running proof would leave its temporary account behind.
                expect(concurrency).toEqual(id === 'private-recording-proof' ? { ...serialization, 'cancel-in-progress': false } : serialization);
            }
        }
    });

    it.each([
        ['admits exact trusted main', 'refs/heads/main', sha, sha, 'https://speaksharp-public.vercel.app/', 0],
        ['rejects a different release SHA', 'refs/heads/main', sha, 'b'.repeat(40), 'https://speaksharp-public.vercel.app/', 1],
        ['rejects a non-main ref', 'refs/heads/topic', sha, sha, 'https://speaksharp-public.vercel.app/', 1],
        ['rejects a different origin', 'refs/heads/main', sha, sha, 'https://example.test/', 1],
    ])('%s before the live jobs', (_scenario, ref, actual, expected, url, exit) => {
        expect(JSON.stringify(admission)).not.toContain('secrets.');
        const run = spawnSync('bash', ['-c', admission.steps[0].run], {
            env: { PATH: '/usr/bin:/bin', SELECTED_PROOF: 'private-recording-proof', GITHUB_REF: ref, GITHUB_SHA: actual, EXPECTED_RELEASE_SHA: expected, REQUESTED_BASE_URL: url },
            encoding: 'utf8',
        });
        expect(run.status).toBe(exit);
        for (const [overrides, status] of [[{}, exit], [{GITHUB_RUN_ATTEMPT:'2'},1],
            [{PRIVATE_BENCHMARK_WRITES_ACK:'wrong'},1], [{GITHUB_EVENT_NAME:'push'},1]]) {
            const privateRun = spawnSync('bash',['-c',admission.steps[0].run],{env:{
                PATH:'/usr/bin:/bin',SELECTED_PROOF:'private-benchmark-proof',GITHUB_REF:ref,GITHUB_SHA:actual,
                EXPECTED_RELEASE_SHA:expected,REQUESTED_BASE_URL:url,GITHUB_RUN_ATTEMPT:'1',GITHUB_EVENT_NAME:'workflow_dispatch',
                PRIVATE_BENCHMARK_WRITES_ACK:'PRIVATE-BENCHMARK-RUN-OWNED@'+expected,...overrides,
            },encoding:'utf8'});
            expect(privateRun.status).toBe(status);
        }

        expect(admission.steps.at(-1).run).toBe('node scripts/production-release-policy.mjs served');
        const refused = spawnSync('bash', ['-c', admission.steps[0].run], {
            env: { PATH: '/usr/bin:/bin', SELECTED_PROOF: 'select-proof', GITHUB_REF: 'refs/heads/main',
                GITHUB_SHA: sha, EXPECTED_RELEASE_SHA: sha, REQUESTED_BASE_URL: 'https://speaksharp-public.vercel.app/' },
            encoding: 'utf8',
        });
        expect(refused.status).toBe(1);
        expect(refused.stdout).toContain('Select one exact-release proof.');

    });
});

describe('Private benchmark stage codes stay identical in the proof and its qualifier', () => {
    it('the workflow matches exactly the stage codes the proof fixture can emit (#2272 item 3)', () => {
        const stagesIn = (file, pattern) => {
            const found = pattern.exec(readFileSync(file, 'utf8'))?.[1];
            if (!found) throw new Error(file + ': stage list not found');
            return JSON.parse(found);
        };
        const proof = stagesIn('tests/helpers/longformCredentials.ts', /const PROOF_STAGES = (\{.*?\}) as const;/);
        const qualifier = stagesIn('.github/workflows/specialized-release-proofs.yml', /const proofStages = (\{.*?\});/);
        expect(qualifier).toEqual(proof);
        expect(proof.cache).toEqual(expect.arrayContaining(['warm-start', 'warm-recording', 'warm-stop', 'warm-readback']));
        expect(proof.cache).not.toContain('warm-save');
    });
});
