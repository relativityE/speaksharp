import React from 'react';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import { ProgressIndicator } from './ProgressIndicator';
import { FILLER_METHOD_DIFFERS_COPY, sameFillerMethod } from '@/contracts/fillerMethod';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

interface SessionMetrics {
    id: string;
    created_at: string;
    // #1047: transcript-derived metrics are `null` when transcript-state provenance says they are not
    // measured (not_captured / expired-without-persisted). Rendered as "Not measured", never as a sentinel 0.
    wpm: number | null;
    /** PO 2026-12-24 (#45): the same three measures as a Recent sessions row; Clear delivery is not compared. */
    pauses_per_min: number | null;
    fillers_per_min: number | null;
    /** The take's saved measurements, which say how its fillers were counted (#1818). */
    measurements?: unknown;
    duration_seconds: number;
}

interface SessionComparisonDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    sessions: [SessionMetrics, SessionMetrics];
}

export const SessionComparisonDialog: React.FC<SessionComparisonDialogProps> = ({
    open,
    onOpenChange,
    sessions,
}) => {
    const [session1, session2] = sessions;

    const formatDate = (dateString: string) => {
        return new Date(dateString).toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
        });
    };

    const formatDuration = (seconds: number) => {
        const mins = Math.floor(seconds / 60);
        const secs = seconds % 60;
        return `${mins}m ${secs}s`;
    };

    // #1047: a null (unmeasured) transcript-derived metric renders as "Not measured", never a fabricated number.
    const metric = (v: number | null) => (v === null ? 'Not measured' : v);
    /** A per-minute rate, with the one decimal the Recent sessions row shows. */
    const rate = (v: number | null) => (v === null ? 'Not measured' : v.toFixed(1));

    // A delta is only shown when BOTH sessions measured the metric; otherwise an honest "Not measured" row.
    const renderDelta = (label: string, value: number | null, previousValue: number | null, opts: { inverse?: boolean; neutral?: boolean; decimals?: number } = {}) => {
        if (value === null || previousValue === null) {
            return (
                <div className="flex items-center justify-between" data-testid="improvement-indicator">
                    <span className="text-sm text-muted-foreground">{label}</span>
                    <span className="font-medium">Not measured</span>
                </div>
            );
        }
        return (
            <ProgressIndicator
                label={label}
                value={value}
                previousValue={previousValue}
                decimals={opts.decimals}
                inverse={opts.inverse}
                neutral={opts.neutral}
                data-testid="improvement-indicator"
            />
        );
    };

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-w-4xl" aria-label="Session Comparison">
                <DialogHeader>
                    <DialogTitle>Session Comparison</DialogTitle>
                    <DialogDescription>
                        Compare metrics between two practice sessions
                    </DialogDescription>
                </DialogHeader>

                <div className="grid grid-cols-2 gap-4 mt-4">
                    {/* Session 1 */}
                    <Card>
                        <CardHeader>
                            <CardTitle className="text-base">Session 1</CardTitle>
                            <p className="text-sm text-muted-foreground">{formatDate(session1.created_at)}</p>
                        </CardHeader>
                        <CardContent className="space-y-2">
                            <div>
                                <span className="text-sm text-muted-foreground">Duration:</span>
                                <span className="ml-2 font-medium">{formatDuration(session1.duration_seconds)}</span>
                            </div>
                            <div>
                                <span className="text-sm text-muted-foreground">Pace (wpm):</span>
                                <span className="ml-2 font-medium">{metric(session1.wpm)}</span>
                            </div>
                            <div>
                                <span className="text-sm text-muted-foreground">Pauses (/min):</span>
                                <span className="ml-2 font-medium">{rate(session1.pauses_per_min)}</span>
                            </div>
                            <div>
                                <span className="text-sm text-muted-foreground">Fillers (/min):</span>
                                <span className="ml-2 font-medium">{rate(session1.fillers_per_min)}</span>
                            </div>
                        </CardContent>
                    </Card>

                    {/* Session 2 */}
                    <Card>
                        <CardHeader>
                            <CardTitle className="text-base">Session 2</CardTitle>
                            <p className="text-sm text-muted-foreground">{formatDate(session2.created_at)}</p>
                        </CardHeader>
                        <CardContent className="space-y-2">
                            <div>
                                <span className="text-sm text-muted-foreground">Duration:</span>
                                <span className="ml-2 font-medium">{formatDuration(session2.duration_seconds)}</span>
                            </div>
                            <div>
                                <span className="text-sm text-muted-foreground">Pace (wpm):</span>
                                <span className="ml-2 font-medium">{metric(session2.wpm)}</span>
                            </div>
                            <div>
                                <span className="text-sm text-muted-foreground">Pauses (/min):</span>
                                <span className="ml-2 font-medium">{rate(session2.pauses_per_min)}</span>
                            </div>
                            <div>
                                <span className="text-sm text-muted-foreground">Fillers (/min):</span>
                                <span className="ml-2 font-medium">{rate(session2.fillers_per_min)}</span>
                            </div>
                        </CardContent>
                    </Card>
                </div>

                {/* Progress Indicators */}
                <Card className="mt-4">
                    <CardHeader>
                        <CardTitle className="text-base">Progress Analysis</CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-3">
                        {/* #1047: a delta is only meaningful when BOTH sessions measured the metric. When
                            either side is unmeasured (null), show an honest "Not measured" row instead of a fabricated
                            improvement/regression against a sentinel 0. */}
                        {/* Pace and pauses have a target range, so a bigger number is neither better nor worse: no colour. */}
                        {renderDelta('Pace (wpm)', session2.wpm, session1.wpm, { neutral: true })}
                        {renderDelta('Pauses (/min)', session2.pauses_per_min, session1.pauses_per_min, { neutral: true, decimals: 1 })}
                        {session1.fillers_per_min !== null && session2.fillers_per_min !== null && !sameFillerMethod(session1.measurements, session2.measurements)
                            ? <p className="text-sm text-muted-foreground" data-testid="filler-method-differs">{FILLER_METHOD_DIFFERS_COPY}</p>
                            : renderDelta('Fillers (/min)', session2.fillers_per_min, session1.fillers_per_min, { inverse: true, decimals: 1 })}
                    </CardContent>
                </Card>
            </DialogContent>
        </Dialog>
    );
};
