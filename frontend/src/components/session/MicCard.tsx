import React from 'react';
import { SPEECH_MODEL_DOWNLOAD_MB } from '@/lib/localModelDownloadSize';
import { emitJourneyStep } from '@/services/telemetry/journeyStep';
import { pageModelLoadSource, type PageModelLoadSource } from '@/services/transcription/pageModelStatus';

/**
 * #1222 slot A (before) — the mic card. Sizes to content (~150px). STT is **Private only** (#1184/#1229):
 * there is NO engine selector here. The only control is an OS **microphone input-device** picker.
 *
 * Two rows (spec §3):
 *   One row (G16 D5): the mic button on the left — a 76px signature circle with a **real microphone glyph** (capsule body, arc, stand, base — never a
 *      dot/emoji) + "Start recording" — and `● Mic ready on this device` (+ the
 *      input-device picker) on the RIGHT, out of the reading path. Readiness is not progress, so its text
 *      is neutral and only the dot carries the progress hue (S-7). One instruction under the button: the old
 *      "aim for 60 seconds" duration target is gone (S-6) — pace belongs to Focus Points, where the user
 *      set one, and there it contradicted the user's own guide.
 *
 * A click that fails mic permission must NOT change the layout — the error renders in this card and the
 * page stays in `before` (spec §4). This component is presentational; the container owns permission state.
 */
export interface MicInputDevice {
    deviceId: string;
    label: string;
}

export interface MicCardProps {
    onStart: () => void;
    /** Available microphone input devices; when >1 the picker is interactive. */
    devices?: MicInputDevice[];
    selectedDeviceId?: string;
    onSelectDevice?: (deviceId: string) => void;
    /** Permission / device error — rendered in place; the page stays in `before`. */
    error?: string | null;
    /**
     * Private on-device model status (#1222 S12a parity): 'idle' | 'loading' | 'ready' |
     * 'download-required' | 'init-failed' | 'error'. Private needs a one-time local model download before it
     * can transcribe, so a first-time user must be able to trigger + watch that here.
     */
    privateModelStatus?: string;
    /**
     * Download/init progress while the model is loading, as the session store publishes it: an integer PERCENT,
     * 0–100 (`useSessionStore.normalizeModelLoadingProgress`), or null when there is none to show.
     */
    modelLoadingProgress?: number | null;
    /**
     * #11 — where a `loading` model comes from. Only `download` (the availability probe found the model missing) may be
     * labelled "Downloading"; a load from this device, or one whose source is unknown, reads "Preparing". Defaults to the
     * page's published source, which is set before `loading` is published, so the label is decided with the status.
     */
    modelLoadSource?: PageModelLoadSource | null;
    /** Begin the one-time model download (when download-required). */
    onDownloadModel?: () => void;
    /** Disable the primary control (busy: initialising / downloading / stopping). */
    disabled?: boolean;
    /**
     * #1354 — WHY the primary control is blocked, in the user's words, or null when it is not.
     *
     * Without this the card kept saying "Mic ready on this device" and "Press to start speaking" over
     * a button that could not be pressed. Telling someone to press a control you have disabled is the
     * contradiction this removes: the card must state the real reason instead.
     */
    blockedReason?: string | null;
    /** What `blockedReason` is about, when it is not the last session finishing (the default). */
    blockedLabel?: string;
    /**
     * #1258 C10 — a Start is in progress (press accepted, capture not yet live). The control keeps its size and place,
     * reads `Starting…` and is disabled; `Mic ready on this device` is hidden because it is not yet true.
     */
    starting?: boolean;
}

const MicGlyph: React.FC = () => (
    // Real microphone: capsule body + protective arc + stand + base. Drawn in ink (orange-fill text rule).
    <svg width="34" height="34" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="var(--brand-ink)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <rect x="9" y="2" width="6" height="11" rx="3" />
        <path d="M5 10a7 7 0 0 0 14 0" />
        <line x1="12" y1="17" x2="12" y2="21" />
        <line x1="8" y1="21" x2="16" y2="21" />
    </svg>
);

export const MicCard: React.FC<MicCardProps> = ({
    onStart, devices, selectedDeviceId, onSelectDevice, error,
    privateModelStatus = 'ready', modelLoadingProgress, modelLoadSource = pageModelLoadSource(), onDownloadModel, disabled,
    blockedReason, blockedLabel, starting = false,
}) => {
    const deviceList = devices ?? [];
    const hasPicker = deviceList.length > 0;

    // J5.b — `checking`: Private availability is not known yet, so the card claims nothing and the control is held.
    // `availability-unknown`: the check never answered within its bound, so the control is the cold one, worded as
    // conditional. Both come from `privateAvailability`; neither is ever a published model status.
    const checking = privateModelStatus === 'checking';
    const availabilityUnknown = privateModelStatus === 'availability-unknown';
    const downloadRequired = privateModelStatus === 'download-required' || availabilityUnknown;
    const loading = privateModelStatus === 'loading';
    // #11 (PO, Dec 23): a cache warm-up must not say "Downloading". The mic stays disabled for every `loading`.
    const downloading = loading && modelLoadSource === 'download';
    const loadingLabel = downloading ? 'Downloading private transcription…' : 'Preparing private transcription…';
    const modelError = privateModelStatus === 'init-failed' || privateModelStatus === 'error';
    // #1491 6238566653 — the prop is already a PERCENT. Reading it as a 0..1 fraction made every value from 1 upwards
    // render as 100%, so a cold Private download claimed to be complete from its first percent.
    const pct = typeof modelLoadingProgress === 'number' && Number.isFinite(modelLoadingProgress)
        ? Math.round(Math.max(0, Math.min(100, modelLoadingProgress))) : null;

    // Status line (top-left): ready / needs one-time download / DOWNLOADING (with %) / problem. While the
    // model downloads, this is the user's progress cue (it replaces the removed status-notification bar).
    // #1354: a setup action stays clickable, so a Progress block only applies to the ordinary start.
    // #1415 — A BLOCKED COLD START MUST SAY WHY.
    //
    // `downloadRequired` was excluded here, and that was correct while the cold control was a
    // setup-only action that bypassed the recording gate: there was no gate reason to report. Now the
    // cold press IS a recording request and IS gated — so the same exclusion left the user with a
    // disabled `Download & start recording` button beside "One-time download needed", and no hint
    // that an unresolved prior session is what actually stopped it. That is the unexplained-disabled
    // control this work exists to remove, reintroduced by the fix for it.
    //
    // `modelError` stays excluded: a failed setup is not blocked, it is actionable, and its retry
    // must keep its own copy.
    const isBlockedFromStart = !!blockedReason && !modelError;
    const status = isBlockedFromStart
        ? { dot: 'var(--brand-signature)', text: 'var(--brand-signature-text)', label: blockedLabel ?? 'Finishing your last session' }
        : checking
        ? { dot: 'var(--brand-neutral-secondary)', text: 'var(--brand-neutral-secondary)', label: 'Checking private transcription…' }
        : availabilityUnknown
        ? { dot: 'var(--brand-signature)', text: 'var(--brand-signature-text)', label: 'Couldn’t confirm the private model on this device' }
        : downloadRequired
        ? { dot: 'var(--brand-signature)', text: 'var(--brand-signature-text)', label: 'One-time download needed' }
        : loading
            ? { dot: 'var(--brand-signature)', text: 'var(--brand-signature-text)', label: pct != null ? `${loadingLabel} ${pct}%` : loadingLabel }
            : modelError
                ? { dot: 'var(--brand-error)', text: 'var(--brand-error)', label: 'Private transcription needs another try' }
                : { dot: 'var(--brand-progress-bar)', text: 'var(--brand-neutral-secondary)', label: 'Mic ready on this device' };

    // Primary action: download when required, RETRY after a setup failure, otherwise start. The mic is GREYED
    // OUT + disabled for the whole download (loading), then re-enabled to record once the model is ready.
    // #1258: a setup/retry action (download-required OR init-failed/error) is ALWAYS enabled and routes to the
    // Private setup entry point — a failed model setup must leave the user a clickable "Retry Private setup",
    // never a permanently-disabled control.
    // #1415 — THE COLD PATH IS ONE CLICK, AND IT SAYS SO.
    //
    // `downloadRequired` comes from the background availability pulse, which stops AT
    // DOWNLOAD_REQUIRED and downloads nothing — so the label is decided before any bytes move.
    //
    // Two failures are being avoided at once, and they pull in opposite directions. A control reading
    // "Press to start speaking" that silently pulls a one-time model download is an undisclosed
    // download. A control that only downloads, and needs a SECOND press to record, is the two-click
    // failure this issue exists to remove. So the cold control states both things it will do, and
    // doing them is a single activation: this press consents, prepares, and records.
    //
    // A model that FAILED setup is different: it keeps its own retry action, because retrying a broken
    // engine automatically would loop behind a spinner the user cannot escape.
    const isRetryAction = modelError;
    const isColdStart = downloadRequired && !modelError;
    const rawPrimaryHandler = isRetryAction ? (onDownloadModel ?? onStart) : onStart;
    /**
     * #1259 F03 — the OTHER "start speaking".
     *
     * This control and the Focus Points setup CTA read almost identically to a user and do entirely
     * different things: that one navigates, this one starts a recording (or, on the retry branch,
     * re-runs model setup). Recording the control's identity next to the action it actually performs
     * is what turns the collision into a measurement.
     *
     * The identity is a checked-in slug, not the visible label, because the label is exactly what is
     * expected to change once the naming is fixed — and the two controls must stay comparable across
     * that change.
     *
     * #1416 renamed the branch from `isSetupAction` to `isRetryAction`: a cold start now RECORDS
     * rather than only downloading, so it reports `start_recording` like any other start. Only the
     * failed-setup retry is a setup action, and the slugs say so.
     */
    const primaryHandler = () => {
        emitJourneyStep({
            step: 'cta_click',
            ctaId: isRetryAction ? 'mic_card_setup' : 'mic_card_primary',
            ctaAction: isRetryAction ? 'submit' : 'start_recording',
        });
        rawPrimaryHandler?.();
    };
    // #1415 — A COLD RECORDING REQUEST IS STILL A RECORDING REQUEST.
    //
    // Making every cold action unconditionally enabled bypassed the durable start gate that
    // `SessionOverhaulView` passes down — an unresolved Progress evidence gate, a stale client, an
    // active session in another tab. The old cold action only downloaded, so waving it through was
    // harmless; now that the same press RECORDS, waving it through would start a recording the gate
    // exists to prevent, and begin a large download on the way.
    //
    // The retry stays unconditionally enabled: a failed model setup must never be a dead end, and
    // retrying setup starts no recording.
    const primaryDisabled = starting || (isRetryAction ? false : (!!disabled || loading || checking));
    const primaryTitle = starting ? 'Starting…' : isBlockedFromStart
        ? (blockedLabel ? 'Start recording' : 'Just a moment…')
        : checking ? 'Checking…'
        : isColdStart
        ? 'Download & start recording'
        : modelError ? 'Retry Private setup'
        : loading ? (downloading ? 'Downloading…' : 'Preparing…') : 'Start recording';
    const primarySub = isBlockedFromStart
        ? blockedReason
        : checking ? 'Checking whether the private model is already on this device'
        : availabilityUnknown
        // J5.b: the disclosure for a check that never answered. It must not promise a download that may not happen.
        ? 'If the model isn’t on this device yet, it downloads once, then recording starts automatically'
        : isColdStart
        // The disclosure. It names the one-time download, says it stays on the device, AND says
        // recording follows automatically — so no part of what the press does is a surprise.
        ? 'One-time model download to this device, then recording starts automatically'
        : modelError ? 'Setup didn’t finish — retry. Your audio stays on your machine.'
        : loading ? (pct != null && downloading ? `${pct}% downloaded — the mic unlocks when it’s ready` : 'the mic unlocks when it’s ready')
        : null;

    return (
        <div className="rounded-xl border border-neutral-border bg-white p-4" data-testid="mic-card" data-model-status={privateModelStatus}>
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
                <button
                    type="button"
                    onClick={primaryHandler}
                    disabled={primaryDisabled}
                    aria-disabled={primaryDisabled}
                    aria-label={starting ? 'Starting…' : checking && !isBlockedFromStart ? 'Start recording — checking private transcription'
                        : isColdStart
                        ? 'Download & start recording'
                        : modelError ? 'Retry Private setup'
                        : isBlockedFromStart ? (blockedLabel ? `Start recording — unavailable: ${blockedLabel}` : 'Start recording — unavailable while your last session finishes')
                        : 'Start recording'}
                    data-testid={checking ? 'mic-checking' : isColdStart ? 'mic-download' : modelError ? 'mic-retry' : 'mic-start'}
                    className="flex min-w-0 flex-[1_1_16rem] items-center gap-4 rounded-lg text-left disabled:opacity-60"
                >
                    <span
                        className="relative flex h-[76px] w-[76px] shrink-0 items-center justify-center rounded-full bg-signature"
                        aria-hidden="true"
                    >
                        <MicGlyph />
                        {loading && pct != null && (
                            <span className="absolute -bottom-1 rounded-full bg-ink px-1.5 py-0.5 text-[10px] font-bold text-white" data-testid="mic-progress">{pct}%</span>
                        )}
                    </span>
                    <span>
                        <span className="block text-[17px] font-extrabold text-neutral-body">{primaryTitle}</span>
                        {primarySub && <span className="block text-[13px] text-neutral-secondary">{primarySub}</span>}
                        {isColdStart && <span data-testid="speech-download-size" className="block text-[13px] text-neutral-secondary">Typical first setup: about {SPEECH_MODEL_DOWNLOAD_MB} MB of speech model files, plus supporting runtime files.</span>}
                    </span>
                </button>
                {/* G16 D5 (Designer 2026-09-19): the device status sits RIGHT, where statuses go — out of the
                    reading path, so slot A's left edge reads mic → label → hint and the status is never read as
                    the button's label. The input-device picker stays beside it. */}
                <div className="flex shrink-0 items-center gap-3" data-testid="mic-status-row">
                    {/* #1258 C10 — hidden while a Start is in progress: "Mic ready" is not yet true. */}
                    {!starting && (
                        <span className="flex items-center gap-1.5 text-[13px] font-extrabold" style={{ color: status.text }} data-testid="mic-status">
                            <span className="inline-block h-2 w-2 rounded-full" style={{ backgroundColor: status.dot }} aria-hidden="true" />
                            {status.label}
                        </span>
                    )}
                    {hasPicker && (
                        <select
                            aria-label="Microphone input device"
                            data-testid="mic-device-select"
                            value={selectedDeviceId ?? deviceList[0].deviceId}
                            onChange={(e) => onSelectDevice?.(e.target.value)}
                            className="rounded-lg border border-neutral-border bg-white px-2 py-1 text-[13px] font-semibold text-neutral-body"
                        >
                            {deviceList.map((d) => (
                                <option key={d.deviceId} value={d.deviceId}>{d.label}</option>
                            ))}
                        </select>
                    )}
                </div>
            </div>

            {error && (
                <p className="mt-3 rounded-lg bg-state-error-ground px-3 py-2 text-[13px] font-semibold text-state-error" role="alert" data-testid="mic-error">
                    {error}
                </p>
            )}
        </div>
    );
};
