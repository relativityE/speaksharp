/**
 * Meaning-based detection is ON BY DEFAULT for Focus Points (PO 2026-11-29: no separate opt-in). Opening Focus Points calls
 * this once: a browser that loaded the model before is made ready from the verified cache (no network for model files);
 * otherwise, or on a cache miss, the pinned files are downloaded once. Idempotent while loading or ready; after a failure only
 * an explicit retry (`{ retry: true }`, the Try again button) starts again. Never throws.
 */
import { getMeaningMatcher, type MeaningMatcher } from './MeaningMatcher';

export async function setUpMeaningDetection(matcher: MeaningMatcher = getMeaningMatcher(), options: { retry?: boolean } = {}): Promise<void> {
    const kind = matcher.getStatus().kind;
    if (kind === 'ready' || kind === 'downloading') return;
    // Review of #2010: after a failure, only the user's Try again starts another acquisition (never a remount).
    if (kind === 'failed' && !options.retry) return;
    if (kind === 'consented') {
        await matcher.warmFromCache();
        if (matcher.isReady()) return;
        // Review of #2010 at a7e12c32: only a true cache miss (back to `consented`) may download. A cache read that failed
        // for any other reason leaves `failed`, and from `failed` only the user's Try again acquires again.
        if (matcher.getStatus().kind === 'failed' && !options.retry) return;
    }
    await matcher.ensureLoaded().catch(() => {
        // The status already shows the failure and offers a retry.
    });
}

