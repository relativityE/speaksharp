// @vitest-environment node
/**
 * #36 (nightly audit Dec 23) — "known script retained" on J1.a's take A. Each failing control below changes one fact of a passing
 * transcript; the pinned script is checked against the fixture generator's own text so it can never drift silently.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
    OPEN_MIC_TTS_SCRIPT, OPEN_MIC_TTS_SCRIPT_SHA256, SCRIPT_RETENTION_ANCHORS, SCRIPT_RETENTION_DUPLICATE_SPAN, SCRIPT_RETENTION_MIN_RATIO,
    SCRIPT_RETENTION_ROW, alignScriptWords, anchorStart, keptScriptWords, pinnedScriptFor, reopenedTranscriptOf, retentionWords, scriptRetentionVerdict,
} from '../live/helpers/rwtScriptRetention';
import { OPEN_MIC_TTS_IDENTITY } from '../live/helpers/rwtFillerReference';
import { requiredAutomatedRows } from '../live/helpers/rwtAcceptance';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const src = (f: string) => readFileSync(path.join(ROOT, f), 'utf8');
const ENTRY = { ...OPEN_MIC_TTS_IDENTITY };
const SCRIPT = pinnedScriptFor(ENTRY)!;
const words = (t: string) => t.split(/\s+/);
/** Remove `n` whitespace-separated tokens starting at token `at` (a stretch of lost speech). */
const drop = (t: string, at: number, n: number) => { const w = words(t); w.splice(at, n); return w.join(' '); };

describe('the pinned script is the fixture generator\'s own OPEN_MIC text', () => {
    it('byte for byte the generator line, with the pinned sha256, for the canonical fixture only', () => {
        const gen = /^OPEN_MIC="([^"]*)"$/m.exec(src('tests/fixtures/rwt/generate-rwt-tts-fixtures.sh'))?.[1];
        expect(gen).toBe(OPEN_MIC_TTS_SCRIPT);
        expect(createHash('sha256').update(OPEN_MIC_TTS_SCRIPT, 'utf8').digest('hex')).toBe(OPEN_MIC_TTS_SCRIPT_SHA256);
        const manifest = JSON.parse(src('tests/fixtures/rwt/rwt-fixtures.manifest.json')) as { fixtures: Record<string, { file: string; sha256: string; kind: string }> };
        expect(manifest.fixtures.open_mic_tts).toMatchObject(OPEN_MIC_TTS_IDENTITY);
        expect(pinnedScriptFor(manifest.fixtures.open_mic_tts)).toBe(OPEN_MIC_TTS_SCRIPT);
    });
    it('no other entry has a script: the human recording (same file, kind human), another sha or another file → HOLD', () => {
        for (const e of [{ ...ENTRY, kind: 'human' }, { ...ENTRY, sha256: '0'.repeat(64) }, { ...ENTRY, file: 'open_mic_save_fast_tts.wav' }, null]) {
            expect(pinnedScriptFor(e)).toBeNull();
            expect(scriptRetentionVerdict(pinnedScriptFor(e), OPEN_MIC_TTS_SCRIPT)).toMatchObject({ verdict: 'HOLD', reason: 'no-pinned-script' });
        }
    });
    it('119 non-filler script words (128 tokens less 4 um, 3 uh and "you know")', () => {
        expect(retentionWords(SCRIPT)).toHaveLength(119);
    });
});

/** The script's sentences, in order (as spoken; fillers included), for segment-level controls. */
const SENTENCES = SCRIPT.match(/[^.]+\./g)!.map((x) => x.trim());
const without = (...idx: number[]) => SENTENCES.filter((_, i) => !idx.includes(i)).join(' ');

describe('the pinned anchors and threshold (PM, Dec 23)', () => {
    it('threshold 0.90; anchors are unique 6-word spans at the opening (0), middle (51) and tail (113) of the 119 words', () => {
        expect(SCRIPT_RETENTION_MIN_RATIO).toBe(0.9);
        const s = retentionWords(SCRIPT);
        expect(anchorStart(s, SCRIPT_RETENTION_ANCHORS.opening)).toBe(0);
        expect(anchorStart(s, SCRIPT_RETENTION_ANCHORS.middle)).toBe(51);
        expect(anchorStart(s, SCRIPT_RETENTION_ANCHORS.tail)).toBe(113);
        expect(anchorStart(s, SCRIPT_RETENTION_ANCHORS.tail) + SCRIPT_RETENTION_ANCHORS.tail.length).toBe(s.length);
    });
    it('no 4-word span repeats in the script, so any repeated span in a transcript is padding', () => {
        const s = retentionWords(SCRIPT);
        const grams = s.slice(0, s.length - SCRIPT_RETENTION_DUPLICATE_SPAN + 1).map((_, i) => s.slice(i, i + SCRIPT_RETENTION_DUPLICATE_SPAN).join(' '));
        expect(new Set(grams).size).toBe(grams.length);
    });
});

describe('scriptRetentionVerdict — LCS retention >= 0.90, three anchors, no duplicate credit, saved = reopened', () => {
    it('exact script → PASS, reported as 119/119', () => {
        expect(scriptRetentionVerdict(SCRIPT, SCRIPT, 'same')).toMatchObject({
            verdict: 'PASS', reason: 'script-retained',
            evidence: { retained: '119/119', keptWords: 119, scriptWords: 119, keptRatio: 1, anchorOpening: true, anchorMiddle: true, anchorTail: true, duplicatedSpans: 0, reopened: 'same', failures: '' },
        });
    });
    it('case, punctuation, apostrophes, digits for number words and recognised hesitations do not count → PASS', () => {
        const heard = SCRIPT.toUpperCase().replace(/[.,]/g, '').replace("TASK'S", 'tasks').replace('two weeks', '2 weeks')
            .replace(/\bUh\b/gi, 'Ah').replace(/\bUm\b/gi, 'umm').replace('You know,', 'Y\u2019know');
        expect(scriptRetentionVerdict(SCRIPT, heard)).toMatchObject({ verdict: 'PASS', evidence: { retained: '119/119' } });
    });
    it('single-word corrections → PASS: one in each anchor and several elsewhere (10 substituted words in all)', () => {
        const heard = SCRIPT.replace('Good morning', 'Good mourning').replace('highlight work', 'highlight words').replace('who can help', 'who could help')
            .replace('schedules', 'schedule').replace('different', 'difference').replace('propose', 'suppose').replace('pilot it', 'pile it')
            .replace('reminders', 'remainders').replace('fewer', 'few').replace('expanding', 'expending');
        const v = scriptRetentionVerdict(SCRIPT, heard);
        expect(v).toMatchObject({ verdict: 'PASS', evidence: { retained: '109/119', anchorOpening: true, anchorMiddle: true, anchorTail: true } });
    });
    it('December-style loss: 30 consecutive words gone → FAIL (never HOLD), 89/119 below 0.90', () => {
        const v = scriptRetentionVerdict(SCRIPT, drop(SCRIPT, 50, 30));
        expect(v.verdict).toBe('FAIL');
        expect(v.evidence.failures).toContain('too-few-words-kept');
        expect(v.evidence.keptWords! + 30).toBeGreaterThanOrEqual(119 - 3); // 30 tokens include at most 3 fillers
        expect(v.evidence.keptRatio!).toBeLessThan(SCRIPT_RETENTION_MIN_RATIO);
        expect(v.evidence.retained).toBe(`${v.evidence.keptWords}/119`);
        // The same loss at the start (a clipped opening) also loses the opening anchor and is located there.
        const clipped = scriptRetentionVerdict(SCRIPT, drop(SCRIPT, 0, 30));
        expect(clipped).toMatchObject({ verdict: 'FAIL', reason: 'anchor-missing', evidence: { anchorOpening: false, longRunAt: 'start' } });
    });
    it('ratio boundary: 108/119 passes, 107/119 fails (integer comparison at 0.90)', () => {
        const s = retentionWords(SCRIPT);
        const keep = (lost: number) => s.filter((_, i) => !(i >= 15 && i < 15 + lost * 2 && (i - 15) % 2 === 0)).join(' ');
        expect(scriptRetentionVerdict(SCRIPT, keep(11))).toMatchObject({ verdict: 'PASS', evidence: { retained: '108/119' } });
        expect(scriptRetentionVerdict(SCRIPT, keep(12))).toMatchObject({ verdict: 'FAIL', reason: 'too-few-words-kept', evidence: { retained: '107/119' } });
    });
    it('lost middle segment → FAIL on the middle anchor, even though 108/119 alone would pass the ratio', () => {
        const s = retentionWords(SCRIPT);
        const lost = [...s.slice(0, 48), ...s.slice(59)].join(' '); // "each morning the board will highlight work due soon that gives"
        const v = scriptRetentionVerdict(SCRIPT, lost);
        expect(v).toMatchObject({ verdict: 'FAIL', reason: 'anchor-missing', evidence: { retained: '108/119', anchorMiddle: false, anchorOpening: true, anchorTail: true } });
        // The lost sentence holding the anchor, as spoken: same.
        expect(SENTENCES[5]).toMatch(/^Um, each morning the board will highlight/);
        expect(scriptRetentionVerdict(SCRIPT, without(5))).toMatchObject({ verdict: 'FAIL', evidence: { anchorMiddle: false } });
        // A lost tail.
        expect(scriptRetentionVerdict(SCRIPT, without(SENTENCES.length - 1))).toMatchObject({ verdict: 'FAIL', evidence: { anchorTail: false } });
    });
    it('duplicate padding never raises the score: a repeated sentence padding a lost segment → FAIL', () => {
        // The middle sentence is lost and the sentence before it is said twice, so the transcript is about as long as the script.
        const padded = [...SENTENCES.slice(0, 5), SENTENCES[4], ...SENTENCES.slice(6)].join(' ');
        expect(retentionWords(padded).length).toBeGreaterThan(retentionWords(without(5)).length);
        const v = scriptRetentionVerdict(SCRIPT, padded);
        const unpadded = scriptRetentionVerdict(SCRIPT, without(5));
        expect(v.evidence.keptWords).toBe(unpadded.evidence.keptWords); // no duplicate credit
        expect(v).toMatchObject({ verdict: 'FAIL', evidence: { anchorMiddle: false } });
        expect(v.evidence.failures).toContain('duplicated-segment');
        expect(v.evidence.duplicatedSpans!).toBeGreaterThan(0);
        // A repeat sharing common words ("will") with the lost sentence before it earns nothing either.
        const shared = [...SENTENCES.slice(0, 4), SENTENCES[5], ...SENTENCES.slice(5)].join(' ');
        expect(scriptRetentionVerdict(SCRIPT, shared).evidence.keptWords).toBe(scriptRetentionVerdict(SCRIPT, without(4)).evidence.keptWords);
        expect(scriptRetentionVerdict(SCRIPT, shared)).toMatchObject({ verdict: 'FAIL', reason: 'duplicated-segment' });
    });
    it('duplicate padding alone (complete script plus a repeated sentence) → FAIL duplicated-segment', () => {
        const v = scriptRetentionVerdict(SCRIPT, `${SCRIPT} ${SENTENCES[3]}`);
        expect(v).toMatchObject({ verdict: 'FAIL', reason: 'duplicated-segment', evidence: { retained: '119/119' } });
    });
    it('an inserted stretch of other words neither FAILs alone nor hides a loss', () => {
        expect(scriptRetentionVerdict(SCRIPT, `${SCRIPT} thank you all very much for listening today`).verdict).toBe('PASS');
        expect(scriptRetentionVerdict(SCRIPT, `noise noise noise ${drop(SCRIPT, 0, 8)}`)).toMatchObject({ verdict: 'FAIL', evidence: { anchorOpening: false } });
    });
    it('saved ≠ reopened → FAIL, even with a perfect saved transcript; unread reopen leaves the saved verdict', () => {
        expect(scriptRetentionVerdict(SCRIPT, SCRIPT, 'differs')).toMatchObject({ verdict: 'FAIL', reason: 'saved-reopened-mismatch', evidence: { retained: '119/119', reopened: 'differs' } });
        expect(scriptRetentionVerdict(SCRIPT, SCRIPT, 'unread')).toMatchObject({ verdict: 'PASS', evidence: { reopened: 'unread' } });
        expect(reopenedTranscriptOf({ detailMatches: true, reloadMatches: true, reloadDiagnostic: { digestEqual: true } })).toBe('same');
        expect(reopenedTranscriptOf({ detailMatches: true, reloadMatches: false, reloadDiagnostic: { digestEqual: false } })).toBe('differs');
        expect(reopenedTranscriptOf({ detailMatches: false, reloadMatches: false, reloadDiagnostic: { digestEqual: null } })).toBe('unread');
        expect(reopenedTranscriptOf({ detailMatches: true, reloadMatches: false, reloadDiagnostic: null })).toBe('unread');
        expect(reopenedTranscriptOf(null)).toBe('unread');
    });
    it('missing script → HOLD; unavailable saved transcript (no string) → HOLD; never PASS', () => {
        expect(scriptRetentionVerdict(null, SCRIPT)).toMatchObject({ verdict: 'HOLD', reason: 'no-pinned-script', evidence: { retained: null } });
        for (const t of [null, undefined, 42, {}]) {
            expect(scriptRetentionVerdict(SCRIPT, t)).toMatchObject({ verdict: 'HOLD', reason: 'transcript-unavailable' });
        }
    });
    it('an empty saved transcript, or one of fillers only, is a total loss → FAIL 0/119 (no credit for fillers)', () => {
        for (const t of ['', '   ', 'um uh, you know, ah um']) {
            expect(scriptRetentionVerdict(SCRIPT, t)).toMatchObject({ verdict: 'FAIL', evidence: { retained: '0/119', anchorOpening: false } });
        }
        // Added fillers never raise the count.
        expect(scriptRetentionVerdict(SCRIPT, `um uh ah ${drop(SCRIPT, 50, 30)} um uh`).evidence.keptWords)
            .toBe(scriptRetentionVerdict(SCRIPT, drop(SCRIPT, 50, 30)).evidence.keptWords);
    });
    it('alignment is in order and matches each word at most once: the right words in the wrong order are not all kept', () => {
        const kept = keptScriptWords(['a', 'b', 'c', 'd'], ['d', 'c', 'b', 'a']);
        expect(kept.filter(Boolean)).toHaveLength(1);
        expect(alignScriptWords(['a', 'b'], ['a', 'a', 'b', 'b'])).toEqual([0, 2]);
        expect(alignScriptWords(['a', 'b', 'c'], ['a', 'c'])).toEqual([0, -1, 1]);
    });
    it('evidence is content-free: counts, booleans and a coarse position only', () => {
        const v = scriptRetentionVerdict(SCRIPT, drop(SCRIPT, 50, 30));
        const text = JSON.stringify(v);
        for (const w of retentionWords(SCRIPT).filter((x) => x.length > 4)) expect(text).not.toContain(w);
        expect(Object.values(v.evidence).every((x) => x === null || ['string', 'number', 'boolean'].includes(typeof x))).toBe(true);
    });
});

describe('wiring', () => {
    it('J1.a writes the row from the saved transcript and the reopened-detail proof, and Open Mic requires it', () => {
        const spec = src('tests/live/rwt-open-mic-first-session.live.spec.ts');
        expect(SCRIPT_RETENTION_ROW).toBe('known script retained');
        expect(spec).toContain("scriptRetentionSaved = typeof row?.transcript === 'string' ? row.transcript : null;");
        expect(spec).toContain('scriptRetentionReopened = reopenedTranscriptOf(analytics);');
        expect(spec).toContain('const retained = scriptRetentionVerdict(pinnedScriptFor(fixture.entry), scriptRetentionSaved, scriptRetentionReopened);');
        expect(spec).toContain('receipt.row(SCRIPT_RETENTION_ROW, retained.verdict,');
        // The row is written after the reopened detail was read, so the mismatch check has both transcripts.
        expect(spec.indexOf('scriptRetentionReopened = reopenedTranscriptOf(analytics);')).toBeLessThan(spec.indexOf('receipt.row(SCRIPT_RETENTION_ROW'));
        expect(requiredAutomatedRows('open-mic-first-session')!.product).toContain(SCRIPT_RETENTION_ROW);
    });
});
