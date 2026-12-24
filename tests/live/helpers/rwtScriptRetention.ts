/**
 * #36 (nightly audit Dec 23) — "known script retained": the first take's SAVED transcript keeps the words of the pinned
 * script the fixture speaks. Today a dropped stretch of speech only turns the `filler "<word>" vs corpus` rows HOLD (their
 * anchor goes missing, rwtFillerReference.ts), so the December loss of about 30 words would never FAIL. This row FAILs it.
 *
 * Rule (the PM's ruling, Dec 23: "fixed-script ordered lexical retention ... ≥90% of annotated non-filler sequence (LCS, no
 * duplicate credit), require opening/middle/tail known anchors and retain existing WER gate"). Pure and deterministic:
 *  - script and transcript are word sequences: lower case, punctuation and apostrophes ignored, the digits 0-10 read as their
 *    words, and every annotated hesitation (um, uh, ah, "you know" and their declared variants) left out on BOTH sides, so a
 *    filler is never credited here (the filler rows judge fillers);
 *  - retention = the longest common subsequence of the script's non-filler words in the transcript, in order. Each script word
 *    is matched at most once, and every repeat of a 4-word script stretch is dropped before alignment, so repeating a stretch
 *    can never raise the score (no duplicate credit). PASS needs
 *    kept/total >= SCRIPT_RETENTION_MIN_RATIO (0.90); the row reports kept/total;
 *  - the three pinned anchors (opening, middle, tail; 6 script words each) must each be retained: at most one of its words
 *    missing (one legitimate correction) and its matched words contiguous in the transcript (at most one word inserted).
 *    A missing anchor is a lost segment;
 *  - duplicate padding: any 4 consecutive script words (no 4-word span repeats in the script) heard more than once FAILs, on
 *    top of earning nothing;
 *  - saved vs reopened: when the reopened detail's transcript is proved different from the saved one, the row FAILs;
 *  - HOLD only when the script or the saved transcript is unavailable (no pinned script for this fixture entry, or no saved
 *    transcript string). An empty saved transcript is a total loss (FAIL), never HOLD. Missing evidence is never PASS.
 *  - Individual word corrections pass: each costs one word of the ratio and at most one word of an anchor.
 * The existing WER gates (tests/evidence/werMetric.ts and its callers) are separate and unchanged.
 *
 * Content-free: the verdict carries counts, booleans and a coarse position only, never a word of the script or the transcript.
 */
import { createHash } from 'node:crypto';
import { OPEN_MIC_TTS_IDENTITY, REFERENCE_VARIANTS } from './rwtFillerReference';

export const SCRIPT_RETENTION_ROW = 'known script retained';

/**
 * The OPEN_MIC script, byte for byte the TTS input in tests/fixtures/rwt/generate-rwt-tts-fixtures.sh (OPEN_MIC=, line 22), which
 * produced open_mic_tts.wav (sha256 in OPEN_MIC_TTS_IDENTITY). Pinned here, with its own sha256, in reviewed executable code like
 * the filler annotations (#1720); tests/unit/rwtScriptRetention.test.ts fails if the generator's text or this digest drifts.
 * The fixture audio is unchanged.
 */
export const OPEN_MIC_TTS_SCRIPT = 'Good morning. Today I want to explain a change to how our team schedules work. Um, deadlines live in different places, which makes updates easy to miss. Uh, I propose a shared board showing each task\'s owner and due date. We will pilot it with one team for two weeks. Um, each morning the board will highlight work due soon. You know, that gives us time to ask for help before a deadline passes. Uh, every Friday we will review which reminders helped. Um, success means fewer missed deadlines and less time asking for status. If the pilot works, we will invite a second team. Uh, I will share the results and ask for feedback before expanding. Um, everyone should know what comes next and who can help.';
export const OPEN_MIC_TTS_SCRIPT_SHA256 = '8e08aa6cdb6d45d2af3b282c318a6fb9872effd8eac2da77e6e24b27d55d4462';

/** the PM's threshold (Dec 23): at least 90% of the script's non-filler words, matched in order once each. */
export const SCRIPT_RETENTION_MIN_RATIO = 0.9;
/** Duplicate padding: this many consecutive script words heard more than once. The pinned script repeats no 4-word span. */
export const SCRIPT_RETENTION_DUPLICATE_SPAN = 4;
/**
 * The pinned anchors, as non-filler script words (retentionWords of the script): the opening (words 0-5), the middle (51-56) and
 * the tail (113-118). tests/unit/rwtScriptRetention.test.ts checks each is a unique span of the pinned script at those positions.
 */
export const SCRIPT_RETENTION_ANCHORS = Object.freeze({
    opening: Object.freeze(['good', 'morning', 'today', 'i', 'want', 'to']),
    middle: Object.freeze(['board', 'will', 'highlight', 'work', 'due', 'soon']),
    tail: Object.freeze(['comes', 'next', 'and', 'who', 'can', 'help']),
});
type AnchorName = keyof typeof SCRIPT_RETENTION_ANCHORS;
const ANCHOR_NAMES = Object.keys(SCRIPT_RETENTION_ANCHORS) as AnchorName[];

/** The pinned script for a fixture entry: only the exact canonical synthetic Open Mic fixture has one (the human recording never). */
export function pinnedScriptFor(entry: unknown): string | null {
    const e = entry as { file?: unknown; sha256?: unknown; kind?: unknown } | null;
    if (!e || e.file !== OPEN_MIC_TTS_IDENTITY.file || e.sha256 !== OPEN_MIC_TTS_IDENTITY.sha256 || e.kind !== OPEN_MIC_TTS_IDENTITY.kind) return null;
    // Belt and braces: the pinned text must still be the text its digest names.
    return createHash('sha256').update(OPEN_MIC_TTS_SCRIPT, 'utf8').digest('hex') === OPEN_MIC_TTS_SCRIPT_SHA256 ? OPEN_MIC_TTS_SCRIPT : null;
}

const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const SINGLE_HESITATIONS = new Set(
    (Object.keys(REFERENCE_VARIANTS) as Array<keyof typeof REFERENCE_VARIANTS>)
        .flatMap((k) => REFERENCE_VARIANTS[k]).filter((v) => !/\s|'/.test(v)),
);

/** Script/transcript words for alignment: hesitations ("you know" and "y'know"/"ya know" included) removed. Exported for its test. */
export function retentionWords(text: string): string[] {
    const raw = (text.toLowerCase().replace(/[\u2018\u2019]/g, '\'').match(/[a-z0-9']+/g) ?? [])
        .map((w) => w.replace(/'/g, ''))
        .filter((w) => w !== '')
        .map((w) => (/^\d+$/.test(w) && Number(w) <= 10 ? NUMBER_WORDS[Number(w)] : w));
    const out: string[] = [];
    for (let i = 0; i < raw.length; i += 1) {
        const w = raw[i];
        if ((w === 'you' || w === 'ya') && raw[i + 1] === 'know') { i += 1; continue; }
        if (w === 'yknow') continue;
        if (SINGLE_HESITATIONS.has(w)) continue;
        out.push(w);
    }
    return out;
}

/**
 * The in-order alignment (longest common subsequence): for each script word, the index of the transcript word it is matched to,
 * or -1 when it has none. Each script word and each transcript word is used at most once. Exported for its test.
 */
export function alignScriptWords(script: readonly string[], transcript: readonly string[]): number[] {
    const n = script.length;
    const m = transcript.length;
    const dp: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i -= 1) {
        for (let j = m - 1; j >= 0; j -= 1) {
            dp[i][j] = script[i] === transcript[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
    }
    const partner = new Array<number>(n).fill(-1);
    for (let i = 0, j = 0; i < n && j < m;) {
        if (script[i] === transcript[j]) { partner[i] = j; i += 1; j += 1; } else if (dp[i + 1][j] >= dp[i][j + 1]) i += 1; else j += 1;
    }
    return partner;
}

/** Which script words the transcript keeps, in order. Exported for its test. */
export function keptScriptWords(script: readonly string[], transcript: readonly string[]): boolean[] {
    return alignScriptWords(script, transcript).map((j) => j >= 0);
}

/** Where each anchor starts in the script's word sequence, or -1 when it is not exactly one span of it. Exported for its test. */
export function anchorStart(script: readonly string[], anchor: readonly string[]): number {
    const at: number[] = [];
    for (let i = 0; i + anchor.length <= script.length; i += 1) {
        if (anchor.every((w, k) => script[i + k] === w)) at.push(i);
    }
    return at.length === 1 ? at[0] : -1;
}

/** An anchor is retained when at most one of its words is missing and its matched words sit together (at most one inserted). */
function anchorRetained(partner: readonly number[], start: number, length: number): boolean {
    if (start < 0) return false;
    const matched = partner.slice(start, start + length).filter((j) => j >= 0);
    if (matched.length < length - 1) return false;
    return matched[matched.length - 1] - matched[0] <= length;
}

/**
 * Duplicate padding: every repeat of a `span`-word stretch of the script beyond its count in the script is dropped from the
 * transcript before alignment, so a repeated segment can never raise the score, even through common words it shares with a
 * lost one. Returns the transcript without those repeats and how many distinct stretches were repeated.
 */
function withoutRepeatedSpans(script: readonly string[], transcript: readonly string[], span: number): { words: string[]; repeated: number } {
    const inScript = new Map<string, number>();
    for (let i = 0; i + span <= script.length; i += 1) {
        const g = script.slice(i, i + span).join(' ');
        inScript.set(g, (inScript.get(g) ?? 0) + 1);
    }
    const heard = new Map<string, number>();
    const drop = new Array<boolean>(transcript.length).fill(false);
    const repeated = new Set<string>();
    for (let j = 0; j + span <= transcript.length; j += 1) {
        const g = transcript.slice(j, j + span).join(' ');
        const allowed = inScript.get(g);
        if (allowed === undefined) continue;
        const n = (heard.get(g) ?? 0) + 1;
        heard.set(g, n);
        if (n > allowed) { repeated.add(g); for (let k = j; k < j + span; k += 1) drop[k] = true; }
    }
    return { words: transcript.filter((_, j) => !drop[j]), repeated: repeated.size };
}

/**
 * The reopened detail's transcript against the saved one, as the journey proved it: 'same' (digest equal on open and after
 * reload), 'differs' (a shown transcript with another digest), or 'unread' (not proved either way; the analytics rows judge it).
 */
export type ReopenedTranscript = 'same' | 'differs' | 'unread';

export type ScriptRetentionFailure = 'saved-reopened-mismatch' | 'anchor-missing' | 'duplicated-segment' | 'too-few-words-kept';

export type ScriptRetention = {
    verdict: 'PASS' | 'FAIL' | 'HOLD';
    reason: 'script-retained' | ScriptRetentionFailure | 'no-pinned-script' | 'transcript-unavailable';
    evidence: {
        /** kept/total, e.g. "112/119": the numerator is the in-order matched script words, the denominator the script's. */
        retained: string | null; keptWords: number | null; scriptWords: number | null; keptRatio: number | null; minRatio: number;
        anchorOpening: boolean | null; anchorMiddle: boolean | null; anchorTail: boolean | null;
        duplicatedSpans: number | null; longestMissingRun: number | null; longRunAt: 'start' | 'middle' | 'end' | null;
        reopened: ReopenedTranscript; failures: string;
    };
};

/**
 * The verdict for one saved transcript against the pinned script (null when the fixture has none). `transcript` is the saved
 * row's own value: a string (empty included) is judged; anything else is an unavailable transcript (HOLD).
 */
export function scriptRetentionVerdict(script: string | null, transcript: unknown, reopened: ReopenedTranscript = 'unread'): ScriptRetention {
    const none = {
        retained: null, keptWords: null, scriptWords: null, keptRatio: null, minRatio: SCRIPT_RETENTION_MIN_RATIO,
        anchorOpening: null, anchorMiddle: null, anchorTail: null, duplicatedSpans: null, longestMissingRun: null, longRunAt: null,
        reopened, failures: '',
    };
    if (script === null || retentionWords(script).length === 0) return { verdict: 'HOLD', reason: 'no-pinned-script', evidence: none };
    if (typeof transcript !== 'string') return { verdict: 'HOLD', reason: 'transcript-unavailable', evidence: none };
    const s = retentionWords(script);
    const deduped = withoutRepeatedSpans(s, retentionWords(transcript), SCRIPT_RETENTION_DUPLICATE_SPAN);
    const partner = alignScriptWords(s, deduped.words);
    const keptWords = partner.filter((j) => j >= 0).length;
    let longest = 0;
    let longestStart = -1;
    for (let i = 0; i < partner.length;) {
        if (partner[i] >= 0) { i += 1; continue; }
        const start = i;
        while (i < partner.length && partner[i] < 0) i += 1;
        if (i - start > longest) { longest = i - start; longestStart = start; }
    }
    const third = s.length / 3;
    const anchors = Object.fromEntries(ANCHOR_NAMES.map((name) => {
        const words = SCRIPT_RETENTION_ANCHORS[name];
        return [name, anchorRetained(partner, anchorStart(s, words), words.length)];
    })) as Record<AnchorName, boolean>;
    const dup = deduped.repeated;
    // Integer comparison: kept/total >= 0.90 exactly (108 of 119 passes, 107 does not).
    const enough = keptWords * 100 >= Math.round(SCRIPT_RETENTION_MIN_RATIO * 100) * s.length;
    const failures: ScriptRetentionFailure[] = [];
    if (reopened === 'differs') failures.push('saved-reopened-mismatch');
    if (!anchors.opening || !anchors.middle || !anchors.tail) failures.push('anchor-missing');
    if (dup > 0) failures.push('duplicated-segment');
    if (!enough) failures.push('too-few-words-kept');
    const evidence = {
        retained: `${keptWords}/${s.length}`, keptWords, scriptWords: s.length, keptRatio: Math.round((keptWords / s.length) * 1000) / 1000,
        minRatio: SCRIPT_RETENTION_MIN_RATIO, anchorOpening: anchors.opening, anchorMiddle: anchors.middle, anchorTail: anchors.tail,
        duplicatedSpans: dup, longestMissingRun: longest,
        longRunAt: longest === 0 ? null : (longestStart < third ? 'start' : longestStart < 2 * third ? 'middle' : 'end') as 'start' | 'middle' | 'end',
        reopened, failures: failures.join(','),
    };
    if (failures.length > 0) return { verdict: 'FAIL', reason: failures[0], evidence };
    return { verdict: 'PASS', reason: 'script-retained', evidence };
}

/** The reopened-transcript proof from the journey's Analytics detail read (`analyticsThroughActions`): digests only. */
export function reopenedTranscriptOf(a: { detailMatches: boolean; reloadMatches: boolean; reloadDiagnostic: { digestEqual: boolean | null } | null } | null): ReopenedTranscript {
    if (!a) return 'unread';
    if (a.reloadDiagnostic?.digestEqual === false) return 'differs';
    return a.detailMatches && a.reloadMatches ? 'same' : 'unread';
}
