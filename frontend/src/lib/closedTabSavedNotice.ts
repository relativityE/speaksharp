import { mmss } from '@/lib/displayFormat';

/**
 * The notice a reopened page shows once it recovered such takes (Sam, Dec 8): recovered only through the last checkpoint,
 * with no transcript, History only. `durationSeconds` is the newest take's recovered length, its last checkpoint.
 */
export const closedTabSavedNotice = ({ count, durationSeconds }: { count: number; durationSeconds: number }): string =>
    count > 1
        ? `${count} takes ended before they were saved, so we recovered each only through its last checkpoint, with no transcript. They’re in History as interrupted and don’t count toward Progress, comparisons or coaching.`
        : `Your last take ended before it was saved, so we recovered it only through its last checkpoint (${mmss(durationSeconds)}), with no transcript. It’s in History as interrupted and doesn’t count toward Progress, comparisons or coaching.`;
