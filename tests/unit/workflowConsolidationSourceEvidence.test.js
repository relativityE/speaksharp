import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'vitest';
import { parse, stringify } from 'yaml';
import { inspectSourceContract, sourceContractApplicability, sourceContractBinding } from '../../scripts/lib/sourceContractEvidence.mjs';
import { WORKFLOW_CONSOLIDATION_INPUTS, inspectWorkflowConsolidationInput } from '../../scripts/lib/workflowConsolidationSourceEvidence.mjs';

const root = process.cwd();
const read = file => readFileSync(path.join(root, file), 'utf8');
const [benchmarks, http, soak] = WORKFLOW_CONSOLIDATION_INPUTS;

test('proves consolidated workflow input source routes while awarding no runtime evidence', () => {
    for (const file of WORKFLOW_CONSOLIDATION_INPUTS) {
        assert.deepEqual(sourceContractApplicability(root, file), { supported: true });
        const proof = inspectSourceContract(root, file);
        assert.equal(proof.kind, 'workflow-consolidation-source-contract');
        assert.equal(proof.liveExecution, 'NOT RUN');
        assert.equal(proof.checks, file === benchmarks ? 3 : 4);
        assert.equal(proof.detectedFaults, proof.checks);
    }
    const bound = sourceContractBinding(root, WORKFLOW_CONSOLIDATION_INPUTS).map(({ file }) => file);
    for (const file of [
        'scripts/lib/workflowConsolidationSourceEvidence.mjs','scripts/lib/githubActionPins.mjs',
        'product_release/evidence/retained/workflow-contracts/posthog-gate-b.yml',
        '.github/workflows/db-contract-matrix.yml',
        'tests/http/vitest.http.config.mjs',
        'product_release/evidence/retained/workflow-contracts/stress-endurance.yml',
        'package.json',
    ]) assert(bound.includes(file));
});

test('refuses false benchmark and soak claims, and real HTTP execution changes under a comment-only claim', () => {
    const matrix = '.github/workflows/db-contract-matrix.yml';
    assert.throws(() => inspectWorkflowConsolidationInput(root, benchmarks,
        read(benchmarks).replace('"selectionSource":"posthog_flag"', '"selectionSource":"changed"')
            .replace('"sessions_saved": true', '"sessions_saved": false'), read), /measurements or context changed/);
    assert.throws(() => inspectWorkflowConsolidationInput(root, http, read(http) + '\nexport {};\n', read),
        /executable tokens changed/);
    const changed = parse(read(matrix));
    changed.jobs.feedback_postgrest.strategy.matrix.pg = ['16'];
    assert.throws(() => inspectWorkflowConsolidationInput(root, http, read(http), target => target === matrix
        ? stringify(changed) : read(target)), /not bound to the two disposable PostgREST jobs/);
    assert.throws(() => inspectWorkflowConsolidationInput(root, soak, '<!--\n' + read(soak) + '\n-->', read),
        /must distinguish historical workflow/);
});
