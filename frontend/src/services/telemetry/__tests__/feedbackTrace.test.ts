import { webcrypto } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { projectEventProps } from '../../telemetryAllowlist';
import { beginJourney, beginRecordingAttempt } from '../journeyIdentity';
import { setCurrentLogin } from '../../loginSessionLog';
import { captureRecordingFailureContext } from '../recordingFailureContext';
import { clearFeedbackStartFailure, feedbackStartFailure, feedbackTraceRef, rememberFeedbackStartFailure } from '../feedbackTrace';

const first = 'f771a636-2304-46d7-af68-3030e826b248';
const second = '60aeb7ff-a994-4e56-bd26-20c94bd5a786';

describe('J8 feedback trace', () => {
    afterEach(() => { vi.unstubAllGlobals(); clearFeedbackStartFailure(); setCurrentLogin(null, null); });

    it('keeps an identical retry link, but never uses the actual delivery key', async () => {
        vi.stubGlobal('crypto', webcrypto);
        const ref = await feedbackTraceRef(first);
        expect(ref).toMatch(/^[0-9a-f]{64}$/);
        expect(ref).not.toEqual(first);
        expect(await feedbackTraceRef(first)).toBe(ref);
        expect(await feedbackTraceRef(second)).not.toBe(ref);
        expect(projectEventProps('feedback_submit', { feedback_trace_ref: ref }).props.feedback_trace_ref).toBe(ref);
        expect(projectEventProps('feedback_submit', { feedback_trace_ref: first }).props).not.toHaveProperty('feedback_trace_ref');
    });

    it('never forwards invalid keys and does not block feedback without Web Crypto', async () => {
        vi.stubGlobal('crypto', undefined);
        expect(await feedbackTraceRef(first)).toBeNull();
        expect(await feedbackTraceRef('private report text')).toBeNull();
    });

    it('keeps only the actual failed attempt for its owner and journey', () => {
        setCurrentLogin('owner', 1000);
        beginJourney();
        const attempt = beginRecordingAttempt();
        const failed = captureRecordingFailureContext();
        rememberFeedbackStartFailure('owner', failed);
        expect(feedbackStartFailure('owner')?.attempt_id).toBe(attempt);
        expect(feedbackStartFailure('other')).toBeNull();
        setCurrentLogin('owner', 2000);
        expect(feedbackStartFailure('owner')).toBeNull();
        beginJourney();
        expect(feedbackStartFailure('owner')).toBeNull();
        beginRecordingAttempt();
        rememberFeedbackStartFailure('owner', captureRecordingFailureContext());
        clearFeedbackStartFailure();
        expect(feedbackStartFailure('owner')).toBeNull();
    });
});
