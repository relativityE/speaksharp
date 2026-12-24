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
 * Two committed fixtures show the two ways the shipped decode loses a filler:
 *   - fixture-003 (2.8 s, the single-window branch): every scripted um and uh is dropped from the text.
 *   - open_mic_tts (60.7 s, the long-form strided branch): every scripted hesitation is caught in its place, but each
 *     scripted "Uh," is written "Ah,", so uh reads 0 of 3. This TTS voice's "Uh" is acoustically open (first formant near
 *     850 Hz against about 520 Hz for its own "um"), so this row may reflect the fixture's sound as much as the model.
 * A human recording behind this issue drops all of its scripted fillers on the same path; it is not committed here.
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
    OPEN_MIC_TTS_ANNOTATIONS, alignFillers, fillerAnnotationsOf, referenceCount, referenceKeyFor, type FillerAnnotation, type ReferenceKey,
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

const HESITATIONS: readonly ReferenceKey[] = ['um', 'uh', 'ah'];
/** um, uh and ah counted as three separate types (the PO keeps them apart). */
const typeCounts = (text: string): Record<string, number> =>
    Object.fromEntries(HESITATIONS.map((k) => [k, referenceCount(text, k)]));
/** Each scripted hesitation, by its place, with the type the transcript holds there. */
const placed = (text: string, annotations: readonly FillerAnnotation[]) =>
    alignFillers(text, annotations).instances.map((i) => ({ anchor: i.anchor, scripted: i.word, class: i.class, heard: i.observed }));
const allMatched = (annotations: readonly FillerAnnotation[]) =>
    annotations.map((a) => ({ anchor: a.anchor, scripted: a.word, class: 'MATCH', heard: referenceKeyFor(a.word) }));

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

describe('#3 — the shipped Private decode keeps each spoken filler, as its own type', () => {
    it('fixture-003 (single window): um 2, uh 1, ah 0', () => {
        expect(f003Text).not.toBeNull();
        expect({ text: f003Text, counts: typeCounts(f003Text!) }).toEqual({ text: f003Text, counts: { um: 2, uh: 1, ah: 0 } });
    });

    it('open_mic_tts (long form): every scripted hesitation is caught in its place, whatever its label', () => {
        expect(openMicText).not.toBeNull();
        expect(placed(openMicText!, OPEN_MIC_TTS_ANNOTATIONS).map((p) => ({ anchor: p.anchor, caught: p.class === 'MATCH' || p.class === 'SUBSTITUTED' })))
            .toEqual(OPEN_MIC_TTS_ANNOTATIONS.map((a) => ({ anchor: a.anchor, caught: true })));
    });

    it('open_mic_tts (long form): every scripted hesitation is in its place, as its own type', () => {
        expect(placed(openMicText!, OPEN_MIC_TTS_ANNOTATIONS)).toEqual(allMatched(OPEN_MIC_TTS_ANNOTATIONS));
    });

    it('open_mic_tts (long form): um 4, uh 3, ah 0', () => {
        expect({ text: openMicText, counts: typeCounts(openMicText!) })
            .toEqual({ text: openMicText, counts: { um: 4, uh: 3, ah: 0 } });
    });
});
