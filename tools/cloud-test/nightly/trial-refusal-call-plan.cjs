"use strict";
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const SHA = /^[a-f0-9]{40}$/;
const ORIGIN = 'https://yxlapjuovrsvjswkwnrk.supabase.co';

function makeTrialRefusalPlan({ origin, expectedRelease, ownedAccount, saveRequestId, coachingRequestId, ownedSavedTake } = {}) {
    if (origin !== ORIGIN || !SHA.test(expectedRelease ?? '') || !UUID.test(ownedAccount ?? '') ||
        !UUID.test(saveRequestId ?? '') || !UUID.test(coachingRequestId ?? '') || !UUID.test(ownedSavedTake ?? '') ||
        new Set([ownedAccount, saveRequestId, coachingRequestId, ownedSavedTake]).size !== 4) return null;
    return {
        origin,
        owner: ownedAccount,
        release: expectedRelease,
        requestLimit: { start: 1, save: 1, coaching: 1 },
        start: { path: '/rest/v1/rpc/check_usage_limit', body: {} },
        save: { path: '/rest/v1/rpc/create_session_and_update_usage', body: {
            p_session_data: { save_only: true, duration: 9, total_words: 0, product: 'open_mic' },
            p_engine_type: 'private', p_idempotency_key: saveRequestId,
            p_engine_version: null, p_model_name: null, p_device_type: null,
        } },
        coaching: { path: '/functions/v1/get-ai-suggestions', requiresBoundProviderProbeGrant: true,
            body: { sessionId: ownedSavedTake, product: 'open_mic', diagnostic_request_id: coachingRequestId,
                client_attempt: 1, client_release_id: expectedRelease } },
    };
}
module.exports = { makeTrialRefusalPlan };
