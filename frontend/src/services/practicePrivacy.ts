/**
 * #1835 — the signed-in owner's practice privacy choices (PO-approved policy, 17 Nov):
 *   - transcript saving is OFF until the user opts in;
 *   - AI coaching is a separate opt-in and requires saving in v1;
 *   - an existing user with no recorded choice is asked on their next Practice visit, and automatic coaching stays paused
 *     until they choose; past data is left as it is.
 *
 * The server is the authority (`practice_privacy_choices`, `set_practice_privacy_choices_v1`, the transcript trigger and
 * the coaching function's own consent read). This module is the client's view of it, used to decide what the UI offers:
 * whether a completion sends transcript text, whether coaching may be requested, and whether a late review may be shown.
 *
 * FAIL CLOSED. Until THIS owner's own row has been read, everything is off: loading, a read error, a malformed row, no
 * row, and another owner's state all mean "no transcript text, no coaching request". A state is bound to the owner it
 * was read for; an account change discards it before anything can act on it, and a read that returns after the owner
 * changed is dropped.
 */
import { create } from 'zustand';
import { getSupabaseClient } from '@/lib/supabaseClient';
import logger from '@/lib/logger';

export type PracticePrivacyStatus =
  /** No signed-in owner. */
  | 'signed_out'
  /** This owner's row is being read. Treated as off. */
  | 'loading'
  /** No recorded choice: the owner must be asked. Treated as off. */
  | 'unknown'
  /** The owner's recorded choice. */
  | 'chosen'
  /** The row could not be read or was not one this client understands. Treated as off. */
  | 'unavailable';

export interface PracticePrivacyState {
  ownerId: string | null;
  status: PracticePrivacyStatus;
  transcriptSave: boolean;
  aiCoaching: boolean;
  /** The server's choice_revision for the state shown; null when there is no recorded choice. */
  revision: number | null;
}

export type SavePracticePrivacyResult = { ok: true } | {
  ok: false; reason: 'not_signed_in' | 'invalid_choice' | 'failed' | 'changed';
};
type ChoiceBasis = Pick<PracticePrivacyState, 'ownerId' | 'status' | 'revision'>;

const OFF = { transcriptSave: false, aiCoaching: false, revision: null } as const;

export const usePracticePrivacyStore = create<PracticePrivacyState>(() => ({ ownerId: null, status: 'signed_out', ...OFF }));

/** Monotonic, so a read or write that settles after a newer one (or after an owner change) never lands. */
let operation = 0;
let pendingSave: { ownerId: string; operation: number } | null = null;
let pendingWriteRefresh: { ownerId: string; operation: number } | null = null;
/** The revision the server rejected for this owner. Until a newer one is read, no later read may restore it. */
let rejectedRevision: { ownerId: string; revision: number } | null = null;

/** One failed read is not an answer: wait this long before each further try, then report `unavailable`. */
export const PRIVACY_READ_RETRY_DELAYS_MS = [500, 1_500] as const;
/** A read that never answers counts as failed after this long, so `loading` always ends. */
export const PRIVACY_READ_TIMEOUT_MS = 5_000;

type ChoiceRow = { transcript_save: unknown; ai_coaching: unknown; consent_version: unknown; choice_revision: unknown };

/** A row this client understands, or null. Never trusts a value it did not check. */
function parseChoiceRow(row: ChoiceRow | null | undefined): {
  transcriptSave: boolean; aiCoaching: boolean; revision: number;
} | null {
  if (!row) return null;
  const { transcript_save: save, ai_coaching: ai, consent_version: version, choice_revision: revision } = row;
  if (typeof save !== 'boolean' || typeof ai !== 'boolean' || version !== 1) return null;
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1) return null;
  // The server forbids AI without saving; a row that says otherwise is not one this client acts on.
  if (ai && !save) return null;
  return { transcriptSave: save, aiCoaching: ai, revision };
}

/** One bounded read of this owner's row. Throws when the server gave no answer; null data is the server's "no row". */
async function readChoiceRow(ownerId: string): Promise<ChoiceRow | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('read timed out')), PRIVACY_READ_TIMEOUT_MS);
  });
  try {
    const { data, error } = await Promise.race([
      getSupabaseClient().from('practice_privacy_choices')
        .select('transcript_save,ai_coaching,consent_version,choice_revision')
        .eq('user_id', ownerId)
        .maybeSingle(),
      timeout,
    ]);
    if (error) throw new Error('read failed');
    return data as ChoiceRow | null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Points the store at `ownerId` (null when signed out) and reads that owner's row. Calling it again for the SAME owner
 * re-reads without first dropping to off, so a settled choice does not flicker; a DIFFERENT owner is set to `loading`
 * synchronously, before anything else can read the previous owner's choice.
 *
 * A failed read is tried again a fixed number of times before the state becomes `unavailable`. While it is being tried a
 * settled choice is no longer current authority, so it drops to off. Calling this from `unavailable` starts over: that
 * is the person's "Try again".
 */
export async function loadPracticePrivacy(ownerId: string | null, newerThan?: number): Promise<void> {
  // A same-owner auth refresh must not adopt an older read while the choice write is unsettled.
  if (ownerId && ((pendingSave?.ownerId === ownerId && pendingSave.operation === operation)
    || (pendingWriteRefresh?.ownerId === ownerId && pendingWriteRefresh.operation === operation))) return;
  const op = ++operation;
  const current = usePracticePrivacyStore.getState();
  if (!ownerId) {
    usePracticePrivacyStore.setState({ ownerId: null, status: 'signed_out', ...OFF });
    return;
  }
  if (current.ownerId !== ownerId || current.status === 'unavailable') {
    usePracticePrivacyStore.setState({ ownerId, status: 'loading', ...OFF });
  }
  if (newerThan !== undefined) rejectedRevision = { ownerId, revision: newerThan };
  else if (rejectedRevision?.ownerId !== ownerId) rejectedRevision = null;
  const floor = rejectedRevision?.revision;
  const superseded = () => op !== operation || usePracticePrivacyStore.getState().ownerId !== ownerId;
  let next: PracticePrivacyState = { ownerId, status: 'unavailable', ...OFF };
  for (let attempt = 0; ; attempt += 1) {
    try {
      const row = await readChoiceRow(ownerId);
      const parsed = parseChoiceRow(row);
      if (parsed && (floor === undefined || parsed.revision > floor)) next = { ownerId, status: 'chosen', ...parsed };
      else if (!row && floor === undefined) next = { ownerId, status: 'unknown', ...OFF };
      break;
    } catch {
      // Content-free: a read failure is not consent, and nothing about the row is logged.
      logger.warn('[practicePrivacy] could not read the practice privacy choices; treating them as off');
      if (superseded() || attempt >= PRIVACY_READ_RETRY_DELAYS_MS.length) break;
      if (usePracticePrivacyStore.getState().status === 'chosen') {
        usePracticePrivacyStore.setState({ ownerId, status: 'loading', ...OFF });
      }
      await new Promise((resolve) => { setTimeout(resolve, PRIVACY_READ_RETRY_DELAYS_MS[attempt]); });
      if (superseded()) return;
    }
  }
  if (superseded()) return;
  if (next.status === 'chosen') rejectedRevision = null;
  usePracticePrivacyStore.setState(next);
}

/** True while the server's answer for `ownerId` is in hand: a recorded choice, or confirmation that there is none. */
export function practicePrivacyKnown(ownerId: string): boolean {
  const { ownerId: current, status } = usePracticePrivacyStore.getState();
  return current === ownerId && (status === 'chosen' || status === 'unknown');
}

/**
 * Waits until the server has answered for `ownerId`: a recorded choice, or confirmation that there is none. False when
 * it could not be read, or when the store belongs to another owner. A Start asks this first, so a take never begins
 * under a choice nobody has seen. Asking from `unavailable` tries the read again.
 */
export async function practicePrivacyAnswered(ownerId: string | null | undefined): Promise<boolean> {
  if (!ownerId || usePracticePrivacyStore.getState().ownerId !== ownerId) return false;
  if (usePracticePrivacyStore.getState().status === 'unavailable') void loadPracticePrivacy(ownerId);
  const pending = (state: PracticePrivacyState) => state.ownerId === ownerId && state.status === 'loading';
  if (pending(usePracticePrivacyStore.getState())) {
    await new Promise<void>((resolve) => {
      const stop = usePracticePrivacyStore.subscribe((state) => {
        if (pending(state)) return;
        stop();
        resolve();
      });
    });
  }
  return practicePrivacyKnown(ownerId);
}

/**
 * Records the owner's choice through the one atomic RPC. AI coaching without saving is refused here as well as by the
 * server. A turn-off takes effect in this client at once, before the server answers, so no new transcript text or
 * coaching request can start while it is in flight; a turn-on takes effect only once the server confirms it.
 */
export async function savePracticePrivacy(
  transcriptSave: boolean,
  aiCoaching: boolean,
  basis: ChoiceBasis = usePracticePrivacyStore.getState(),
): Promise<SavePracticePrivacyResult> {
  const { ownerId, transcriptSave: wasSave, aiCoaching: wasAi, status, revision } = usePracticePrivacyStore.getState();
  if (!ownerId) return { ok: false, reason: 'not_signed_in' };
  if (aiCoaching && !transcriptSave) return { ok: false, reason: 'invalid_choice' };
  // Never reinterpret a rendered choice against a newer row or replay it for a successor owner.
  // Null means a verified absence, not loading, a failed read, or a pending turn-off.
  if ((pendingSave?.ownerId === ownerId && pendingSave.operation === operation)
    || (pendingWriteRefresh?.ownerId === ownerId && pendingWriteRefresh.operation === operation)
    || basis.ownerId !== ownerId || basis.status !== status || basis.revision !== revision
    || !((status === 'unknown' && revision === null) || (status === 'chosen' && revision !== null))) {
    return { ok: false, reason: 'changed' };
  }
  const op = ++operation;
  const write = { ownerId, operation: op };
  pendingSave = write;
  if ((wasSave && !transcriptSave) || (wasAi && !aiCoaching)) {
    // Immediate refusal for new work. The revision is cleared too, so a review requested under the old revision is
    // recognised as late and dropped when it settles.
    usePracticePrivacyStore.setState({ transcriptSave: wasSave && transcriptSave, aiCoaching: wasAi && aiCoaching, revision: null });
  }
  let failure: 'failed' | 'changed' = 'failed';
  try {
    const { data, error } = await getSupabaseClient().rpc('set_practice_privacy_choices_v1', {
      p_transcript_save: transcriptSave,
      p_ai_coaching: aiCoaching,
      p_expected_revision: revision,
    });
    if (error) {
      if (error.code === 'P0001' && error.message === 'privacy_choices_changed') failure = 'changed';
      throw new Error('write failed');
    }
    const parsed = parseChoiceRow((Array.isArray(data) ? data.length === 1 ? data[0] : null : data) as ChoiceRow | null);
    const resultingRevision = revision === null ? 1 : revision + Number(transcriptSave !== wasSave || aiCoaching !== wasAi);
    if (!parsed || parsed.revision !== resultingRevision
      || parsed.transcriptSave !== transcriptSave || parsed.aiCoaching !== aiCoaching) throw new Error('unexpected result');
    if (op === operation && usePracticePrivacyStore.getState().ownerId === ownerId) {
      usePracticePrivacyStore.setState({ ownerId, status: 'chosen', ...parsed });
    }
    return { ok: true };
  } catch {
    logger.warn('[practicePrivacy] could not record the practice privacy choices');
    // The client no longer knows what the server holds. A turn-off already applied here stays applied until the re-read
    // answers; a turn-on was never applied. The re-read then shows the server's own state.
    if (op === operation && usePracticePrivacyStore.getState().ownerId === ownerId) {
      // Unknown remains off and keeps the first-choice prompt mounted. A previous choice is not
      // current authority after a conflict or unreadable response; drop it until the fresh read.
      usePracticePrivacyStore.setState({ ownerId, status: status === 'unknown' ? 'unknown' : 'loading', ...OFF });
      pendingSave = null;
      // A read that echoes the rejected revision after a known conflict cannot restore consent.
      const refresh = loadPracticePrivacy(ownerId, failure === 'changed' ? revision ?? 0 : undefined);
      const reading = { ownerId, operation };
      pendingWriteRefresh = reading;
      void refresh.finally(() => { if (pendingWriteRefresh === reading) pendingWriteRefresh = null; });
    }
    return { ok: false, reason: failure };
  } finally {
    if (pendingSave === write) pendingSave = null;
  }
}

/** True only when this owner's own recorded choice keeps transcript text. */
export function transcriptSaveAllowed(state: PracticePrivacyState = usePracticePrivacyStore.getState()): boolean {
  return state.status === 'chosen' && state.ownerId !== null && state.transcriptSave;
}

/** True only when this owner's own recorded choice allows a fresh AI coaching request. */
export function coachingAllowed(state: PracticePrivacyState = usePracticePrivacyStore.getState()): boolean {
  return state.status === 'chosen' && state.ownerId !== null && state.transcriptSave && state.aiCoaching && state.revision !== null;
}

/**
 * A token for one coaching request: the owner and revision it was allowed under. `stillAllowed` is false once the owner
 * changed, coaching was turned off, or the choice was re-recorded since, so a late review is dropped rather than shown.
 */
export function captureCoachingConsent(): { ownerId: string; revision: number } | null {
  const state = usePracticePrivacyStore.getState();
  if (!coachingAllowed(state) || state.ownerId === null || state.revision === null) return null;
  return { ownerId: state.ownerId, revision: state.revision };
}

export function coachingConsentStillHolds(token: { ownerId: string; revision: number } | null): boolean {
  if (!token) return false;
  const state = usePracticePrivacyStore.getState();
  return coachingAllowed(state) && state.ownerId === token.ownerId && state.revision === token.revision;
}

/** Test seam only. */
export function resetPracticePrivacyForTests(): void {
  operation += 1;
  pendingSave = null;
  pendingWriteRefresh = null;
  rejectedRevision = null;
  usePracticePrivacyStore.setState({ ownerId: null, status: 'signed_out', ...OFF });
}
