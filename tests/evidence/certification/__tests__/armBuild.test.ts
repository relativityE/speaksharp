import { expect, it } from 'vitest';
import { buildArm, expectationFor } from '../arms/build';
import { ARM_MATRIX } from '../arms/registry';

const corpus = { version: 'unit-fixture', digest: '0'.repeat(64), archives: {} };

it('refuses retired v4 before construction but keeps its historical parity identity', () => {
    const retired = ARM_MATRIX.find(arm => arm.runtime === 'v4' && arm.admission.status === 'admitted')!;
    expect(retired).toBeDefined();
    expect(() => buildArm(retired, corpus)).toThrow(/retired and cannot execute/);
    expect(expectationFor(retired)).toMatchObject({ engine: 'v4', modelId: retired.modelId });
});

it('constructs the retained Base arm lazily without loading a decoder', () => {
    const base = ARM_MATRIX.find(arm => arm.id === 'v2:base.en')!;
    expect(buildArm(base, corpus).id).toBe('v2:base.en');
    expect(expectationFor(base)).toMatchObject({ engine: 'v2', modelId: 'whisper-base.en' });
});
