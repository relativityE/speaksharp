export type FillerEventType = 'um' | 'uh' | 'ah' | 'uncertain' | 'you_know';
export interface FillerEvent { type: FillerEventType; at: number }
export type FillerScore = { status: 'NOT_MEASURED'; reason: string } | {
  status: 'MEASURED' | 'PARTIAL';
  reference: number; detected: number; positioned: number; missed: number; invented: number;
  recall: number | null; precision: number | null; falsePerMinute: number;
  labelStatus: 'MEASURED' | 'NOT_MEASURED';
  exactLabel: number | null; wrongLabel: number | null; labelUncertain: number | null; exactLabelRate: number | null;
  byType: Record<FillerEventType, { reference: number; detected: number; positioned: number; exact: number; wrong: number; uncertain: number; missed: number; invented: number }> | null;
};
export function scoreFillerEvents(input: {
  basis: 'audio_ms' | 'adjudicated_reference_slot'; tolerance: number; durationMs: number;
  reference: FillerEvent[] | null; detected: FillerEvent[] | null; referenceComplete: boolean; detectionComplete: boolean;
}): FillerScore;
