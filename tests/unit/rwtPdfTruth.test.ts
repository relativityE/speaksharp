// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PDF_NOT_MEASURED, PDF_SAVED_COLUMNS, PDF_TRUTH_ROW, pdfFileNameIsPlain, pdfFillerTableOf, type PdfSavedRow, pdfTruthVerdict, pdfValueOf } from '../live/helpers/rwtPdfTruth';

/**
 * The extracted text layer (tests/helpers/pdfText.ts: one page per line, text items joined by spaces) of v5's PDF for J1's short
 * fourth take, built from frontend/src/lib/pdfGenerator.ts's own strings: "Duration: …" (:181), the Session Metrics rows
 * (:189-202; unknown pauses fall back to '0' at :200-201, other unknowns 'N/A' :26-27), the "Filler Word | Frequency" table with
 * every saved key (:30-35, :208-216), the watermark and "Page n of m" (:285-305).
 */
const pdf = (o: { duration?: string; words?: string; wpm?: string; total?: string; silence?: string; short?: string; long?: string; longest?: string; table?: string } = {}) =>
    ['SpeakSharp Session Report Date: December 24th, 2026', `Duration: ${o.duration ?? '7 seconds'}`, 'Session Metrics Metric Value',
        `Total Words ${o.words ?? '18'}`, `Speaking Pace (WPM) ${o.wpm ?? '154 (Good)'}`, 'Clear-delivery evidence Recorded — not yet comparable',
        `Total Filler Words ${o.total ?? '1'}`, 'Transcription Mode Private',
        `Silence Percentage ${o.silence ?? 'N/A'}`, `Short Pauses (0.5-1.5s) ${o.short ?? '0'}`, `Long Pauses (>1.5s) ${o.long ?? '0'}`,
        `Longest Pause ${o.longest ?? 'N/A'}`, o.table ?? 'Filler Word Frequency um 1 so 2', 'SpeakSharp Page 1 of 2'].join(' ')
        + '\nTranscript Good morning. Today I want to explain a change. SpeakSharp Page 2 of 2';
// J1's fourth take: a short take saved with no pause snapshot (rwtJ1dJourney.test.ts TAKE_D), one counted "um" and a discourse "so".
const D: PdfSavedRow = { duration: 7, total_words: 18, wpm: 154, filler_counts: { um: 1, so: 2 }, pause_metrics: null };
const NM = PDF_NOT_MEASURED;
const FIXED = pdf({ silence: NM, short: NM, long: NM, longest: NM, table: 'Filler Word Frequency um 1' });

describe(`M8: ${PDF_TRUTH_ROW}`, () => {
    it('rejects unnecessary internal metadata in metric rows, not identical words spoken in a transcript', () => {
        expect(pdfTruthVerdict({ text: FIXED.replace('Session Metrics Metric Value', 'Session Metrics Metric Value Session ID take-d'), saved: D }).reason).toBe('internal_metadata_present');
        expect(pdfTruthVerdict({ text: FIXED.replace('Transcription Mode Private', 'Transcription Mode Private Engine Details internal-model'), saved: D }).reason).toBe('internal_metadata_present');
        expect(pdfTruthVerdict({ text: FIXED.replace('Transcript Good morning', 'Transcript Session ID and Engine Details are terms'), saved: D }).status).toBe('PASS');
    });
    it('names the row and the v6b2 wording; parses values and the filler table', () => {
        expect(PDF_TRUTH_ROW).toBe('session-pdf-shows-only-measured-values');
        expect(PDF_NOT_MEASURED).toBe('Not measured');
        expect(PDF_SAVED_COLUMNS).toBe('id,duration,total_words,wpm,filler_counts,pause_metrics');
        expect(pdfValueOf(pdf(), 'Short Pauses (0.5-1.5s)')).toBe('0');
        expect(pdfValueOf(pdf(), 'Duration:')).toBe('7 seconds');
        expect(pdfValueOf(FIXED, 'Long Pauses (>1.5s)')).toBe('Not measured');
        expect(pdfValueOf(pdf(), 'Speaking Pace (WPM)')).toBe('154');
        expect(pdfFillerTableOf(pdf())).toEqual([['um', 1], ['so', 2]]);
        expect(pdfFillerTableOf(pdf({ table: 'Filler Word Frequency you_know 2 um 1' }))).toEqual([['you_know', 2], ['um', 1]]);
        expect(pdfFillerTableOf(pdf({ table: '' }))).toEqual([]);
    });
    it("FAILs v5's PDF of a take with no pause snapshot: \"Short Pauses 0\", a fake zero", () => {
        expect(pdfTruthVerdict({ text: pdf(), saved: D })).toMatchObject({ status: 'FAIL', reason: 'unknown_printed_as_zero' });
    });
    it("FAILs v5's \"Duration: 0 seconds\" for an unknown length, and its \"N/A\" where the ruling says \"Not measured\"", () => {
        expect(pdfTruthVerdict({ text: pdf({ duration: '0 seconds', short: NM, long: NM }), saved: { ...D, duration: null } }).reason).toBe('unknown_printed_as_zero');
        expect(pdfTruthVerdict({ text: pdf({ short: NM, long: NM }), saved: D }).reason).toBe('unknown_not_stated');
    });
    it("FAILs v5's filler table listing a discourse word beside the counted total", () => {
        const allStated = pdf({ silence: NM, short: NM, long: NM, longest: NM });
        expect(pdfTruthVerdict({ text: allStated, saved: D })).toMatchObject({ status: 'FAIL', reason: 'discourse_listed_as_filler' });
    });
    it('PASSes the ruled fix: "Not measured" for every unknown, counted fillers only, adding up to the saved counted total', () => {
        expect(pdfTruthVerdict({ text: FIXED, saved: D })).toMatchObject({ status: 'PASS', reason: 'measured_only' });
        // A fully measured take prints its saved pause counts.
        const A: PdfSavedRow = { duration: 50, total_words: 129, wpm: 169.4, filler_counts: { um: 4, you_know: 3 },
            pause_metrics: { silencePercentage: 10, transitionPauses: 3, extendedPauses: 1, longestPause: 1.2 } };
        expect(pdfTruthVerdict({ text: pdf({ duration: '50 seconds', words: '129', total: '7', silence: '10.0%', short: '3', long: '1', longest: '1.2s',
            table: 'Filler Word Frequency um 4 you_know 3' }), saved: A }).status).toBe('PASS');
        expect(pdfTruthVerdict({ text: pdf({ duration: '50 seconds', words: '129', total: '7', silence: '10.0%', short: '0', long: '1', longest: '1.2s',
            table: 'Filler Word Frequency um 4 you_know 3' }), saved: A }).reason).toBe('pauses_not_saved');
    });
    it.each([
        ['a total that is not the saved counted total', { total: '3' }, 'total_not_counted'],
        ['a table that does not add up to the total', { table: 'Filler Word Frequency' }, 'table_not_total'],
    ] as const)('FAILs %s', (_n, over, reason) => {
        expect(pdfTruthVerdict({ text: pdf({ silence: NM, short: NM, long: NM, longest: NM, table: 'Filler Word Frequency um 1', ...over }), saved: D }).reason).toBe(reason);
    });
    it('HOLDs with no PDF, no saved row, or a value line it cannot read', () => {
        expect(pdfTruthVerdict({ text: null, saved: D }).reason).toBe('pdf_unread');
        expect(pdfTruthVerdict({ text: '', saved: D }).reason).toBe('pdf_unread');
        expect(pdfTruthVerdict({ text: FIXED, saved: null }).reason).toBe('saved_unread');
        expect(pdfTruthVerdict({ text: FIXED.replace('Longest Pause Not measured', ''), saved: D }).reason).toBe('value_unread');
    });
});


/**
 * v6b2 (Elon, SHA256 5a564bd6…): frontend/src/lib/pdfGenerator.ts read at test time. NOT_MEASURED (:28) is the only word for an
 * unknown (:30-31, :33-34, :145-146); pauses print only through `hasValidPauseEvidence` (:151, :188-191); the table holds only
 * COUNTED_FILLER_KEYS with "you know" spelled out (:45-54) and is left out when empty (:202-210); the clear-delivery row and the
 * Comparable Progress page are gone. The fixture below is v6b2's text layer for the same takes.
 */
describe('M8 on v6b2: the PDF says "Not measured" for every unknown and lists only counted fillers', () => {
    const SRC = readFileSync('frontend/src/lib/pdfGenerator.ts', 'utf8');
    it('PIN: the wording, the pause and filler rules, and the removed rows match pdfGenerator.ts', () => {
        expect(SRC).toContain(`const NOT_MEASURED = '${PDF_NOT_MEASURED}';`);
        expect(SRC).toContain("typeof value === 'number' ? formatter(value) : NOT_MEASURED;");
        expect(SRC).toContain('if (!Number.isFinite(seconds) || seconds <= 0) return NOT_MEASURED;');
        expect(SRC).toContain('persistedIsRealNumber ? render() : NOT_MEASURED;');
        expect(SRC).toContain('const pauses = hasValidPauseEvidence(session.pause_metrics) ? session.pause_metrics : undefined;');
        expect(SRC).toMatch(/\['Short Pauses \(0\.5-1\.5s\)', formatOptionalNumber\(pauses\?\.transitionPauses, value => value\.toString\(\)\)\]/);
        expect(SRC).toMatch(/\['Long Pauses \(>1\.5s\)', formatOptionalNumber\(pauses\?\.extendedPauses, value => value\.toString\(\)\)\]/);
        expect(SRC).toContain("return COUNTED_FILLER_KEYS.flatMap((key): Array<[string, number]> => {");
        expect(SRC).toContain("return count > 0 ? [[key.replace('_', ' '), count]] : [];");
        expect(SRC).toContain('if (tableData.length > 0) {');
        expect(SRC).not.toMatch(/'0'\)\]|'0 seconds'|'N\/A'|Clear-delivery evidence|'Comparable Progress'/);
    });
    // v6b2's text layer, same layout as v5's (no clear-delivery row).
    const v6 = (o: { duration?: string; words?: string; wpm?: string; total?: string; silence?: string; short?: string; long?: string; longest?: string; table?: string } = {}) =>
        ['SpeakSharp Session Report Date: December 21st, 2026', `Duration: ${o.duration ?? '1 minute'}`, 'Session: earlier session 1',
            'Session Metrics Metric Value', `Total Words ${o.words ?? '12'}`, `Speaking Pace (WPM) ${o.wpm ?? '12 (Too slow)'}`,
            `Total Filler Words ${o.total ?? NM}`, 'Transcription Mode Cloud',
            `Silence Percentage ${o.silence ?? NM}`, `Short Pauses (0.5-1.5s) ${o.short ?? NM}`, `Long Pauses (>1.5s) ${o.long ?? NM}`,
            `Longest Pause ${o.longest ?? NM}`, o.table ?? '', 'SpeakSharp Page 1 of 1'].join(' ');
    // J9.a's seeded older session (journey.billing.spec.ts OLDER_SESSION / seedHistory): no pause snapshot and no filler map.
    const SEEDED: PdfSavedRow = { duration: 60, total_words: 12, wpm: 12, filler_counts: null, pause_metrics: null };
    // v5's PDF of the same row (v5 pdfGenerator.ts :181, :189-202): "N/A" fillers and silence, '0' pauses, the clear-delivery row.
    const v5Seeded = v6({ total: 'N/A', silence: 'N/A', short: '0', long: '0', longest: 'N/A' }).replace('Total Filler Words', 'Clear-delivery evidence Recorded — not yet comparable Total Filler Words');
    it("J9.a's seeded row: v5 FAILs every run (\"Short Pauses 0\"), v6b2 PASSes", () => {
        expect(pdfTruthVerdict({ text: v5Seeded, saved: SEEDED })).toMatchObject({ status: 'FAIL', reason: 'unknown_printed_as_zero' });
        expect(pdfTruthVerdict({ text: v6(), saved: SEEDED })).toMatchObject({ status: 'PASS', reason: 'measured_only' });
    });
    it('an all-zero pause snapshot is no evidence (PO A6): v6b2 says "Not measured", v5\'s zeros FAIL', () => {
        const zeros = { ...SEEDED, pause_metrics: { silencePercentage: 0, transitionPauses: 0, extendedPauses: 0, longestPause: 0 } };
        expect(pdfTruthVerdict({ text: v6(), saved: zeros }).status).toBe('PASS');
        expect(pdfTruthVerdict({ text: v6({ silence: '0.0%', short: '0', long: '0', longest: '0.0s' }), saved: zeros }).reason).toBe('unknown_printed_as_zero');
    });
    it('a measured take: v6b2 prints the saved pauses and the counted fillers ("you know" spelled out); a discourse-only map has no total', () => {
        const A: PdfSavedRow = { duration: 50, total_words: 129, wpm: 169.4, filler_counts: { um: 4, you_know: 3, so: 2 },
            pause_metrics: { silencePercentage: 10, transitionPauses: 3, extendedPauses: 0, longestPause: 1.2 } };
        const measured = v6({ duration: '50 seconds', words: '129', wpm: '169.4 (Fast)', total: '7', silence: '10.0%', short: '3', long: '0', longest: '1.2s',
            table: 'Filler Word Frequency um 4 you know 3' });
        expect(pdfTruthVerdict({ text: measured, saved: A })).toMatchObject({ status: 'PASS', reason: 'measured_only' });
        expect(pdfFillerTableOf(measured)).toEqual([['um', 4], ['you know', 3]]);
        expect(pdfTruthVerdict({ text: measured.replace('you know 3', 'you know 3 so 2'), saved: A }).reason).toBe('discourse_listed_as_filler');
        expect(pdfTruthVerdict({ text: measured.replace('Total Filler Words 7', 'Total Filler Words 9'), saved: A }).reason).toBe('total_not_counted');
        const discourseOnly: PdfSavedRow = { ...A, filler_counts: { so: 2 } };
        expect(pdfTruthVerdict({ text: v6({ duration: '50 seconds', words: '129', wpm: '169.4 (Fast)', silence: '10.0%', short: '3', long: '0', longest: '1.2s' }), saved: discourseOnly }).status).toBe('PASS');
    });
});

describe('the downloaded PDF is named plainly', () => {
    it('accepts the numbered, dated name the app writes', () => {
        expect(pdfFileNameIsPlain('SpeakSharp_session_0_20261229.pdf')).toBe(true);
        expect(pdfFileNameIsPlain('SpeakSharp_session_12_20261229.pdf')).toBe(true);
    });
    it.each([null, undefined, '', 'SpeakSharp_session_0_20261229_3f2b8c1e-0000-4000-8000-000000000000.pdf',
        'SpeakSharp_someone@example.com_0_20261229.pdf', 'SpeakSharp_session_3f2b8c1e_20261229.pdf', 'download.pdf'])('refuses %s', (name) => {
        expect(pdfFileNameIsPlain(name)).toBe(false);
    });
});
