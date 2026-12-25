// Run 51690450753 (review, 25 Dec): the readback hold codes' closed vocabularies are exactly the governed qualification
// stages and event families, read from the product's own gate, never a copy that can drift.
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { PRE_JOURNEY_EVENT_FAMILIES, QUALIFICATION_STAGES, REQUIRED_EVENT_FAMILIES } from '../../frontend/src/services/telemetry/completenessGate';
import { EXACTLY_ONCE_RECEIPT_FAMILIES } from '../../frontend/src/services/telemetry/deliveryReceiptGate';

const vocab = createRequire(import.meta.url)('../../tools/cloud-test/nightly/telemetry-refusals.cjs') as {
    READBACK_STAGES: readonly string[]; READBACK_FAMILIES: readonly string[]; EXACTLY_ONCE_FAMILIES: readonly string[];
};
const sorted = (xs: Iterable<string>) => [...new Set(xs)].sort();

describe('readback hold code vocabularies', () => {
    it('stages are exactly QUALIFICATION_STAGES', () => {
        expect(sorted(vocab.READBACK_STAGES)).toEqual(sorted(QUALIFICATION_STAGES.map((s) => s.stage)));
        expect(vocab.READBACK_STAGES.length).toBe(new Set(vocab.READBACK_STAGES).size);
    });
    it('families are exactly the governed required, pre-journey, stage and exactly-once families', () => {
        expect(sorted(vocab.READBACK_FAMILIES)).toEqual(sorted([...REQUIRED_EVENT_FAMILIES, ...PRE_JOURNEY_EVENT_FAMILIES,
            ...QUALIFICATION_STAGES.flatMap((s) => s.requiredFamilies), ...EXACTLY_ONCE_RECEIPT_FAMILIES]));
        expect(vocab.READBACK_FAMILIES.length).toBe(new Set(vocab.READBACK_FAMILIES).size);
    });
    it('exactly-once families are exactly EXACTLY_ONCE_RECEIPT_FAMILIES', () => {
        expect(sorted(vocab.EXACTLY_ONCE_FAMILIES)).toEqual(sorted(EXACTLY_ONCE_RECEIPT_FAMILIES));
    });
});
