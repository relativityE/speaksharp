import React from 'react';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { UserFillerWordsManager } from '@/components/session/UserFillerWordsManager';
import { AuthContext, AuthContextType } from '@/contexts/AuthProvider';
import { useUserFillerWords } from '@/hooks/useUserFillerWords';
import { useUserProfile } from '@/hooks/useUserProfile';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// The evidence run links packages from outside its copy, where Vite refuses the speech runtime's own wasm files.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({ TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-wasm/', TRANSFORMERS_V2_WASM_ASSET_URLS: {} }));

const queryClient = new QueryClient({
    defaultOptions: {
        queries: {
            retry: false,
        },
    },
});

// Mock AuthContext 
const mockAuthContextValue: Partial<AuthContextType> = {
    user: null,
    signOut: vi.fn(),
    loading: false,
    session: null,

};

const MockAuthProvider: React.FC<{ children: React.ReactNode; value: Partial<AuthContextType> }> = ({
    children,
    value,
}) => {
    return (
        <QueryClientProvider client={queryClient}>
            <AuthContext.Provider value={value as AuthContextType}>{children}</AuthContext.Provider>
        </QueryClientProvider>
    );
};

// Mock dependencies
vi.mock('@/contexts/AuthProvider', async () => {
    const actual = await vi.importActual('@/contexts/AuthProvider');
    return {
        ...(actual as object),
        useAuthProvider: () => mockAuthContextValue,
    };
});

vi.mock('@/hooks/useUserFillerWords');

vi.mock('@/hooks/useUserProfile', () => ({
    useUserProfile: vi.fn(),
}));

vi.mock('@/lib/logger', () => ({
    default: {
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
    },
}));

vi.mock('sonner', () => ({
    toast: {
        success: vi.fn(),
        error: vi.fn(),
        info: vi.fn(),
    },
}));

const mockAddWord = vi.fn().mockResolvedValue(undefined);
const mockRemoveWord = vi.fn().mockResolvedValue(undefined);

describe('UserFillerWordsManager Integration', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        queryClient.clear();
        mockAuthContextValue.user = null;
    });

    afterEach(() => {
        cleanup();
        if (global.gc) {
            global.gc();
        }
    });

    describe('Free User', () => {
        beforeEach(() => {
            mockAuthContextValue.user = { id: 'free-user' } as AuthContextType['user'];

            // Mock an unpaid user
            vi.mocked(useUserProfile).mockReturnValue({
                data: { subscription_status: 'free' },
                isLoading: false,
                error: null,
            } as unknown as ReturnType<typeof useUserProfile>);

            vi.mocked(useUserFillerWords).mockReturnValue({
                userFillerWords: [],
                fullVocabularyObjects: [],
                isLoading: false,
                error: null,
                addWord: mockAddWord,
                removeWord: mockRemoveWord,
                isAdding: false,
                isRemoving: false,
                count: 0,
                maxWords: 10,  // Free tier limit
                isPro: false
            } as unknown as ReturnType<typeof useUserFillerWords>);
        });

        it('shows user filler words manager for Free users', () => {
            render(
                <MockAuthProvider value={mockAuthContextValue}>
                    <UserFillerWordsManager />
                </MockAuthProvider>
            );

            // Should show title: 'User Words'
            expect(screen.getByText(/^User Words$/i)).toBeInTheDocument();
            expect(screen.queryByText(/subscribe/i)).not.toBeInTheDocument();
        });

        it('allows adding words for Free users', () => {
            render(
                <MockAuthProvider value={mockAuthContextValue}>
                    <UserFillerWordsManager />
                </MockAuthProvider>
            );

            const addButton = screen.getByRole('button', { name: /add word/i });
            expect(addButton).toBeInTheDocument();
        });

        it('uses the hook word limit for the counter and disabled state', async () => {
            const words = Array.from({ length: 10 }, (_, index) => ({
                id: `free-word-${index}`,
                word: `freeword${index}`,
                user_id: 'free-user',
                created_at: new Date().toISOString(),
            }));

            vi.mocked(useUserFillerWords).mockReturnValue({
                userFillerWords: words.map(word => word.word),
                fullVocabularyObjects: words,
                isLoading: false,
                error: null,
                addWord: mockAddWord,
                removeWord: mockRemoveWord,
                isAdding: false,
                isRemoving: false,
                count: 10,
                maxWords: 10,
                isPro: false
            } as unknown as ReturnType<typeof useUserFillerWords>);

            render(
                <MockAuthProvider value={mockAuthContextValue}>
                    <UserFillerWordsManager />
                </MockAuthProvider>
            );

            expect(screen.getByText('(10/10)')).toBeInTheDocument();
            expect(screen.getByTestId('user-filler-words-input')).toBeDisabled();
            expect(screen.getByRole('button', { name: /add word/i })).toBeDisabled();
        });
    });

    describe('Authenticated User', () => {
        beforeEach(() => {
            mockAuthContextValue.user = { id: 'test-user', email: 'test@example.com' } as AuthContextType['user'];

            // Mock a paid entitlement
            vi.mocked(useUserProfile).mockReturnValue({
                data: { subscription_status: 'pro' },
                isLoading: false,
                error: null,
            } as unknown as ReturnType<typeof useUserProfile>);

            vi.mocked(useUserFillerWords).mockReturnValue({
                userFillerWords: ['blockchain', 'kubernetes'],
                fullVocabularyObjects: [
                    { id: '1', word: 'blockchain', user_id: 'test-user', created_at: new Date().toISOString() },
                    { id: '2', word: 'kubernetes', user_id: 'test-user', created_at: new Date().toISOString() },
                ],
                isLoading: false,
                error: null,
                addWord: mockAddWord,
                removeWord: mockRemoveWord,
                isAdding: false,
                isRemoving: false,
                count: 2,
                maxWords: 100,
                isPro: true
            } as ReturnType<typeof useUserFillerWords>);
        });

        it('displays existing filler words', () => {
            render(
                <MockAuthProvider value={mockAuthContextValue}>
                    <UserFillerWordsManager />
                </MockAuthProvider>
            );

            expect(screen.getByText('blockchain')).toBeInTheDocument();
            expect(screen.getByText('kubernetes')).toBeInTheDocument();
        });

        it('allows adding a new user filler word', async () => {
            const user = userEvent.setup();

            render(
                <MockAuthProvider value={mockAuthContextValue}>
                    <UserFillerWordsManager />
                </MockAuthProvider>
            );

            const input = screen.getByPlaceholderText(/literally/i); // Matches new placeholder
            await user.type(input, 'microservices');

            const addButton = screen.getByRole('button', { name: /add word/i });
            await user.click(addButton);

            await waitFor(() => {
                expect(mockAddWord).toHaveBeenCalledWith('microservices', expect.any(Object));
            });
        });



        it('allows removing a word', async () => {
            const user = userEvent.setup();

            render(
                <MockAuthProvider value={mockAuthContextValue}>
                    <UserFillerWordsManager />
                </MockAuthProvider>
            );

            // Find and click remove button for first word
            const removeButtons = screen.getAllByRole('button', { name: /Remove blockchain/i });
            await user.click(removeButtons[0]);

            await waitFor(() => {
                expect(mockRemoveWord).toHaveBeenCalled();
            });
        });

        it('clears input after successful word addition', async () => {
            const user = userEvent.setup();

            render(
                <MockAuthProvider value={mockAuthContextValue}>
                    <UserFillerWordsManager />
                </MockAuthProvider>
            );

            const input = screen.getByPlaceholderText(/literally/i) as HTMLInputElement;
            await user.type(input, 'devops');

            const addButton = screen.getByRole('button', { name: /add word/i });
            await user.click(addButton);

            await waitFor(() => {
                expect(mockAddWord).toHaveBeenCalledWith('devops', expect.any(Object));
            });

            // Simulate success callback
            const callArgs = mockAddWord.mock.calls[0];
            const options = callArgs[1] as { onSuccess: () => void };
            options.onSuccess();

            await waitFor(() => {
                expect(input.value).toBe('');
            });
        });
    });

    describe('Loading State', () => {
        it('shows loading skeleton while fetching', () => {
            mockAuthContextValue.user = { id: 'test-user' } as AuthContextType['user'];
            vi.mocked(useUserFillerWords).mockReturnValue({
                userFillerWords: [],
                fullVocabularyObjects: [],
                isLoading: true,
                error: null,
                addWord: mockAddWord,
                removeWord: mockRemoveWord,
                isAdding: false,
                isRemoving: false,
                count: 0,
                maxWords: 100,
                isPro: true
            } as ReturnType<typeof useUserFillerWords>);

            render(
                <MockAuthProvider value={mockAuthContextValue}>
                    <UserFillerWordsManager />
                </MockAuthProvider>
            );

            // Should show loading indicator (pulse animations) and not list items
            expect(screen.queryByText('blockchain')).not.toBeInTheDocument();
        });
    });
});
