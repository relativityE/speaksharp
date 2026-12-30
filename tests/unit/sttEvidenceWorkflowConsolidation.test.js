import { projectReviewedActionPins } from '../../scripts/lib/workflowConsolidationSourceEvidence.mjs';
import { readFileSync, existsSync } from 'node:fs';
import { parse } from 'yaml';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
    LANE_PATHS, SHARED_SCOPE_PATHS, selectedLanes, selectPaths
} from '../../scripts/stt-evidence-workflow-scope.mjs';

const live = '.github/workflows/';
const archived = 'product_release/evidence/stt/retained-contracts/workflows/';
const names = { corpus: 'stt-corpus-lane.yml', worker: 'stt-runtime-evidence.yml' };
const reviewedPins = JSON.parse(readFileSync('.github/action-pins.json', 'utf8'));
const read = (file) => {
    const parsed = parse(readFileSync(file, 'utf8'));
    return file.startsWith('product_release/evidence/') ? projectReviewedActionPins(parsed, reviewedPins) : parsed;
};
const workflow = read(live + 'stt-evidence.yml');
const both = { corpus: true, worker: true };
const onlyCorpus = { corpus: true, worker: false };
const onlyWorker = { corpus: false, worker: true };
const prs = { EVENT: 'pull_request', BASE_SHA: 'a'.repeat(40), HEAD_SHA: 'b'.repeat(40) };
const order = (paths) => [...paths].sort();

describe('Private v2 STT evidence consolidation', () => {
    it('preserves all lane steps and check/artifact names; only the dedicated selector dependency is new', () => {
        expect(Object.keys(workflow.jobs).sort()).toEqual(['corpus-lane', 'generate', 'private-v2-production-worker', 'scope']);
        expect(workflow.permissions).toEqual({ contents: 'read' });
        for (const [lane, name] of Object.entries(names)) {
            expect(existsSync(live + name)).toBe(false);
            const original = read(archived + name);
            const [id] = Object.keys(original.jobs);
            const { if: guard, needs, ...body } = workflow.jobs[id];
            expect(needs).toBe('scope');
            expect(guard).toContain("!cancelled() && (needs.scope.result != 'success' || needs.scope.outputs." + lane + " != 'false')");
            expect(body).toEqual(original.jobs[id]);
            expect(workflow.env).toEqual(original.env);
            expect(workflow.permissions).toEqual(original.permissions);
        }
    });

    // Deleted with the retired Whisper large v2 tokenizer it described; no lane reads it.
    const retired = 'frontend/public/models/manifest.json';
    it('preserves both original PR path sets and runs both on changes to consolidation itself', () => {
        for (const [lane, name] of Object.entries(names)) {
            const original = read(archived + name);
            expect(order(LANE_PATHS[lane])).toEqual(order(original.on.pull_request.paths.filter((path) => path !== live + name && path !== retired)));
            expect(workflow.on.pull_request.branches).toEqual(original.on.pull_request.branches);
        }
        expect(order(Object.keys(workflow.on))).toEqual(['pull_request', 'push', 'workflow_dispatch']);
        expect(order(workflow.on.pull_request.paths)).toEqual(order(new Set([...LANE_PATHS.corpus, ...LANE_PATHS.worker, ...SHARED_SCOPE_PATHS])));
        expect(workflow.on.workflow_dispatch.inputs.suite.options).toEqual(['both', 'corpus', 'worker', 'normalize']);
        expect(workflow.on.workflow_dispatch.inputs.suite.default).toBe('both');
        for (const path of SHARED_SCOPE_PATHS) expect(selectPaths([path])).toEqual(both);
    });

    it('does not run the expensive worker for corpus-only inputs or corpus for worker-only inputs', () => {
        expect(selectPaths(['scripts/stt-corpus-lane.ts'])).toEqual(onlyCorpus);
        expect(selectPaths(['package.json'])).toEqual(onlyWorker);
        expect(selectPaths(['frontend/src/services/transcription/engines/some/deep/engine.ts'])).toEqual(onlyWorker);
        expect(selectPaths(['tests/evidence/fixtures/example.wav'])).toEqual(both);
        expect(selectPaths(['frontend/public/models/whisper-base.en/subdir/model.onnx'])).toEqual(both);
    });

    it('keeps manual single-lane selection without reading a PR diff', () => {
        const unreachable = () => { throw new Error('dispatch must not read git diff'); };
        expect(selectedLanes({ EVENT: 'workflow_dispatch', SUITE: 'corpus' }, unreachable)).toEqual(onlyCorpus);
        expect(selectedLanes({ EVENT: 'workflow_dispatch', SUITE: 'worker' }, unreachable)).toEqual(onlyWorker);
        expect(selectedLanes({ EVENT: 'workflow_dispatch', SUITE: 'both' }, unreachable)).toEqual(both);
    });

    it('uses exact three-dot SHA comparison, including both rename paths, and never silently skips on unreadable inputs', () => {
        expect(selectedLanes(prs, (args) => {
            expect(args).toEqual(['diff', '--name-only', '-z', '--no-renames', `${prs.BASE_SHA}...${prs.HEAD_SHA}`, '--']);
            return 'scripts/stt-corpus-lane.ts\0README.md\0';
        })).toEqual(onlyCorpus);
        expect(selectedLanes(prs, () => 'package.json\0scripts/stt-corpus-lane.ts\0')).toEqual(both);
        expect(selectedLanes(prs, () => { throw new Error('missing object'); })).toEqual(both);
        expect(selectedLanes(prs, () => '')).toEqual(both);
        expect(selectedLanes({ ...prs, BASE_SHA: 'main' }, () => 'package.json\0')).toEqual(both);
    });
});

describe('normalizer artifact generation remains credentialless and isolated from release STT evidence', () => {
    it('preserves exactly the normalizer producer footprint and the pinned-upload recipe', () => {
        const legacy = read('product_release/evidence/retained/workflow-contracts/generate-normalizer-goldens.yml');
        const action = '.github/actions/generate-normalizer-goldens/action.yml';
        expect(existsSync('.github/workflows/generate-normalizer-goldens.yml')).toBe(false);
        expect(workflow.on.push.paths).toEqual(legacy.on.push.paths.map(path =>
            path === '.github/workflows/generate-normalizer-goldens.yml' ? action : path));
        expect(read(action).runs.using).toBe('composite');
        expect(JSON.stringify(workflow)).not.toMatch(/secrets[.]/);
        expect(JSON.stringify(read(action))).not.toMatch(/secrets[.]/);
        const original = legacy.jobs.generate.steps.at(-1);
        const projected = read(action).runs.steps.at(-1);
        expect(projected).toEqual(original);
    });
    it('never runs STT evidence for push/normalization, or normalizer for PR/ordinary STT', () => {
        const unpack = value => value.slice(3, -2).trim();
        const rows = [];
        const expected = [];
        for (const event of ['push', 'pull_request', 'workflow_dispatch', 'schedule', 'repository_dispatch'])
            for (const suite of ['both', 'corpus', 'worker', 'normalize', ''])
                for (const result of ['success', 'failure', 'skipped'])
                    for (const value of ['false', 'true']) {
                        const ctx = { github: { event_name: event }, inputs: { suite }, cancelled: () => false,
                            needs: { scope: { result, outputs: { corpus: value, worker: value } } } };
                        const active = Object.entries(workflow.jobs).filter(([, job]) =>
                            runInNewContext(unpack(job.if), ctx, { timeout: 100 })).map(([name]) => name);
                        const normalizer = event === 'push' || (event === 'workflow_dispatch' && suite === 'normalize');
                        const evidence = event === 'pull_request' || event === 'workflow_dispatch';
                        const bothProofs = result !== 'success' || value !== 'false';
                        const required = normalizer ? ['generate'] : !evidence ? []
                            : bothProofs ? ['scope', 'corpus-lane', 'private-v2-production-worker'] : ['scope'];
                        rows.push({ event, suite, result, value, active });
                        expected.push({ event, suite, result, value, active: required });
                    }
        expect(rows).toHaveLength(150);
        expect(rows).toEqual(expected);
    });
});
