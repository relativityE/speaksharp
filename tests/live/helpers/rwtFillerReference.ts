/**
 * APP-G1h (Sam 1792982426.848739): an INDEPENDENT reference for the Open Mic `filler "<word>" vs corpus` rows.
 *
 * L1 (run 40071973428 on fb30674e) failed `filler "um" vs corpus` with corpus 4 vs transcript 5, while every
 * transcript/display/saved row agreed. An exact per-word count cannot tell an inserted or omitted filler from one hesitation
 * recognised as another, so this module aligns each SCRIPTED hesitation to the transcript through its unique following
 * anchor phrase and classifies it. The annotations come from the TTS input script. PO 2026-11-11 (no exemptions for um, uh
 * or ah): a hesitation recognised as another is a per-word FAIL on synthetic audio as on human audio, so the weakness stays
 * visible. A missing, repeated or contested anchor still HOLDs: uncertainty is never turned into a FAIL or a PASS.
 *
 * Independence: the variant table below is declared here on purpose, NOT imported from `fillerWordUtils`, so a defect in the
 * product counter cannot pass both sides. It copies the variant contract as specified at eb030b95; `crossCheckCounts` turns
 * any later disagreement between the product counter and this table into a FAIL (counter drift).
 *
 * Nothing here returns or logs transcript text: results carry classes and counts only.
 */

export type ReferenceKey = 'um' | 'uh' | 'ah' | 'you_know';
export type Verdict = 'PASS' | 'FAIL' | 'HOLD';
export type InstanceClass = 'MATCH' | 'SUBSTITUTED' | 'OMITTED' | 'ANCHOR_MISSING' | 'AMBIGUOUS' | 'CONTESTED';

/** One scripted hesitation: the filler as written in the TTS script and the unique phrase that follows it. */
export interface FillerAnnotation { word: string; anchor: string }

export const REFERENCE_VARIANTS: Readonly<Record<ReferenceKey, readonly string[]>> = {
    um: ['um', 'umm', 'ummm', 'uhm'],
    uh: ['uh', 'uhh', 'uhhh', 'er', 'err', 'erh'],
    ah: ['ah', 'ahm', 'ahhh'],
    you_know: ['you know', "y'know", 'ya know'],
};

const REFERENCE_KEYS = Object.keys(REFERENCE_VARIANTS) as ReferenceKey[];

/**
 * The exact identity of the canonical Open Mic TTS fixture (`fixtures.open_mic_tts` in rwt-fixtures.manifest.json). Only an
 * entry with this file, sha256 AND synthetic kind carries the annotations below; the human recording is built from the same
 * entry with `kind: 'human'`, so it never inherits them.
 */
export const OPEN_MIC_TTS_IDENTITY = Object.freeze({
    file: 'open_mic_tts.wav',
    sha256: '7f4d6bb6073b580acca4630fef04b74e04279098458782b87598099ae8b19867',
    kind: 'synthetic',
});

/**
 * Its scripted hesitations, in script order (#1720, Sam 1793018351.121669: kept here in reviewed executable code; the
 * manifest stays the fixture inventory). Source: the TTS input script (generate-rwt-tts-fixtures.sh OPEN_MIC), not the
 * realised audio.
 */
export const OPEN_MIC_TTS_ANNOTATIONS: readonly FillerAnnotation[] = Object.freeze([
    { word: 'um', anchor: 'deadlines live' },
    { word: 'uh', anchor: 'I propose' },
    { word: 'um', anchor: 'each morning' },
    { word: 'you know', anchor: 'that gives' },
    { word: 'uh', anchor: 'every Friday' },
    { word: 'um', anchor: 'success means' },
    { word: 'uh', anchor: 'I will share' },
    { word: 'um', anchor: 'everyone should' },
].map((a) => Object.freeze(a)));

/** The annotations for a fixture entry: the canonical Open Mic TTS fixture's, by exact identity; [] for any other entry. */
export const fillerAnnotationsOf = (entry: unknown): FillerAnnotation[] => {
    const e = entry as { file?: unknown; sha256?: unknown; kind?: unknown } | null;
    if (!e || e.file !== OPEN_MIC_TTS_IDENTITY.file || e.sha256 !== OPEN_MIC_TTS_IDENTITY.sha256 || e.kind !== OPEN_MIC_TTS_IDENTITY.kind) return [];
    return OPEN_MIC_TTS_ANNOTATIONS.map((a) => ({ ...a }));
};

/** The corpus spells "you know" with a space; every other word is its own key. */
export const referenceKeyFor = (word: string): ReferenceKey | null => {
    const key = word.trim().toLowerCase().replace(/\s+/g, '_');
    return (REFERENCE_KEYS as string[]).includes(key) ? (key as ReferenceKey) : null;
};

/**
 * Word tokens split at every non-word character, the same boundaries as the product's `\b` patterns: letters, digits and
 * "_" stay joined, so "um2" or "um_x" is never "um" (Sam 1792983480.096009), while "um-hmm" and "um's" still contain "um".
 */
interface Token { word: string; sep: string }

/**
 * Word tokens, each with the exact raw text separating it from the next word ('' after the last). A multi-part variant
 * matches only with its own literal internal separators: "y'know" needs "'", "you know" one space, so "y know", "y-know"
 * or "you  know" are not declared variants (Sam 1792984173.303649).
 */
const tokenizeWithSeparators = (text: string): Token[] => {
    const lower = text.toLowerCase();
    const words = [...lower.matchAll(/[a-z0-9_]+/g)];
    return words.map((m, i) => ({
        word: m[0],
        sep: i + 1 < words.length ? lower.slice(m.index! + m[0].length, words[i + 1].index) : '',
    }));
};

const tokenize = (text: string): string[] => tokenizeWithSeparators(text).map((t) => t.word);

interface Unit { key: ReferenceKey; start: number; length: number }

const VARIANT_TOKENS = REFERENCE_KEYS
    .flatMap((key) => REFERENCE_VARIANTS[key].map((v) => ({ key, parts: tokenizeWithSeparators(v) })))
    .sort((a, b) => b.parts.length - a.parts.length);

/** Every hesitation unit in the token stream, longest variant first so "you know" is one unit. */
const hesitationUnits = (tokens: readonly Token[]): Unit[] => {
    const units: Unit[] = [];
    for (let i = 0; i < tokens.length;) {
        const hit = VARIANT_TOKENS.find(({ parts }) => parts.every((p, j) =>
            tokens[i + j]?.word === p.word && (j === parts.length - 1 || tokens[i + j].sep === p.sep)));
        if (hit) { units.push({ key: hit.key, start: i, length: hit.parts.length }); i += hit.parts.length; } else i += 1;
    }
    return units;
};

/** The reference count of one key in `text`, independent of the product counter. */
export const referenceCount = (text: string, key: ReferenceKey): number =>
    hesitationUnits(tokenizeWithSeparators(text)).filter((u) => u.key === key).length;

const anchorStarts = (tokens: readonly string[], anchor: string): number[] => {
    const parts = tokenize(anchor);
    const starts: number[] = [];
    for (let i = 0; i + parts.length <= tokens.length; i += 1) {
        if (parts.every((p, j) => tokens[i + j] === p)) starts.push(i);
    }
    return starts;
};

export interface InstanceResult { word: string; anchor: string; class: InstanceClass; observed: ReferenceKey | null }
export interface Alignment { instances: InstanceResult[]; inserted: Record<ReferenceKey, number> }

/**
 * Aligns each annotation one-to-one. Ownership is validated before, and independently of, any hesitation token
 * (Sam 1792983339.704229, 1792983480.096009), and every involved annotation is held, whatever its order or word:
 * - the same normalised anchor declared twice → AMBIGUOUS for all of them;
 * - an anchor found zero times → ANCHOR_MISSING; more than once → AMBIGUOUS;
 * - anchors resolving to the same or overlapping transcript span → CONTESTED for all of them.
 * Only then is the hesitation directly before the anchor classified (MATCH / SUBSTITUTED / OMITTED). Unattached units are
 * INSERTED.
 */
export const alignFillers = (transcript: string, annotations: readonly FillerAnnotation[]): Alignment => {
    const withSeparators = tokenizeWithSeparators(transcript);
    const tokens = withSeparators.map((t) => t.word);
    const units = hesitationUnits(withSeparators);
    const unitEndingAt = new Map(units.map((u) => [u.start + u.length, u]));
    const anchorKey = (anchor: string) => tokenize(anchor).join(' ');
    const declared = new Map<string, number>();
    for (const { anchor } of annotations) declared.set(anchorKey(anchor), (declared.get(anchorKey(anchor)) ?? 0) + 1);
    const resolved = annotations.map(({ anchor }) => {
        const starts = anchorStarts(tokens, anchor);
        return { starts, span: starts.length === 1 ? [starts[0], starts[0] + tokenize(anchor).length] as const : null };
    });
    const overlaps = (i: number) => resolved.some((other, j) => j !== i && other.span !== null && resolved[i].span !== null
        && other.span[0] < resolved[i].span![1] && resolved[i].span![0] < other.span[1]);
    const instances = annotations.map(({ word, anchor }, i): InstanceResult => {
        const { starts, span } = resolved[i];
        const unit = span ? unitEndingAt.get(span[0]) : undefined;
        if ((declared.get(anchorKey(anchor)) ?? 0) > 1) return { word, anchor, class: 'AMBIGUOUS', observed: null };
        if (starts.length === 0) return { word, anchor, class: 'ANCHOR_MISSING', observed: null };
        if (starts.length > 1) return { word, anchor, class: 'AMBIGUOUS', observed: null };
        if (overlaps(i)) return { word, anchor, class: 'CONTESTED', observed: unit?.key ?? null };
        if (!unit) return { word, anchor, class: 'OMITTED', observed: null };
        return { word, anchor, class: unit.key === referenceKeyFor(word) ? 'MATCH' : 'SUBSTITUTED', observed: unit.key };
    });
    // Every unit directly before a uniquely resolved anchor is spoken for, even when that anchor is held: a contested
    // hesitation is never also counted as inserted.
    const attached = new Set<Unit>();
    for (const { span } of resolved) { const u = span ? unitEndingAt.get(span[0]) : undefined; if (u) attached.add(u); }
    const inserted = Object.fromEntries(REFERENCE_KEYS.map((k) => [k, 0])) as Record<ReferenceKey, number>;
    for (const u of units) if (!attached.has(u)) inserted[u.key] += 1;
    return { instances, inserted };
};

/** The hesitation sounds the on-device model confuses with one another; "you know" is never one of them. */
const HESITATION_KEYS: readonly ReferenceKey[] = ['um', 'uh', 'ah'];
const HOLD_CLASSES: readonly InstanceClass[] = ['ANCHOR_MISSING', 'AMBIGUOUS', 'CONTESTED'];

export interface WordVerdict { verdict: Verdict; detail: string; evidence: Record<string, number> }

/**
 * The `filler "<word>" vs corpus` verdict. The exact expectation stays: PASS needs the reference count to equal the corpus
 * count with every instance matched and nothing inserted. A hold anywhere in the word's alignment is HOLD; an omission or an
 * insertion is FAIL even when the total is conserved.
 *
 * PO 2026-12-20 (replaces the 2026-11-11 rule for scripted speech only): the on-device model often writes one hesitation sound
 * as another. On synthetic audio a scripted um/uh/ah caught in its own place as um, uh or ah therefore PASSes, and the label
 * difference stays in the row's detail and counts as a known limit. Any other substitution, and every one on human audio, FAILs.
 */
export const corpusWordVerdict = (
    word: string, expected: number, transcript: string, alignment: Alignment, fixtureKind: 'synthetic' | 'human',
): WordVerdict => {
    const key = referenceKeyFor(word);
    const observed = key ? referenceCount(transcript, key) : 0;
    const own = alignment.instances.filter((i) => referenceKeyFor(i.word) === key);
    const into = alignment.instances.filter((i) => i.class === 'SUBSTITUTED' && i.observed === key);
    const count = (c: InstanceClass) => own.filter((i) => i.class === c).length;
    const isHesitation = (k: ReferenceKey | null): boolean => k !== null && HESITATION_KEYS.includes(k);
    const substituted = [...own.filter((i) => i.class === 'SUBSTITUTED'), ...into];
    const labelOnly = fixtureKind === 'synthetic' && substituted.every((i) => isHesitation(referenceKeyFor(i.word)) && isHesitation(i.observed));
    const evidence = {
        expected, transcript: observed, matched: count('MATCH'), substitutedOut: count('SUBSTITUTED'), substitutedIn: into.length,
        omitted: count('OMITTED'), inserted: key ? alignment.inserted[key] : 0,
        // A contested unit OF this word also holds it, even when the contesting annotations belong to other words.
        held: own.filter((i) => HOLD_CLASSES.includes(i.class)).length
            + alignment.instances.filter((i) => i.class === 'CONTESTED' && i.observed === key && referenceKeyFor(i.word) !== key).length,
    };
    if (!key) return { verdict: 'HOLD', detail: 'the corpus word has no reference definition', evidence };
    if (evidence.held > 0) return { verdict: 'HOLD', detail: 'an anchor is missing, repeated or contested', evidence };
    if (evidence.omitted > 0 || evidence.inserted > 0) {
        return { verdict: 'FAIL', detail: 'the transcript omits or inserts instances', evidence };
    }
    if (substituted.length > 0) {
        // Every scripted instance must be declared and accounted for in its own place; the total alone never earns this PASS.
        if (labelOnly && own.length === expected && observed === evidence.matched + evidence.substitutedIn) {
            return { verdict: 'PASS', detail: 'every scripted hesitation was caught in its place; um/uh/ah label differences are a known limit', evidence };
        }
        return fixtureKind === 'synthetic'
            ? { verdict: 'FAIL', detail: 'a scripted hesitation was recognised as another', evidence }
            : { verdict: 'FAIL', detail: 'a spoken hesitation was recognised as another', evidence };
    }
    return observed === expected
        ? { verdict: 'PASS', detail: 'the transcript holds every spoken instance', evidence }
        : { verdict: 'FAIL', detail: 'the count differs from the corpus without an aligned cause', evidence };
};

/**
 * Verdicts over the complete key union: every corpus word plus every declared reference key, expected 0 where the corpus
 * has none, so an unanchored "Ah." cannot hide behind a corpus with no "ah" key (Sam 1792983572.435229).
 */
export const corpusVerdicts = (
    corpus: Readonly<Record<string, number>>, transcript: string, alignment: Alignment, fixtureKind: 'synthetic' | 'human',
): Record<string, WordVerdict> => {
    const words = [...new Set([...Object.keys(corpus), ...REFERENCE_KEYS.map((k) => k.replace('_', ' '))])];
    return Object.fromEntries(words.map((w) => [w, corpusWordVerdict(w, corpus[w] ?? 0, transcript, alignment, fixtureKind)]));
};

export interface CorpusRow { word: string; verdict: 'PASS' | 'FAIL' | 'HOLD'; detail: string; evidence: Record<string, number> }

/**
 * #1720 review P2 (r4377679000; Sam FIX NOW 10:00:17 EDT): a human recording inherits no synthetic annotations, so it is
 * judged count-only, with no hesitation alignment, from per-word transcript counts computed here against the declared
 * corpus. A declared word PASSes only on an exact count; a missing or malformed declared count is HOLD; an empty corpus
 * is HOLD; a reference filler the corpus does not declare FAILs when spoken and emits no row when silent (an undeclared
 * zero is never a PASS).
 */
export const humanCountRows = (corpus: Readonly<Record<string, number>>, transcript: string): CorpusRow[] => {
    const declared = corpus && typeof corpus === 'object' ? Object.entries(corpus) : [];
    if (declared.length === 0) return [{ word: 'corpus', verdict: 'HOLD', detail: 'human recording: the corpus declares no filler counts', evidence: {} }];
    const rows = declared.map(([word, expected]): CorpusRow => {
        const key = referenceKeyFor(word);
        if (!key) return { word, verdict: 'HOLD', detail: 'the corpus word has no reference definition', evidence: {} };
        if (typeof expected !== 'number' || !Number.isInteger(expected) || expected < 0) {
            return { word, verdict: 'HOLD', detail: 'human recording: the corpus count is missing or malformed', evidence: {} };
        }
        const observed = referenceCount(transcript, key);
        return observed === expected
            ? { word, verdict: 'PASS', detail: 'human recording: exact count (count-only, no hesitation alignment)', evidence: { expected, transcript: observed } }
            : { word, verdict: 'FAIL', detail: 'human recording: the count differs from the corpus (count-only, no hesitation alignment)', evidence: { expected, transcript: observed } };
    });
    const declaredKeys = new Set(declared.map(([word]) => referenceKeyFor(word)));
    for (const key of REFERENCE_KEYS) {
        const observed = declaredKeys.has(key) ? 0 : referenceCount(transcript, key);
        if (observed > 0) rows.push({ word: key.replace('_', ' '), verdict: 'FAIL', detail: 'human recording: spoken but not declared in the corpus', evidence: { transcript: observed } });
    }
    return rows;
};

/**
 * The spec's `filler "<word>" vs corpus` rows: one row per word over the full key union, "uh" included (PO 2026-11-11: no
 * suppression). An omission or insertion FAILs, a missing, repeated or contested anchor HOLDs, and a substitution follows
 * `corpusWordVerdict` (an um/uh/ah label difference on synthetic audio is recorded, not failed).
 */
export const corpusRows = (
    corpus: Readonly<Record<string, number>>, transcript: string, annotations: readonly FillerAnnotation[],
    fixtureKind: 'synthetic' | 'human',
): CorpusRow[] => (annotations.length === 0 && fixtureKind === 'human' ? humanCountRows(corpus, transcript) : Object.entries(corpusVerdicts(corpus, transcript, alignFillers(transcript, annotations), fixtureKind))
    .map(([word, v]): CorpusRow => (annotations.length === 0
        ? { word, verdict: 'HOLD', detail: 'the fixture carries no filler annotations', evidence: v.evidence }
        : { word, verdict: v.verdict, detail: v.detail, evidence: v.evidence })));

/** Informational only: the hesitation total (um+uh+ah) against the corpus total. It never upgrades a per-word verdict. */
export const hesitationTotals = (transcript: string, corpus: Readonly<Record<string, number>>) => {
    const keys = HESITATION_KEYS;
    return {
        expected: keys.reduce((sum, k) => sum + (corpus[k] ?? 0), 0),
        transcript: keys.reduce((sum, k) => sum + referenceCount(transcript, k), 0),
    };
};

/**
 * The per-word `filler "<word>": transcript / display / saved` row, unchanged from the spec: the saved count equals the
 * transcript recount, and a rendered word's displayed count equals the saved count. A discourse marker (not rendered in the
 * review by design) compares transcript with saved only.
 */
export const integrityVerdict = (
    { transcript, displayed, saved, rendered }: { transcript: number; displayed: number | null; saved: number; rendered: boolean },
): { verdict: 'PASS' | 'FAIL'; detail: string } => {
    if ((!rendered || displayed === saved) && saved === transcript) {
        return {
            verdict: 'PASS',
            detail: rendered ? 'the transcript, the displayed breakdown and the saved count agree'
                : 'the transcript and the saved count agree (a discourse marker: tracked, not shown in the review by design)',
        };
    }
    return {
        verdict: 'FAIL',
        detail: rendered && displayed !== saved ? 'the count the person saw differs from the count saved (misleading display)'
            : 'the saved count differs from the words in the saved transcript',
    };
};

/** Product counter vs reference on the same transcript, per key: any disagreement is counter drift (FAIL). */
export const crossCheckCounts = (
    transcript: string, productCount: (text: string, key: string) => number,
): Record<ReferenceKey, { product: number; reference: number; verdict: 'PASS' | 'FAIL' }> =>
    Object.fromEntries(REFERENCE_KEYS.map((key) => {
        const product = productCount(transcript, key);
        const reference = referenceCount(transcript, key);
        return [key, { product, reference, verdict: product === reference ? 'PASS' : 'FAIL' }];
    })) as Record<ReferenceKey, { product: number; reference: number; verdict: 'PASS' | 'FAIL' }>;
