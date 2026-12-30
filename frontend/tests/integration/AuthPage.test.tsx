import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { BrowserRouter } from 'react-router-dom';
import AuthPage from '@/pages/AuthPage';
import { getSupabaseClient } from '@/lib/supabaseClient';
import { AuthContext, AuthContextType } from '@/contexts/AuthProvider';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// Mock AuthProvider context
const mockAuthContextValue: Partial<AuthContextType> = {
    user: null,
    session: null,
    loading: false,
    signOut: vi.fn(),
    setSession: vi.fn(),
};

const queryClient = new QueryClient({
    defaultOptions: {
        queries: {
            retry: false,
        },
    },
});

const MockAuthProvider: React.FC<{ children: React.ReactNode; value?: Partial<AuthContextType> }> = ({
    children,
    value = mockAuthContextValue,
}) => {
    return (
        <QueryClientProvider client={queryClient}>
            <AuthContext.Provider value={value as AuthContextType}>{children}</AuthContext.Provider>
        </QueryClientProvider>
    );
};

// Speech engine files are not part of this contract; the evidence copy of the repository refuses to serve them.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));

// Mock Supabase
vi.mock('@/lib/supabaseClient');

vi.mock('sonner', () => ({
    toast: {
        success: vi.fn(),
        error: vi.fn(),
    },
}));

const mockSupabaseClient = {
    auth: {
        signInWithPassword: vi.fn(),
        signUp: vi.fn(),
        resetPasswordForEmail: vi.fn(),
        signInWithOAuth: vi.fn(),
    },
};

describe('AuthPage Integration', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        (getSupabaseClient as unknown as { mockReturnValue: (v: unknown) => void }).mockReturnValue(mockSupabaseClient);

        // Reset mock context to ensure form renders
        mockAuthContextValue.user = null;
        mockAuthContextValue.session = null;
        mockAuthContextValue.loading = false;
    });

    afterEach(() => {
        if (global.gc) {
            global.gc();
        }
    });

    describe('Sign In Flow', () => {
        it('renders sign-in form by default', () => {
            render(
                <BrowserRouter>
                    <MockAuthProvider>
                        <AuthPage />
                    </MockAuthProvider>
                </BrowserRouter>
            );

            expect(screen.getByText(/Welcome Back/i)).toBeInTheDocument();
            expect(screen.getByTestId('email-input')).toBeInTheDocument();
            expect(screen.getByTestId('password-input')).toBeInTheDocument();
            expect(screen.getByRole('button', { name: /sign in/i })).toBeInTheDocument();
        });

        it('validates email format', async () => {
            const user = userEvent.setup();
            render(
                <BrowserRouter>
                    <MockAuthProvider>
                        <AuthPage />
                    </MockAuthProvider>
                </BrowserRouter>
            );

            const emailInput = screen.getByTestId('email-input');
            const passwordInput = screen.getByTestId('password-input');

            await user.type(emailInput, 'invalid-email');
            await user.type(passwordInput, 'password123');
            await user.click(screen.getByRole('button', { name: /sign in/i }));

            // Form should show validation error
            expect(mockSupabaseClient.auth.signInWithPassword).not.toHaveBeenCalled();
        });

        it('calls signInWithPassword with valid credentials', async () => {
            const user = userEvent.setup();
            mockSupabaseClient.auth.signInWithPassword.mockResolvedValue({
                data: { user: { id: 'test-user' }, session: { access_token: 'test-token' } },
                error: null,
            });

            render(
                <BrowserRouter>
                    <MockAuthProvider>
                        <AuthPage />
                    </MockAuthProvider>
                </BrowserRouter>
            );

            await user.type(screen.getByTestId('email-input'), 'test@example.com');
            await user.type(screen.getByTestId('password-input'), 'password123');
            await user.click(screen.getByRole('button', { name: /sign in/i }));

            await waitFor(() => {
                expect(mockSupabaseClient.auth.signInWithPassword).toHaveBeenCalledWith({
                    email: 'test@example.com',
                    password: 'password123',
                });
            });
        });

        it('displays error on failed sign-in', async () => {
            const user = userEvent.setup();
            mockSupabaseClient.auth.signInWithPassword.mockResolvedValue({
                data: null,
                error: { message: 'Invalid login credentials' },
            });

            render(
                <BrowserRouter>
                    <MockAuthProvider>
                        <AuthPage />
                    </MockAuthProvider>
                </BrowserRouter>
            );

            await user.type(screen.getByTestId('email-input'), 'test@example.com');
            await user.type(screen.getByTestId('password-input'), 'wrongpassword');
            await user.click(screen.getByRole('button', { name: /sign in/i }));

            await waitFor(() => {
                expect(screen.getByText(/The email or password you entered is incorrect./i)).toBeInTheDocument();
            });
        });
    });

    describe('Sign Up Flow', () => {
        it('switches to sign-up form when clicking sign-up link', async () => {
            const user = userEvent.setup();
            render(
                <BrowserRouter>
                    <MockAuthProvider>
                        <AuthPage />
                    </MockAuthProvider>
                </BrowserRouter>
            );

            await user.click(screen.getByText(/create an account/i));

            expect(screen.getByRole('heading', { name: /create account/i })).toBeInTheDocument();
            expect(screen.getByTestId('sign-up-submit')).toHaveTextContent(/create account/i);
        });

        it('validates password strength for sign-up', async () => {
            const user = userEvent.setup();
            render(
                <BrowserRouter>
                    <MockAuthProvider>
                        <AuthPage />
                    </MockAuthProvider>
                </BrowserRouter>
            );

            await user.click(screen.getByText(/create an account/i));

            const emailInput = screen.getByTestId('email-input');
            const passwordInput = screen.getByTestId('password-input');

            await user.type(emailInput, 'newuser@example.com');
            await user.type(passwordInput, '123'); // Too short
            await user.click(screen.getByTestId('sign-up-submit'));

            // Should show password strength error
            expect(mockSupabaseClient.auth.signUp).not.toHaveBeenCalled();
        });

        it('calls signUp with valid credentials', async () => {
            const user = userEvent.setup();
            mockSupabaseClient.auth.signUp.mockResolvedValue({
                data: { user: { id: 'new-user' }, session: null },
                error: null,
            });

            render(
                <BrowserRouter>
                    <MockAuthProvider>
                        <AuthPage />
                    </MockAuthProvider>
                </BrowserRouter>
            );

            await user.click(screen.getByText(/create an account/i));

            await user.type(screen.getByTestId('email-input'), 'newuser@example.com');
            await user.type(screen.getByTestId('password-input'), 'four plain spoken words');
            await user.click(screen.getByTestId('sign-up-submit'));

            await waitFor(() => {
                expect(mockSupabaseClient.auth.signUp).toHaveBeenCalledWith({
                    email: 'newuser@example.com',
                    password: 'four plain spoken words'
                });
            });
        });
    });

    describe('Password Reset Flow', () => {
        it('switches to password reset form', async () => {
            const user = userEvent.setup();
            render(
                <BrowserRouter>
                    <MockAuthProvider>
                        <AuthPage />
                    </MockAuthProvider>
                </BrowserRouter>
            );

            await user.click(screen.getByText(/forgot password/i));

            expect(screen.getByText(/reset password/i)).toBeInTheDocument();
            expect(screen.getByTestId('email-input')).toBeInTheDocument();
        });

        it('sends password reset email', async () => {
            const user = userEvent.setup();
            mockSupabaseClient.auth.resetPasswordForEmail.mockResolvedValue({
                data: {},
                error: null,
            });

            render(
                <BrowserRouter>
                    <MockAuthProvider>
                        <AuthPage />
                    </MockAuthProvider>
                </BrowserRouter>
            );

            await user.click(screen.getByText(/forgot password/i));
            await user.type(screen.getByTestId('email-input'), 'reset@example.com');
            await user.click(screen.getByRole('button', { name: /send reset link/i }));

            await waitFor(() => {
                expect(mockSupabaseClient.auth.resetPasswordForEmail).toHaveBeenCalledWith(
                    'reset@example.com',
                    expect.any(Object)
                );
            });
        });
    });
});
