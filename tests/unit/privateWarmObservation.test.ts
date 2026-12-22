// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { installWarmStartProbe, WARM_MODEL_STATUSES, warmObservationLine, warmStartObservationLine, WARM_START_ENABLED_AFTER, WARM_START_PRESS_TO_FAIL, WARM_START_WATCH_MS } from '../live/helpers/privateWarmObservation';
import type { WarmStartProbe } from '../live/helpers/privateWarmObservation';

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
    const probe = (firstEnabledMs: number | null, pressedMs: number | null, nowMs: number, expiredMs: number | null = null): WarmStartProbe =>
        ({ firstEnabledMs, pressedMs, nowMs, expiredMs });
    it.each([
        [snap('mic-start', true, 'Finishing your last session'), probe(null, null, 31_000),
            'PRIVATE_WARM_START_OBSERVATION probe=ok control=start enabled=no notice=gate enabled_after=never pressed=no press_to_fail=none recording=no'],
        [snap('mic-start', false, 'Mic ready on this device'), probe(1_200, 2_000, 9_000),
            'PRIVATE_WARM_START_OBSERVATION probe=ok control=start enabled=yes notice=other enabled_after=lt8s pressed=yes press_to_fail=lt8s recording=no'],
        [snap('mic-checking', true, 'Checking private transcription…'), probe(9_500, 10_000, 31_000),
            'PRIVATE_WARM_START_OBSERVATION probe=ok control=checking enabled=no notice=checking enabled_after=8to20s pressed=yes press_to_fail=20to40s recording=no'],
        [snap('mic-download', false, null), probe(25_000, null, 26_000),
            'PRIVATE_WARM_START_OBSERVATION probe=ok control=download enabled=yes notice=none enabled_after=20to40s pressed=no press_to_fail=none recording=no'],
        [snap(null, null, null, true), probe(3_000, 3_500, 60_000),
            'PRIVATE_WARM_START_OBSERVATION probe=ok control=recording enabled=none notice=none enabled_after=lt8s pressed=yes press_to_fail=over40s recording=yes'],
        [snap('https://example.test/x', false, 'a transcript sentence'), probe(50_000, null, 51_000),
            'PRIVATE_WARM_START_OBSERVATION probe=ok control=other enabled=yes notice=other enabled_after=over40s pressed=no press_to_fail=none recording=no'],
    ])('%o with probe %o', (s, p, line) => {
        expect(warmStartObservationLine(s, p)).toBe(line);
    });

    // Sam's findings on #2281: (2) a missing or unreadable probe is `unavailable`, never `never`; (4) the warm-start stage is
    // timed from the Start press itself, so a long pre-click wait does not count, and pressed=yes|no is recorded.
    it('an unavailable probe is reported apart from never, and the stage is timed from the press itself', () => {
        const start = snap('mic-start', false, null);
        expect(warmStartObservationLine(start, null))
            .toBe('PRIVATE_WARM_START_OBSERVATION probe=unavailable control=start enabled=yes notice=none enabled_after=unavailable pressed=no press_to_fail=unavailable recording=no');
        for (const bad of [probe(Number.NaN, null, 1), probe(null, -5, 10), probe(null, null, Number.POSITIVE_INFINITY)])
            expect(warmStartObservationLine(start, bad)).toContain('probe=unavailable');
        expect(warmStartObservationLine(start, probe(null, null, 40_000))).toContain('enabled_after=never');
        // Enabled at 30 s after the reload, pressed at 30.5 s, failed at 33 s: 2.5 s from the press, not 33 s from the reload.
        expect(warmStartObservationLine(start, probe(30_000, 30_500, 33_000))).toContain('enabled_after=20to40s pressed=yes press_to_fail=lt8s');
        // A press read as later than "now" is not a time: unavailable, never a bucket.
        expect(warmStartObservationLine(start, probe(1_000, 9_000, 8_000))).toContain('pressed=yes press_to_fail=unavailable');
    });

    // Sam on cf20e63a (1): `never` means it was watched the whole time and never seen; a stopped observer reads `expired`.
    it('an observation that stopped watching before the read is expired, never `never`', () => {
        const start = snap('mic-start', true, 'Finishing your last session');
        expect(warmStartObservationLine(start, probe(null, null, 700_000, WARM_START_WATCH_MS))).toContain('probe=ok control=start enabled=no notice=gate enabled_after=expired');
        expect(warmStartObservationLine(start, probe(null, null, 590_000, null))).toContain('enabled_after=never');
        // Seen before it stopped: the bucket stands. A malformed stop time is no probe at all.
        expect(warmStartObservationLine(start, probe(30_000, null, 700_000, null))).toContain('enabled_after=20to40s');
        expect(warmStartObservationLine(start, probe(null, null, 700_000, -1))).toContain('probe=unavailable');
        // The watch outlasts the warm stage's own longest wait (180 s readiness plus app readiness and the take).
        expect(WARM_START_WATCH_MS).toBeGreaterThan(180_000 + 120_000);
    });

    // Sam on cf20e63a (2): installing the probe is report-only; a failure leaves probe=unavailable, never a failed test.
    it('an install failure does not throw, and a working install passes the watch bound and the stop id', async () => {
        await expect(installWarmStartProbe({ addInitScript: async () => { throw new Error('target closed'); } }, 'recorder-stop')).resolves.toBe(false);
        const seen: unknown[] = [];
        await expect(installWarmStartProbe({ addInitScript: async (_fn, arg) => { seen.push(arg); } }, 'recorder-stop')).resolves.toBe(true);
        expect(seen).toEqual([{ stopId: 'recorder-stop', watchMs: WARM_START_WATCH_MS }]);
    });

    it('every line the spec can emit is accepted by the workflow, and nothing else is', () => {
        const pattern = startPattern();
        const ids = ['mic-start', 'mic-download', 'mic-checking', 'mic-retry', 'other', null];
        const labels = ['Finishing your last session', 'Checking private transcription…', '', null, 'words the person said'];
        const times = [0, 7_999, 8_000, 19_999, 39_999, 40_000, -1, Number.NaN, null];
        const probes: (WarmStartProbe | null)[] = [null];
        for (const first of times) for (const pressed of times) probes.push(probe(first, pressed, 45_000));
        for (const id of ids) for (const disabled of [true, false, null]) for (const label of labels) for (const recording of [true, false])
            for (const p of probes) expect(warmStartObservationLine(snap(id, disabled, label, recording), p)).toMatch(pattern);
        for (const p of [probe(null, null, 700_000, 600_000), probe(null, 5_000, 700_000, 600_000)])
            for (const id of ids) expect(warmStartObservationLine(snap(id, false, null), p)).toMatch(pattern);
        expect(WARM_START_ENABLED_AFTER).toEqual(['lt8s', '8to20s', '20to40s', 'over40s', 'never', 'expired', 'unavailable']);
        expect(WARM_START_PRESS_TO_FAIL).toEqual(['lt8s', '8to20s', '20to40s', 'over40s', 'none', 'unavailable']);
        const ok = 'PRIVATE_WARM_START_OBSERVATION probe=ok control=start enabled=no notice=gate enabled_after=lt8s pressed=yes press_to_fail=lt8s recording=no';
        expect(ok).toMatch(pattern);
        for (const bad of [
            ok + ' extra',
            ok.replace('control=start', 'control=/x'),
            ok.replace('notice=gate', 'notice=Finishing'),
            ok.replace('enabled_after=lt8s', 'enabled_after=9123'),
            ok.replace('pressed=yes', 'pressed=maybe'),
            ok.replace('probe=ok', 'probe=broken'),
            ok.replace('press_to_fail=lt8s ', ''),
            'PRIVATE_WARM_START_OBSERVATION control=start enabled=no notice=gate enabled_after=lt8s recording=no',
        ]) expect(bad).not.toMatch(pattern);
    });
});
