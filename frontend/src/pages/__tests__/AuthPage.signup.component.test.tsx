import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '../../../tests/support/test-utils';
import userEvent from '@testing-library/user-event';
import { AuthWeakPasswordError } from '@supabase/supabase-js';
import AuthPage from '../AuthPage';
import * as AuthProvider from '@/contexts/AuthProvider';
import * as supabaseClient from '@/lib/supabaseClient';
import { captureAcquisition } from '@/services/acquisition';

// Speech engine files are not part of this contract; the evidence copy of the repository refuses to serve them.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));

vi.mock('@/contexts/AuthProvider');
vi.mock('@/lib/supabaseClient');

const mockUseAuthProvider = vi.mocked(AuthProvider.useAuthProvider);
const mockGetSupabaseClient = vi.mocked(supabaseClient.getSupabaseClient);

describe('AuthPage signup email validation', () => {
    const mockSignUp = vi.fn();
    const mockSignInWithPassword = vi.fn();

    beforeEach(() => {
        vi.clearAllMocks();
        mockUseAuthProvider.mockReturnValue({
            session: null,
            loading: false,
            setSession: vi.fn(),
            user: null,
            signOut: vi.fn(),
        } as unknown as ReturnType<typeof AuthProvider.useAuthProvider>);
        mockGetSupabaseClient.mockReturnValue({
            auth: {
                signInWithPassword: mockSignInWithPassword,
                signUp: mockSignUp,
                resetPasswordForEmail: vi.fn(),
            },
        } as unknown as ReturnType<typeof supabaseClient.getSupabaseClient>);
    });

    it('names the button that accepts the terms, on sign up and on sign in', () => {
        const { unmount } = render(<AuthPage />, { route: '/auth/signup', path: '/auth/signup' });
        expect(screen.getByTestId('sign-up-submit')).toHaveTextContent('Create Account');
        expect(screen.getByText(/By clicking “Create Account”, you agree/)).toBeInTheDocument();
        unmount();
        render(<AuthPage />, { route: '/auth/signin', path: '/auth/signin' });
        expect(screen.getByText(/By clicking “Sign In”, you agree/)).toBeInTheDocument();
    });

    it('blocks blank signup email before calling Supabase', async () => {
        const user = userEvent.setup();
        render(<AuthPage />, { route: '/auth/signup', path: '/auth/signup' });

        await user.type(screen.getByTestId('password-input'), 'plain words are fine');
        await user.click(screen.getByTestId('sign-up-submit'));

        expect(await screen.findByTestId('signup-inline-error')).toHaveTextContent('Enter your email');
        expect(mockSignUp).not.toHaveBeenCalled();
        expect(mockSignInWithPassword).not.toHaveBeenCalled();
    });

    it('U04: a blank form names both fields at once, ties each message to its own field and moves to the first', async () => {
        const user = userEvent.setup();
        render(<AuthPage />, { route: '/auth/signup', path: '/auth/signup' });
        const email = screen.getByTestId('email-input');
        const password = screen.getByTestId('password-input');
        await user.click(screen.getByTestId('sign-up-submit'));

        const problems = await screen.findAllByRole('alert');
        expect(problems.map((p) => p.textContent)).toEqual(['Enter your email', 'Enter a password']);
        expect(new Set(problems.map((p) => p.id)).size).toBe(2);
        expect(email).toHaveAttribute('aria-invalid', 'true');
        expect(email).toHaveAccessibleDescription('Enter your email');
        expect(password).toHaveAttribute('aria-invalid', 'true');
        expect(password).toHaveAccessibleDescription(/Use at least 15 characters.*Enter a password/);
        expect(email).toHaveFocus();
        expect(mockSignUp).not.toHaveBeenCalled();

        await user.type(email, 'p');
        expect(email).toHaveAttribute('aria-invalid', 'false');
        expect(screen.getAllByRole('alert').map((p) => p.textContent)).toEqual(['Enter a password']);
        await user.type(email, 'erson@example.test');
        await user.click(screen.getByTestId('sign-up-submit'));
        expect(password).toHaveFocus();
    });

    it('U04: a press of the button on a malformed email shows our message, not the browser bubble', () => {
        render(<AuthPage />, { route: '/auth/signup', path: '/auth/signup' });
        expect(screen.getByTestId('auth-form')).toHaveAttribute('novalidate');
    });

    it('blocks malformed signup email before calling Supabase', async () => {
        const user = userEvent.setup();
        render(<AuthPage />, { route: '/auth/signup', path: '/auth/signup' });

        await user.type(screen.getByTestId('email-input'), 'not-an-email');
        await user.type(screen.getByTestId('password-input'), 'plain words are fine');
        fireEvent.submit(screen.getByTestId('auth-form'));

        expect(await screen.findByTestId('signup-inline-error')).toHaveTextContent('Email not valid');
        expect(mockSignUp).not.toHaveBeenCalled();
        expect(mockSignInWithPassword).not.toHaveBeenCalled();
    });

    it('shows email confirmation instead of trying to sign in when signup has no session', async () => {
        const user = userEvent.setup();
        mockSignUp.mockResolvedValueOnce({ data: { user: { id: 'test-user' }, session: null }, error: null });
        render(<AuthPage />, { route: '/auth/signup', path: '/auth/signup' });
        await user.type(screen.getByTestId('email-input'), 'person@example.test');
        await user.type(screen.getByTestId('password-input'), 'plain words are fine');
        await user.click(screen.getByTestId('sign-up-submit'));
        expect(await screen.findByRole('status')).toHaveTextContent('Please check your email for a confirmation link');
        expect(screen.queryByTestId('signup-inline-error')).not.toBeInTheDocument();
        expect(mockSignUp).toHaveBeenCalledTimes(1);
        expect(mockSignInWithPassword).not.toHaveBeenCalled();
        expect(mockUseAuthProvider.mock.results[0]?.value.setSession).not.toHaveBeenCalled();
    });

    it('sends where they came from with the new account, once, and nothing when it is unknown', async () => {
        const user = userEvent.setup();
        mockSignUp.mockResolvedValue({ data: { user: { id: 'test-user' }, session: null }, error: null });
        window.location.search = '?utm_source=newsletter&utm_campaign=jan';
        captureAcquisition();
        window.location.search = '';
        render(<AuthPage />, { route: '/auth/signup', path: '/auth/signup' });
        await user.type(screen.getByTestId('email-input'), 'person@example.test');
        await user.type(screen.getByTestId('password-input'), 'plain words are fine');
        await user.click(screen.getByTestId('sign-up-submit'));
        await waitFor(() => expect(mockSignUp).toHaveBeenCalledTimes(1));
        expect(mockSignUp.mock.calls[0][0].options).toEqual({ data: { acquisition_channel: 'email' } });
        await user.click(screen.getByTestId('sign-up-submit'));
        await waitFor(() => expect(mockSignUp).toHaveBeenCalledTimes(2));
        expect(mockSignUp.mock.calls[1][0]).not.toHaveProperty('options');
    });

    it.each([
        ['Email not confirmed', 'Confirm your email first. Check your inbox.'],
        ['Request rate limit reached', 'Too many attempts. Wait a few minutes, then try again.'],
        ['Failed to fetch', 'Can’t connect. Check your connection.'],
        ['{"code":"email_not_confirmed","message":"Email not confirmed"}', 'Confirm your email first. Check your inbox.'],
    ])('sign-in says what to do when the server answers "%s"', async (serverMessage, shown) => {
        const user = userEvent.setup();
        mockSignInWithPassword.mockResolvedValueOnce({ data: { user: null, session: null }, error: new Error(serverMessage) });
        render(<AuthPage />, { route: '/auth/signin', path: '/auth/signin' });
        await user.type(screen.getByTestId('email-input'), 'person@example.test');
        await user.type(screen.getByTestId('password-input'), 'plain words are fine');
        await user.click(screen.getByTestId('sign-in-submit'));
        expect(await screen.findByRole('alert')).toHaveTextContent(shown);
        expect(screen.queryByText('An unexpected error occurred.')).not.toBeInTheDocument();
    });

    it.each([
        [0, 'Can’t connect. Check your connection.'],
        [503, 'Service is down. Try again soon.'],
    ])('U05: sign-up says so when the service cannot answer (status %d)', async (status, shown) => {
        const user = userEvent.setup();
        mockSignUp.mockResolvedValueOnce({ data: { user: null, session: null },
            error: Object.assign(new Error('{}'), { name: 'AuthRetryableFetchError', status }) });
        render(<AuthPage />, { route: '/auth/signup', path: '/auth/signup' });
        await user.type(screen.getByTestId('email-input'), 'person@example.test');
        await user.type(screen.getByTestId('password-input'), 'plain words are fine');
        await user.click(screen.getByTestId('sign-up-submit'));
        expect(await screen.findByTestId('signup-inline-error')).toHaveTextContent(shown);
    });

    it.each(['{"code":"internal","message":"relation auth.users row 7 locked"}', 'relation auth.users row 7 locked', 'toString'])(
        'an unknown sign-in answer stays generic and is never shown: %s', async (serverMessage) => {
            const user = userEvent.setup();
            mockSignInWithPassword.mockResolvedValueOnce({ data: { user: null, session: null }, error: new Error(serverMessage) });
            render(<AuthPage />, { route: '/auth/signin', path: '/auth/signin' });
            await user.type(screen.getByTestId('email-input'), 'person@example.test');
            await user.type(screen.getByTestId('password-input'), 'plain words are fine');
            await user.click(screen.getByTestId('sign-in-submit'));
            expect(await screen.findByRole('alert')).toHaveTextContent(/^An unexpected error occurred\.$/);
        });

    it('associates input errors with the affected field and describes the current password requirement', async () => {
        const user = userEvent.setup();
        render(<AuthPage />, { route: '/auth/signup', path: '/auth/signup' });
        const email = screen.getByTestId('email-input');
        const password = screen.getByTestId('password-input');
        expect(password).toHaveAccessibleDescription('Use at least 15 characters. A few unrelated words work well.');
        await user.type(email, 'person');
        await user.type(password, 'fourteen chars');
        await user.click(screen.getByTestId('sign-up-submit'));
        expect(await screen.findAllByTestId('signup-inline-error')).toHaveLength(2);
        expect(email).toHaveAttribute('aria-invalid', 'true');
        expect(email).toHaveAccessibleDescription('Email not valid');
        await user.type(email, '@example.test');
        await user.click(screen.getByTestId('sign-up-submit'));
        expect(await screen.findByTestId('signup-inline-error')).toHaveTextContent('Your password must be at least 15 characters long.');
        expect(email).toHaveAttribute('aria-invalid', 'false');
        expect(password).toHaveAttribute('aria-invalid', 'true');
        expect(password).toHaveAccessibleDescription(/Your password must be at least 15 characters long/);
        expect(mockSignUp).not.toHaveBeenCalled();
    });

    it('accepts exactly 15 pasted characters, with no required symbols, digits or capitals', async () => {
        const user = userEvent.setup();
        mockSignUp.mockResolvedValueOnce({ data: { user: { id: 'test-user' }, session: null }, error: null });
        render(<AuthPage />, { route: '/auth/signup', path: '/auth/signup' });
        await user.type(screen.getByTestId('email-input'), 'person@example.test');
        await user.click(screen.getByTestId('password-input'));
        await user.paste('fifteen letters');
        await user.click(screen.getByTestId('sign-up-submit'));
        await waitFor(() => expect(mockSignUp).toHaveBeenCalledWith({ email: 'person@example.test', password: 'fifteen letters' }));
    });

    it('says the password is the problem when the server refuses it as weak', async () => {
        const user = userEvent.setup();
        mockSignUp.mockResolvedValueOnce({ data: { user: null, session: null }, error: new AuthWeakPasswordError('Password is known to be weak', 422, ['pwned']) });
        render(<AuthPage />, { route: '/auth/signup', path: '/auth/signup' });
        await user.type(screen.getByTestId('email-input'), 'person@example.test');
        await user.type(screen.getByTestId('password-input'), 'plain words are fine');
        await user.click(screen.getByTestId('sign-up-submit'));
        expect(await screen.findByTestId('signup-inline-error')).toHaveTextContent('Choose a stronger password. A longer one works best.');
        expect(screen.getByTestId('password-input')).toHaveAttribute('aria-invalid', 'true');
    });

    it('reuses an auto-confirmed signup session instead of opening a second login', async () => {
        const user = userEvent.setup();
        const session = { user: { id: 'test-user' }, access_token: 'test-access' };
        mockSignUp.mockResolvedValueOnce({ data: { session }, error: null });
        render(<AuthPage />, { route: '/auth/signup', path: '/auth/signup' });

        await user.type(screen.getByTestId('email-input'), 'person@example.test');
        await user.type(screen.getByTestId('password-input'), 'plain words are fine');
        await user.click(screen.getByTestId('sign-up-submit'));

        await waitFor(() => expect(mockUseAuthProvider.mock.results[0]?.value.setSession).toHaveBeenCalledWith(session));
        expect(mockSignUp).toHaveBeenCalledTimes(1);
        expect(mockSignInWithPassword).not.toHaveBeenCalled();
    });
});
