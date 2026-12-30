import React from 'react';
import { Waveform } from './Waveform';
import { formatTimer } from '@/utils/sessionFormat';

/**
 * S-11 / `RECORDER_SPEC` §1, §4 — slot A in `after`. **The mic returns, in place, smaller.**
 *
 * This component replaces `PlaybackScrubber` outright. That component was a transport — play button,
 * elapsed/total readout, travelling playhead, per-line seek — with an `audioAvailable` flag that merely
 * hid the controls. Hiding them was the wrong shape: **audio is never written to disk and never leaves the
 * tab**, so there is nothing to play, and a hidden transport is a promise waiting to be re-enabled by
 * someone who does not know why it was switched off.
 *
 * So, deliberately absent: no play button, no scrubber, no playhead, no seek, no download, and **no
 * elapsed/total timecode** — the final duration only. The waveform here is a *picture of the run*.
 *
 * The mic is the same fill, glyph and halo as `before`, only scaled to sit in this row (§1): the run is
 * over, so the button is once again the way to start another, and the product's logo is never the element
 * that disappears.
 */
export interface RunShapeProps {
    /** The run's final duration. Shown alone — never as `elapsed / total`. Null = a saved take whose duration can't be read. */
    durationSeconds: number | null;
    /** Amplitude levels 0..1, peak-per-bucket, for the whole run. */
    amplitudes: number[];
    /** Line indices sitting on a filler: full height and signature colour in the flat resting shape. */
    fillerBars?: number[];
    /** Null means filler detection could not be verified; never show a stale marker. */
    fillerCount?: number | null;
    /** The take is still being finished, so its fillers are not counted yet: neither a number nor "unavailable" is true. */
    counting?: boolean;
    /** Start the next run. This is the same control the `before` state carries, at 42px instead of 76px. */
    onStart: () => void;
    /** Hide the filler legend where fillers are not marked (Focus Points keeps the shape amplitude-only). */
    showFillerLegend?: boolean;
    /**
     * True while a new recording cannot start (post-Stop finalization, an unresolved prior session). The
     * SAME gate the `before` mic uses, so the returned control never looks actionable when a press would be
     * swallowed — and never emits a choice receipt or rebinds a brief for a start that does not happen.
     */
    disabled?: boolean;
    /**
     * #1533 (Codex P2, PM FIX NOW) — WHY the mic is held, shown beside it: the owner-scoped Progress-gate notice
     * ("Finishing up your last session…"), the same copy the `before` mic shows. Desktop only: on phones the fixed
     * `MobileActionBar` already shows this exact notice, and a second copy would be a duplicate.
     */
    blockedReason?: string | null;
    /** What `blockedReason` is about, when it is not the last session finishing (the default). */
    blockedLabel?: string;
}

export const RunShape: React.FC<RunShapeProps> = ({
    durationSeconds, amplitudes, fillerBars, fillerCount = fillerBars?.length ?? null, counting = false, onStart, showFillerLegend = true, disabled = false, blockedReason = null, blockedLabel,
}) => {
    const showBlockedReason = disabled && !!blockedReason;
    const visibleFillerBars = showFillerLegend && !counting && fillerCount !== null && fillerCount > 0
        ? (fillerBars ?? []).filter(index => Number.isInteger(index) && index >= 0 && index < amplitudes.length) : [];
    return (
    <div
        className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-[14px] border border-neutral-border bg-white px-[22px] py-3.5"
        data-testid="run-shape"
    >
        <button
            type="button"
            onClick={onStart}
            disabled={disabled}
            data-testid="run-shape-mic"
            aria-label={!disabled ? 'Start recording' : blockedLabel ? `Start recording — unavailable: ${blockedLabel}` : 'Start recording — unavailable while your last session finishes'}
            aria-describedby={showBlockedReason ? 'run-shape-blocked-reason' : undefined}
            aria-pressed={false}
            className="grid h-[42px] w-[42px] shrink-0 place-items-center rounded-full bg-signature disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signature focus-visible:ring-offset-2"
            // The same halo as `before`, one step tighter (5px against 8px). Derived from the signature
            // role rather than a second literal yellow.
            style={{ boxShadow: '0 0 0 5px color-mix(in srgb, var(--brand-signature) 20%, transparent)' }}
        >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="var(--brand-ink)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="9" y="2" width="6" height="11" rx="3" />
                <path d="M5 10a7 7 0 0 0 14 0" />
                <line x1="12" y1="17" x2="12" y2="21" />
                <line x1="8.5" y1="21" x2="15.5" y2="21" />
            </svg>
        </button>

        {/* The final duration, alone. An elapsed/total pair would imply a position in something playing. */}
        <span
            className="whitespace-nowrap text-[15px] font-extrabold [font-variant-numeric:tabular-nums] text-neutral-body"
            data-testid="run-shape-duration"
        >
            {durationSeconds === null ? '—' : formatTimer(durationSeconds)}
        </span>

        {/* The track keeps a floor width, so on a phone the row wraps and the legend drops to its own
            line — rather than the fixed-width neighbours squeezing the run itself down to nothing. */}
        <div className="min-w-[96px] flex-1" data-testid="run-shape-track">
            <Waveform
                amplitudes={amplitudes}
                fillerBars={visibleFillerBars}
                height={34}
                data-testid="run-shape-waveform"
            />
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] font-semibold text-neutral-muted">
            <span data-testid="run-shape-audio-legend">Grey: audio level</span>
            {showFillerLegend && (
                <span
                    data-testid="run-shape-legend"
                    data-filler-count={fillerCount ?? undefined}
                    data-mark-count={visibleFillerBars.length}
                    className="inline-flex items-center gap-1"
                >
                    {counting ? 'Counting fillers…'
                        : fillerCount === null ? 'Filler detection unavailable'
                        : fillerCount === 0 ? 'Fillers: 0 detected (best effort)'
                            : visibleFillerBars.length === 0 ? 'Filler positions unavailable'
                                : <><span aria-hidden="true" className="h-3 w-1 rounded-sm bg-signature" />
                                    Amber: detected filler (approx. position)</>}
                </span>
            )}
        </div>

        {showBlockedReason && (
            // `role="status"`: a held start is a condition to read, not an interruption. Its own line under the row.
            <p
                id="run-shape-blocked-reason"
                role="status"
                data-testid="run-shape-blocked-reason"
                className="hidden basis-full text-[13px] font-semibold text-neutral-secondary md:block"
            >
                {blockedReason}
            </p>
        )}
    </div>
    );
};
