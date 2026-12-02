/**
 * Turn-key STT (PO directive 2026-12-01): the ONE checked-in selection, read the way the app reads it. Tests that assert
 * "what is configured" compare against this, so adopting a qualified candidate is a one-line config change with no test
 * edit. The independent checks stay elsewhere: the configured id must be registered, activation-ready and
 * browser-usable (qualification), and the running engine must match it (requested === observed).
 */
import privateSttConfig from '../../../../config/private-stt.config.json';
import { CANDIDATES, type CandidateId } from '../../candidateRegistry';

export const CONFIGURED_CANDIDATE_ID = privateSttConfig.candidate as CandidateId;
export const CONFIGURED_CANDIDATE = CANDIDATES[CONFIGURED_CANDIDATE_ID];
