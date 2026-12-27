import React from 'react';
import { Bug, ChevronDown } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { isUuid } from '@/lib/sessionRoute';
import { currentLogin, readLoginSessions } from '@/services/loginSessionLog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { toast } from '@/lib/toast';
import {
  buildIssueReportMetadata,
  issueReportService,
  COMMENT_SEVERITY,
  type FeedbackKind,
  type FeedbackType,
  type IssueReportCategory,
  type IssueReportSeverity,
} from '@/services/issueReportService';
import { resolvePageContext, type PageContext } from '@/services/pageContext';
import {
  clearFeedbackDraft,
  isEmptyFeedbackDraft,
  readFeedbackDraft,
  writeFeedbackDraft,
  type FeedbackSeverity,
} from '@/services/feedbackDraft';
import { usePracticeSurface } from '@/components/practice/PracticeSurfaceContext';
import type { TranscriptionMode } from '@/services/transcription/TranscriptionPolicy';
import { submitBlockers, lengthBand, emitFeedbackFieldState, emitFeedbackDialogOpened, emitFeedbackSubmit, type FeedbackField, classifyFeedbackStorageError } from '@/services/telemetry/feedbackTelemetry';
import { coachingDiagnosticForSession } from '@/services/coachingDiagnosticLink';
import { feedbackStartFailure, feedbackTraceRef } from '@/services/telemetry/feedbackTrace';
import { useFeedbackOpenRequest } from '@/contexts/feedbackOpener';

interface IssueReportDialogProps {
  userId?: string | null;
  plan?: string | null;
  sttMode?: TranscriptionMode | null;
  runtimeState?: string | null;
}

/**
 * G8 (FEEDBACK_MODAL_SPEC §3, retheme): yellow marks the CHOSEN option — it is not a semantic hue for
 * "broke". `idea` keeps purple because it reads as a Focus Points action elsewhere. The old teal
 * (`praise`) and the old amber borders predate the ink-and-yellow palette.
 */
const SELECTED_CHOICE = 'border-signature bg-signature-ground';
const TYPE_OPTIONS: Array<{ value: FeedbackType; label: string; selectedClass: string }> = [
  { value: 'broke', label: 'Something broke', selectedClass: SELECTED_CHOICE },
  { value: 'confused', label: 'I have a question or need help', selectedClass: SELECTED_CHOICE },
  { value: 'idea', label: 'I have an idea', selectedClass: 'border-focus-points bg-focus-points-ground' },
  { value: 'praise', label: 'This worked well', selectedClass: SELECTED_CHOICE },
];

const BODY_COPY: Record<FeedbackType, { label: string; placeholder: string; helper: string }> = {
  broke: { label: 'What happened?', placeholder: 'What you did, and what happened instead.', helper: 'Steps, or what you expected instead — whatever you have.' },
  confused: { label: 'What do you need help with?', placeholder: 'Your question, or the part that was unclear.', helper: 'Anything unclear or confusing counts. Where you got stuck is enough.' },
  idea: { label: 'What would you add?', placeholder: 'The thing you wish it did.', helper: 'Rough is fine.' },
  praise: { label: 'What worked?', placeholder: 'The part that landed for you.', helper: 'A sentence is plenty.' },
};

const SEVERITY_OPTIONS: Array<{ value: FeedbackSeverity; label: string }> = [
  { value: 'minor', label: 'Not really' },
  { value: 'slowed', label: 'Slowed me down' },
  { value: 'blocked', label: 'Couldn’t finish' },
];

/** The same shape the database accepts, so a typo is caught here and never costs the sender their message. */
const REPLY_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const makeIdempotencyKey = (): string => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const tail = `${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`.slice(0, 12).padEnd(12, '0');
  return `00000000-0000-4000-8000-${tail}`;
};

const deriveCategory = (context: PageContext): IssueReportCategory => {
  if (context.pageKey === 'session') return 'recording_transcription';
  if (context.pageKey === 'analytics' || context.pageKey === 'analytics_session') return 'analytics_sessions';
  if (context.pageKey === 'auth') return 'account_signin';
  if (context.pageKey === 'pricing') return 'billing_subscription';
  return 'something_else';
};

/**
 * The database stores `title` under `length(btrim(title)) BETWEEN 1 AND 80`. Postgres `length()`
 * counts CHARACTERS (code points); JavaScript's `slice` counts UTF-16 code units. Those disagree for
 * anything outside the BMP.
 *
 * #1416 — `slice(0, 80)` on 79 ASCII characters followed by an emoji keeps the emoji's HIGH surrogate
 * and drops its low one. The result is a lone surrogate, which is not a valid Unicode scalar and has
 * no UTF-8 encoding: serializing it yields either a replacement character or bytes the server
 * rejects. The user's report is lost at the boundary, after they were told it was sent, and the
 * trigger is one emoji at one position — so it would never show up in ordinary use.
 *
 * Segmenting by grapheme keeps combining marks, flags and ZWJ sequences whole, so a title never ends
 * mid-character to a reader either. The budget is still counted in CODE POINTS, because that is what
 * the constraint counts: one family emoji is a single grapheme but several code points, and
 * truncating to 80 graphemes could exceed the column.
 */
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

const getReducedMotion = (): boolean => (
  typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia(REDUCED_MOTION_QUERY).matches
);

/** No motion preference exists before hydration; assume the animated default and correct on mount. */
const getReducedMotionServer = (): boolean => false;

const subscribeReducedMotion = (onChange: () => void): (() => void) => {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => { /* no media support */ };
  const query = window.matchMedia(REDUCED_MOTION_QUERY);
  if (typeof query.addEventListener === 'function') {
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }
  // Safari before 14 only has the deprecated listener API.
  query.addListener(onChange);
  return () => query.removeListener(onChange);
};

/** The approved reveal duration for the conditional severity row. */
export const SEVERITY_REVEAL_MS = 160;

const MAX_TITLE_CODE_POINTS = 80;

const truncateToCodePoints = (value: string, max: number): string => {
  // Not from lib typings: `Intl.Segmenter` needs a newer lib target than this project compiles with.
  const segmenterCtor = (Intl as unknown as {
    Segmenter?: new (locales?: string | string[], options?: { granularity: string })
      => { segment(input: string): Iterable<{ segment: string }> };
  }).Segmenter;

  // `Array.from` on a string iterates CODE POINTS, so even the fallback cannot split a surrogate pair.
  const units: string[] = segmenterCtor
    ? Array.from(new segmenterCtor(undefined, { granularity: 'grapheme' }).segment(value), (s) => s.segment)
    : Array.from(value);

  let out = '';
  let codePoints = 0;
  for (const unit of units) {
    const size = Array.from(unit).length;
    if (codePoints + size > max) {
      // #1416 — A WHOLE GRAPHEME IS PREFERRED, NOT GUARANTEED.
      //
      // Keeping only whole clusters silently assumes every cluster fits. A single cluster can be
      // arbitrarily long — a ZWJ sequence, or text with many combining marks — so a body that opens
      // with one produces an EMPTY title, and `length(btrim(title)) BETWEEN 1 AND 80` rejects the
      // insert. The user is told their report was sent and it never lands, and the trigger is the
      // first character they typed.
      //
      // So when nothing has been kept yet, the oversized unit is cut by CODE POINT to fill the
      // budget. That can split a cluster — a combining mark may be separated from its base — but it
      // cannot split a surrogate pair, so the result is still valid Unicode and still submittable.
      // A slightly malformed title beats a report that silently disappears.
      if (out === '') out = Array.from(unit).slice(0, max).join('');
      break;
    }
    out += unit;
    codePoints += size;
  }
  return out;
};

const deriveTitle = (body: string): string => {
  const trimmed = body.trim();
  const sentence = trimmed.match(/^.*?[.!?](?:\s|$)/)?.[0]?.trim() ?? trimmed;
  return truncateToCodePoints(sentence, MAX_TITLE_CODE_POINTS).trim();
};

/**
 * #1416 — a `role="radio"` group must behave like a native one, or it is only dressed as one.
 *
 * Both groups here are plain buttons. A native radio group is ONE tab stop: Tab enters it, arrows
 * move between options (selecting as they go, and wrapping), and Tab leaves for the next control.
 * Without a roving `tabIndex` every option is its own tab stop, so a keyboard user tabs through four
 * type buttons and three severity buttons to reach the message field — while a screen reader,
 * reading the ARIA roles, tells them arrows should have done it.
 *
 * `moveRadioFocus` returns the next index for an arrow key, or null when the key is not one this
 * group handles — so unrelated keys (Tab included) are never intercepted.
 */
const ARROW_BACK = ['ArrowLeft', 'ArrowUp'];
const ARROW_FORWARD = ['ArrowRight', 'ArrowDown'];

const moveRadioFocus = (key: string, index: number, count: number): number | null => {
  const delta = ARROW_BACK.includes(key) ? -1 : ARROW_FORWARD.includes(key) ? 1 : null;
  if (delta === null) return null;
  return (index + delta + count) % count;
};

/**
 * Which option carries `tabIndex={0}`. The selected one, or the first when nothing is selected yet —
 * the same rule a native group follows, so Tab lands where the user left off rather than at the top.
 */
const isRadioTabStop = (index: number, selectedIndex: number): boolean =>
  selectedIndex === -1 ? index === 0 : index === selectedIndex;

const mapSeverity = (type: FeedbackType, severity: FeedbackSeverity | null): IssueReportSeverity | typeof COMMENT_SEVERITY => {
  if (type !== 'broke' || severity == null) return COMMENT_SEVERITY;
  if (severity === 'minor') return 'low';
  if (severity === 'slowed') return 'medium';
  return 'high';
};

/** FEEDBACK_SESSION_SELECTOR_SPEC §3: the "No session" option value. Session values are the opaque saved-session key. */
export const NO_SESSION = '__none';
interface SessionOption { key: string; label: 'Current session' | 'Last session' }

export const IssueReportDialog: React.FC<IssueReportDialogProps> = ({ userId, plan, sttMode, runtimeState }) => {
  const location = useLocation();
  const { surface } = usePracticeSurface();
  const [open, setOpen] = React.useState(false);
  const [pageContext, setPageContext] = React.useState<PageContext>(() => resolvePageContext(location.pathname, surface));
  // FEEDBACK_SESSION_SELECTOR_SPEC §3–§5: at most the two latest sessions saved during this login, read once per open so the list
  // cannot change while the dialog is up. The only source of the report's session link (the route no longer is).
  const [sessionOptions, setSessionOptions] = React.useState<SessionOption[]>([]);
  const [sessionKey, setSessionKey] = React.useState<string>(NO_SESSION);
  const [sessionTouched, setSessionTouched] = React.useState(false);
  const [type, setType] = React.useState<FeedbackType | null>(null);
  const [body, setBody] = React.useState('');
  const [severity, setSeverity] = React.useState<FeedbackSeverity | null>(null);
  // Where the sender wants our reply, if anywhere. Kept out of the stored draft.
  const [replyEmail, setReplyEmail] = React.useState('');
  const [replyEmailError, setReplyEmailError] = React.useState(false);
  const [idempotencyKey, setIdempotencyKey] = React.useState(makeIdempotencyKey);
  const [attempted, setAttempted] = React.useState<{ key: string; signature: string } | null>(null);
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [showDisclosure, setShowDisclosure] = React.useState(false);
  const typeRefs = React.useRef<Array<HTMLButtonElement | null>>([]);
  const replyEmailRef = React.useRef<HTMLInputElement | null>(null);
  const severityRefs = React.useRef<Array<HTMLButtonElement | null>>([]);
  const draftOwnerRef = React.useRef<string | null>(userId ?? null);
  // #1258: which Send this is in the current opening (links `attempted` to its outcome), reset on open.
  const submitSeqRef = React.useRef(0);

  // #1416 — the reveal follows the CURRENT motion preference, not the one that happened to be set
  // when this component mounted. Reading it once looks harmless because a dialog is short lived, but
  // the dialog lives inside `Navigation`, which is mounted for the whole session: someone who turns
  // reduce-motion on — in OS settings, or because a vestibular symptom just started — would keep
  // getting animation until they reloaded the page. Subscribing costs one listener and removes the
  // reload.
  const prefersReducedMotion = React.useSyncExternalStore(
    subscribeReducedMotion, getReducedMotion, getReducedMotionServer,
  );
  const revealMs = prefersReducedMotion ? 0 : SEVERITY_REVEAL_MS;
  const severityRevealed = type === 'broke';
  const severityIndex = SEVERITY_OPTIONS.findIndex((option) => option.value === severity);
  const typeIndex = TYPE_OPTIONS.findIndex((option) => option.value === type);

  // What an attempt was made with. An edit is a change to this; a retry is not.
  // #1259 F09 — record WHY Send is grey, as it changes.
  //
  // The gate is `type !== null && body.trim().length > 0 && !isSubmitting`, and the dialog surfaces none
  // of it: no aria-invalid, no helper text, no validation message. "Grey no matter what I type" is the
  // expected experience of that expression, and from outside it is unfixable by guesswork, because the
  // user cannot see which condition is unmet and neither can we.
  //
  // `bodyEditedRef` separates a field the USER cleared from one that emptied underneath them: a draft
  // restore or an owner change can empty it, and in state alone those look identical.
  const bodyEditedRef = React.useRef(false);
  const prevFieldsRef = React.useRef<{ type: FeedbackType | null; body: string; severity: FeedbackSeverity | null } | null>(null);

  React.useEffect(() => {
    if (!open) { prevFieldsRef.current = null; bodyEditedRef.current = false; return; }
    const prev = prevFieldsRef.current;
    prevFieldsRef.current = { type, body, severity };
    if (prev === null) return;   // the open itself is its own event, not a field transition

    const blockers = submitBlockers({ type, bodyLength: body.trim().length, isSubmitting });
    const submitEnabled = blockers.length === 0;
    const emit = (field: FeedbackField, transition: 'entered' | 'cleared' | 'unexpected_clear', band: string) =>
      emitFeedbackFieldState({ field, transition, lengthBand: band, blockers, submitEnabled, feedbackType: type });

    if (prev.type !== type) emit('type', type === null ? 'cleared' : 'entered', lengthBand(0));
    if (prev.body !== body) {
      const now = body.trim().length;
      const wasFilled = prev.body.trim().length > 0;
      const transition = now > 0 ? 'entered' : (wasFilled && !bodyEditedRef.current ? 'unexpected_clear' : 'cleared');
      emit('body', transition, lengthBand(now));
      bodyEditedRef.current = false;
    }
    if (prev.severity !== severity) emit('severity', severity === null ? 'cleared' : 'entered', lengthBand(0));
  }, [open, type, body, severity, isSubmitting]);

  React.useEffect(() => {
    if (open) emitFeedbackDialogOpened();
  }, [open]);

  // §7: a UUID from this login's list, or null. §8: the effective selection is part of an attempt's signature, so changing
  // the linked session after a failed attempt is an edit and rotates the idempotency key.
  const selectedSessionId = sessionKey !== NO_SESSION && isUuid(sessionKey) && sessionOptions.some((o) => o.key === sessionKey)
    ? sessionKey : null;
  const selectedSessionLabel = sessionOptions.find((o) => o.key === selectedSessionId)?.label ?? null;
  const draftSignature = JSON.stringify([type, body, severity, selectedSessionId, replyEmail.trim()]);
  const bodyCopy = type ? BODY_COPY[type] : null;
  const canSubmit = type !== null && body.trim().length > 0 && !isSubmitting;

  React.useEffect(() => {
    // #1416 — AN EDIT AFTER A FAILED ATTEMPT IS A NEW DELIVERY, NOT A RETRY.
    //
    // A submission whose insert commits but whose response is lost surfaces as an error while the
    // dialog keeps its key. If the user then rewrites what they were reporting and sends again, the
    // key is already committed, `ON CONFLICT DO NOTHING` drops the revised payload, and the dialog
    // reports success and clears the draft. The user watches their correction be accepted and it is
    // never stored — the worst possible outcome, because nothing looks wrong.
    //
    // Sending the SAME content again is a genuine retry and must keep deduplicating, so only an
    // actual edit rotates the identity.
    if (attempted === null || attempted.key !== idempotencyKey) return;
    if (attempted.signature === draftSignature) return;
    setIdempotencyKey(makeIdempotencyKey());
    setAttempted(null);
    setError(null);
  }, [attempted, draftSignature, idempotencyKey]);

  React.useEffect(() => {
    if (!open) return;
    // #1416 — ERASING EVERY FIELD MUST ERASE THE STORED COPY.
    //
    // This branch used to return without touching storage, so a user who typed a body, changed
    // their mind and deleted it left the deleted text behind: closing and reopening restored it,
    // and it survived in this tab for up to 24 hours. The user did the one thing that unambiguously
    // means "I don't want this saved", and the only path that honoured it was Cancel.
    if (isEmptyFeedbackDraft(type, body, severity, sessionTouched)) {
      clearFeedbackDraft();
      return;
    }
    writeFeedbackDraft({
      ownerId: draftOwnerRef.current, type, body, severity, savedAt: Date.now(), idempotencyKey,
      // §8: an untouched default is not stored as a choice.
      sessionKey: sessionTouched ? sessionKey : null, sessionTouched,
    });
  }, [body, idempotencyKey, open, severity, type, sessionKey, sessionTouched]);

  React.useEffect(() => {
    const nextOwner = userId ?? null;
    if (draftOwnerRef.current === nextOwner) {
      if (nextOwner == null) clearFeedbackDraft();
      return;
    }

    // An auth transition retires the prior account's free-form draft even if the
    // navigation shell stays mounted. The next account must never inherit its text.
    // This effect covers only transitions this component is alive to see; sign-out
    // unmounts it, so `AuthProvider` owns that path.
    clearFeedbackDraft();
    draftOwnerRef.current = nextOwner;
    setType(null);
    setBody('');
    setSeverity(null);
    setReplyEmail('');
    setReplyEmailError(false);
    setSessionKey(NO_SESSION);
    setSessionTouched(false);
    setIdempotencyKey(makeIdempotencyKey());
    setAttempted(null);
    setError(null);
    setOpen(false);
  }, [userId]);

  const handleOpenChange = (next: boolean) => {
    if (next) {
      const context = resolvePageContext(location.pathname, surface);
      const draft = readFeedbackDraft(userId ?? null);
      setPageContext(context);
      // Only confirmed saves from this login are eligible. No id is shown.
      const login = currentLogin();
      const entries = readLoginSessions(userId ?? null, login && login.ownerId === (userId ?? null) ? login.loginStartedAt : null);
      const options: SessionOption[] = entries.filter((e) => isUuid(e.key)).sort((a, b) => b.n - a.n).slice(0, 2).map((e, i) => ({
        key: e.key,
        label: i === 0 ? 'Current session' : 'Last session',
      }));
      setSessionOptions(options);
      // Never infer consent to link from the page or the newest save. Restore only an explicit draft choice still listed.
      const restored = draft?.sessionTouched && (draft.sessionKey === NO_SESSION || options.some((o) => o.key === draft.sessionKey))
        ? draft.sessionKey : null;
      setSessionKey(restored ?? NO_SESSION);
      setSessionTouched(restored !== null);
      setType(draft?.type ?? null);
      setBody(draft?.body ?? '');
      setSeverity(draft?.severity ?? null);
      setReplyEmail('');
      setReplyEmailError(false);
      // A stale association changes the payload; do not replay a previous insert under its key.
      setIdempotencyKey(!draft?.sessionTouched || restored !== null
        ? (draft?.idempotencyKey || makeIdempotencyKey()) : makeIdempotencyKey());
      setAttempted(null);
      setError(null);
      setShowDisclosure(false);
      submitSeqRef.current = 0;
    }
    setOpen(next);
  };

  /*
   * #1474 (opener disposition 6239720648) — page content ("Count look wrong?") opens THIS dialog through the one typed,
   * owner-scoped request path, never by clicking the navigation button or mounting a second form. The request goes through
   * the same initialization as the button (session snapshot, No session by default, explicit draft restore), but only
   * for this dialog's owner. Other requests are dropped. Closing returns focus to the control that asked.
   */
  const openRequest = useFeedbackOpenRequest();
  const pendingRequest = openRequest?.request ?? null;
  const settleRequest = openRequest?.settle;
  const returnFocusRef = React.useRef<HTMLElement | null>(null);
  const handleOpenChangeRef = React.useRef(handleOpenChange);
  React.useLayoutEffect(() => { handleOpenChangeRef.current = handleOpenChange; });
  React.useEffect(() => {
    if (!pendingRequest || !settleRequest) return;
    if (pendingRequest.ownerId === (userId ?? null) && !open) {
      returnFocusRef.current = pendingRequest.returnFocus;
      handleOpenChangeRef.current(true);
    }
    settleRequest(pendingRequest.seq);
  }, [pendingRequest, settleRequest, userId, open]);

  const cancel = () => {
    clearFeedbackDraft();
    setType(null);
    setBody('');
    setSeverity(null);
    setReplyEmail('');
    setReplyEmailError(false);
    setSessionKey(NO_SESSION);
    setSessionTouched(false);
    setIdempotencyKey(makeIdempotencyKey());
    setAttempted(null);
    setOpen(false);
  };

  const selectType = (next: FeedbackType) => {
    setType(next);
    if (next !== 'broke') setSeverity(null);
  };

  const handleTypeKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    const nextIndex = moveRadioFocus(event.key, index, TYPE_OPTIONS.length);
    // Tab and everything else fall through untouched, so Tab still LEAVES the group.
    if (nextIndex === null) return;
    event.preventDefault();
    selectType(TYPE_OPTIONS[nextIndex].value);
    typeRefs.current[nextIndex]?.focus();
  };

  const handleSeverityKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    const nextIndex = moveRadioFocus(event.key, index, SEVERITY_OPTIONS.length);
    if (nextIndex === null) return;
    event.preventDefault();
    setSeverity(SEVERITY_OPTIONS[nextIndex].value);
    severityRefs.current[nextIndex]?.focus();
  };

  const submit = async () => {
    if (!canSubmit || type == null) {
      // Silence is exactly what we had before: `report_issue_submitted` fires only after a successful
      // insert, so a refused submit produced no event at all and was indistinguishable from never trying.
      emitFeedbackSubmit({
        outcome: 'refused_by_gate',
        blockers: submitBlockers({ type, bodyLength: body.trim().length, isSubmitting }),
      });
      return;
    }
    if (replyEmail.trim() !== '' && !REPLY_EMAIL.test(replyEmail.trim())) {
      setReplyEmailError(true);
      replyEmailRef.current?.focus();
      return;
    }
    setIsSubmitting(true);
    setError(null);
    const submitSeq = Math.min(100, ++submitSeqRef.current);
    const attemptedAt = performance.now();
    const coachingDiagnosticId = coachingDiagnosticForSession(selectedSessionId);
    const startFailure = type === 'broke' && selectedSessionId === null ? feedbackStartFailure(userId) : null;
    const feedbackTrace = await feedbackTraceRef(idempotencyKey);
    // The ATTEMPT, recorded before anything can fail. Without it a submit that throws before reaching
    // storage is indistinguishable from a user who never pressed Send — and "I reported it and nothing
    // happened" is precisely the report this instrumentation exists to make legible.
    emitFeedbackSubmit({ outcome: 'attempted', submitSeq, coachingDiagnosticId, feedbackTrace });
    try {
      const feedbackKind: FeedbackKind = type === 'broke' ? 'issue' : 'comment';
      // #1416 — NULL, NOT A GUESS.
      //
      // This took the FIRST allowlisted area for the page and stored it as though the user had chosen
      // it. The redesigned form has no area selector, so there is nothing to derive from: every report
      // from a given screen would carry the same invented classification, and it would look like data.
      // A field that is confidently wrong is worse than one that is honestly empty, because a triage
      // query cannot tell the two apart.
      const issueArea = null;
      await issueReportService.submit({
        userId: userId ?? null,
        // §7: the selected session, or null for No session. The DB ownership guard still nulls an id the sender does not own.
        sessionId: selectedSessionId,
        category: deriveCategory(pageContext),
        severity: mapSeverity(type, severity),
        title: deriveTitle(body),
        description: body,
        pageUrl: pageContext.canonicalRoute,
        metadata: buildIssueReportMetadata({ context: pageContext, issueArea, feedbackKind, feedbackType: type, feedbackSeverity: severity, plan, sttMode, runtimeState, coachingDiagnosticRef: coachingDiagnosticId, feedbackTrace, startFailure }),
        includeAudio: false,
        audioAttachmentNote: null,
        replyEmail: replyEmail.trim() || null,
        idempotencyKey,
      });
      clearFeedbackDraft();
      setType(null);
      setBody('');
      setSeverity(null);
      setReplyEmail('');
      setSessionKey(NO_SESSION);
      setSessionTouched(false);
      setIdempotencyKey(makeIdempotencyKey());
      setAttempted(null);
      setOpen(false);
      toast.success('Thanks — we’ve got it.');
      // ACKNOWLEDGEMENT, reported by the only layer that renders one. The service used to send
      // `acknowledgementVisible: true` from the storage path, which asserted the user had been told
      // something by code that cannot see the screen. Emitted after the toast call, so the fact follows
      // the render rather than predicting it.
      emitFeedbackSubmit({
        outcome: 'storage_ok', acknowledgementVisible: true, hasSession: selectedSessionId !== null,
        submitSeq, elapsedMs: performance.now() - attemptedAt, coachingDiagnosticId, feedbackTrace,
      });
    } catch (err) {
      setAttempted({ key: idempotencyKey, signature: draftSignature });
      setError('That didn’t go through. Try again?');
      // The user was told it failed, and the draft was kept for the retry. Both are facts about what they
      // can now see and do, and neither is knowable from the storage layer.
      emitFeedbackSubmit({
        outcome: 'storage_failed', acknowledgementVisible: true, errorCategory: classifyFeedbackStorageError(err),
        submitSeq, elapsedMs: performance.now() - attemptedAt, coachingDiagnosticId, feedbackTrace,
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button type="button" variant="ghost" size="sm" className="inline-flex" data-testid="nav-report-issue-button" aria-label="Share Feedback">
          <Bug className="h-4 w-4 md:mr-2" aria-hidden="true" />
          <span className="hidden md:inline">Share Feedback</span>
        </Button>
      </DialogTrigger>
      <DialogContent
        /*
          #1416 — TOP-ANCHORED, so the reveal cannot move anything the user is already pointing at.
          `DialogContent` centres itself vertically (`top-[50%] translate-y-[-50%]`), so growing the
          form pushes its top edge UP by half the new height: the very type button the user just
          clicked slides out from under the pointer, and a different one takes its place. Anchoring
          the top means the reveal only ever adds space below itself — Send moves down and away, never
          under the cursor, and nothing above the new row moves at all.
        */
        // G8 §8: the modal surface is white and never inherits the app/overlay surface. The shared
        // `DialogContent` paints `bg-background` (the slate page ground), so it is overridden here.
        className="top-[6vh] max-h-[88vh] translate-y-0 overflow-y-auto border-0 bg-neutral-page px-[30px] pb-[26px] pt-7 sm:max-w-xl sm:rounded-[18px]"
        data-testid="issue-report-dialog"
        onOpenAutoFocus={(event) => {
          // #1416 — focus the RESTORED selection, not the first option.
          //
          // A radio group has one tab stop, and it is the checked option. Reopening onto a restored
          // draft focused `broke` while `idea` was the checked one carrying `tabIndex=0`: the focus
          // ring sat on an option the user had not chosen, arrow keys started from the wrong place,
          // and a screen reader announced an unchecked radio as the group's entry point. Someone
          // returning to their own draft was told, by the focus, that they had picked something else.
          event.preventDefault();
          typeRefs.current[typeIndex >= 0 ? typeIndex : 0]?.focus();
        }}
        onCloseAutoFocus={(event) => {
          // #1474: an opening requested by page content returns focus to the control that asked for it. An opening from
          // the navigation button keeps Radix's default (back to that button).
          const target = returnFocusRef.current;
          returnFocusRef.current = null;
          if (target && target.isConnected) {
            event.preventDefault();
            target.focus();
          }
        }}
      >
        <DialogHeader><DialogTitle className="text-[24px] font-extrabold tracking-[-0.03em] text-neutral-heading">Share feedback</DialogTitle>
          <DialogDescription className="text-sm text-neutral-body">This is how to contact us. Report a problem, ask a question, or share an idea.</DialogDescription></DialogHeader>

        <div className="space-y-5">
          <div>
            <div id="feedback-type-label" className="mb-2 text-sm font-extrabold">What would you like to share?</div>
            <div role="radiogroup" aria-labelledby="feedback-type-label" data-testid="issue-report-feedback-kind" className="grid grid-cols-1 gap-[9px] sm:grid-cols-2">
              {TYPE_OPTIONS.map((option, index) => {
                const selected = type === option.value;
                return (
                  <button
                    key={option.value}
                    ref={(element) => { typeRefs.current[index] = element; }}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    data-testid={`feedback-type-${option.value}`}
                    tabIndex={isRadioTabStop(index, typeIndex) ? 0 : -1}
                    onClick={() => selectType(option.value)}
                    onKeyDown={(event) => handleTypeKeyDown(event, index)}
                    className={`min-h-11 rounded-[11px] border px-[14px] py-[15px] text-left text-[15px] font-extrabold text-neutral-body transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 ${selected ? `border-2 ${option.selectedClass}` : 'border-neutral-border bg-white'}`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          </div>

          <label className="block space-y-2 text-sm font-extrabold">
            {bodyCopy?.label ?? 'What would you like us to know?'}
            <textarea
              className="min-h-[118px] w-full resize-y rounded-[11px] border border-neutral-border-soft bg-neutral-band px-[15px] py-[14px] text-[15px] leading-[1.5] font-normal text-neutral-body ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
              value={body}
              onChange={(event) => { bodyEditedRef.current = true; setBody(event.target.value); }}
              placeholder={bodyCopy?.placeholder}
              maxLength={5000}
              data-testid="issue-report-description"
            />
            {bodyCopy?.helper && <span className="block text-xs font-semibold text-muted-foreground">{bodyCopy.helper}</span>}
          </label>

          {/*
            #1416 — the conditional reveal, growing DOWNWARD only.
            The animated box is always mounted so the transition has something to run on, and it
            expands from `0fr` to `1fr` rather than toggling display, which is what makes the motion
            readable as "a new question appeared here" instead of a layout jump. Its contents are
            rendered only while revealed, so nothing inside is focusable or announced when collapsed.
            `prefers-reduced-motion` collapses the duration to zero — the row still appears, it just
            does not travel.
          */}
          <div
            data-testid="issue-report-severity-reveal"
            data-open={severityRevealed ? 'true' : 'false'}
            data-reveal-ms={String(revealMs)}
            aria-live="polite"
            className="grid overflow-hidden"
            style={{
              gridTemplateRows: severityRevealed ? '1fr' : '0fr',
              opacity: severityRevealed ? 1 : 0,
              transition: `grid-template-rows ${revealMs}ms ease-out, opacity ${revealMs}ms ease-out`,
            }}
          >
            <div className="min-h-0">
              {severityRevealed && (
                <div>
                  <div id="feedback-severity-label" className="mb-2 text-sm font-extrabold">Did it stop you?</div>
                  <div role="radiogroup" aria-labelledby="feedback-severity-label" data-testid="issue-report-severity-group" className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {SEVERITY_OPTIONS.map((option, index) => {
                      const selected = severity === option.value;
                      return (
                        <button
                          key={option.value}
                          ref={(element) => { severityRefs.current[index] = element; }}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          tabIndex={isRadioTabStop(index, severityIndex) ? 0 : -1}
                          data-testid={`feedback-severity-${option.value}`}
                          onClick={() => setSeverity(option.value)}
                          onKeyDown={(event) => handleSeverityKeyDown(event, index)}
                          className={`min-h-11 rounded-[10px] border px-2 py-[11px] text-[14px] text-neutral-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 ${selected ? `border-2 font-extrabold text-neutral-body ${SELECTED_CHOICE}` : 'border-neutral-border bg-white font-bold'}`}
                        >
                          {option.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* FEEDBACK_SESSION_SELECTOR_SPEC §3: after the severity reveal; a native select (one tab stop, OS picker on mobile). */}
          <div>
            <label htmlFor="feedback-session" className="mb-2 flex items-baseline gap-2 text-sm font-extrabold">
              {/* The explicit space keeps the accessible name "Which session is this about? Optional" (S-15); flex gap spaces it visually. */}
              Which session is this about?{' '}
              <span className="text-xs font-semibold text-neutral-muted">Optional</span>
            </label>
            <div className="relative">
              <select
                id="feedback-session"
                data-testid="feedback-session-select"
                value={sessionKey}
                disabled={isSubmitting}
                onChange={(e) => {
                  const next = e.target.value;
                  setSessionKey(next);
                  setSessionTouched(true);
                  // §9: the USER's change only (never the default set on open). No id, number or label is sent.
                  const blockers = submitBlockers({ type, bodyLength: body.trim().length, isSubmitting });
                  emitFeedbackFieldState({
                    field: 'session', transition: next === NO_SESSION ? 'cleared' : 'entered', lengthBand: lengthBand(0),
                    blockers, submitEnabled: blockers.length === 0, feedbackType: type,
                  });
                }}
                aria-describedby={sessionOptions.length === 0 ? 'feedback-session-help' : undefined}
                className="h-12 w-full appearance-none rounded-[11px] border border-neutral-border-strong bg-white pl-[14px] pr-10 text-[15px] font-semibold text-neutral-body focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
              >
                <option value={NO_SESSION}>No session</option>
                {sessionOptions.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
              </select>
              <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-[14px] top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-secondary" />
            </div>
            {sessionOptions.length === 0 && (
              <p id="feedback-session-help" className="mt-2 text-xs font-semibold text-neutral-muted">
                Sessions you save after signing in will appear here.
              </p>
            )}
          </div>

          <div>
            <label htmlFor="feedback-reply-email" className="mb-2 flex items-baseline gap-2 text-sm font-extrabold">
              Email for follow-up{' '}
              <span className="text-xs font-semibold text-neutral-muted">Optional</span>
            </label>
            <input
              id="feedback-reply-email"
              ref={replyEmailRef}
              type="email"
              autoComplete="email"
              maxLength={254}
              data-testid="feedback-reply-email"
              value={replyEmail}
              disabled={isSubmitting}
              onChange={(event) => { setReplyEmail(event.target.value); setReplyEmailError(false); }}
              placeholder="Email address"
              aria-invalid={replyEmailError}
              aria-describedby="feedback-reply-email-help"
              className="h-12 w-full rounded-[11px] border border-neutral-border-strong bg-white px-[14px] text-[15px] font-semibold text-neutral-body placeholder:font-normal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            />
            <p id="feedback-reply-email-help" role={replyEmailError ? 'alert' : undefined}
              className={`mt-2 text-xs font-semibold ${replyEmailError ? 'text-destructive' : 'text-neutral-muted'}`}>
              {replyEmailError ? 'Check this email address, or leave it blank.' : 'We may follow up, but can’t promise a reply.'}
            </p>
          </div>

          {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}

          {/* G8: one footer row — the page-context line on the left, Cancel + Send on the right. */}
          <div className="flex flex-col gap-[14px] border-t border-neutral-border-soft pt-[18px] sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 text-[12px] font-semibold leading-[1.45] text-neutral-muted sm:max-w-[210px]" data-testid="issue-report-page-context">
            {/*
              #1416 item 4 → FEEDBACK_MODAL_SPEC §7 (Designer + PM, 18 Sep). PM-owned string.

              The bare "no transcript or audio" read as a promise that nothing the user contributes is
              sent, which is not true: the feedback box itself is submitted. PM's #1416 fix scoped it to
              what is not attached "automatically"; the spec keeps that meaning but leads with what IS sent,
              and drops "automatically" because it implies a manual attach path that does not exist (no
              audio is retained to attach). Never revert to the bare "no transcript or audio".

              The detail stays behind "What's included" so the default form remains short. The long
              introductory privacy block and the audio checkbox are deliberately NOT restored.
            */}
            Sent from <strong className="font-extrabold text-foreground">{pageContext.pageLabel}</strong>{selectedSessionLabel !== null && <> · linked to {selectedSessionLabel}</>} · only what you write here &mdash; no transcript or audio.{' '}
            <button type="button" onClick={() => setShowDisclosure((value) => !value)} className="font-extrabold text-neutral-heading underline-offset-2 hover:underline">What&apos;s included</button>
            {showDisclosure && (
              <p className="mt-2 leading-relaxed" data-testid="issue-report-disclosure">
                We attach an internal account reference, this screen, the app version, and basic browser and operating-system details. We don&rsquo;t automatically attach your email, name, credentials, transcript, or audio. Anything you type in the feedback box is included in your report. If you add an email address for follow-up, we store it with your message and remove it if your account is deleted. If you pick a session, we include a link to it so support can find it. The recording and transcript are not sent.
              </p>
            )}
          </div>
          <div className="flex shrink-0 items-center justify-end gap-[14px]">
            <button
              type="button"
              onClick={cancel}
              className="min-h-11 rounded-[11px] px-2 text-[14px] font-bold text-neutral-muted hover:text-neutral-heading focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            >
              Cancel
            </button>
            {/*
              G8 §8: Send is signature yellow with ink text. DISABLED is its own neutral state
              (`neutral-border` fill / `neutral-muted` text) — never the brand colour at reduced opacity, which reads as
              enabled-but-broken. The shared Button's `disabled:opacity-50` is exactly that, so Send
              is a plain button styled from the tokens.
            */}
            <button
              type="button"
              onClick={() => { void submit(); }}
              disabled={!canSubmit}
              data-testid="issue-report-submit"
              className="min-h-11 rounded-[11px] bg-signature px-[22px] py-[13px] text-[15px] font-extrabold text-ink transition-colors hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-neutral-border disabled:text-neutral-muted disabled:hover:brightness-100"
            >
              {isSubmitting ? 'Sending…' : 'Send'}
            </button>
          </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};
