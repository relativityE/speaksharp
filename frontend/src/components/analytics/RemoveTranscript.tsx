import React, { useState } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { toast } from '@/lib/toast';
import { Button } from '@/components/ui/button';
import {
    AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { removeSavedTranscript } from '@/services/removeTranscript';

/** Every cached read that holds the transcript, its AI review, or a coaching step or tip taken from that review. */
const HOLDS_IT = ['session', 'sessionHistory', 'olderSessionHistory', 'recentPracticeSummary', 'repeatOrigin'] as const;

/** The same cached value with this session's transcript, AI review and every step or tip taken from it gone, the way the server now answers. All else stays. */
function withoutTranscript(value: unknown, sessionId: string): unknown {
    if (Array.isArray(value)) return value.map((item) => withoutTranscript(item, sessionId));
    if (!value || typeof value !== 'object') return value;
    const row = value as Record<string, unknown>;
    if (row.id === sessionId) {
        // The newest-session summary (`getRecentReviewable`) holds no transcript, only the step taken from its AI review (`fix`), or why there
        // was none (`noFix`). With that review gone it has neither.
        if ('fix' in row) return { ...row, fix: null, noFix: undefined };
        return { ...row, transcript: null, transcript_state: 'expired', ai_suggestions: null };
    }
    // A repeat of this session (`RepeatOriginView`): only the tip came from the removed words, so the link and its measurements stay.
    if (row.status === 'repeat' && row.originalSessionId === sessionId && (row.tip as { status?: unknown } | undefined)?.status === 'saved') return { ...row, tip: { status: 'not_saved' } };
    return Array.isArray(row.pages) ? { ...row, pages: withoutTranscript(row.pages, sessionId) } : value;
}

/** Takes the removed words off the page from what the server confirmed, so a refresh that fails can't leave them showing. */
async function forgetTranscript(queryClient: QueryClient, sessionId: string): Promise<void> {
    // First stop reads already under way: one that began before the removal could put the words back.
    await Promise.all(HOLDS_IT.map((key) => queryClient.cancelQueries({ queryKey: [key] })));
    for (const key of HOLDS_IT) {
        queryClient.setQueriesData({ queryKey: [key] }, (cached: unknown) => withoutTranscript(cached, sessionId));
        void queryClient.invalidateQueries({ queryKey: [key] });
    }
}

/** Acceptance criterion 20: remove the saved transcript of this one session. Asks first, because it can't be undone. */
export const RemoveTranscript: React.FC<{ sessionId: string; onRemoved: () => void }> = ({ sessionId, onRemoved }) => {
    const queryClient = useQueryClient();
    const [open, setOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [failed, setFailed] = useState(false);

    const remove = async () => {
        if (busy) return;
        setBusy(true);
        setFailed(false);
        const result = await removeSavedTranscript(sessionId);
        if (result === 'unconfirmed') setFailed(true);
        else {
            await forgetTranscript(queryClient, sessionId);
            setOpen(false);
            onRemoved();
            toast.success(result === 'removed' ? 'Transcript removed.' : 'This transcript was already removed.');
        }
        setBusy(false);
    };

    return (
        <>
            <Button variant="outline" size="sm" onClick={() => { setFailed(false); setOpen(true); }} data-testid="remove-transcript">Remove transcript</Button>
            <AlertDialog open={open} onOpenChange={(next) => { if (!busy) setOpen(next); }}>
                <AlertDialogContent data-testid="remove-transcript-dialog">
                    <AlertDialogHeader>
                        <AlertDialogTitle>Remove this transcript?</AlertDialogTitle>
                        <AlertDialogDescription>
                            This removes the words you said in this session, and the AI review written from them, from your account. It can’t be undone. Your pace, pauses, fillers, score and Focus Points results stay. If AI coaching already read this transcript, removing it here doesn’t take back what was sent.
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    {failed && <p role="alert" className="text-sm font-semibold text-state-error">We couldn’t confirm that your transcript was removed. Try again.</p>}
                    <AlertDialogFooter>
                        <AlertDialogCancel disabled={busy}>Keep it</AlertDialogCancel>
                        <Button onClick={() => { void remove(); }} disabled={busy} data-testid="remove-transcript-confirm">{busy ? 'Removing…' : 'Remove transcript'}</Button>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </>
    );
};
