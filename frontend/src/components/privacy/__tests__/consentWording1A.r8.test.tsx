/**
 * #2172 (R8), Product Owner launch payload decision 1A (12 Dec 2026): the consent wording must say the transcript is
 * sent, must not imply metrics-only, and (PO, same day) names the Focus Points data and no AI provider. The PO's exact
 * sentences are pinned here, then checked against what the user actually sees at opt-in and in Account → Privacy & data.
 * The Edge half of R8 (get-ai-suggestions/index.test.ts) pins the matching wire: transcript, speaking measurements and,
 * for Focus Points, the topic, point labels, verdicts and times.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '../../../../tests/support/test-utils';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseClient } from '@/lib/supabaseClient';
import { usePracticePrivacyStore } from '@/services/practicePrivacy';
import { PracticePrivacyPrompt } from '../PracticePrivacyPrompt';
import { PrivacySettingsCard } from '../PrivacySettingsCard';
import { AI_COACHING_CONSENT, PRIVACY_PROMPT_COPY, PRIVACY_SETTINGS_COPY } from '../privacyCopy';
import { grantPracticePrivacy, resetPracticePrivacyForTests, TEST_PRIVACY_OWNER } from '../../../../tests/test-utils/practicePrivacy';

vi.mock('@/lib/supabaseClient');

/** The PO's words, 12 Dec 2026, copied exactly. A change here needs the PO's approval. */
const PO_1A_WORDING =
    'If you turn on AI coaching, we send your transcript and speaking measurements to a third-party AI service. '
    + 'For Focus Points, we also send your topic, point labels, and the results and timing for each point. '
    + 'Your audio is never sent.';

const client = { rpc: vi.fn(), from: vi.fn() };

beforeEach(() => {
    vi.clearAllMocks();
    client.from.mockReturnValue({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) });
    vi.mocked(getSupabaseClient).mockReturnValue(client as unknown as SupabaseClient);
});
afterEach(() => resetPracticePrivacyForTests());

/** What 1A requires of any consent sentence, so a future rewording that drops a point fails with the reason. */
function expectMeets1A(sentence: string) {
    expect(sentence).toMatch(/\bsend your transcript\b/);
    expect(sentence).toMatch(/\bspeaking measurements\b/);
    for (const focusField of ['Focus Points', 'topic', 'point labels', 'results', 'timing for each point']) {
        expect(sentence).toContain(focusField);
    }
    expect(sentence).toMatch(/\bYour audio is never sent\b/);
    // No "metrics-only" framing anywhere (1A: "Do not claim metrics-only coaching anywhere").
    expect(sentence).not.toMatch(/metrics[- ]only|only (your )?(speaking )?(measurements|metrics)|measurements only|no transcript/i);
    // No AI provider named in the sentence (PO: "Name the Focus data, not the AI providers").
    expect(sentence).not.toMatch(/gemini|google|anthropic|claude|openai|gpt|mistral|llama/i);
}

describe('#2172 1A consent wording', () => {
    it('opt-in and settings use the PO\'s exact sentences, and they meet every 1A point', () => {
        expect(AI_COACHING_CONSENT).toBe(PO_1A_WORDING);
        expect(PRIVACY_PROMPT_COPY.aiHelp).toBe(PO_1A_WORDING);
        expect(PRIVACY_SETTINGS_COPY.ai).toBe(PO_1A_WORDING);
        expectMeets1A(PO_1A_WORDING);
    });

    it('the opt-in prompt shows it beside the AI coaching choice', () => {
        resetPracticePrivacyForTests();
        usePracticePrivacyStore.setState({ ownerId: TEST_PRIVACY_OWNER, status: 'unknown' });
        render(<PracticePrivacyPrompt returning={false} />);
        const choice = screen.getByRole('radiogroup', { name: PRIVACY_PROMPT_COPY.aiLegend }).closest('fieldset');
        expect(choice).not.toBeNull();
        expect(choice!.textContent).toContain(PO_1A_WORDING);
        expectMeets1A(choice!.textContent ?? '');
    });

    it('Account → Privacy & data shows it on the AI coaching switch', () => {
        grantPracticePrivacy();
        render(<PrivacySettingsCard />);
        const description = screen.getByTestId('privacy-ai-description').textContent ?? '';
        expect(description).toContain(PO_1A_WORDING);
        expectMeets1A(description);
    });
});
