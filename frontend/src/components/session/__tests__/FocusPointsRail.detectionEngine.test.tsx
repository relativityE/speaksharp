/**
 * Default-off meaning matcher — the rail's detection note names the engine that produced the saved verdict.
 * Keyword (absent or 'keyword') stays word-for-word today's note; 'nli' says meaning; a fallback keeps the
 * keyword note and labels the verdict keyword-based.
 */
import { render, screen } from '../../../../tests/support/test-utils';
import { describe, expect, it, vi } from 'vitest';
// This suite reads no speech-engine asset. Keep its decoder's packaged WASM URLs out of the isolated evidence copy.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));
import { FocusPointsRail, KEYWORD_DETECTION_NOTE, MEANING_DETECTION_NOTE, MEANING_FALLBACK_NOTE, MEANING_UNVERIFIED_NOTE } from '../FocusPointsRail';
import type { FocusCoverageRow } from '@/utils/focusCoverage';

const rows: FocusCoverageRow[] = [
    { label: 'a', status: 'covered', covered: true, coveredAtSec: null, quote: null },
    { label: 'b', status: 'missing', covered: false, coveredAtSec: null, quote: null },
];
const NOTE = 'focus-points-detection-note';
const FALLBACK = 'focus-points-detection-fallback';
const TODAY = 'We look for your point’s words in what you said. If you covered it differently, we may not spot it.';

describe('FocusPointsRail — detection note by engine', () => {
    it('no engine reported: meaning is unverified, with no engine attribute', () => {
        render(<FocusPointsRail rows={rows} sessionState="after" />);
        const note = screen.getByTestId(NOTE);
        expect(note.textContent).toBe(MEANING_UNVERIFIED_NOTE);
        expect(KEYWORD_DETECTION_NOTE).toBe(TODAY);
        expect(note).not.toHaveAttribute('data-engine');
        expect(screen.queryByTestId(FALLBACK)).not.toBeInTheDocument();
    });

    it('keyword engine without fallback: the same keyword note, no fallback label', () => {
        render(<FocusPointsRail rows={rows} sessionState="after" detection={{ engine: 'keyword', fallback: false }} />);
        expect(screen.getByTestId(NOTE).textContent).toBe(TODAY);
        expect(screen.queryByTestId(FALLBACK)).not.toBeInTheDocument();
    });

    it('nli engine plus exact verified row: the meaning-based note replaces the keyword one', () => {
        render(<FocusPointsRail rows={rows.map(row => ({ ...row, meaningVerified: true }))} sessionState="after" detection={{ engine: 'nli', fallback: false }} />);
        const note = screen.getByTestId(NOTE);
        expect(note.textContent).toBe(MEANING_DETECTION_NOTE);
        expect(note).toHaveAttribute('data-engine', 'nli');
        expect(note.textContent).not.toContain('words in what you said');
        expect(screen.queryByTestId(FALLBACK)).not.toBeInTheDocument();
    });

    it('CASUALTY #18: nli engine name alone cannot upgrade an unverified point to a red or green result', () => {
        render(<FocusPointsRail rows={rows} sessionState="after" detection={{ engine: 'nli', fallback: false }} />);
        expect(screen.getByTestId('focus-point-0')).toHaveAttribute('data-status', 'unverified');
        expect(screen.getByTestId('focus-point-1')).toHaveAttribute('data-status', 'unverified');
        expect(screen.getByTestId('focus-point-0-status')).toHaveTextContent('Meaning unverified');
        expect(screen.queryByTestId('focus-point-1-not-detected')).not.toBeInTheDocument();
        expect(screen.getByTestId(NOTE)).not.toHaveAttribute('data-engine','nli');
    });

    it('mixed results do not color an unverified missing row even when another point is semantically verified', () => {
        render(<FocusPointsRail rows={[{ ...rows[0], meaningVerified: true }, { ...rows[1], meaningVerified: false }]} sessionState="after" detection={{ engine: 'nli' }} />);
        expect(screen.getByTestId('focus-point-0')).toHaveAttribute('data-status', 'covered');
        expect(screen.getByTestId('focus-point-1')).toHaveAttribute('data-status', 'unverified');
        expect(screen.queryByTestId('focus-point-1-not-detected')).not.toBeInTheDocument();
    });

    it('fallback (the meaning check could not be used): it says the meaning could not be verified, and no row carries a result', () => {
        render(<FocusPointsRail rows={rows} sessionState="after" detection={{ engine: 'keyword', fallback: true }} />);
        expect(screen.getByTestId(NOTE).textContent).toBe(TODAY);
        expect(screen.getByTestId(NOTE)).toHaveAttribute('data-engine', 'keyword');
        expect(screen.getByTestId(FALLBACK).textContent).toBe(MEANING_FALLBACK_NOTE);
        expect(MEANING_FALLBACK_NOTE).toBe('Meaning-based detection wasn\u2019t available for this take, so we could not verify the meaning of your points.');
        for (const i of [0, 1]) expect(screen.getByTestId(`focus-point-${i}`)).toHaveAttribute('data-status', 'unverified');
    });

    it('no note of any kind before a verdict exists', () => {
        render(<FocusPointsRail rows={rows} sessionState="after" coveragePending detection={{ engine: 'nli', fallback: false }} />);
        expect(screen.queryByTestId(NOTE)).not.toBeInTheDocument();
        expect(screen.queryByTestId(FALLBACK)).not.toBeInTheDocument();
    });
});
