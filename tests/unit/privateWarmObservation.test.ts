// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { WARM_MODEL_STATUSES, warmObservationLine } from '../live/helpers/privateWarmObservation';

const qualifierPattern = (): RegExp => {
    const workflow = readFileSync('.github/workflows/specialized-release-proofs.yml', 'utf8');
    const found = /const warm = notes\.length === 1 && (\/\^PRIVATE_WARM_OBSERVATION .*?\$\/)\.exec/.exec(workflow)?.[1];
    if (!found) throw new Error('workflow warm-observation pattern not found');
    return new Function('return ' + found)() as RegExp;
};

describe('#2272 Private warm-failure observation is content-free and closed', () => {
    it.each([
        [3, 'download-required', 'PRIVATE_WARM_OBSERVATION attempted=3 readiness=download-required'],
        [0, 'ready', 'PRIVATE_WARM_OBSERVATION attempted=0 readiness=ready'],
        [5000, 'loading', 'PRIVATE_WARM_OBSERVATION attempted=999 readiness=loading'],
        [-1, 'idle', 'PRIVATE_WARM_OBSERVATION attempted=unknown readiness=idle'],
        [Number.NaN, null, 'PRIVATE_WARM_OBSERVATION attempted=unknown readiness=missing'],
        [1, 'https://example.test/models/x.onnx', 'PRIVATE_WARM_OBSERVATION attempted=1 readiness=other'],
    ])('attempted=%s readiness=%s', (attempted, status, line) => {
        expect(warmObservationLine(attempted, status)).toBe(line);
    });

    it('every line the spec can emit is accepted by the workflow, and nothing else is', () => {
        const pattern = qualifierPattern();
        for (const status of [...WARM_MODEL_STATUSES, null, 'other-value']) {
            for (const attempted of [0, 7, 999, 1234, -3]) expect(warmObservationLine(attempted, status)).toMatch(pattern);
        }
        for (const bad of ['PRIVATE_WARM_OBSERVATION attempted=1 readiness=ready extra', 'PRIVATE_WARM_OBSERVATION attempted=1 readiness=/x',
            'PRIVATE_WARM_OBSERVATION attempted=1', 'PRIVATE_WARM_OBSERVATION readiness=ready attempted=1']) expect(bad).not.toMatch(pattern);
    });
});
