// @vitest-environment node
/**
 * Nightly audit Dec 23 (patch set 1): offline bad/good controls for the four J3 verdicts in rwtJ3Strengthen.ts, the drift pins
 * that tie their copied product strings and model classifier to the source, and the wiring guards that keep the journey
 * recording them and the reviewed row lists requiring them. Each verdict must FAIL (or HOLD) on the unfixed behaviour and
 * PASS on the fixed one.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
    FALLBACK_NOTE, UNVERIFIED_NOTE, FOCUS_DETECTION_ENGINE_ROW, FOCUS_UNDETECTED_PRAISE_ROW, KEYWORD_NOTE, MEANING_NOTE, NOT_DETECTED_CAUSE,
    focusDetectionEngineVerdict, notDetectedExplainedVerdict, undetectedPraiseVerdict,
    type DetectionRead,
} from '../live/helpers/rwtJ3Strengthen';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const src = (f: string) => readFileSync(path.join(ROOT, f), 'utf8');
const RAIL = src('frontend/src/components/session/FocusPointsRail.tsx');
const constant = (name: string) => {
    const m = new RegExp(`export const ${name} = '((?:[^'\\\\]|\\\\.)*)'`).exec(RAIL);
    return m ? m[1].replace(/\\u([0-9a-fA-F]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))) : null;
};

describe('#13 the detection note names its engine', () => {
    const read = (over: Partial<DetectionRead> = {}): DetectionRead =>
        ({ noteVisible: true, engine: 'keyword', noteText: KEYWORD_NOTE, fallbackVisible: false, fallbackText: '', ...over });

    it('copied note strings equal the rail\'s own exports, and the cause sentence is the rail\'s own', () => {
        expect(constant('KEYWORD_DETECTION_NOTE')).toBe(KEYWORD_NOTE);
        expect(constant('MEANING_DETECTION_NOTE')).toBe(MEANING_NOTE);
        expect(constant('MEANING_FALLBACK_NOTE')).toBe(FALLBACK_NOTE);
        expect(constant('MEANING_UNVERIFIED_NOTE')).toBe(UNVERIFIED_NOTE);
        expect(RAIL.replace(/&rsquo;/g, '\u2019')).toContain(NOT_DETECTED_CAUSE);
        // #2302: the note's engine attribute and its words are chosen by the same two conditions.
        expect(RAIL).toContain("data-engine={semantic ? 'nli' : detection?.engine === 'keyword' ? 'keyword' : undefined}");
        expect(RAIL).toContain("{semantic ? MEANING_DETECTION_NOTE : detection?.engine === 'keyword' ? KEYWORD_DETECTION_NOTE : MEANING_UNVERIFIED_NOTE}");
    });

    it('good (#2302): keyword, nli, a keyword fallback and the unverified note with no engine all PASS', () => {
        expect(focusDetectionEngineVerdict(read())).toEqual({ status: 'PASS', reason: 'keyword' });
        expect(focusDetectionEngineVerdict(read({ engine: null, noteText: UNVERIFIED_NOTE }))).toEqual({ status: 'PASS', reason: 'meaning_unverified' });
        expect(focusDetectionEngineVerdict(read({ engine: 'nli', noteText: MEANING_NOTE }))).toEqual({ status: 'PASS', reason: 'meaning' });
        expect(focusDetectionEngineVerdict(read({ engine: 'keyword', fallbackVisible: true, fallbackText: FALLBACK_NOTE })).status).toBe('PASS');
    });

    it('bad: a keyword (or unreported) verdict labelled as meaning FAILs', () => {
        expect(focusDetectionEngineVerdict(read({ engine: 'keyword', noteText: MEANING_NOTE }))).toEqual({ status: 'FAIL', reason: 'keyword_labelled_meaning' });
        expect(focusDetectionEngineVerdict(read({ engine: null, noteText: MEANING_NOTE }))).toEqual({ status: 'FAIL', reason: 'keyword_labelled_meaning' });
    });

    it('bad: meaning claimed while the fallback is shown FAILs; so do mismatched, unknown and orphan labels', () => {
        expect(focusDetectionEngineVerdict(read({ engine: 'nli', noteText: MEANING_NOTE, fallbackVisible: true, fallbackText: FALLBACK_NOTE })).reason).toBe('meaning_beside_fallback');
        expect(focusDetectionEngineVerdict(read({ engine: 'nli' })).reason).toBe('meaning_labelled_keyword');
        expect(focusDetectionEngineVerdict(read({ engine: 'regex' })).reason).toBe('engine_unknown');
        expect(focusDetectionEngineVerdict(read({ noteText: 'Something else.' })).reason).toBe('note_text_unknown');
        expect(focusDetectionEngineVerdict(read({ engine: null, noteText: UNVERIFIED_NOTE, fallbackVisible: true, fallbackText: FALLBACK_NOTE })).reason).toBe('fallback_without_keyword_engine');
        // #2302: the keyword note always names the keyword engine; the unverified note never names one.
        expect(focusDetectionEngineVerdict(read({ engine: null }))).toEqual({ status: 'FAIL', reason: 'keyword_unreported' });
        expect(focusDetectionEngineVerdict(read({ noteText: UNVERIFIED_NOTE }))).toEqual({ status: 'FAIL', reason: 'unverified_names_engine' });
        expect(focusDetectionEngineVerdict(read({ engine: 'nli', noteText: UNVERIFIED_NOTE }))).toEqual({ status: 'FAIL', reason: 'meaning_labelled_keyword' });
    });

    it('missing evidence HOLDs, never PASS', () => {
        expect(focusDetectionEngineVerdict(null).status).toBe('HOLD');
        expect(focusDetectionEngineVerdict(read({ noteVisible: false })).status).toBe('HOLD');
    });
});

describe('J3.b not-detected explained reads the cause text', () => {
    const statuses = ['covered', 'covered', 'partial', 'missing'];
    it('good: the missing point carries the rail\'s cause sentence', () => {
        expect(notDetectedExplainedVerdict({ statuses, explanations: [null, null, null, NOT_DETECTED_CAUSE] })).toEqual({ status: 'PASS', reason: 'cause_shown' });
    });
    it('bad: an element with no or other text FAILs (the old testid count passed both)', () => {
        expect(notDetectedExplainedVerdict({ statuses, explanations: [null, null, null, ''] }).reason).toBe('explanation_missing');
        expect(notDetectedExplainedVerdict({ statuses, explanations: [null, null, null, null] }).reason).toBe('explanation_missing');
        expect(notDetectedExplainedVerdict({ statuses, explanations: [null, null, null, 'You missed this point.'] }).reason).toBe('cause_text_differs');
    });
    it('an unread or unsettled rail HOLDs', () => {
        expect(notDetectedExplainedVerdict({ statuses: [], explanations: [] }).status).toBe('HOLD');
        expect(notDetectedExplainedVerdict({ statuses: ['covered', 'pending'], explanations: [null, null] }).status).toBe('HOLD');
    });
});

describe('#16 "What went well" never praises an undetected point', () => {
    const labels = ['Updates get lost across scattered tools.', 'A shared board assigns an owner and deadline.',
        'Pilot the board with one team for two weeks.', 'Measure missed deadlines and time spent on status requests.'];
    const statuses = ['covered', 'covered', 'partial', 'missing'];
    it('bad: praise that names the not-detected point FAILs', () => {
        const v = undetectedPraiseVerdict({ well: 'You clearly explained how you will measure status requests.', labels, statuses });
        expect(v).toMatchObject({ status: 'FAIL', reason: 'praises_undetected_point', praisedPoints: [4] });
    });
    it('good: praise of covered points PASSes, even when it shares a word stem with the missing point', () => {
        expect(undetectedPraiseVerdict({ well: 'You named the owner and deadline on the shared board.', labels, statuses }).status).toBe('PASS');
        expect(undetectedPraiseVerdict({ well: 'Your pilot plan was concrete and you kept good time.', labels, statuses }).status).toBe('PASS');
    });
    it('every point detected is PASS; unread, unsettled or empty evidence HOLDs', () => {
        expect(undetectedPraiseVerdict({ well: 'Measure it.', labels, statuses: ['covered', 'covered', 'covered', 'covered'] }).reason).toBe('no_undetected_point');
        expect(undetectedPraiseVerdict({ well: 'x', labels: [], statuses: [] }).status).toBe('HOLD');
        expect(undetectedPraiseVerdict({ well: 'x', labels, statuses: ['covered', null, 'partial', 'missing'] }).status).toBe('HOLD');
        expect(undetectedPraiseVerdict({ well: ' ', labels, statuses }).status).toBe('HOLD');
    });
});

describe('wiring: the journey records the rows and the reviewed lists require them', () => {
    const FPJ = src('tests/live/helpers/rwtFocusPointsJourney.ts');
    const RJ = src('tests/live/helpers/rwtJourney.ts');
    const ACC = src('tests/live/helpers/rwtAcceptance.ts');
    const allow = createRequire(import.meta.url)(path.join(ROOT, 'tools/cloud-test/nightly/coaching-row-allowlist.cjs')) as { ROW_ALLOWLIST: Map<string, Map<string, unknown>> };
    it('rows are written from the journey with the pure verdicts', () => {
        expect(FPJ).toContain('receipt.row(FOCUS_DETECTION_ENGINE_ROW, engineRow.status');
        expect(FPJ).toContain('focusDetectionEngineVerdict(await page.evaluate(readFocusDetectionInPage)');
        // R5: the J3.b-only true-miss verdict replaces the both-legs call.
        expect(FPJ).toContain('notDetectedTrueMissVerdict({ expectedFinal, statuses: final, explanations })');
        expect(RJ.split('receipt.row(FOCUS_UNDETECTED_PRAISE_ROW').length).toBe(2);
    });
    it('the acceptance lists and the nightly allowlist name each row for the right leg', () => {
        for (const row of [FOCUS_DETECTION_ENGINE_ROW, FOCUS_UNDETECTED_PRAISE_ROW]) expect(ACC).toContain(row);
        for (const suite of ['focus-points-session', 'focus-points-partial']) {
            expect(allow.ROW_ALLOWLIST.get(suite)!.has(FOCUS_DETECTION_ENGINE_ROW)).toBe(true);
            expect(allow.ROW_ALLOWLIST.get(suite)!.has(FOCUS_UNDETECTED_PRAISE_ROW)).toBe(true);
        }
    });
});
