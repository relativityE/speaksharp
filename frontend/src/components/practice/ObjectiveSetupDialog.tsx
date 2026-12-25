import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { PRODUCT_NAMES } from '@/constants/productNames';
import { useFocusMeaningSetup } from '@/hooks/useFocusMeaningSetup';
import { useMeaningFormOpen } from '@/services/objective/meaning/meaningBarHandover';
import { MeaningDownloadBar } from '@/components/session/MeaningDownloadBar';
import { ObjectiveSetupForm, type ObjectiveSetupInitial } from '@/components/session/ObjectiveSetupForm';

/**
 * #1046 slice 5b — the activated Focus Points entry.
 *
 * Hosts the capture form ({@link ObjectiveSetupForm}) in a modal. This REPLACES the pre-launch
 * "coming soon / notify me" dialog: Focus Points is real now, so the card opens this instead of the
 * waitlist. On a saved brief the form calls `onReady`, and the caller binds the brief + routes into the
 * session (the stop seam then finalizes per-point coverage — slice 5a).
 *
 * Radix Dialog supplies the focus trap / Escape / focus-return / background lock. The form owns its own
 * card chrome, so DialogContent is a transparent shell and the required accessible title is sr-only
 * (the form shows its own visible heading).
 */
export function ObjectiveSetupDialog({
    open,
    onOpenChange,
    onReady,
    initial,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    /** #1407 Edit: prefill the form from the brief being edited. Omit for a blank form (new set). */
    initial?: ObjectiveSetupInitial;
    /** Called once the brief is persisted; the caller binds it (with the declared point labels) and
     *  navigates into the session. */
    onReady: (result: { briefId: string; projectId: string; points: string[]; topic: string; paceGuideSecPerPoint: number | null }) => void;
}) {
    // #10: opening the points form is opening Focus Points, so the meaning model starts here, before the take needs it.
    const meaning = useFocusMeaningSetup(open);
    useMeaningFormOpen(open);
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent
                data-testid="objective-setup-dialog"
                className="max-w-lg border-0 bg-transparent p-0 shadow-none"
                // G17: Radix judges Escape against this layer's index from its last render. When the closing Products
                // menu's layer leaves just before the key, that index is stale and Radix drops the Escape. Radix marks
                // every Escape it handles (preventDefault), as does a child that consumes it, so close only on one
                // that nothing handled.
                onKeyDown={(event) => {
                    if (event.key === 'Escape' && !event.defaultPrevented) onOpenChange(false);
                }}
            >
                <DialogTitle className="sr-only">Set your {PRODUCT_NAMES.objective}</DialogTitle>
                <ObjectiveSetupForm onReady={onReady} initial={initial} />
                {/* That download shows here, over the card's own top padding, until the session page can show it. */}
                <MeaningDownloadBar status={meaning} className="absolute top-0 rounded-t-2xl" />
            </DialogContent>
        </Dialog>
    );
}

export default ObjectiveSetupDialog;
