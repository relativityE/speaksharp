/**
 * Meaning-based detection is ON BY DEFAULT for Focus Points (PO 2026-11-29: no separate opt-in). Opening Focus Points calls
 * this once: a browser that loaded the model before is made ready from the verified cache (no network for model files);
 * otherwise, or on a cache miss, the pinned files are downloaded once. Idempotent while loading or ready; never throws.
 */
import { getMeaningMatcher, type MeaningMatcher } from './MeaningMatcher';

export async function setUpMeaningDetection(matcher: MeaningMatcher = getMeaningMatcher()): Promise<void> {
    const kind = matcher.getStatus().kind;
    if (kind === 'ready' || kind === 'downloading') return;
    if (kind === 'consented') {
        await matcher.warmFromCache();
        if (matcher.isReady()) return;
    }
    await matcher.ensureLoaded().catch(() => {
        // The status already shows the failure and offers a retry.
    });
}

