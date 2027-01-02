import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '../../../tests/support/test-utils';
import { PrivacyPage, TermsPage } from '../LegalPage';
import { legalSectionId } from '../legalSectionId';
import { PROVIDER_DETAIL_HREF } from '@/components/session/reviewCopy';
import { enablePaymentsForTest } from '../../../tests/support/payments';

// This UI suite does not load speech assets. The isolated evidence copy symlinks dependencies;
// stub only the packaged WASM URL module, not the runtime or the behavior under test.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));

describe('TermsPage product-truth contract', () => {
  it('shows the free-beta/no-checkout contract when payments are disabled', () => {
    render(<TermsPage />);

    expect(screen.getByText(/free for your first 30 days — no card required/i)).toBeInTheDocument();
    expect(screen.getByText(/checkout is not yet enabled/i)).toBeInTheDocument();
    expect(screen.queryByText(/continued access is \$10\/month/i)).not.toBeInTheDocument();
  });

  it('does not claim paid enrollment is unavailable when checkout is enabled', () => {
    enablePaymentsForTest();
    render(<TermsPage />);

    expect(screen.getByText(/continued access is \$10\/month/i)).toBeInTheDocument();
    expect(screen.getByText(/then \$10\/month to continue/i)).toBeInTheDocument();
    expect(screen.queryByText(/checkout is not yet enabled/i)).not.toBeInTheDocument();
  });
});

describe('PrivacyPage provider detail (#1820)', () => {
  it('the review card link /privacy#service-providers lands on the section that describes the third-party AI service and what is shared', () => {
    render(<PrivacyPage />);

    const section = document.getElementById('service-providers');
    expect(section).not.toBeNull();
    expect(section?.querySelector('h2')?.textContent).toBe('Service Providers');
    // PO 2026-12-11: coaching is described as a third-party "AI service"; no model or company names.
    expect(section?.textContent).toContain('Sentry, and a third-party AI service for');
    expect(section?.textContent).toContain('to the AI service to generate your review.');
    expect(section?.textContent).toContain('Your speech audio is never sent to the AI service.');
    expect(section?.textContent).not.toMatch(/Gemini|Claude|Google|Anthropic/);
    expect(legalSectionId('Service Providers')).toBe(PROVIDER_DETAIL_HREF.split('#')[1]);
  });

  it('says that the channel a visitor came from is recorded and kept with a new account, and what is not kept', () => {
    render(<PrivacyPage />);
    const section = document.getElementById(legalSectionId('How Data Is Used'));
    expect(section?.textContent).toContain('we record the general kind of place you came from, such as search, LinkedIn, or email, and keep it with your account if you sign up');
    expect(section?.textContent).toContain('We do not keep the page address or search words.');
  });
});
