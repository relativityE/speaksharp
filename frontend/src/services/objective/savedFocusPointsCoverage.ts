/**
 * #1258 / #1407 — the SAVED Focus Points result for one session, for the Analytics session detail.
 *
 * Read-only. It reads only what the save already persisted (objective_session → objective_brief_point +
 * objective_evidence), under the same per-user row-level security as every other owned read; it computes nothing
 * and writes nothing. Analytics therefore shows the verdicts that were saved — never a re-evaluation that could
 * disagree with what the person saw when they pressed Stop.
 *
 * An Open Mic session has no objective_session, so it resolves to `none` and the detail shows nothing extra.
 */
import { getSupabaseClient } from '@/lib/supabaseClient';
import logger from '@/lib/logger';

export type SavedPointStatus = 'detected' | 'not_detected' | 'unavailable';

export interface SavedFocusPoint {
    /** The saved point's own id: the same point in every take of one set. */
    id?: string;
    label: string;
    status: SavedPointStatus;
    /** Actual completed semantic verdict for this exact saved point. Missing/false is unverified. */
    meaningVerified?: boolean;
    /**
     * The saved offset; null unless detected. NOT when the point was said: the finished transcript is judged as one text, so every
     * point carries the take's end (PO human test 2026-12-27: two points both "at 0:35" in a 35 s take). Never shown to a person.
     */
    detectedAtSeconds: number | null;
    /**
     * A detected point the speaker only PARTLY made (saved `coverage = 'partial'`, migration 20261127210000), so a live
     * yellow reopens as yellow. False for a fully made point, for any non-detected point, and for rows saved before the
     * field existed (they carry no coverage and keep their old "detected" display).
     */
    partial?: boolean;
}

/** The saved point set, so "Practise this again" can rebind exactly this set (never a different one). */
export interface SavedFocusBrief {
    briefId: string;
    projectId: string;
    topic: string;
}

export type SavedFocusPointsCoverage =
    | { kind: 'none' }
    | {
        kind: 'coverage'; points: SavedFocusPoint[];
        /** Raw historical matcher count, only for retained evidence; never a semantic display/action. */
        detected: number; total: number; brief: SavedFocusBrief | null;
        /** Null means the saved set has incomplete semantic provenance, not measured zero. */
        verifiedDetected?: number | null;
        /** Fully verified covered points for pace; null when none. Partial is not full coverage. */
        verifiedCovered?: number | null;
        /** #1535: the point set could not be READ (a failed request, not an absent brief) — retryable, never "no set". */
        briefReadFailed?: true;
        /**
         * #1577 Codex P2 4236239714: persisted `objective_evidence` rows for this take. Points with no row render as
         * `unavailable`, but the coaching function treats ZERO rows as pending (425), so readiness needs this count.
         */
        evidenceRows?: number;
    }
    | { kind: 'error' };

/** Pure summary. A raw detected verdict or time must never substitute for actual meaning provenance. */
export function summarizeSavedMeaning(points: readonly SavedFocusPoint[]): { verifiedDetected: number | null; verifiedCovered: number | null } {
    const verified = points.filter(p => p.meaningVerified === true && (p.status === 'detected' || p.status === 'not_detected'));
    const covered = verified.filter(p => p.status === 'detected' && p.partial !== true).length;
    return {
        verifiedDetected: points.length > 0 && verified.length === points.length ? verified.filter(p => p.status === 'detected').length : null,
        verifiedCovered: covered > 0 ? covered : null,
    };
}

const STATUSES: ReadonlySet<string> = new Set(['detected', 'not_detected', 'unavailable']);

type EvidenceRow = { brief_point_id: string; verdict: string; detected_at_seconds: number | null; coverage?: string | null; decided_by?: string | null };

/** Newest first. A database that has not had a later migration yet refuses the column it lacks, and the next list is asked for. */
const EVIDENCE_COLUMNS = [
    'brief_point_id, verdict, detected_at_seconds, coverage, decided_by', // 20261225140000
    'brief_point_id, verdict, detected_at_seconds, coverage', // 20261127210000
    'brief_point_id, verdict, detected_at_seconds',
] as const;

/** The database (42703) or its schema cache (PGRST204) says exactly one of the optional columns isn't there. Any other failure stays a failure. */
const lacksOptionalColumn = (error: { code?: string; message?: string } | null): boolean =>
    (error?.code === '42703' || error?.code === 'PGRST204') && /\b(coverage|decided_by)\b/.test(error.message ?? '');

/**
 * The saved evidence rows with their optional fields. An "undefined column" refusal falls back to the columns before it: the
 * panel keeps working exactly as it did then instead of failing, because the frontend may ship ahead of, or without, a migration.
 */
async function readEvidence(supabase: ReturnType<typeof getSupabaseClient>, objectiveSessionId: string) {
    const read = (columns: string) => supabase.from('objective_evidence').select(columns).eq('session_id', objectiveSessionId);
    let result = await read(EVIDENCE_COLUMNS[0]);
    for (const columns of EVIDENCE_COLUMNS.slice(1)) {
        if (!lacksOptionalColumn(result.error as { code?: string; message?: string } | null)) return result;
        result = await read(columns);
    }
    return result;
}

export async function loadSavedFocusPointsCoverage(sourceSessionId: string): Promise<SavedFocusPointsCoverage> {
    try {
        const supabase = getSupabaseClient();
        // The newest objective session recorded for this saved take (normally exactly one).
        const { data: session, error: sessionError } = await supabase
            .from('objective_session')
            .select('id, brief_id')
            .eq('source_session_id', sourceSessionId)
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle();
        if (sessionError) {
            logger.warn({ error: sessionError }, '[savedFocusPointsCoverage] objective_session read failed');
            return { kind: 'error' };
        }
        if (!session) return { kind: 'none' };

        const briefId = (session as { brief_id: string }).brief_id;
        const [{ data: points, error: pointsError }, { data: evidence, error: evidenceError }, { data: brief, error: briefError }] = await Promise.all([
            supabase.from('objective_brief_point').select('id, label, sort_order')
                .eq('brief_id', (session as { brief_id: string }).brief_id)
                .order('sort_order', { ascending: true }),
            readEvidence(supabase, (session as { id: string }).id),
            // Only for rebinding the set on "Practise this again": a failed read leaves the results intact but is carried
            // as `briefReadFailed` (#1535 Codex P2 r4116626850), so the action retries instead of opening generic setup.
            supabase.from('objective_brief').select('project_id, event_goal').eq('id', briefId).maybeSingle(),
        ]);
        if (pointsError || evidenceError) {
            logger.warn({ error: pointsError ?? evidenceError }, '[savedFocusPointsCoverage] point/evidence read failed');
            return { kind: 'error' };
        }

        const byPoint = new Map(((evidence ?? []) as unknown as EvidenceRow[]).map((row) => [row.brief_point_id, row]));
        const rows: SavedFocusPoint[] = ((points ?? []) as Array<{ id: string; label: string }>).map((point) => {
            const row = byPoint.get(point.id);
            // A point with no evidence row, or an unknown verdict, was not evaluated — never shown as detected.
            const status: SavedPointStatus = row && STATUSES.has(row.verdict) ? row.verdict as SavedPointStatus : 'unavailable';
            const at = status === 'detected' && typeof row?.detected_at_seconds === 'number' ? row.detected_at_seconds : null;
            // Only a point the saved row says the meaning check decided is verified. A raw verdict, predicate version, coverage or
            // timestamp cannot certify meaning, and a keyword result, an unknown value or an older row stays unverified.
            const meaningVerified = status !== 'unavailable' && row?.decided_by === 'nli';
            return { id: point.id, label: point.label, status, detectedAtSeconds: at, partial: status === 'detected' && row?.coverage === 'partial', meaningVerified };
        });
        if (rows.length === 0) return { kind: 'error' }; // a saved Focus Points session always has its points
        const briefRow = brief as { project_id?: unknown; event_goal?: unknown } | null;
        const savedBrief: SavedFocusBrief | null = briefRow && typeof briefRow.project_id === 'string' && typeof briefRow.event_goal === 'string'
            ? { briefId, projectId: briefRow.project_id, topic: briefRow.event_goal }
            : null;
        if (briefError) logger.warn({ error: briefError }, '[savedFocusPointsCoverage] brief read failed');
        return {
            kind: 'coverage', points: rows, detected: rows.filter((r) => r.status === 'detected').length, total: rows.length,
            ...summarizeSavedMeaning(rows),
            brief: briefError ? null : savedBrief,
            ...(briefError ? { briefReadFailed: true as const } : {}),
            evidenceRows: (evidence ?? []).length,
        };
    } catch (error) {
        logger.warn({ error }, '[savedFocusPointsCoverage] read threw');
        return { kind: 'error' };
    }
}

/**
 * #1535 (Codex P2 r4116741461) — the session's durable product (`sessions.product`, #1537), read ONLY to decide whether
 * a failed Focus Points read is relevant to show. `open_mic` means no Focus result is expected; `unknown` is a legacy
 * row without the marker; `error` is a failed read (including a pre-migration missing column) — never guessed.
 */
export async function readSavedSessionProduct(sessionId: string): Promise<'open_mic' | 'focus_points' | 'unknown' | 'error'> {
    try {
        const { data, error } = await getSupabaseClient().from('sessions').select('product').eq('id', sessionId).maybeSingle();
        if (error) {
            logger.warn({ error }, '[savedFocusPointsCoverage] session product read failed');
            return 'error';
        }
        const product = (data as { product?: unknown } | null)?.product;
        return product === 'open_mic' || product === 'focus_points' ? product : 'unknown';
    } catch (error) {
        logger.warn({ error }, '[savedFocusPointsCoverage] session product read threw');
        return 'error';
    }
}
