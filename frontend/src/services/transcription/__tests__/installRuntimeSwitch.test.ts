/**
 * #1426 — canonical Production carries a hidden CDP-only comparison surface.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { installRuntimeCandidateSwitch } from '../installRuntimeSwitch';
import {
    registerSwitchExecutor, clearRuntimeCandidateOverride,
} from '../runtimeCandidateSwitch';
import { placeAuthorization, resetAuthorization } from './modelComparisonAuthorization.helper';
import { recordResolvedEngine, clearResolvedEngine } from '@/services/telemetry/runtimeAttribution';
import configuredSelection from '../../../config/private-stt.config.json';
import { CANDIDATES as REGISTERED_CANDIDATES, type CandidateId as RegisteredCandidateId } from '../candidateRegistry';
/** Turn-key: the ONE checked-in selection line, read the way the app reads it, so adopting a qualified candidate needs no test edit. */
const CONFIGURED_CANDIDATE_ID = configuredSelection.candidate as RegisteredCandidateId;
const CONFIGURED_CANDIDATE = REGISTERED_CANDIDATES[CONFIGURED_CANDIDATE_ID];

interface SwitchWindow { __SS_SWITCH_CANDIDATE__?: unknown; __SS_ACTIVE_CANDIDATE__?: unknown }
const w = () => window as unknown as SwitchWindow;

describe('installing the in-page model switch', () => {
    beforeEach(() => {
        vi.stubEnv('VITE_INTERNAL_BUILD', '');
        delete w().__SS_SWITCH_CANDIDATE__;
        delete w().__SS_ACTIVE_CANDIDATE__;
        resetAuthorization();
        clearRuntimeCandidateOverride();
        clearResolvedEngine();
        registerSwitchExecutor(null);
    });
    afterEach(() => {
        vi.unstubAllEnvs();
        clearResolvedEngine();
        delete w().__SS_SWITCH_CANDIDATE__;
        delete w().__SS_ACTIVE_CANDIDATE__;
        resetAuthorization();
        registerSwitchExecutor(null);
    });

    it('CASUALTY: ordinary canonical Production installs no switch', async () => {
        expect(await installRuntimeCandidateSwitch()).toBe(false);
        expect(w().__SS_SWITCH_CANDIDATE__).toBeUndefined();
        expect(w().__SS_ACTIVE_CANDIDATE__).toBeUndefined();
    });

    it('CASUALTY: a public caller cannot manufacture immutable build authority', async () => {
        const publicImport = installRuntimeCandidateSwitch as unknown as (
            forgedEnvironment: Record<string, unknown>,
        ) => Promise<boolean>;
        expect(await publicImport({ VITE_INTERNAL_BUILD: 'true' })).toBe(false);
        expect(w().__SS_SWITCH_CANDIDATE__).toBeUndefined();
        expect(w().__SS_ACTIVE_CANDIDATE__).toBeUndefined();
    });

    it('CASUALTY: signed Production authorization installs both functions, non-enumerably', async () => {
        placeAuthorization();
        expect(await installRuntimeCandidateSwitch()).toBe(true);
        expect(typeof w().__SS_SWITCH_CANDIDATE__).toBe('function');
        expect(typeof w().__SS_ACTIVE_CANDIDATE__).toBe('function');
        expect(Object.keys(window)).not.toContain('__SS_SWITCH_CANDIDATE__');
        expect(Object.keys(window)).not.toContain('__SS_ACTIVE_CANDIDATE__');
    });

    type Read = () => { requested: string; observed: string | null; expected: string; matches: boolean; source: string };

    it('CASUALTY: before any engine resolves, OBSERVED is null and matches is FALSE', async () => {
        // The wrapper must never record a model from the request alone. Reporting the selection as
        // though it were the running engine is how a v2 recording gets labelled with another model.
        vi.stubEnv('VITE_INTERNAL_BUILD', 'true');
        expect(await installRuntimeCandidateSwitch()).toBe(true);
        const read = w().__SS_ACTIVE_CANDIDATE__ as Read;
        expect(read()).toEqual({
            requested: CONFIGURED_CANDIDATE_ID, observed: null, expected: CONFIGURED_CANDIDATE_ID, matches: false, source: 'config',
        });
    });

    it('CASUALTY: a MISMATCH between request and running engine is reported, not hidden', async () => {
        vi.stubEnv('VITE_INTERNAL_BUILD', 'true');
        await installRuntimeCandidateSwitch();
        // The engine resolved something other than the configured selection.
        recordResolvedEngine({ candidateId: 'v4:base:q4', modelIdentity: { engine: 'transformers-js-v4' } });
        const r = (w().__SS_ACTIVE_CANDIDATE__ as Read)();
        expect(r.requested).toBe(CONFIGURED_CANDIDATE_ID);
        expect(r.observed).toBe('v4:base:q4');
        expect(r.matches).toBe(false);
    });

    it('POSITIVE CONTROL: agreement reports matches = true', async () => {
        vi.stubEnv('VITE_INTERNAL_BUILD', 'true');
        await installRuntimeCandidateSwitch();
        recordResolvedEngine({ candidateId: CONFIGURED_CANDIDATE_ID, modelIdentity: { engine: CONFIGURED_CANDIDATE.engine } });
        const r = (w().__SS_ACTIVE_CANDIDATE__ as Read)();
        expect(r).toEqual({
            requested: CONFIGURED_CANDIDATE_ID, observed: CONFIGURED_CANDIDATE_ID, expected: CONFIGURED_CANDIDATE_ID, matches: true, source: 'config',
        });
    });
});
