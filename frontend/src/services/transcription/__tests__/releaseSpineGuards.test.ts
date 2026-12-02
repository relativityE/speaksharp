// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PRIV_STT_MODELS, PRIV_STT_V4 } from '../sttConstants';
import {
    resolvePrivateModel,
} from '../utils/privateModelFlag';
import configuredSelection from '../../../config/private-stt.config.json';
import { CANDIDATES as REGISTERED_CANDIDATES, type CandidateId as RegisteredCandidateId } from '../candidateRegistry';
/** Turn-key: the ONE checked-in selection line, read the way the app reads it, so adopting a qualified candidate needs no test edit. */
const CONFIGURED_CANDIDATE_ID = configuredSelection.candidate as RegisteredCandidateId;
const CONFIGURED_CANDIDATE = REGISTERED_CANDIDATES[CONFIGURED_CANDIDATE_ID];

/**
 * RELEASE-SPINE GUARDS (pull-forward priority 1).
 *
 * These lock the invariants that keep the Private STT release safe regardless of future
 * config edits. They are pure-logic guards over the model registry + selection resolver —
 * no behavior change. The release spine is (PRIVATE-BASE-DEFAULT):
 *   - v2 whisper-base.en = the live Private default (accuracy/trust over fastest first text).
 *   - v2 whisper-tiny.en = internal/emergency fallback only — a selectable candidate, NOT the
 *     default and NOT a user-facing release option.
 *   - v4 = hidden/dev-only; never default, never selectable through the normal Private path.
 *   - unknown selections REJECT (no silent fallback that mislabels the engine).
 */
describe('release-spine guards: Private STT default + opt-in', () => {
    beforeEach(() => {
    });
    afterEach(() => {
    });

    // Turn-key (PO directive 2026-12-01): the release default is whatever the ONE config line names, provided that
    // candidate is qualified. These guards check that relationship, so adopting a qualified candidate needs no test edit.
    it('the configured default Private model is the qualified candidate the config line names (PRIVATE-BASE-DEFAULT)', () => {
        expect(CONFIGURED_CANDIDATE.activationReady).toBe(true);
        expect(PRIV_STT_MODELS.DEFAULT).toBe(CONFIGURED_CANDIDATE.execution.localModelId);
    });

    it('default Private provider resolves to the configured model (not v4) with no flag', () => {
        expect(resolvePrivateModel()).toBe(CONFIGURED_CANDIDATE.execution.localModelId);
    });

    it('CASUALTY: no model other than the configured one is selectable — the retired flag channels are inert', () => {
        // tiny.en was reachable through a window flag as an "emergency fallback": a per-visitor channel with no
        // dev/test gate, so the emergency route was also an attack route. Emergency fallback is now the one-way
        // safety kill (to v2), which no visitor can reach; channel inertness itself is proven in noSelectorChannels.
        for (const other of Object.keys(PRIV_STT_MODELS.CANDIDATES).filter((k) => k !== PRIV_STT_MODELS.DEFAULT)) {
            expect(resolvePrivateModel()).not.toBe(other);
        }
    });

    it('the default model consent size is the configured candidate\'s own download size — honest download-consent copy', () => {
        const approxMB = PRIV_STT_MODELS.CANDIDATES[PRIV_STT_MODELS.DEFAULT].approxMB;
        expect(approxMB).toBe(CONFIGURED_CANDIDATE.execution.expectedDownloadMb);
        expect(approxMB).toBeGreaterThan(0);
    });
});

describe('release-spine guards: v4 cannot become default or leak via the Private path', () => {
    beforeEach(() => {
    });
    afterEach(() => {
    });

    it('the v4 engine key is not the Private default and not a selectable candidate', () => {
        const candidateKeys = Object.keys(PRIV_STT_MODELS.CANDIDATES);
        expect(candidateKeys).not.toContain(PRIV_STT_V4.ENGINE_KEY); // 'transformers-js-v4'
        expect(PRIV_STT_MODELS.DEFAULT).not.toBe(PRIV_STT_V4.ENGINE_KEY);
    });

    it('the Private candidate allowlist contains no v3/v4 (onnx-community) model ids', () => {
        // The v2 transformers.js library cannot load onnx-community/* repos ("Unsupported model
        // type: whisper"); guarding against one slipping into CANDIDATES prevents both a load
        // break AND a v4 model leaking into the customer Private path.
        for (const [key, cfg] of Object.entries(PRIV_STT_MODELS.CANDIDATES)) {
            expect(key.startsWith('whisper-')).toBe(true);
            expect(cfg.remoteId.startsWith('Xenova/')).toBe(true);
            expect(cfg.remoteId.toLowerCase()).not.toContain('onnx-community');
        }
    });

    it('v4 is never the resolved Private model', () => {
        // Channel INERTNESS (and the retired names it needs to say out loud) is proven once, in
        // `__tests__/noSelectorChannels.guard.test.ts`. What belongs here is the release-spine claim:
        // whatever the resolver returns, it is never a v4 identity.
        const resolved: string = resolvePrivateModel();
        expect([PRIV_STT_V4.ENGINE_KEY, PRIV_STT_V4.MODEL_ID]).not.toContain(resolved);
        expect(resolved).toBe(CONFIGURED_CANDIDATE.execution.localModelId);
    });
});
