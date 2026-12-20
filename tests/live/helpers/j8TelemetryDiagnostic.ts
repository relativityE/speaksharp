/**
 * J8 per-family analytics diagnostic, the browser side (Sam on the J8 HOLD of run 50672629105, PO option B 2026-12-20).
 *
 * DIAGNOSTIC ONLY. Nothing here is a receipt row, a verdict, a floor or an acceptance input. It writes closed family names and
 * bounded counts to its own small file beside the receipt; the runner validates it and prints it on its own line.
 *
 * What the counts mean (Sam's corrections 1–3):
 * - `envelope`: decoded events this page sent with this name for the leg's ONE bound journey. An OBSERVATION count only: it does
 *   not prove the event was delivered, ingested or attempted once per leg.
 * - `transport2xx`: how many of those rode a request whose own closed outcome was `2xx`. An HTTP acknowledgement, not ingestion.
 * - Pre-journey families (`telemetry_positive_control`, `account_identified`) carry no journey, so they are counted by the boot of
 *   the leg's journey, as the readback binds them; when the leg's journey events name no single boot they are `boot-unbound`.
 * - `blindBeaconsRun`: bodies the browser never exposed, for the WHOLE run. Unassigned: no leg owns them.
 * - `attempted`: always `unknown` — the app keeps no per-family attempt record a test can read per boot.
 * - `feedback`: the readback's own pure correlator over this leg's SENT `feedback_submit` events, plus the outcome events no
 *   attempt claimed (`observedOutcomeEventsUnmatched`). Event counts, not unique user actions.
 * - Scope (Sam V2 review 1): only events the page sent as `canary` traffic for THIS release are counted, the same closed scope
 *   the readback binds, so pre-claim user traffic or another release can never enter a canary comparison.
 * - Binding (Sam V2 review 2): when the leg-to-journey map is invalid (one journey bound to two legs) NO file is written; the
 *   runner then reports every leg `not-written`.
 * No id, payload, property value or text is ever written.
 */
import { correlateFeedbackAttempts, type CorrelationEvent } from '../../../frontend/src/services/telemetry/outcomeCorrelation';

export const J8_DIAGNOSTIC_FAMILIES = Object.freeze([
    'telemetry_positive_control', 'account_identified', 'feedback_dialog_opened', 'feedback_field', 'feedback_submit',
] as const);
const PRE_JOURNEY = new Set<string>(['telemetry_positive_control', 'account_identified']);
const OUTCOMES = new Set(['storage_ok', 'storage_failed']);

/** The few fields of a decoded event this reads. Memory only. */
export interface DiagnosticEvent {
    event: string; at: number; capturedAt?: number; batch?: number; batchIndex?: number;
    journeyId?: string; bootId?: string; releaseSha?: string; trafficType?: string; fields?: Readonly<Record<string, string | number | boolean>>;
}
export interface DiagnosticTransport { batches: readonly number[]; outcome: string; readonly answeredAt?: number }

export type FamilyCount = { envelope: number; transport2xx: number } | 'boot-unbound';
export interface FeedbackCounts {
    attempts: number; stored: number; failed: number; unresolved: number;
    observedOutcomeEvents: number; observedOutcomeEventsUnmatched: number;
}
export type LegDiagnostic = 'unbound' | { families: Record<string, FamilyCount>; feedback: FeedbackCounts };

const order = (a: DiagnosticEvent, b: DiagnosticEvent) =>
    (a.capturedAt ?? a.at) - (b.capturedAt ?? b.at) || (a.batch ?? 0) - (b.batch ?? 0) || (a.batchIndex ?? 0) - (b.batchIndex ?? 0);

/** One leg's counts, or `unbound` when the leg is not bound to exactly one journey. Canary traffic of `release` only. */
export function legDiagnostic(
    allEvents: readonly DiagnosticEvent[], transports: readonly DiagnosticTransport[], journeys: readonly string[], release: string,
): LegDiagnostic {
    if (journeys.length !== 1 || !journeys[0]) return 'unbound';
    const journeyId = journeys[0];
    const events = allEvents.filter((e) => e.trafficType === 'canary' && typeof release === 'string' && release.length > 0 && e.releaseSha === release);
    const ok2xx = new Set<number>();
    for (const t of transports) if (t.outcome === '2xx') for (const b of t.batches) ok2xx.add(b);
    const own = events.filter((e) => e.journeyId === journeyId);
    const boots = new Set(own.map((e) => e.bootId).filter((b): b is string => typeof b === 'string' && b.length > 0));
    const boot = boots.size === 1 ? [...boots][0] : null;
    const families: Record<string, FamilyCount> = {};
    for (const family of J8_DIAGNOSTIC_FAMILIES) {
        if (PRE_JOURNEY.has(family) && boot === null) { families[family] = 'boot-unbound'; continue; }
        const mine = PRE_JOURNEY.has(family) ? events.filter((e) => e.event === family && e.bootId === boot) : own.filter((e) => e.event === family);
        families[family] = { envelope: mine.length, transport2xx: mine.filter((e) => typeof e.batch === 'number' && ok2xx.has(e.batch)).length };
    }
    const submits = own.filter((e) => e.event === 'feedback_submit').sort(order);
    const c = correlateFeedbackAttempts(submits.map((e): CorrelationEvent => ({ event: e.event, bootId: e.bootId ?? null, props: e.fields ?? {} })));
    const observedOutcomeEvents = submits.filter((e) => OUTCOMES.has(String(e.fields?.outcome))).length;
    return {
        families,
        feedback: { attempts: c.attempts, stored: c.stored, failed: c.failed, unresolved: c.unresolved,
            observedOutcomeEvents, observedOutcomeEventsUnmatched: observedOutcomeEvents - c.stored - c.failed },
    };
}

export interface J8TelemetryDiagnosticFile {
    suite: string; release: string; runnerAttempt: string; attempted: 'unknown'; blindBeaconsRun: number;
    legs: Record<string, LegDiagnostic>;
    /** #2262 review item 5: test-clock ms of the last 2xx answer to a request carrying this release's canary events, or null. */
    lastSend2xxAt: number | null;
}

/** The latest 2xx answer time of any request that carried a canary event of `release`; null when none is known. */
export function lastSend2xxAt(events: readonly DiagnosticEvent[], transports: readonly DiagnosticTransport[], release: string): number | null {
    const mine = new Set(events.filter((e) => e.trafficType === 'canary' && release.length > 0 && e.releaseSha === release && typeof e.batch === 'number')
        .map((e) => e.batch as number));
    let last: number | null = null;
    for (const t of transports) {
        if (t.outcome !== '2xx' || !Number.isSafeInteger(t.answeredAt) || !t.batches.some((b) => mine.has(b))) continue;
        if (last === null || (t.answeredAt as number) > last) last = t.answeredAt as number;
    }
    return last;
}

/** True when no journey is bound to more than one leg (or twice in one leg). */
export function legBindingValid(legs: readonly string[], legJourneys: Readonly<Record<string, readonly string[]>>): boolean {
    const seen = new Set<string>();
    for (const leg of legs) for (const j of legJourneys[leg] ?? []) { if (seen.has(j)) return false; seen.add(j); }
    return true;
}

/** The whole file: every leg in `legs`, in order; null (write nothing) when the leg binding is invalid. */
export function j8TelemetryDiagnostic(
    input: { suite: string; release: string; runnerAttempt: string; blindBeacons: number; legs: readonly string[];
        legJourneys: Readonly<Record<string, readonly string[]>>; events: readonly DiagnosticEvent[]; transports: readonly DiagnosticTransport[] },
): J8TelemetryDiagnosticFile | null {
    if (!legBindingValid(input.legs, input.legJourneys)) return null;
    return {
        suite: input.suite, release: input.release, runnerAttempt: input.runnerAttempt, attempted: 'unknown', blindBeaconsRun: input.blindBeacons,
        legs: Object.fromEntries(input.legs.map((leg) => [leg, legDiagnostic(input.events, input.transports, input.legJourneys[leg] ?? [], input.release)])),
        lastSend2xxAt: lastSend2xxAt(input.events, input.transports, input.release),
    };
}
