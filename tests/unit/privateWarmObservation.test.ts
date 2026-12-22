// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { WARM_MODEL_STATUSES, warmObservationLine, warmStartObservationLine, WARM_START_ENABLED_AFTER } from '../live/helpers/privateWarmObservation';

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

const startPattern = (): RegExp => {
    const workflow = readFileSync('.github/workflows/specialized-release-proofs.yml', 'utf8');
    const found = /const start = starts\.length === 1 && (\/\^PRIVATE_WARM_START_OBSERVATION .*?\$\/)\.exec/.exec(workflow)?.[1];
    if (!found) throw new Error('workflow warm-start pattern not found');
    return new Function('return ' + found)() as RegExp;
};

describe('Private cached-Start capture is content-free and closed', () => {
    const snap = (controlTestId: string | null, disabled: boolean | null, statusLabel: string | null, recording = false) =>
        ({ controlTestId, disabled, statusLabel, recording });
    it.each([
        [snap('mic-start', true, 'Finishing your last session'), 9_500,
            'PRIVATE_WARM_START_OBSERVATION control=start enabled=no notice=gate enabled_after=8to20s recording=no'],
        [snap('mic-start', false, 'Mic ready on this device'), 1_200,
            'PRIVATE_WARM_START_OBSERVATION control=start enabled=yes notice=other enabled_after=lt8s recording=no'],
        [snap('mic-checking', true, 'Checking private transcription…'), null,
            'PRIVATE_WARM_START_OBSERVATION control=checking enabled=no notice=checking enabled_after=never recording=no'],
        [snap('mic-download', false, null), 25_000,
            'PRIVATE_WARM_START_OBSERVATION control=download enabled=yes notice=none enabled_after=20to40s recording=no'],
        [snap(null, null, null, true), 3_000,
            'PRIVATE_WARM_START_OBSERVATION control=recording enabled=none notice=none enabled_after=lt8s recording=yes'],
        [snap('https://example.test/x', false, 'a transcript sentence'), 50_000,
            'PRIVATE_WARM_START_OBSERVATION control=other enabled=yes notice=other enabled_after=never recording=no'],
    ])('%o after %s ms', (s, ms, line) => {
        expect(warmStartObservationLine(s, ms)).toBe(line);
    });

    it('every line the spec can emit is accepted by the workflow, and nothing else is', () => {
        const pattern = startPattern();
        const ids = ['mic-start', 'mic-download', 'mic-checking', 'mic-retry', 'other', null];
        const labels = ['Finishing your last session', 'Checking private transcription…', '', null, 'words the person said'];
        for (const id of ids) for (const disabled of [true, false, null]) for (const label of labels) for (const recording of [true, false])
            for (const ms of [0, 7_999, 8_000, 19_999, 39_999, 40_000, -1, Number.NaN, null]) {
                expect(warmStartObservationLine(snap(id, disabled, label, recording), ms)).toMatch(pattern);
            }
        expect(WARM_START_ENABLED_AFTER).toEqual(['lt8s', '8to20s', '20to40s', 'never']);
        for (const bad of [
            'PRIVATE_WARM_START_OBSERVATION control=start enabled=no notice=gate enabled_after=lt8s recording=no extra',
            'PRIVATE_WARM_START_OBSERVATION control=/x enabled=no notice=gate enabled_after=lt8s recording=no',
            'PRIVATE_WARM_START_OBSERVATION control=start enabled=no notice=Finishing enabled_after=lt8s recording=no',
            'PRIVATE_WARM_START_OBSERVATION control=start enabled=no notice=gate enabled_after=9123 recording=no',
            'PRIVATE_WARM_START_OBSERVATION enabled=no control=start notice=gate enabled_after=lt8s recording=no',
        ]) expect(bad).not.toMatch(pattern);
    });
});
