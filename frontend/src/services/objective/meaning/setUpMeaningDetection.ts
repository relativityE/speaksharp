/**
 * Meaning-based detection is ON BY DEFAULT for Focus Points (PO 2026-11-29: no separate opt-in). Opening Focus Points calls
 * this once: a browser that loaded the model before is made ready from the verified cache (no network for model files);
 * otherwise, or on a cache miss, the pinned files are downloaded once. Idempotent while loading or ready; after a failure only
 * an explicit retry (`{ retry: true }`, the Try again button) starts again. Never throws.
 */
import { meaningFilesUnderWay } from './meaningFilesFetch';
import { getMeaningMatcher, type MeaningMatcher } from './MeaningMatcher';

/** The set-up under way for a matcher. Its cache look-up can end between two loads, when another caller must not start a third. */
const underWay = new WeakMap<MeaningMatcher, Promise<void>>();

export async function setUpMeaningDetection(matcher: MeaningMatcher = getMeaningMatcher(), options: { retry?: boolean } = {}): Promise<void> {
    const kind = matcher.getStatus().kind;
    if (kind === 'ready' || kind === 'downloading') return;
    const running = underWay.get(matcher);
    if (running && kind !== 'failed') return running; // a failure ends its set-up: Try again starts its own
    const run = setUp(matcher, options).finally(() => { if (underWay.get(matcher) === run) underWay.delete(matcher); });
    underWay.set(matcher, run);
    return run;
}

async function setUp(matcher: MeaningMatcher, options: { retry?: boolean }): Promise<void> {
    const kind = matcher.getStatus().kind;
    // Review of #2010: after a failure, only the user's Try again starts another acquisition (never a remount).
    if (kind === 'failed' && !options.retry) return;
    // Open Mic is already fetching the files: wait for that fetch, then load them. That fetch did not check files it found
    // already here, so the one load that follows may replace a corrupt one, and its bar carries on.
    const files = meaningFilesUnderWay();
    if (files && !(await matcher.follow(files))) return;
    if (!files && kind === 'consented') {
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
