import { renderHook, act, waitFor } from '@testing-library/react';
import { useGoals, DEFAULT_GOALS } from '../useGoals';
import { describe, it, expect, beforeEach, vi, Mock } from 'vitest';
import { useAuthProvider } from '@/contexts/AuthProvider';
import { goalsService } from '@/services/domainServices';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';

// Mock dependencies
vi.mock('@/contexts/AuthProvider', () => ({
    useAuthProvider: vi.fn(),
}));

vi.mock('@/services/domainServices', () => ({
    goalsService: {
        get: vi.fn(),
        upsert: vi.fn(),
    },
}));

describe('useGoals', () => {
    let queryClient: QueryClient;
    let wrapper: React.FC<{ children: React.ReactNode }>;

    beforeEach(() => {
        localStorage.clear();
        vi.resetAllMocks();
        (useAuthProvider as Mock).mockReturnValue({ user: null });
        
        queryClient = new QueryClient({
            defaultOptions: {
                queries: { retry: false },
                mutations: { retry: false }
            },
        });
        
        wrapper = ({ children }: { children: React.ReactNode }) => (
            <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
        );
    });

    it('initializes with default goals when no storage or user', async () => {
        const { result } = renderHook(() => useGoals(), { wrapper });
        await waitFor(() => {
            expect(result.current.goals).toEqual(DEFAULT_GOALS);
        });
    });

    it('initializes from localStorage if available', async () => {
        const customGoals = { weeklyGoal: 10, clarityGoal: 95 };
        localStorage.setItem('speaksharp:user-goals:anonymous', JSON.stringify(customGoals));

        const { result } = renderHook(() => useGoals(), { wrapper });
        await waitFor(() => {
            expect(result.current.goals).toEqual(customGoals);
        });
    });

    it('fetches goals from Supabase when user is authenticated', async () => {
        const user = { id: 'user-123' };
        const domainGoals = { weeklyGoal: 7, clarityGoal: 85 };
        (useAuthProvider as Mock).mockReturnValue({ user });
        (goalsService.get as Mock).mockResolvedValue(domainGoals);

        const { result } = renderHook(() => useGoals(), { wrapper });

        await waitFor(() => {
            expect(result.current.goals).toEqual({
                weeklyGoal: 7,
                clarityGoal: 85,
            });
        });

        expect(goalsService.get).toHaveBeenCalledWith('user-123');
        expect(JSON.parse(localStorage.getItem('speaksharp:user-goals:user:user-123')!).goals).toEqual({
            weeklyGoal: 7,
            clarityGoal: 85,
        });
    });

    it('updates goals in localStorage and Supabase', async () => {
        const user = { id: 'user-123' };
        (useAuthProvider as Mock).mockReturnValue({ user });
        const { result } = renderHook(() => useGoals(), { wrapper });

        const newGoals = { weeklyGoal: 3, clarityGoal: 98 };
        (goalsService.upsert as Mock).mockResolvedValue(newGoals);

        await act(async () => {
            await result.current.setGoals(newGoals);
        });

        await waitFor(() => {
            expect(result.current.goals).toEqual(newGoals);
            expect(JSON.parse(localStorage.getItem('speaksharp:user-goals:user:user-123')!).goals).toEqual(newGoals);
        });
        expect(goalsService.upsert).toHaveBeenCalledWith('user-123', newGoals);
    });

    it('keeps local goal updates when remote sync fails', async () => {
        const user = { id: 'user-123' };
        (useAuthProvider as Mock).mockReturnValue({ user });
        const { result } = renderHook(() => useGoals(), { wrapper });

        const newGoals = { weeklyGoal: 10, clarityGoal: 95 };
        (goalsService.upsert as Mock).mockRejectedValue(new Error('upsert unavailable'));

        await act(async () => {
            await expect(result.current.setGoals(newGoals)).resolves.toEqual({ goals: newGoals, status: 'local-only', syncError: true });
        });

        await waitFor(() => {
            expect(result.current.goals).toEqual(newGoals);
            expect(JSON.parse(localStorage.getItem('speaksharp:user-goals:user:user-123')!).goals).toEqual(newGoals);
            expect(result.current.syncError).toBe(true);
        });
        expect(goalsService.upsert).toHaveBeenCalledWith('user-123', newGoals);
    });

    it('PO 2026-12-23: a weekly-only edit sends only weekly_goal, so an unknown remote clarity value survives', async () => {
        const user = { id: 'user-123' };
        (useAuthProvider as Mock).mockReturnValue({ user });
        // Remote row holds a legacy clarity value the client never loaded (77, not the local default 90).
        (goalsService.upsert as Mock).mockImplementation(async (_id: string, partial: { weeklyGoal?: number; clarityGoal?: number }) => ({ weeklyGoal: partial.weeklyGoal ?? 5, clarityGoal: partial.clarityGoal ?? 77 }));
        const { result } = renderHook(() => useGoals(), { wrapper });

        await act(async () => {
            await expect(result.current.setGoals({ weeklyGoal: 3 })).resolves.toEqual({ goals: { weeklyGoal: 3, clarityGoal: 77 }, status: 'synced', syncError: false });
        });
        // NC: the payload must not carry clarityGoal at all (a local default would overwrite the stored value).
        expect(goalsService.upsert).toHaveBeenCalledWith('user-123', { weeklyGoal: 3 });
        expect((goalsService.upsert as Mock).mock.calls[0][1]).not.toHaveProperty('clarityGoal');
    });

    it('a weekly-only edit that fails remotely keeps the other local goal values', async () => {
        const user = { id: 'user-123' };
        (useAuthProvider as Mock).mockReturnValue({ user });
        localStorage.setItem('speaksharp:user-goals:user:user-123', JSON.stringify({ goals: { weeklyGoal: 5, clarityGoal: 85 }, pending: false }));
        (goalsService.upsert as Mock).mockRejectedValue(new Error('upsert unavailable'));
        const { result } = renderHook(() => useGoals(), { wrapper });

        await act(async () => {
            await expect(result.current.setGoals({ weeklyGoal: 4 })).resolves.toEqual({ goals: { weeklyGoal: 4, clarityGoal: 85 }, status: 'local-only', syncError: true });
        });
        expect(JSON.parse(localStorage.getItem('speaksharp:user-goals:user:user-123')!).goals).toEqual({ weeklyGoal: 4, clarityGoal: 85 });
    });

    it('resets goals to defaults', async () => {
        localStorage.setItem('speaksharp:user-goals:anonymous', JSON.stringify({ weeklyGoal: 20, clarityGoal: 50 }));
        const { result } = renderHook(() => useGoals(), { wrapper });

        act(() => {
            void result.current.resetGoals();
        });

        await waitFor(() => {
            expect(result.current.goals).toEqual(DEFAULT_GOALS);
            expect(localStorage.getItem('speaksharp:user-goals:anonymous')).toBeNull();
        });
    });
});
