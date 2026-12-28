/**
 * PO 2026-12-27: an Open Mic transcript earns up to 20 of a session's 100 points, judged by the AI feedback the person already chose to
 * get. Only these three closed levels are saved, never words from the take. They outlive the transcript, so older takes stay comparable.
 */
export const TRANSCRIPT_POINTS_VERSION = 'transcript_points_v1';
export const TRANSCRIPT_LEVELS = ['clear', 'partly', 'missing'] as const;
export type TranscriptLevel = typeof TRANSCRIPT_LEVELS[number];
export const TRANSCRIPT_PARTS = { main_idea: 8, support: 8, ending: 4 } as const;
export type TranscriptPart = keyof typeof TRANSCRIPT_PARTS;
export type TranscriptLevels = Record<TranscriptPart, TranscriptLevel>;
const PARTS = Object.keys(TRANSCRIPT_PARTS) as TranscriptPart[];
const SHARE: Readonly<Record<TranscriptLevel, number>> = { clear: 1, partly: 0.5, missing: 0 };

/** The saved levels, or null for anything that is not exactly this shape (nothing saved, another version, an unknown level). */
export function readTranscriptLevels(value: unknown): TranscriptLevels | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const row = value as Record<string, unknown>;
    if (Object.keys(row).sort().join(',') !== 'ending,main_idea,support,version' || row.version !== TRANSCRIPT_POINTS_VERSION) return null;
    if (!PARTS.every(part => TRANSCRIPT_LEVELS.includes(row[part] as TranscriptLevel))) return null;
    return { main_idea: row.main_idea, support: row.support, ending: row.ending } as TranscriptLevels;
}

export const transcriptPartPoints = (levels: TranscriptLevels): { part: TranscriptPart; earned: number; max: number }[] =>
    PARTS.map(part => ({ part, earned: TRANSCRIPT_PARTS[part] * SHARE[levels[part]], max: TRANSCRIPT_PARTS[part] }));

/** The transcript part out of 100, like every other part of the score. */
export const transcriptShare = (levels: TranscriptLevels): number =>
    100 * transcriptPartPoints(levels).reduce((sum, p) => sum + p.earned, 0) / PARTS.reduce((sum, part) => sum + TRANSCRIPT_PARTS[part], 0);
