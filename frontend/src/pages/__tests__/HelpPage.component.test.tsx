import { render, screen, within } from '../../../tests/support/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { SPEECH_MODEL_DOWNLOAD_MB, FOCUS_MEANING_DOWNLOAD_MB } from '@/lib/localModelDownloadSize';
import HelpPage from '../HelpPage';
import { LandingFooter } from '@/components/landing/LandingFooter';
import { PrivateRepeatSection } from '@/components/landing/PrivateRepeatSection';

// The evidence run links packages from outside its copy, where Vite refuses the speech runtime's own wasm files.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({ TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-wasm/', TRANSFORMERS_V2_WASM_ASSET_URLS: {} }));

describe('public help and sample review', () => {
    it('offers unauthenticated sign-in recovery, account deletion and policy routes', () => {
        render(<HelpPage />);
        expect(screen.getByRole('heading', {name: 'Help with SpeakSharp'})).toBeInTheDocument();
        expect(screen.getByRole('link', {name: 'Go to sign in'})).toHaveAttribute('href', '/auth/signin');
        expect(screen.getByRole('link', {name: 'Create an account'})).toHaveAttribute('href', '/auth/signup');
        expect(screen.getByRole('link', {name: 'Account deletion'})).toHaveAttribute('href', '/account/delete');
        expect(screen.getByText(/Forgot Password\?/)).toBeInTheDocument();
        expect(screen.getByText(new RegExp(`about ${SPEECH_MODEL_DOWNLOAD_MB} MB.*about ${FOCUS_MEANING_DOWNLOAD_MB} MB`))).toBeInTheDocument();
    });
    it('exposes the help route from the landing footer', () => {
        render(<LandingFooter />);
        expect(screen.getByRole('link', {name:'Help'})).toHaveAttribute('href', '/help');
    });
    it('shows a conspicuously illustrative example, never a customer result or guarantee', () => {
        render(<PrivateRepeatSection />);
        const sample = screen.getByRole('article', {name:'Example Focus Points review'});
        expect(within(sample).getByText(/Illustrative example/)).toBeInTheDocument();
        expect(within(sample).getByText(/2 of 3 points detected/)).toBeInTheDocument();
        expect(within(sample).getByText(/Example only, not a real recording/)).toBeInTheDocument();
    });
});
