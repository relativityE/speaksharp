import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '../../../tests/support/test-utils';
import userEvent from '@testing-library/user-event';
import SignInPage from '../SignInPage';
import * as AuthProvider from '@/contexts/AuthProvider';
import * as supabaseClient from '@/lib/supabaseClient';

// Mock modules
// Speech engine files are not part of this contract; the evidence copy of the repository refuses to serve them.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));

vi.mock('@/contexts/AuthProvider');
vi.mock('@/lib/supabaseClient');

const mockUseAuthProvider = vi.mocked(AuthProvider.useAuthProvider);
const mockGetSupabaseClient = vi.mocked(supabaseClient.getSupabaseClient);

describe('SignInPage', () => {
    const mockSetSession = vi.fn();
    const mockSignInWithPassword = vi.fn();
    const mockSignInWithOtp = vi.fn();

    beforeEach(() => {
        vi.clearAllMocks();

        // Default auth provider mock
        mockUseAuthProvider.mockReturnValue({
            session: null,
            loading: false,
            setSession: mockSetSession,
            user: null,
            signOut: vi.fn(),
        });

        // Default Supabase client mock
        mockGetSupabaseClient.mockReturnValue({
            auth: {
                signInWithPassword: mockSignInWithPassword,
                signInWithOtp: mockSignInWithOtp,
            },
        } as unknown as ReturnType<typeof supabaseClient.getSupabaseClient>);
    });

    const renderSignInPage = (options?: Parameters<typeof render>[1]) => {
        return render(<SignInPage />, options);
    };

    describe('Rendering', () => {
        it('should render the sign-in form', () => {
            renderSignInPage();

            expect(screen.getByText('SpeakSharp')).toBeInTheDocument();
            expect(screen.getByText('Welcome back')).toBeInTheDocument();
            expect(screen.getByLabelText(/email/i)).toBeInTheDocument();
            expect(screen.getByLabelText(/password/i)).toBeInTheDocument();
            expect(screen.getByTestId('sign-in-submit')).toBeInTheDocument();
        });

        it('should render loading spinner when auth is loading', () => {
            mockUseAuthProvider.mockReturnValue({
                session: null,
                loading: true,
                setSession: mockSetSession,
                user: null,
                signOut: vi.fn(),
            });

            renderSignInPage();

            const spinner = document.querySelector('.animate-spin');
            expect(spinner).toBeInTheDocument();
        });

        it('should redirect to home when user is already signed in', () => {
            mockUseAuthProvider.mockReturnValue({
                session: { user: { id: 'test-user' } } as unknown as AuthProvider.AuthContextType['session'],
                loading: false,
                setSession: mockSetSession,
                user: { id: 'test-user' } as unknown as AuthProvider.AuthContextType['user'],
                signOut: vi.fn(),
            });

            renderSignInPage();

            // Navigate component should render (redirecting)
            expect(screen.queryByText('Welcome back')).not.toBeInTheDocument();
        });

        it('should render link to sign-up page', () => {
            renderSignInPage();

            const signUpLink = screen.getByRole('link', { name: /create an account/i });
            expect(signUpLink).toHaveAttribute('href', '/auth/signup');
        });
    });

    describe('Form Validation', () => {
        it('should require email field', async () => {
            renderSignInPage();

            const emailInput = screen.getByLabelText(/email/i);
            expect(emailInput).toBeRequired();
        });

        it('should require password field', async () => {
            renderSignInPage();

            const passwordInput = screen.getByLabelText(/password/i);
            expect(passwordInput).toBeRequired();
        });

        it('should accept email input', async () => {
            const user = userEvent.setup();
            renderSignInPage();

            const emailInput = screen.getByLabelText(/email/i);
            await user.type(emailInput, 'test@example.com');

            expect(emailInput).toHaveValue('test@example.com');
        });

        it('should accept password input', async () => {
            const user = userEvent.setup();
            renderSignInPage();

            const passwordInput = screen.getByLabelText(/password/i);
            await user.type(passwordInput, 'password123');

            expect(passwordInput).toHaveValue('password123');
        });
    });

    describe('Form Submission', () => {
        it('lets an account with an older, shorter password sign in', async () => {
            const user = userEvent.setup();
            mockSignInWithPassword.mockResolvedValue({ data: { session: { user: { id: 'test-user' } } }, error: null });
            renderSignInPage();
            await user.type(screen.getByLabelText(/email/i), 'test@example.com');
            await user.type(screen.getByLabelText(/password/i), 'short');
            await user.click(screen.getByTestId('sign-in-submit'));
            await waitFor(() => expect(mockSignInWithPassword).toHaveBeenCalledWith({ email: 'test@example.com', password: 'short' }));
        });

        it('should call signInWithPassword on form submit', async () => {
            const user = userEvent.setup();
            mockSignInWithPassword.mockResolvedValue({
                data: { session: { user: { id: 'test-user' } } },
                error: null,
            });

            renderSignInPage();

            await user.type(screen.getByLabelText(/email/i), 'test@example.com');
            await user.type(screen.getByLabelText(/password/i), 'password123');
            await user.click(screen.getByTestId('sign-in-submit'));

            await waitFor(() => {
                expect(mockSignInWithPassword).toHaveBeenCalledWith({
                    email: 'test@example.com',
                    password: 'password123',
                });
            });
        });

        it('should set session on successful sign-in', async () => {
            const user = userEvent.setup();
            const mockSession = { user: { id: 'test-user' } };
            mockSignInWithPassword.mockResolvedValue({
                data: { session: mockSession },
                error: null,
            });

            renderSignInPage();

            await user.type(screen.getByLabelText(/email/i), 'test@example.com');
            await user.type(screen.getByLabelText(/password/i), 'password123');
            await user.click(screen.getByTestId('sign-in-submit'));

            await waitFor(() => {
                expect(mockSetSession).toHaveBeenCalledWith(mockSession);
            });
        });

        it('should display error message on sign-in failure', async () => {
            const user = userEvent.setup();
            mockSignInWithPassword.mockResolvedValue({
                data: { session: null },
                error: new Error('Invalid credentials'),
            });

            renderSignInPage();

            await user.type(screen.getByLabelText(/email/i), 'test@example.com');
            await user.type(screen.getByLabelText(/password/i), 'wrongpassword');
            await user.click(screen.getByTestId('sign-in-submit'));

            await waitFor(() => {
                expect(screen.getByTestId('auth-error-message')).toHaveTextContent('Email or password not recognized');
                expect(screen.getByTestId('auth-error-message')).not.toHaveTextContent('Invalid credentials');
            });
        });

        const outage = (status: number, message = 'x') => Object.assign(new Error(message), { name: 'AuthRetryableFetchError', status });
        const NO_CONNECTION = 'Can’t connect. Check your connection.';
        const DOWN = 'Sign-in is down. Try again soon.';
        it.each<[string, Error, string]>([
            ['no connection, as the sign-in library reports it', outage(0, 'Failed to fetch'), NO_CONNECTION],
            ['no connection in Safari', outage(0, 'Load failed'), NO_CONNECTION],
            ['no connection, thrown by the browser', new TypeError('Failed to fetch'), NO_CONNECTION],
            ['the service is down', outage(503, '{}'), DOWN],
            ['the service failed', Object.assign(new Error('Database error querying schema'), { name: 'AuthApiError', status: 500 }), DOWN],
            ['the email is not confirmed', Object.assign(new Error('Email not confirmed'), { name: 'AuthApiError', status: 400 }),
                'Confirm your email first. Check your inbox.'],
            ['a wrong password', Object.assign(new Error('Invalid login credentials'), { name: 'AuthApiError', status: 400 }),
                'Email or password not recognized. Check your details or use a sign-in link.'],
            ['too many attempts', Object.assign(new Error('Request rate limit reached'), { name: 'AuthApiError', status: 429 }),
                'Too many sign-in attempts. Please wait a moment and try again.'],
            ['an answer it does not know', Object.assign(new Error('relation row 7 locked'), { name: 'AuthApiError', status: 400 }),
                'Sign-in could not be completed. Please try again.'],
        ])('U05: says what happened and what to do: %s', async (_name, error, shown) => {
            const user = userEvent.setup();
            mockSignInWithPassword.mockResolvedValue({ data: { session: null }, error });
            renderSignInPage();
            await user.type(screen.getByLabelText(/email/i), 'test@example.com');
            await user.type(screen.getByLabelText(/password/i), 'password123');
            await user.click(screen.getByTestId('sign-in-submit'));
            const alert = await screen.findByRole('alert');
            expect(alert.textContent).toBe(shown);
            const icon = { [NO_CONNECTION]: 'wifi-off', [DOWN]: 'cloud-off', 'Confirm your email first. Check your inbox.': 'mail-check' }[shown] ?? 'circle-alert';
            expect(alert.querySelector(`svg.lucide-${icon}[aria-hidden="true"]`), 'its own picture, silent to a screen reader').not.toBeNull();
        });

        it.each<[string, Error, boolean]>([
            ['never left', outage(0, 'Failed to fetch'), false],
            // A mail failure can happen only for a real account, so it must look like any other answer.
            ['reached the service, which failed', outage(504, '{}'), true],
        ])('U05: a sign-in link request that %s', async (_name, error, neutral) => {
            const user = userEvent.setup();
            mockSignInWithOtp.mockResolvedValue({ error });
            renderSignInPage();
            await user.type(screen.getByLabelText(/email/i), 'test@example.com');
            await user.click(screen.getByTestId('magic-link-button'));
            const shown = await screen.findByTestId(neutral ? 'auth-message' : 'auth-error-message');
            expect(shown).toHaveTextContent(neutral ? /if an account exists for this email/i : NO_CONNECTION);
            expect(screen.queryByTestId(neutral ? 'auth-error-message' : 'auth-message')).not.toBeInTheDocument();
        });

        it('should disable submit button while submitting', async () => {
            const user = userEvent.setup();
            mockSignInWithPassword.mockImplementation(() => new Promise(resolve => setTimeout(resolve, 100)));

            renderSignInPage();

            await user.type(screen.getByLabelText(/email/i), 'test@example.com');
            await user.type(screen.getByLabelText(/password/i), 'password123');

            const submitButton = screen.getByTestId('sign-in-submit');
            await user.click(submitButton);

            expect(submitButton).toBeDisabled();
            expect(submitButton).toHaveTextContent('Signing in...');
        });

        it('should clear error message on new submission', async () => {
            const user = userEvent.setup();
            mockSignInWithPassword
                .mockResolvedValueOnce({
                    data: { session: null },
                    error: new Error('Invalid credentials'),
                })
                .mockResolvedValueOnce({
                    data: { session: { user: { id: 'test-user' } } },
                    error: null,
                });

            renderSignInPage();

            // First attempt - fail
            await user.type(screen.getByLabelText(/email/i), 'test@example.com');
            await user.type(screen.getByLabelText(/password/i), 'wrongpassword');
            await user.click(screen.getByTestId('sign-in-submit'));

            await waitFor(() => {
                expect(screen.getByTestId('auth-error-message')).toBeInTheDocument();
            });

            // Second attempt - should clear error
            await user.clear(screen.getByLabelText(/password/i));
            await user.type(screen.getByLabelText(/password/i), 'correctpassword');
            await user.click(screen.getByTestId('sign-in-submit'));

            await waitFor(() => {
                expect(screen.queryByTestId('auth-error-message')).not.toBeInTheDocument();
            });
        });

        it('should handle unexpected errors gracefully', async () => {
            const user = userEvent.setup();
            mockSignInWithPassword.mockRejectedValue(new Error('Network error'));

            renderSignInPage();

            await user.type(screen.getByLabelText(/email/i), 'test@example.com');
            await user.type(screen.getByLabelText(/password/i), 'password123');
            await user.click(screen.getByTestId('sign-in-submit'));

            await waitFor(() => {
                expect(screen.getByTestId('auth-error-message')).toHaveTextContent('Sign-in could not be completed');
                expect(screen.getByTestId('auth-error-message')).not.toHaveTextContent('Network error');
            });
        });

        it('should handle non-Error exceptions', async () => {
            const user = userEvent.setup();
            mockSignInWithPassword.mockRejectedValue('String error');

            renderSignInPage();

            await user.type(screen.getByLabelText(/email/i), 'test@example.com');
            await user.type(screen.getByLabelText(/password/i), 'password123');
            await user.click(screen.getByTestId('sign-in-submit'));

            await waitFor(() => {
                expect(screen.getByTestId('auth-error-message')).toHaveTextContent('Sign-in could not be completed');
            });
        });

        it('defaults the sign-in-link target to the authenticated continuation route (no anonymous flag decision)', async () => {
            const user = userEvent.setup();
            mockSignInWithOtp.mockResolvedValue({ error: null });

            renderSignInPage();

            await user.type(screen.getByLabelText(/email/i), 'test@example.com');
            await user.click(screen.getByTestId('magic-link-button'));

            await waitFor(() => {
                expect(mockSignInWithOtp).toHaveBeenCalledWith({
                    email: 'test@example.com',
                    options: {
                        shouldCreateUser: false,
                        // /auth/continue defers the /practice-vs-/session decision until AFTER authentication —
                        // the email is generated anonymously and must not bake in a flag value.
                        emailRedirectTo: `${window.location.origin}/auth/continue`,
                    },
                });
            });
        });

        it('preserves a valid protected deep-link as the sign-in-link target', async () => {
            const user = userEvent.setup();
            mockSignInWithOtp.mockResolvedValue({ error: null });

            renderSignInPage({ route: { pathname: '/auth/signin', state: { from: { pathname: '/analytics/xyz', search: '?tab=1' } } } });

            await user.type(screen.getByLabelText(/email/i), 'test@example.com');
            await user.click(screen.getByTestId('magic-link-button'));

            await waitFor(() => {
                expect(mockSignInWithOtp).toHaveBeenCalledWith({
                    email: 'test@example.com',
                    options: {
                        shouldCreateUser: false,
                        emailRedirectTo: `${window.location.origin}/analytics/xyz?tab=1`,
                    },
                });
            });
        });

        it('rejects an unsafe/external deep-link and falls back to the continuation route', async () => {
            const user = userEvent.setup();
            mockSignInWithOtp.mockResolvedValue({ error: null });

            renderSignInPage({ route: { pathname: '/auth/signin', state: { from: { pathname: '//evil.com' } } } });

            await user.type(screen.getByLabelText(/email/i), 'test@example.com');
            await user.click(screen.getByTestId('magic-link-button'));

            await waitFor(() => {
                expect(mockSignInWithOtp).toHaveBeenCalledWith({
                    email: 'test@example.com',
                    options: {
                        shouldCreateUser: false,
                        emailRedirectTo: `${window.location.origin}/auth/continue`,
                    },
                });
            });
        });

        it('shows Email not valid for malformed sign-in-link email without calling Supabase', async () => {
            const user = userEvent.setup();

            renderSignInPage();

            await user.type(screen.getByLabelText(/email/i), 'a');
            await user.click(screen.getByTestId('magic-link-button'));

            expect(mockSignInWithOtp).not.toHaveBeenCalled();
            expect(await screen.findByTestId('auth-error-message')).toHaveTextContent('Email not valid');
        });

        it('requests sign-in links with shouldCreateUser:false and never enumerates unknown emails', async () => {
            const user = userEvent.setup();
            // Under shouldCreateUser:false an unknown email is rejected by the provider
            // ("Signups not allowed for otp"). The UI must SUPPRESS that and show the same neutral
            // message it shows for a known email, so a caller cannot tell whether the account exists
            // — and no account is auto-created to bypass signup.
            mockSignInWithOtp.mockResolvedValue({ error: new Error('Signups not allowed for otp') });

            renderSignInPage();

            await user.type(screen.getByLabelText(/email/i), 'stranger@example.com');
            await user.click(screen.getByTestId('magic-link-button'));

            await waitFor(() => {
                expect(mockSignInWithOtp).toHaveBeenCalledWith({
                    email: 'stranger@example.com',
                    options: {
                        shouldCreateUser: false,
                        emailRedirectTo: `${window.location.origin}/auth/continue`,
                    },
                });
            });
            // Neutral success message, NOT an error → no account-existence leak.
            expect(await screen.findByTestId('auth-message')).toHaveTextContent(/if an account exists for this email/i);
            expect(screen.queryByTestId('auth-error-message')).not.toBeInTheDocument();
        });
    });
});
