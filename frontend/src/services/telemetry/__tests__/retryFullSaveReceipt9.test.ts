/**
 * #9 (J4.a, Sam 16 Dec) — THE FAULTED TAKE'S RETRY SAVE IS CORROBORATED BY EXACTLY ONE RECEIPT NAMING THAT TAKE.
 *
 * J4.a drops the take's first completion request; Retry Save then saves it through the full-save path. That path emits
 * `model_attribution_receipt` (`receipt_path: retry_full_save`) naming the ORIGINAL take in `subject_*`, and no Stop
 * `session_saved`. The `retry_full_save_receipt` stage proves only that corroboration: the run's one declared take started
 * here, and exactly one verified retry-full-save receipt, from the same boot, names it on all four subject fields. It never
 * proves the save itself (the parent's database witness does), so a matching receipt alone cannot turn a HOLD into a PASS.
 */
import { describe, expect, it } from 'vitest';
import {
    QUALIFICATION_STAGES, evaluateQualificationStage, exactlyOnceFamiliesForStages, requiredFamiliesForStages,
    retryFullSaveReceiptNamesTheDeclaredTake, type DecodedTelemetryRow,
} from '../completenessGate';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const OTHER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa9';
const BOOT = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const BOOT2 = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc2';
const J = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const DECLARED = { expectedAttemptIds: [A] };

const row = (event: string, properties: Record<string, unknown>, over: Partial<DecodedTelemetryRow> = {}): DecodedTelemetryRow =>
    ({ event, timestamp: '2026-12-16T20:00:00.000Z', journeyId: J, bootId: BOOT, properties, ...over } as unknown as DecodedTelemetryRow);
const started = (over: Record<string, unknown> = {}, env: Partial<DecodedTelemetryRow> = {}) =>
    row('session_started', { attempt_id: A, attempt_seq: 1, ...over }, env);
const receipt = (over: Record<string, unknown> = {}, env: Partial<DecodedTelemetryRow> = {}) => row('model_attribution_receipt', {
    subject_boot_id: BOOT, subject_journey_id: J, subject_attempt_id: A, subject_attempt_seq: 1,
    attribution_status: 'verified', receipt_path: 'retry_full_save', ...over,
}, env);
const check = (rows: DecodedTelemetryRow[], context = DECLARED) => retryFullSaveReceiptNamesTheDeclaredTake(rows, context);
const stage = QUALIFICATION_STAGES.find((s) => s.stage === 'retry_full_save_receipt');

describe('retry_full_save_receipt: the declared take and its one receipt', () => {
    it('is a declared stage that requires only the attribution receipt family', () => {
        expect(stage?.requiredFamilies).toEqual(['model_attribution_receipt']);
        // Not a recording stage: the faulted take emits no Stop `session_saved`, so the recording spine is not demanded…
        expect(requiredFamiliesForStages(['retry_full_save_receipt'])).not.toContain('session_saved');
        expect(exactlyOnceFamiliesForStages(['retry_full_save_receipt'])).not.toContain('session_saved');
        // …but the boot's identity receipts still are.
        expect(requiredFamiliesForStages(['retry_full_save_receipt'])).toContain('model_attribution_receipt');
    });

    it('passes on one started take and exactly one verified retry-full-save receipt naming it', () => {
        expect(check([started(), receipt()])).toBeNull();
        expect(evaluateQualificationStage(stage!, [started(), receipt()], DECLARED)).toEqual([]);
        // The readback may return the ordinal as a canonical decimal string.
        expect(check([started({ attempt_seq: '1' }), receipt({ subject_attempt_seq: '1' })])).toBeNull();
    });

    it('HOLDs unless the run declared exactly one take', () => {
        expect(check([started(), receipt()], { expectedAttemptIds: [] })).toMatch(/exactly one declared take/);
        expect(check([started(), receipt()], { expectedAttemptIds: [A, OTHER] })).toMatch(/exactly one declared take/);
        expect(check([started(), receipt()], {} as typeof DECLARED)).toMatch(/exactly one declared take/);
    });

    it('HOLDs unless exactly one Start for the declared take was received, with a complete identity', () => {
        expect(check([receipt()])).toMatch(/exactly one session_started/);
        expect(check([started(), started(), receipt()])).toMatch(/exactly one session_started/);
        expect(check([started({ attempt_seq: null }), receipt()])).toMatch(/complete boot, journey and attempt identity/);
        expect(check([started({}, { bootId: '' }), receipt()])).toMatch(/complete boot, journey and attempt identity/);
    });

    it('HOLDs on an empty or duplicate receipt', () => {
        expect(check([started()])).toMatch(/no retry_full_save receipt names the declared take/);
        expect(check([started(), receipt(), receipt()])).toMatch(/more than one/);
    });

    it('HOLDs on a receipt for another take: wrong attempt, journey, boot or ordinal', () => {
        expect(check([started(), receipt({ subject_attempt_id: OTHER })])).toMatch(/names another take/);
        expect(check([started(), receipt({ subject_journey_id: 'j-other' })])).toMatch(/names another take/);
        expect(check([started(), receipt({ subject_boot_id: BOOT2 })])).toMatch(/names another take/);
        expect(check([started(), receipt({ subject_attempt_seq: 2 })])).toMatch(/names another take/);
    });

    it('HOLDs on the wrong path, an unverified verdict, or a receipt emitted by another boot', () => {
        expect(check([started(), receipt({ receipt_path: 'first_try' })])).toMatch(/not the retry_full_save path/);
        expect(check([started(), receipt({ receipt_path: 'retry_attribution' })])).toMatch(/not the retry_full_save path/);
        expect(check([started(), receipt(), receipt({ receipt_path: 'first_try' })])).toMatch(/not the retry_full_save path/);
        expect(check([started(), receipt({ attribution_status: 'unverified' })])).toMatch(/not verified/);
        expect(check([started(), receipt({}, { bootId: BOOT2 })])).toMatch(/different boot/);
    });
});
