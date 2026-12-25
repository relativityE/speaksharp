/**
 * @vitest-environment node
 *
 * Node environment for the same reason as shippingV2Controls.test.ts: onnxruntime checks the Float32Array realm, and
 * jsdom supplies its own.
 */
/**
 * #3 — Private (on-device) transcription misses spoken fillers. RED BY DESIGN on current main.
 *
 * This runs the product's REAL shipping decode: the self-hosted whisper-base.en weights under `frontend/public/models/`,
 * loaded with remote models disabled, decoded through `buildShippingDecodeOptions` (the builder the v2 worker uses), on
 * committed fixture audio. It then scores um, uh and ah as three separate types, at their scripted places.
 *
 * Two committed fixtures, both synthetic (TTS), show the two ways the shipped decode loses a filler:
 *   - fixture-003 (2.8 s, the single-window branch): every scripted um and uh is dropped, and content words go with them.
 *     Its checks are independent: counts by type, each filler at its scripted place, the other words kept, nothing invented.
 *   - open_mic_tts (60.7 s, the long-form strided branch): every scripted hesitation is caught in its place, but each
 *     scripted "Uh," is written "Ah,". This TTS voice's scripted "Uh" may itself sound like "ah", so that block is a
 *     LABEL reproduction on synthetic audio only. It is not the human acceptance check.
 *
 * The human acceptance check (a real speaker's um, uh and ah, each kept as its own type) is separate and is not in this
 * file: no human filler recording is committed to this public repository.
 *
 * Each red assertion carries the decoded text, so a failure shows exactly what the decode wrote.
 *
 * The scorer is the repo's independent filler reference (`tests/live/helpers/rwtFillerReference`), not the product
 * counter. The CONTROLS block proves it passes a correct transcript and fails a dropped or relabelled one, so a red
 * result below is about the decode, not the scorer. Nothing here is relaxed to fit today's output.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import corpusManifest from '../../fixtures/corpus/manifest.json';
import manifest from '../../../fixtures/corpus-manifest.json';
import { createTransformersV2Arm } from '../arms/transformersV2Arm';
import { decodeWav } from '../audio';
import {
    OPEN_MIC_TTS_ANNOTATIONS, REFERENCE_VARIANTS, alignFillers, fillerAnnotationsOf, referenceCount, referenceKeyFor,
    type FillerAnnotation, type ReferenceKey,
} from '../../../live/helpers/rwtFillerReference';

const MODEL = 'whisper-base.en';
const RWT = resolve('tests/fixtures/rwt');
const RWT_MANIFEST = JSON.parse(readFileSync(join(RWT, 'rwt-fixtures.manifest.json'), 'utf8')) as {
    fixtures: Record<string, { file: string; sha256: string; kind: string; groundTruthFillers: Record<string, number> }>;
};
const OPEN_MIC = RWT_MANIFEST.fixtures.open_mic_tts;
const OPEN_MIC_WAV = join(RWT, OPEN_MIC.file);
const OPEN_MIC_SCRIPT = /^OPEN_MIC="(.*)"$/m.exec(readFileSync(join(RWT, 'generate-rwt-tts-fixtures.sh'), 'utf8'))![1];

const F003 = corpusManifest.fixtures.find((f) => f.fixtureId === 'fixture-003')!;
const F003_WAV = resolve('tests/evidence/fixtures/corpus', F003.path);
/** fixture-003's scripted fillers, each with the unique phrase that follows it in the reference text. */
const F003_ANNOTATIONS: readonly FillerAnnotation[] = [
    { word: 'um', anchor: 'I think' },
    { word: 'uh', anchor: 'we should' },
    { word: 'um', anchor: 'review the plan' },
];

const HESITATIONS: readonly ReferenceKey[] = ['um', 'uh', 'ah'];
/** um, uh and ah counted as three separate types (the PO keeps them apart). */
const typeCounts = (text: string): Record<string, number> =>
    Object.fromEntries(HESITATIONS.map((k) => [k, referenceCount(text, k)]));
/** Each scripted hesitation, by its place, with the type the transcript holds there. */
const placed = (text: string, annotations: readonly FillerAnnotation[]) =>
    alignFillers(text, annotations).instances.map((i) => ({ anchor: i.anchor, scripted: i.word, class: i.class, heard: i.observed }));
const allMatched = (annotations: readonly FillerAnnotation[]) =>
    annotations.map((a) => ({ anchor: a.anchor, scripted: a.word, class: 'MATCH', heard: referenceKeyFor(a.word) }));

/** Fillers invented anywhere outside a scripted place, by type. */
const invented = (text: string, annotations: readonly FillerAnnotation[]) => {
    const { inserted } = alignFillers(text, annotations);
    return { um: inserted.um, uh: inserted.uh, ah: inserted.ah };
};
const HESITATION_WORDS = new Set(HESITATIONS.flatMap((k) => REFERENCE_VARIANTS[k]));
/** The words other than um, uh and ah, in order, lower case, punctuation dropped. */
const otherWords = (text: string): string[] =>
    (text.toLowerCase().match(/[a-z0-9]+(?:'[a-z]+)?/g) ?? []).filter((w) => !HESITATION_WORDS.has(w));

const sha256 = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');

const arm = createTransformersV2Arm({
    localModelId: MODEL,
    modelsRoot: resolve('frontend/public/models'),
    corpus: {
        version: manifest.corpusVersion,
        digest: 'no-frozen-audio:fillers-3',
        archives: Object.fromEntries(Object.entries(manifest.archives).map(([n, a]) => [n, a.sha256])),
    },
});

let f003Text: string | null;
let openMicText: string | null;

beforeAll(async () => {
    // The fixtures must be the committed bytes the expectations were written for.
    for (const [wav, pinned] of [[F003_WAV, F003.fixtureSha256], [OPEN_MIC_WAV, OPEN_MIC.sha256]]) {
        if (sha256(wav) !== pinned) throw new Error(`fixture ${wav} does not match its pinned sha256`);
    }
    f003Text = await arm.decode(F003_WAV, decodeWav(F003_WAV).seconds);
    openMicText = await arm.decode(OPEN_MIC_WAV, decodeWav(OPEN_MIC_WAV).seconds);
}, 600_000);

describe('CONTROLS — the scorer passes a correct transcript and fails a dropped or relabelled filler', () => {
    it('the shipping route is the real one: product weights, both decode branches', () => {
        expect(arm.provenance().assets.verdict).toBe('identical');
        const short = arm.declareRoute(decodeWav(F003_WAV).seconds);
        const long = arm.declareRoute(decodeWav(OPEN_MIC_WAV).seconds);
        expect(short.family === 'whisper' && short.decode.stride_length_s).toBe(0);
        expect(long.family === 'whisper' && long.decode.stride_length_s).toBe(5);
    });

    it('fixture-003 reference text scores um 2, uh 1, ah 0', () => {
        expect(F003.referenceText).toBe('So um I think uh we should um review the plan today');
        expect(typeCounts(F003.referenceText)).toEqual({ um: 2, uh: 1, ah: 0 });
        expect(typeCounts('So I think we should review the plan today')).toEqual({ um: 0, uh: 0, ah: 0 });
    });

    it('fixture-003 reference text matches each filler at its place, keeps its other words and invents nothing', () => {
        expect(placed(F003.referenceText, F003_ANNOTATIONS)).toEqual(allMatched(F003_ANNOTATIONS));
        expect(otherWords(F003.referenceText)).toEqual(['so', 'i', 'think', 'we', 'should', 'review', 'the', 'plan', 'today']);
        expect(invented(F003.referenceText, F003_ANNOTATIONS)).toEqual({ um: 0, uh: 0, ah: 0 });
    });

    it('negatives: a dropped filler, a moved filler, a lost word and an invented filler each fail their own check', () => {
        const droppedUh = 'So um I think we should um review the plan today';
        expect(placed(droppedUh, F003_ANNOTATIONS).map((p) => p.class)).toEqual(['MATCH', 'OMITTED', 'MATCH']);
        const moved = 'So um I think we uh should um review the plan today';
        expect(placed(moved, F003_ANNOTATIONS).map((p) => p.class)).toEqual(['MATCH', 'ANCHOR_MISSING', 'MATCH']);
        expect(invented(moved, F003_ANNOTATIONS)).toEqual({ um: 0, uh: 1, ah: 0 });
        expect(otherWords('So um I think uh we um review the plan today')).not.toEqual(otherWords(F003.referenceText));
        const extra = 'So um I think uh we should um review the plan ah today';
        expect(invented(extra, F003_ANNOTATIONS)).toEqual({ um: 0, uh: 0, ah: 1 });
        expect(invented(`${OPEN_MIC_SCRIPT} Um, thanks.`, OPEN_MIC_TTS_ANNOTATIONS)).toEqual({ um: 1, uh: 0, ah: 0 });
    });

    it('the Open Mic script itself matches every scripted hesitation, by type and place', () => {
        expect(fillerAnnotationsOf(OPEN_MIC)).toEqual([...OPEN_MIC_TTS_ANNOTATIONS]);
        expect(typeCounts(OPEN_MIC_SCRIPT)).toEqual({ um: 4, uh: 3, ah: 0 });
        expect(placed(OPEN_MIC_SCRIPT, OPEN_MIC_TTS_ANNOTATIONS)).toEqual(allMatched(OPEN_MIC_TTS_ANNOTATIONS));
    });

    it('a script with "Uh," written "Ah," fails exact type; one with "Uh," dropped fails as omitted', () => {
        const relabelled = OPEN_MIC_SCRIPT.replace(/\bUh,/g, 'Ah,');
        expect(typeCounts(relabelled)).toEqual({ um: 4, uh: 0, ah: 3 });
        expect(placed(relabelled, OPEN_MIC_TTS_ANNOTATIONS).filter((p) => p.scripted === 'uh').map((p) => p.class))
            .toEqual(['SUBSTITUTED', 'SUBSTITUTED', 'SUBSTITUTED']);
        const dropped = OPEN_MIC_SCRIPT.replace(/\bUh, (\w)/g, (_m, c: string) => c.toUpperCase());
        expect(placed(dropped, OPEN_MIC_TTS_ANNOTATIONS).filter((p) => p.scripted === 'uh').map((p) => p.class))
            .toEqual(['OMITTED', 'OMITTED', 'OMITTED']);
    });
});

describe('#3 reproduction — fixture-003, single window: the shipped decode drops every filler', () => {
    it('counts by type: um 2, uh 1, ah 0', () => {
        expect(f003Text).not.toBeNull();
        expect({ text: f003Text, counts: typeCounts(f003Text!) }).toEqual({ text: f003Text, counts: { um: 2, uh: 1, ah: 0 } });
    });

    it('each filler at its scripted place, as its own type', () => {
        expect({ text: f003Text, placed: placed(f003Text!, F003_ANNOTATIONS) })
            .toEqual({ text: f003Text, placed: allMatched(F003_ANNOTATIONS) });
    });

    it('the other words are kept, in order', () => {
        expect({ text: f003Text, words: otherWords(f003Text!) }).toEqual({ text: f003Text, words: otherWords(F003.referenceText) });
    });

    it('no filler is invented outside its scripted places', () => {
        expect({ text: f003Text, invented: invented(f003Text!, F003_ANNOTATIONS) })
            .toEqual({ text: f003Text, invented: { um: 0, uh: 0, ah: 0 } });
    });
});

describe('#3 reproduction — open_mic_tts, long form: hesitations are caught in place', () => {
    it('every scripted hesitation is caught in its place, whatever its label', () => {
        expect(openMicText).not.toBeNull();
        expect(placed(openMicText!, OPEN_MIC_TTS_ANNOTATIONS).map((p) => ({ anchor: p.anchor, caught: p.class === 'MATCH' || p.class === 'SUBSTITUTED' })))
            .toEqual(OPEN_MIC_TTS_ANNOTATIONS.map((a) => ({ anchor: a.anchor, caught: true })));
    });

    it('no filler is invented outside its scripted places', () => {
        expect(invented(openMicText!, OPEN_MIC_TTS_ANNOTATIONS)).toEqual({ um: 0, uh: 0, ah: 0 });
    });
});

/**
 * LABEL reproduction on synthetic audio only. The TTS voice's scripted "Uh" may itself sound like "ah", so a pass or a
 * fail here says how the model labels this fixture, not whether a human speaker's uh is kept as uh. That human
 * acceptance check is separate and is not in this file.
 */
describe('#3 TTS label reproduction — open_mic_tts: scripted um and uh keep their own type (not the human acceptance check)', () => {
    it('every scripted hesitation is in its place, as its own type', () => {
        expect(placed(openMicText!, OPEN_MIC_TTS_ANNOTATIONS)).toEqual(allMatched(OPEN_MIC_TTS_ANNOTATIONS));
    });

    it('um 4, uh 3, ah 0', () => {
        expect({ text: openMicText, counts: typeCounts(openMicText!) })
            .toEqual({ text: openMicText, counts: { um: 4, uh: 3, ah: 0 } });
    });
});
