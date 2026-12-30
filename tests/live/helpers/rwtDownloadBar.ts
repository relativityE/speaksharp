import type { Page } from '@playwright/test';
import { believedAt, type ModelTransfer, type WitnessFault } from './modelReuseWitness';
import { pinnedModelCaches, type PinnedCaches } from './rwtColdSwitch';

/**
 * PO human test 24 Dec: "no need to mention download size. Just progress bar shows user download status till 100%" and "we
 * already have that. confirm it works as expected". It did not: the speech bar read "Private Model Complete 100%" with about 3%
 * of the bytes here (HOLDS-BARS.md §1). Two causes:
 *   1. progressAggregator.ts:54-58 divides by the files reported so far; the two model files (97% of the bytes) start after the
 *      small ones finish, so it reaches 100 at about 2.7%, and its monotonic guard (:69) keeps it there for the whole download;
 *   2. TranscriptionService.ts:2068 (and useSessionStore's normalizer) read any percent in (0, 1] as a fraction: 0.6% shows 60%,
 *      1% shows 100% and "Download complete", then the bar drops back.
 *
 * This row watches the bar a person sees against the bytes the browser itself received, on the cold downloads the journeys
 * already make: J1.a row 3 (the first Open Mic press, speech only) and J3.a/J3.b rows 9–10 (Focus Points: meaning, then speech).
 * An in-page observer reads the bars on every change; each reading is matched in Node with the model witness's byte counter
 * (modelReuseWitness.ts snapshot(), no probe) at that moment. Judged once, after the existing waits. Per model family:
 *   FAIL complete-before-bytes: the bar shows ≥ 99%, "Complete", "Starting", "Download complete" or "Downloaded 100%" while ≥ 20% of
 *        that model's weights bytes are still to come, or one of its weights files was not yet requested;
 *   FAIL complete-before-stored: when the bar first says the download is over (100%, Complete, Starting, Download complete), the
 *        page's own Cache Storage lacks one of the model's pinned files;
 *   FAIL ahead-of-bytes: a bar more than 15 points above bytes received / bytes in the end;
 *   FAIL bar-went-back: one bar's value drops (or a second bar restarts lower) during the download;
 *   FAIL size-text-shown: any size (KB/MB/GB) visible at any reading (the debug-only STT badge and the size
 *        told before the first download, on the card and in Practice's first-visit line, excepted);
 *   FAIL open-mic-meaning-shown (Open Mic): any meaning bar, card or status line; Open Mic needs only speech;
 *   FAIL focus-ready-before-both (Focus Points): Start enabled while either model's weights are still to come or not stored;
 *   FAIL no-bar: a download of 2 s or more with no bar reading while its weights were arriving;
 *   FAIL bar-gone-before-complete (Sam, Dec 24): a cold model's bar was shown and then gone, with no reading or latched end that
 *        said the download was over (100%, Complete, Starting, Download complete) before it went;
 *   FAIL weights-downloaded-again (Sam, Dec 24): one of the model's weights files arrived over the network a second time (bytes > 0,
 *        not a 304), finished or not;
 *   HOLD not-cold (no first-load weights ≥ 1 MB in the window: a warm cache), bar-not-sampled (a download under 2 s with no
 *        reading), witness-blind (any witness fault), recorder-lost (the page reloaded or the recorder stopped answering),
 *        cache-unchecked / speech-cache-identity-unknown (the stored check could not be made),
 *        bar-reading-time-unproven: a reading came with no believable time, so later bytes may be credited to it;
 *   HOLD terminal-not-seen (Sam, Dec 24): a cold model whose bar never said it was over, and was not seen going away either: a
 *        bar that only showed 10% is never a PASS. The in-page recorder latches the end: a bar removed or hidden in the same task
 *        that set it to 100% is read from the removed (or hidden) element itself, so a 100% shown only briefly still counts;
 *   HOLD delivery-unproven: the record does not account for a pinned file's whole reviewed size (a span missing or too much, an id
 *        sent twice, another status, kept weights, a weights file with no request of its own on record, or more than one answer for
 *        it: what an earlier try brought is not shown to be still here), or the bar is only ahead if the most those files can have
 *        delivered is not so;
 *   HOLD transfer-unfinished (Sam, Dec 24): one of the model's transfers in the window never finished (still running or failed),
 *        so its bytes, and every share judged against them, are not complete.
 * What a file has delivered is counted as the bar itself counts it: decoded body bytes the browser handed over, against the file's
 * reviewed size. Nightly 51804393186 (J1.a, J3.a, J3.b): the browser reports the network bytes of the same data apart and can do so
 * later, and in other units (compression differs by file), so they never decide what a bar may show.
 * Beside an ahead bar the codes also say how far (15-25, 25-50, over-50 points), which reading showed it (ahead-by-…), and whether
 * the browser's network count trailed the delivered data (network-count-late) or a byte event had no time of its own
 * (bytes-timed-on-arrival). They name a cause and never decide the verdict.
 * Evidence is closed codes, percents, shares, counts and booleans only.
 */
export const DOWNLOAD_BAR_ROW = 'download bar shows only what has arrived, to 100%';
export const DOWNLOAD_BAR_ROW_ID = 'download-bar-truthful';
/** A bar may read complete only when less than this share of its model's weights bytes is still to come (20% of 80 MB = 16 MB). */
export const COMPLETE_LATE_SHARE = 0.2;
/** How far a bar may run above bytes received / bytes in the end (compression and header bytes, the event lag). */
export const AHEAD_POINTS = 15;
/** A download this short with no bar reading is held; from NO_BAR_MS on it is a failure (the PO wants a bar until 100%). */
export const SAMPLE_MIN_MS = 1_000;
export const NO_BAR_MS = 2_000;
const WEIGHTS_MIN_BYTES = 1_000_000;
const WEIGHTS = /\.(?:onnx|ort)(?:_data)?$/i;
const TICK_MS = 250;

type Verdict = 'PASS' | 'FAIL' | 'HOLD';
export type BarFamily = 'speech' | 'meaning';
export type BarMode = 'open-mic' | 'focus';
/** What the page shows, read in one task. Words are closed codes, numbers are the percents the page renders. */
export type BarReading = {
    /** StatusNotificationBar.tsx `background-task-indicator` ("Private Model", "Downloading..." / "Starting..." / "Complete", N%, fill). */
    indicator: { pct: number | null; fill: number | null; word: 'downloading' | 'starting' | 'complete' | 'other' } | null;
    /** MicCard.tsx `mic-progress` ("N%" / "N% downloaded — …"). */
    micPct: number | null;
    /** `status-message-text` when it speaks of a download: which model, its percent, and whether it says the download is over. */
    status: { family: BarFamily; pct: number | null; complete: boolean } | null;
    /** FocusMeaningOptIn.tsx `focus-meaning-progress`: its progressbar's aria-valuenow, the fill, and the line's word. */
    meaning: { pct: number | null; fill: number | null; word: 'downloading' | 'loading' | 'starting' | 'other' } | null;
    /** Any meaning card, bar or status line on screen. */
    meaningShown: boolean;
    /** Any visible size text; null when not read at this reading (it is read at most every 500 ms). */
    sizeText: boolean | null;
    startEnabled: boolean;
    /** The take is recording (`data-runtime-state`): the model setup can start it itself, with no enabled Start ever shown. */
    recording?: boolean;
    meaningReady: boolean;
};
export type FamilyBytes = Record<BarFamily, { all: number; weights: number; weightsRequested: number }>;
/** `bytes`: what is proven here by then. `most`: the most that can have been here (absent: the same). A bar over `most` fails; one only over `bytes` holds. */
export type BarSample = { atMs: number; reading: BarReading; bytes: FamilyBytes; most?: FamilyBytes;
    /** The browser's network count by then, as a percent of its own end, and whether every byte event had its own time. For the cause codes only. */
    network?: Partial<Record<BarFamily, { share: number; timed: boolean }>> };
export type ByteTick = { atMs: number; bytes: FamilyBytes };
export type StoredCheck = { family: BarFamily; reason: 'complete' | 'start'; atMs: number; bytes: FamilyBytes } & ({ present: number; pinned: number } | { unavailable: true });
/** The in-page latch: a bar that said the download was over (100%, Complete, Starting) in the same task it was removed or hidden. */
export type TerminalLatch = { family: BarFamily; atMs: number; bytes: FamilyBytes; most?: FamilyBytes };
export type BarInput = {
    mode: BarMode; samples: readonly BarSample[]; ticks: readonly ByteTick[]; checks: readonly StoredCheck[];
    /** The window's model transfers at the end (those that began after the recorder started). */
    transfers: readonly ModelTransfer[];
    /** Weights files each model must request (from the pins); null when unknown. */
    expectedWeights: Record<BarFamily, number | null>;
    /** Each model's whole size from the reviewed pins, when the samples count delivered bodies. Absent: the transfers' own totals. */
    sizes?: Partial<Record<BarFamily, { all: number; weights: number }>>;
    /** Models with a pinned file whose delivery the record does not prove. */
    unproven?: readonly BarFamily[];
    faults: readonly string[]; recorderLost: boolean;
    /** Held before judging: the recorder never started, or the speech cache cannot be named. */
    holds?: readonly string[];
    /** Latched ends the readings could not show (installBarRecorderInPage). Absent: none. */
    terminals?: readonly TerminalLatch[];
};
export type BarFamilyEvidence = { cold: boolean; totalBytes: number; downloadMs: number | null; readings: number; maxBarPct: number | null;
    maxAheadPoints: number | null; firstCompleteAtSharePct: number | null; lateSharePctAtComplete: number | null; wentBack: boolean;
    storedAtComplete: string;
    /** How the end was witnessed: a reading, the in-page latch, the bar seen gone first, or not at all. */
    terminal: 'reading' | 'latched' | 'gone-before-complete' | 'not-seen' };
export type RowEvidence = Record<string, string | number | boolean | null>;
export type BarResult = { verdict: Verdict; codes: string[]; detail: string; rowEvidence: RowEvidence;
    evidence: { mode: BarMode; speech: BarFamilyEvidence | null; meaning: BarFamilyEvidence | null; sizeTextSeen: boolean; meaningShown: boolean;
        startEnabledAtSharePct: number | null; samples: number } };

export const DOWNLOAD_BAR_DETAIL = Object.freeze({
    PASS: 'every download bar rose with the bytes received and reached 100% only once its model was here and stored, with no size shown',
    FAIL: 'a download bar ran ahead of the bytes, read complete early, went back, showed a size, or Start came before both models',
    HOLD: 'the cold model download and its bar were not fully witnessed',
});

const FAMILIES: Record<BarMode, readonly BarFamily[]> = { 'open-mic': ['speech'], focus: ['speech', 'meaning'] };

/** The bytes the browser received so far per model family, from the witness's transfers in the window. */
export function familyBytes(transfers: readonly ModelTransfer[]): FamilyBytes {
    const out: FamilyBytes = { speech: { all: 0, weights: 0, weightsRequested: 0 }, meaning: { all: 0, weights: 0, weightsRequested: 0 } };
    for (const t of transfers) {
        if (t.family !== 'speech' && t.family !== 'meaning') continue;
        const b = t.status === 304 ? 0 : t.bytes;
        out[t.family].all += b;
        if (t.weights) { out[t.family].weights += b; out[t.family].weightsRequested += 1; }
    }
    return out;
}

type SizedFile = { url: string; bytes: number | null };
const isWeights = (file: SizedFile) => WEIGHTS.test(new URL(file.url).pathname);
/** The rows of one pinned file. A row that never carried its body record proves nothing. */
const rowsOf = (transfers: readonly ModelTransfer[], file: SizedFile) => transfers.filter((t) => t.body?.url === file.url);
/**
 * Whether the whole record accounts for this file: a finished network answer that handed over exactly its reviewed size, and for
 * weights the only answer. A transfer that never finished has its own HOLD (transfer-unfinished), whatever it delivered.
 */
function deliveryProven(file: SizedFile, whole: readonly ModelTransfer[]): boolean {
    if (file.bytes === null) return false;
    const answers = rowsOf(whole, file).filter((t) => t.body!.from !== 'refused');
    const accounted = answers.some((t) => t.body!.from === 'network' && (!t.finished || t.body!.deliveredEnd === file.bytes));
    if (isWeights(file)) return answers.length === 1 && accounted;
    // A small file not asked for in the window, or answered by a kept copy, is given nothing and only widens the bounds.
    return accounted || (rowsOf(whole, file).length === answers.length && answers.every((t) => t.body!.from === 'kept'));
}
/**
 * What the pinned files had delivered by one moment (`then`), in the bar's own unit: decoded bytes against each file's reviewed size.
 * Nothing is scaled up: bytes the record misses are never credited (`bytes`), only allowed for (`most`).
 */
function bodiesBy(files: readonly SizedFile[], whole: readonly ModelTransfer[], then: readonly ModelTransfer[]) {
    const sum = { least: { all: 0, weights: 0 }, most: { all: 0, weights: 0 } };
    for (const file of files) {
        const size = file.bytes ?? 0;
        const within = (n: number) => Math.min(size, Math.max(0, n));
        const bounds = rowsOf(whole, file).length === 0 ? [[0, size]] : rowsOf(then, file).map((t) => {
            const { delivered, deliveredEnd, from } = t.body!;
            if (from === 'refused') return [0, 0];
            if (from !== 'network') return [0, size];
            if (!t.finished) return [within(delivered), within(delivered)];
            return [within(delivered - Math.max(0, deliveredEnd - size)), within(delivered + Math.max(0, size - deliveredEnd))];
        });
        // Asked for more than once: only the newest try is surely here, unless one already handed over the whole file.
        const least = Math.max(0, bounds[bounds.length - 1]?.[0] ?? 0, ...bounds.map(([low]) => (low === size ? low : 0)));
        const most = Math.max(0, ...bounds.map(([, high]) => high));
        sum.least.all += least; sum.most.all += most;
        if (isWeights(file)) { sum.least.weights += least; sum.most.weights += most; }
    }
    return sum;
}

/** Pinned weights files asked for by then, each counted once. One with no request on record at all is not known to be late (it holds). */
const weightsAsked = (files: readonly SizedFile[], whole: readonly ModelTransfer[], then: readonly ModelTransfer[]) =>
    files.filter((f) => isWeights(f) && (rowsOf(then, f).length > 0 || rowsOf(whole, f).length === 0)).length;

/** The fixed codes for how far ahead the worst reading was, which readings showed it, and what the network count said then. */
function aheadCodes(family: BarFamily, worst: { points: number; delivered: number; network?: { share: number; timed: boolean } }, sources: ReadonlySet<string>): string[] {
    const band = worst.points > 50 ? 'over-50' : worst.points > 25 ? '25-50' : '15-25';
    return [`${family}-ahead-${band}`, ...[...sources].sort().map((s) => `${family}-ahead-by-${s.replace(/^status-.*/, 'status')}`),
        ...(worst.network && worst.delivered - worst.network.share > AHEAD_POINTS ? [`${family}-network-count-late`] : []),
        ...(worst.network?.timed === false ? [`${family}-bytes-timed-on-arrival`] : [])];
}

/**
 * The bar values a reading shows for one model; `done`: it says the download is over (100%, "Complete", "Starting",
 * "Download complete", "Downloaded 100%"); `complete`: done or at 99% (judged against the bytes still to come).
 */
function barOf(r: BarReading, family: BarFamily): { values: Array<[string, number]>; complete: boolean; done: boolean; any: boolean } {
    const values: Array<[string, number]> = [];
    let done = false;
    const add = (source: string, v: number | null | undefined) => { if (typeof v === 'number' && Number.isFinite(v)) values.push([source, v]); };
    if (family === 'speech') {
        if (r.indicator) {
            add('indicator', r.indicator.pct); add('indicator-fill', r.indicator.fill);
            if (r.indicator.word === 'complete' || r.indicator.word === 'starting') done = true;
        }
        add('mic', r.micPct);
    } else if (r.meaning) {
        add('meaning', r.meaning.pct); add('meaning-fill', r.meaning.fill);
        if (r.meaning.word === 'starting') done = true;
    }
    if (r.status?.family === family) { add(`status-${family}`, r.status.pct); if (r.status.complete) done = true; }
    if (values.some(([, v]) => v >= 100)) done = true;
    return { values, done, complete: done || values.some(([, v]) => v >= 99), any: values.length > 0 || done };
}

/** No bar of this model is on screen at all (not one that only lacks a number for a moment). */
function barGone(r: BarReading, family: BarFamily): boolean {
    if (r.status?.family === family) return false;
    return family === 'speech' ? r.indicator === null && r.micPct === null : r.meaning === null;
}

const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);

/** FAIL beats HOLD beats PASS. Pure: unit tests drive today's aggregator, the fraction bug and the fixed bar through it. */
export function judgeDownloadBar(input: BarInput): BarResult {
    const { mode, samples, ticks, checks, transfers, expectedWeights, faults, recorderLost } = input;
    const fail: string[] = [];
    const hold: string[] = [];
    const cause: string[] = [];
    const end = familyBytes(transfers);
    const perFamily = (family: BarFamily): BarFamilyEvidence => {
        const total = input.sizes?.[family] ?? end[family];
        const cold = transfers.some((t) => t.family === family && t.weights && t.finished && t.status === 200 && t.bytes >= WEIGHTS_MIN_BYTES);
        // While its weights were arriving: from the first tick with weights bytes to the first tick holding all of them.
        // Every moment the bytes were read: the ticks, the readings and the stored checks.
        const points = [...ticks, ...samples, ...checks].map((p) => ({ atMs: p.atMs, bytes: p.bytes })).sort((a, b) => a.atMs - b.atMs);
        const started = points.find((t) => t.bytes[family].weights > 0);
        const finished = points.find((t) => total.weights > 0 && t.bytes[family].weights >= total.weights);
        const downloadMs = started && finished ? finished.atMs - started.atMs : null;
        let maxBar: number | null = null;
        let maxAhead: number | null = null;
        let firstComplete: { atMs: number; bytes: FamilyBytes } | null = null;
        let completeBy: 'reading' | 'latched' | null = null;
        let goneBeforeComplete = false;
        let shownBefore = false;
        let wentBack = false;
        const last = new Map<string, number>();
        let readings = 0;
        let failedEarly = false;
        let ahead = false;
        let worst: Parameters<typeof aheadCodes>[1] | null = null;
        const aheadBy = new Set<string>();
        let unproven = input.unproven?.includes(family) ?? false;
        /** Weights still to come at that moment: at least that share, and by the proven bytes alone. */
        const lateShare = (at: { bytes: FamilyBytes; most?: FamilyBytes }) => [at.most ?? at.bytes, at.bytes]
            .map((b) => (total.weights > 0 ? (total.weights - b[family].weights) / total.weights : 0));
        const judgeComplete = (at: { bytes: FamilyBytes; most?: FamilyBytes }) => {
            const [surely, perhaps] = lateShare(at);
            const notAsked = expectedWeights[family] !== null && at.bytes[family].weightsRequested < expectedWeights[family]!;
            if (surely >= COMPLETE_LATE_SHARE || notAsked) failedEarly = true;
            else if (perhaps >= COMPLETE_LATE_SHARE) unproven = true;
        };
        const latches = (input.terminals ?? []).filter((l) => l.family === family).sort((a, b) => a.atMs - b.atMs);
        const latchedBy = (atMs: number) => latches.some((l) => l.atMs <= atMs);
        for (const s of samples) {
            const bar = barOf(s.reading, family);
            if (!bar.any) {
                // Shown, then gone (no bar of this model on screen at all), with no end said by a reading or latched before it: the
                // bar left before its download was over.
                if (shownBefore && barGone(s.reading, family) && !firstComplete && !latchedBy(s.atMs)) goneBeforeComplete = true;
                continue;
            }
            shownBefore = true;
            readings += 1;
            const share = total.all > 0 ? (s.bytes[family].all / total.all) * 100 : 0;
            const mostShare = total.all > 0 ? ((s.most ?? s.bytes)[family].all / total.all) * 100 : 0;
            for (const [source, v] of bar.values) {
                maxBar = Math.max(maxBar ?? v, v);
                maxAhead = Math.max(maxAhead ?? v - share, v - share);
                if (v - mostShare > AHEAD_POINTS) ahead = true;
                else if (v - share > AHEAD_POINTS) unproven = true;
                if (v - share > AHEAD_POINTS) {
                    aheadBy.add(source);
                    if (!worst || v - share > worst.points) worst = { points: v - share, delivered: share, network: s.network?.[family] };
                }
                const before = last.get(source);
                if (before !== undefined && v < before) wentBack = true;
                last.set(source, v);
            }
            if (bar.done && !firstComplete) { firstComplete = s; completeBy = 'reading'; }
            if (bar.complete) judgeComplete(s);
        }
        // A latched end counts as the bar saying it was over, at the moment it was latched, and is judged against the bytes then.
        for (const l of latches) {
            if (!firstComplete || l.atMs < firstComplete.atMs) { firstComplete = l; completeBy = 'latched'; }
            judgeComplete(l);
        }
        if (failedEarly) fail.push(`${family}-complete-before-bytes`);
        if (ahead) fail.push(`${family}-ahead-of-bytes`);
        if (worst) cause.push(...aheadCodes(family, worst, aheadBy));
        if (unproven) hold.push(`${family}-delivery-unproven`);
        if (wentBack) fail.push(`${family}-bar-went-back`);
        const stored = checks.find((c) => c.family === family && c.reason === 'complete');
        let storedAtComplete = firstComplete ? 'unchecked' : 'no-complete';
        if (firstComplete && stored) {
            if ('unavailable' in stored) storedAtComplete = 'unavailable';
            else {
                storedAtComplete = `${stored.present}/${stored.pinned}`;
                if (stored.present < stored.pinned) fail.push(`${family}-complete-before-stored`);
            }
        }
        if (firstComplete && storedAtComplete === 'unchecked') hold.push(`${family}-cache-unchecked`);
        if (firstComplete && storedAtComplete === 'unavailable') hold.push(`${family}-cache-unchecked`);
        // Sam, Dec 24: every cold model needs its end witnessed; seen gone first FAILs, not seen at all HOLDs.
        // Sam, Dec 24 (0034, 2): a bar seen gone before its end stays gone-before-complete; a later 100% (read or latched) is another
        // bar's end and never cures the disappearance.
        const terminal: BarFamilyEvidence['terminal'] = goneBeforeComplete ? 'gone-before-complete' : completeBy ?? 'not-seen';
        // With no reading at all, bar-not-sampled / no-bar below already decide it.
        if (cold && terminal === 'gone-before-complete') fail.push(`${family}-bar-gone-before-complete`);
        else if (cold && terminal === 'not-seen' && readings > 0) hold.push(`${family}-terminal-not-seen`);
        // Sam, Dec 24: a weights file arriving a second time FAILs; any transfer that never finished leaves the bytes incomplete.
        const mine = transfers.filter((t) => t.family === family);
        if (mine.some((t) => t.weights && t.again === true && t.bytes > 0 && t.status !== 304)) fail.push(`${family}-weights-downloaded-again`);
        if (mine.some((t) => !t.finished)) hold.push(`${family}-transfer-unfinished`);
        if (!cold) hold.push(`${family}-not-cold`);
        else if (started && finished) {
            // The reading in effect when the weights started (a reading lasts until the next one), and every reading until they ended.
            const inEffect = [...samples].reverse().find((s) => s.atMs <= started.atMs);
            const during = [...(inEffect ? [inEffect] : []), ...samples].some((s) => barOf(s.reading, family).any && (s === inEffect
                || (s.atMs >= started.atMs && s.atMs <= finished.atMs) || (s.bytes[family].weights > 0 && s.bytes[family].weights < total.weights)));
            if (!during) {
                if (downloadMs! >= NO_BAR_MS) fail.push(`${family}-no-bar`);
                else hold.push(`${family}-bar-not-sampled`);
            }
        } else if (readings === 0) hold.push(`${family}-bar-not-sampled`);
        const firstShare = firstComplete && total.all > 0 ? pct(firstComplete.bytes[family].all, total.all) : null;
        const lateAt = firstComplete && total.weights > 0 ? pct(total.weights - firstComplete.bytes[family].weights, total.weights) : null;
        return { cold, totalBytes: total.all, downloadMs, readings, maxBarPct: maxBar, maxAheadPoints: maxAhead === null ? null : Math.round(maxAhead * 10) / 10,
            firstCompleteAtSharePct: firstShare, lateSharePctAtComplete: lateAt, wentBack, storedAtComplete, terminal };
    };
    const families = FAMILIES[mode];
    const speech = families.includes('speech') ? perFamily('speech') : null;
    const meaning = families.includes('meaning') ? perFamily('meaning') : null;
    const sizeTextSeen = samples.some((s) => s.reading.sizeText === true);
    if (sizeTextSeen) fail.push('size-text-shown');
    const meaningShown = samples.some((s) => s.reading.meaningShown);
    if (mode === 'open-mic' && meaningShown) fail.push('open-mic-meaning-shown');
    let startEnabledAtSharePct: number | null = null;
    if (mode === 'focus') {
        const firstStart = samples.find((s) => s.reading.startEnabled || s.reading.recording);
        if (firstStart) {
            const early = families.some((f) => {
                const total = (input.sizes?.[f] ?? end[f]).weights;
                const late = total > 0 ? (total - (firstStart.most ?? firstStart.bytes)[f].weights) / total : 1;
                const notAsked = expectedWeights[f] !== null && firstStart.bytes[f].weightsRequested < expectedWeights[f]!;
                return late >= COMPLETE_LATE_SHARE || notAsked;
            });
            const check = checks.filter((c) => c.reason === 'start');
            const notStored = check.some((c) => !('unavailable' in c) && c.present < c.pinned);
            if (early || notStored) fail.push('focus-ready-before-both');
            else if (check.length < families.length || check.some((c) => 'unavailable' in c)) hold.push('start-cache-unchecked');
            const both = families.reduce((s, f) => s + (input.sizes?.[f] ?? end[f]).all, 0);
            startEnabledAtSharePct = pct(families.reduce((s, f) => s + firstStart.bytes[f].all, 0), both);
        } else hold.push('start-not-seen'); // #10/#11: "Start waits for both" is unproven when no Start and no recording was read
    }
    if (recorderLost) hold.push('recorder-lost');
    hold.push(...(input.holds ?? []));
    if (faults.length) hold.push('witness-blind', ...new Set(faults));
    const codes = [...new Set([...fail, ...hold, ...cause])];
    const verdict: Verdict = fail.length ? 'FAIL' : hold.length ? 'HOLD' : 'PASS';
    const evidence: BarResult['evidence'] = { mode, speech, meaning, sizeTextSeen, meaningShown, startEnabledAtSharePct, samples: samples.length };
    return { verdict, codes, detail: DOWNLOAD_BAR_DETAIL[verdict], evidence, rowEvidence: { codes: codes.join(','), id: DOWNLOAD_BAR_ROW_ID, ...flatten(evidence) } };
}

function flatten(value: unknown, prefix = ''): RowEvidence {
    if (value === null || typeof value !== 'object') return { [prefix]: value as string | number | boolean | null };
    return Object.entries(value).reduce<RowEvidence>((out, [k, v]) => ({ ...out, ...flatten(v, prefix ? `${prefix}.${k}` : k) }), {});
}

type BarMessage = { kind: 'reading'; reading: BarReading } | { kind: 'stored'; family: BarFamily; reason: 'complete' | 'start'; present?: number; pinned?: number; unavailable?: boolean }
    | { kind: 'terminal'; family: BarFamily };

/**
 * IN THE PAGE (serialised by page.evaluate, so self-contained). Reads the bars on every DOM change and sends each new reading to
 * `binding`. The first time a model's bar reads complete, and the first time Start is enabled, it checks the page's own Cache
 * Storage for the pinned files (presence only: no body is read, no cache is created) and sends the count. `token` marks the
 * document: gone at the end means the page was replaced and the record is incomplete.
 */
export function installBarRecorderInPage(arg: { binding: string; token: string; pins: Array<{ family: BarFamily; cacheName: string; urls: string[] }> }): boolean {
    const w = window as unknown as Record<string, unknown>;
    const bound = w[arg.binding] as ((m: BarMessage, atMs: number) => Promise<void>) | undefined;
    if (typeof bound !== 'function') return false;
    const send = (m: BarMessage) => bound(m, Date.now()); // when the page showed it, not when this message is read
    const q = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
    const vis = (e: Element | null) => !!e && e.getClientRects().length > 0;
    const pctOf = (t: string | null | undefined) => { const m = /(\d{1,3})(?:[.,]\d+)?\s*%/.exec(t ?? ''); return m ? Number(m[1]) : null; };
    const widthOf = (e: Element | null) => { const m = /^\s*([\d.]+)%\s*$/.exec((e as HTMLElement | null)?.style?.width ?? ''); return m ? Math.round(Number(m[1])) : null; };
    const SIZE = /\b\d+(?:[.,]\d+)?\s?(?:KB|MB|GB|megabytes?)\b/i;
    let sizeAt = -Infinity;
    const sizeNow = (): boolean | null => {
        const now = performance.now();
        if (now - sizeAt < 500) return null;
        sizeAt = now;
        let text = document.body?.innerText ?? '';
        const badge = q('stt-identity-badge'); // dev/test-only debug badge (SttIdentityBadge.tsx), never shown to a person
        if (badge) text = text.replace(badge.innerText, '');
        // The sizes told before anything downloads: on the mic card (MicCard.tsx) and in the first-visit line on Practice, where the
        // Focus journey starts watching (AuthenticatedHome.tsx; nightly 52797861259, J3.a). A size anywhere else still fails.
        for (const id of ['speech-download-size', 'home-first-run']) {
            const told = q(id);
            if (told) text = text.replace(told.innerText, '');
        }
        return SIZE.test(text);
    };
    const read = (): BarReading => {
        const ind = q('background-task-indicator');
        const indText = vis(ind) ? ind!.textContent ?? '' : null;
        const mic = q('mic-progress');
        const st = q('status-message-text');
        const stText = vis(st) ? st!.textContent ?? '' : '';
        const stFamily: BarFamily = /meaning/i.test(stText) ? 'meaning' : 'speech';
        const stComplete = /download complete|downloaded 100%|loaded 100%/i.test(stText);
        const stPct = /download|loading|loaded/i.test(stText) ? pctOf(stText) : null;
        const card = q('focus-meaning-progress');
        const cardText = vis(card) ? card!.textContent ?? '' : null;
        const bar = card?.querySelector('[role="progressbar"]') ?? null;
        const now = bar?.getAttribute('aria-valuenow');
        const start = q('mic-start') as HTMLButtonElement | null;
        const meaningBar = document.querySelector('[role="progressbar"][aria-label*="eaning"]');
        return {
            indicator: indText === null ? null : { pct: pctOf(indText), fill: widthOf(ind!.querySelector('[style*="width"]')),
                word: /Complete/.test(indText) ? 'complete' : /Starting/.test(indText) ? 'starting' : /Downloading/.test(indText) ? 'downloading' : 'other' },
            micPct: vis(mic) ? pctOf(mic!.textContent) : null,
            status: stPct !== null || stComplete ? { family: stFamily, pct: stPct, complete: stComplete } : null,
            meaning: cardText === null ? null : { pct: now === null || now === undefined ? null : Number(now), fill: widthOf(bar?.firstElementChild ?? null),
                word: /\bStarting\b/.test(cardText) ? 'starting' : /^\s*Loading\b/.test(cardText) ? 'loading' : /^\s*Downloading\b/.test(cardText) ? 'downloading' : 'other' },
            meaningShown: ['focus-meaning-opt-in', 'focus-meaning-progress', 'focus-meaning-preparing', 'focus-meaning-ready', 'focus-meaning-failed'].some((id) => vis(q(id)))
                || vis(meaningBar) || (stText !== '' && stFamily === 'meaning'),
            sizeText: sizeNow(),
            startEnabled: vis(start) && !start!.disabled && start!.getAttribute('aria-disabled') !== 'true',
            recording: document.documentElement?.getAttribute?.('data-runtime-state') === 'RECORDING',
            meaningReady: vis(q('focus-meaning-ready')),
        };
    };
    const stored = async (family: BarFamily, reason: 'complete' | 'start') => {
        const pin = arg.pins.find((p) => p.family === family);
        try {
            if (!pin || typeof caches === 'undefined') { await send({ kind: 'stored', family, reason, unavailable: true }); return; }
            let present = 0;
            if (await caches.has(pin.cacheName)) {
                const cache = await caches.open(pin.cacheName);
                for (const url of pin.urls) if (await cache.match(url)) present += 1;
            }
            await send({ kind: 'stored', family, reason, present, pinned: pin.urls.length });
        } catch { await send({ kind: 'stored', family, reason, unavailable: true }).catch(() => undefined); }
    };
    // The latch (Sam, Dec 24): a bar can read 100% and go away in one task, which no reading of the document sees. So the end is
    // also read from each bar element as it leaves: removed (its subtree keeps its last text) or no longer visible.
    const BARS: Array<{ id: string; family: BarFamily | 'status' }> = [{ id: 'background-task-indicator', family: 'speech' }, { id: 'mic-progress', family: 'speech' },
        { id: 'focus-meaning-progress', family: 'meaning' }, { id: 'status-message-text', family: 'status' }];
    const endOf = (e: Element, family: BarFamily | 'status'): BarFamily | null => {
        const text = e.textContent ?? '';
        if (family === 'status') {
            if (!/download complete|downloaded 100%|loaded 100%/i.test(text) && !(/download|loading|loaded/i.test(text) && (pctOf(text) ?? 0) >= 100)) return null;
            return /meaning/i.test(text) ? 'meaning' : 'speech';
        }
        if (family === 'meaning') {
            const v = Number(e.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow'));
            return /\bStarting\b/.test(text) || v >= 100 || (pctOf(text) ?? 0) >= 100 ? 'meaning' : null;
        }
        return /Complete|Starting/.test(text) || (pctOf(text) ?? 0) >= 100 ? 'speech' : null;
    };
    const wasShown = new Set<string>();
    const latched = new Set<BarFamily>();
    const latch = (family: BarFamily | null) => {
        if (!family || latched.has(family)) return;
        latched.add(family);
        void send({ kind: 'terminal', family }).catch(() => undefined);
    };
    const leaving = (records: MutationRecord[]) => {
        for (const rec of records) {
            for (const node of Array.from(rec.removedNodes ?? []) as Element[]) {
                if (node?.nodeType !== 1 || typeof node.matches !== 'function') continue;
                for (const bar of BARS) {
                    const sel = `[data-testid="${bar.id}"]`;
                    for (const e of [...(node.matches(sel) ? [node] : []), ...Array.from(node.querySelectorAll(sel))]) if (wasShown.has(bar.id)) latch(endOf(e, bar.family));
                }
            }
        }
        for (const bar of BARS) {
            const e = q(bar.id);
            if (vis(e)) wasShown.add(bar.id);
            else if (e && wasShown.has(bar.id)) { latch(endOf(e, bar.family)); wasShown.delete(bar.id); }
            else if (!e) wasShown.delete(bar.id);
        }
    };
    const checked = new Set<string>();
    let last = '';
    const onChange = (records: MutationRecord[] = []) => {
        leaving(records);
        for (const family of latched) if (!checked.has(family)) { checked.add(family); void stored(family, 'complete'); }
        const r = read();
        const key = JSON.stringify({ ...r, sizeText: null });
        if (key === last && r.sizeText !== true) return;
        last = key;
        void send({ kind: 'reading', reading: r }).catch(() => undefined);
        // Said to be over (100%, Complete, Starting, Download complete): the moment the model's files must be stored.
        const speechDone = !!r.indicator && (r.indicator.word === 'complete' || r.indicator.word === 'starting' || (r.indicator.pct ?? 0) >= 100)
            || (r.micPct ?? 0) >= 100 || (r.status?.family === 'speech' && (r.status.complete || (r.status.pct ?? 0) >= 100));
        const meaningDone = !!r.meaning && (r.meaning.word === 'starting' || (r.meaning.pct ?? 0) >= 100)
            || (r.status?.family === 'meaning' && (r.status.complete || (r.status.pct ?? 0) >= 100));
        if (speechDone && !checked.has('speech')) { checked.add('speech'); void stored('speech', 'complete'); }
        if (meaningDone && !checked.has('meaning')) { checked.add('meaning'); void stored('meaning', 'complete'); }
        if ((r.startEnabled || r.recording) && !checked.has('start')) { checked.add('start'); for (const p of arg.pins) void stored(p.family, 'start'); }
    };
    const observer = new MutationObserver((records) => { onChange(records); });
    observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
    w.__ssBarRecorder = { token: arg.token, stop: () => { observer.disconnect(); } };
    onChange();
    return true;
}

/** IN THE PAGE: stop the recorder; false when this document is not the one it was installed in. */
export function stopBarRecorderInPage(token: string): boolean {
    const r = (window as unknown as { __ssBarRecorder?: { token: string; stop: () => void } }).__ssBarRecorder;
    if (!r || r.token !== token) return false;
    r.stop();
    return true;
}

type Witness = { snapshot(): ModelTransfer[]; snapshotAt?(atMs: number): ModelTransfer[]; faultsNow?(): WitnessFault[] };
export type BarRecorder = { finish(): Promise<BarResult> };

/**
 * Start watching the bars now, before the cold press. Never throws: a recorder that could not start is held, never a failed
 * journey, and nothing here presses, waits on or changes the page. `finish()` stops it and judges, after the leg's own wait.
 */
export async function startBarRecorder(page: Page, witness: Witness | null, options: { mode: BarMode; pins?: (origin: string) => PinnedCaches; now?: () => number; tickMs?: number }): Promise<BarRecorder> {
    const now = options.now ?? (() => Date.now());
    const base = witness ? witness.snapshot().length : 0;
    const windowed = () => (witness ? witness.snapshot().slice(base) : []);
    const samples: BarSample[] = [];
    const ticks: ByteTick[] = [];
    const checks: StoredCheck[] = [];
    const terminals: TerminalLatch[] = [];
    let open = true;
    let started = false;
    let untimed = false;
    const token = `bar-${now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const binding = `__ssBar_${token.replace(/[^a-z0-9]/gi, '_')}`;
    let pins: PinnedCaches | null = null;
    try { pins = (options.pins ?? pinnedModelCaches)(new URL(page.url()).origin); } catch { pins = null; }
    const pinList = pins ? (['speech', 'meaning'] as const).flatMap((f) => { const p = pins![f]; return p ? [{ family: f, cacheName: p.cacheName, urls: p.files.map((x) => x.url) }] : []; }) : [];
    const weightsOf = (f: BarFamily) => { const p = pins?.[f]; return p ? p.files.filter((x) => WEIGHTS.test(new URL(x.url).pathname)).length : null; };
    try {
        await page.exposeBinding(binding, (_source, message: BarMessage, shownAt?: unknown) => {
            if (!open) return;
            // A time that is missing, unreadable, after its arrival or long before it proves nothing. The reading is then judged at
            // its arrival, the most the browser can have had when the page showed it, so ahead of that still fails; and since
            // bytes that came in between may be credited, the row can hold but never pass.
            const arrived = now();
            const believed = believedAt(shownAt, arrived);
            if (!believed) untimed = true;
            const at = believed ? shownAt : arrived;
            const bytes = familyBytes(windowed());
            if (message.kind === 'reading') samples.push({ atMs: at, reading: message.reading, bytes });
            else if (message.kind === 'terminal') terminals.push({ family: message.family, atMs: at, bytes });
            else checks.push(message.unavailable ? { family: message.family, reason: message.reason, atMs: at, bytes, unavailable: true }
                : { family: message.family, reason: message.reason, atMs: at, bytes, present: message.present ?? 0, pinned: message.pinned ?? 0 });
        });
        started = await page.evaluate(installBarRecorderInPage, { binding, token, pins: pinList }).catch(() => false);
    } catch { started = false; }
    const timer = setInterval(() => { if (open) ticks.push({ atMs: now(), bytes: familyBytes(windowed()) }); }, options.tickMs ?? TICK_MS);
    (timer as { unref?: () => void }).unref?.(); // a journey that stops before finish() never waits on this
    ticks.push({ atMs: now(), bytes: familyBytes(windowed()) });
    return {
        async finish() {
            const same = started ? await page.evaluate(stopBarRecorderInPage, token).catch(() => false) : false;
            ticks.push({ atMs: now(), bytes: familyBytes(windowed()) });
            open = false;
            clearInterval(timer);
            const faults: string[] = witness ? [...(witness.faultsNow?.() ?? [])] : ['not-started'];
            const holds = [...(started ? [] : ['recorder-not-started']), ...(pins?.speech ? [] : ['speech-cache-identity-unknown']), ...(untimed && witness?.snapshotAt ? ['bar-reading-time-unproven'] : [])];
            // Every moment is judged against the bytes the browser itself had then, not those whose messages had reached this process:
            // on a one-second download, a message 60 ms late is worth more than the bar's whole allowance (nightly 51690450753, J1.a).
            // Bytes received after that moment still never count, so a bar that is early still fails.
            // Counted as the bar counts: each pinned file's delivered body against its reviewed size (bodiesBy).
            const at = witness?.snapshotAt ? (atMs: number) => witness.snapshotAt!(atMs).slice(base) : null;
            const whole = at ? at(Number.POSITIVE_INFINITY) : [];
            const sized = (['speech', 'meaning'] as const).flatMap((family) => (at && pins?.[family] ? [{ family, files: pins[family]!.files as SizedFile[] }] : []));
            const settled = <T extends { atMs: number; bytes: FamilyBytes }>(list: readonly T[]): (T & Pick<BarSample, 'most' | 'network'>)[] => (at ? list.map((p) => {
                const then = at(p.atMs);
                const bytes = familyBytes(then);
                const most = familyBytes(then);
                const network: BarSample['network'] = {};
                for (const { family, files } of sized) {
                    const bodies = bodiesBy(files, whole, then);
                    const weightsRequested = weightsAsked(files, whole, then);
                    network[family] = { share: pct(bytes[family].all, familyBytes(whole)[family].all) ?? 0, timed: then.every((t) => t.family !== family || t.body?.timed !== false) };
                    Object.assign(bytes[family], bodies.least, { weightsRequested });
                    Object.assign(most[family], bodies.most, { weightsRequested });
                }
                return { ...p, bytes, most, network };
            }) : [...list]);
            const sizes = Object.fromEntries(sized.map(({ family, files }) => [family, { all: files.reduce((n, f) => n + (f.bytes ?? 0), 0),
                weights: files.reduce((n, f) => n + (isWeights(f) ? f.bytes ?? 0 : 0), 0) }]));
            const unproven = sized.filter(({ files }) => files.some((f) => !deliveryProven(f, whole))).map(({ family }) => family);
            return judgeDownloadBar({ mode: options.mode, samples: settled(samples), ticks: settled(ticks), checks: settled(checks), terminals: settled(terminals), transfers: windowed(), sizes, unproven, faults, holds, recorderLost: started && !same,
                expectedWeights: { speech: weightsOf('speech'), meaning: weightsOf('meaning') } });
        },
    };
}
