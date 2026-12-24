// @vitest-environment jsdom
/**
 * J1.d reads the Recent sessions rows in the live app. This runs that same reader against the REAL Progress page, so a renamed
 * label or marker fails here, not in the nightly (the old reader looked for a label the page no longer shows).
 */
import React from 'react';
import { expect, it, vi } from 'vitest';
import { render } from '../../frontend/tests/support/test-utils';
import { AnalyticsDashboard } from '@/components/AnalyticsDashboard';
import type { UserProfile } from '@/types/user';
import { type DeliveryKey, deliverySignalsVerdict, readSessionRowMarkersInPage, savedDeliverySignals } from '../live/helpers/rwtDeliveryMarkers';
import { PR_A_MARKERS } from '../live/helpers/rwtPrAReviewChecks';

vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({ TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/', TRANSFORMERS_V2_WASM_ASSET_URLS: {} }));
vi.mock('@/components/analytics/WeeklyActivityChart', () => ({ WeeklyActivityChart: () => null }));
vi.mock('@/components/analytics/GoalsSection', () => ({ GoalsSection: () => null }));
vi.mock('@/components/analytics/TrendChart', () => ({ TrendChart: () => null }));

const profile: UserProfile = { id: 'test-user', email: 'test@example.com', subscription_status: 'free', created_at: '2023-01-01', usage_seconds: 0, usage_reset_date: '2023-01-01' };
const take = (id: string, day: number, over: object) => ({ id, user_id: 'test-user', created_at: `2026-12-${day}T10:00:00Z`, status: 'completed', total_words: 120, ...over });
const MEASURED = take('measured', 22, { wpm: 141.2, duration: 51, filler_counts: { um: 1, you_know: 1 }, pause_metrics: { silencePercentage: 10, transitionPauses: 3, extendedPauses: 1, longestPause: 1.2 } });
const UNMEASURED = take('unmeasured', 23, { wpm: 138, duration: 52, filler_counts: {}, pause_metrics: null });
const read = (id: string) => readSessionRowMarkersInPage(Object.fromEntries((['pace', 'pauses', 'fillers'] as const).map((k) => [k, PR_A_MARKERS.sessionRow(k, id)])) as Record<DeliveryKey, string>);

it('the live reader sees each row the real Progress page shows, and it equals the saved take', () => {
    render(<AnalyticsDashboard profile={profile} sessionHistory={[UNMEASURED, MEASURED] as never} loading={false} error={null} onUpgrade={() => {}}
        allTime={{ status: 'complete', stats: { totalSessions: 2, chartData: [] } } as never} />);
    expect(read('measured').fillers?.value).toBe('2.4');
    for (const row of [MEASURED, UNMEASURED]) expect(deliverySignalsVerdict(read(row.id), savedDeliverySignals(row as never))).toMatchObject({ status: 'PASS' });
    // Not vacuous: the other take's saved values fail this row.
    expect(deliverySignalsVerdict(read('measured'), savedDeliverySignals(UNMEASURED as never)).status).toBe('FAIL');
});
