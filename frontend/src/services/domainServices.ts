/**
 * Domain Services Layer
 * 
 * This module centralizes all Supabase database access, providing a clean
 * abstraction between React hooks and the database layer.
 * 
 * Benefits:
 * - Single source of truth for data access patterns
 * - Easier to mock in tests
 * - Consistent error handling via structured logger
 * - Type safety at the boundary
 * 
 * Error Handling:
 * - All errors are logged via the structured Pino logger (captured by Sentry)
 * - 'Not found' cases (PGRST116) are logged at debug level and return null
 * - Other errors are logged at error level and re-thrown
 * 
 * Usage:
 * Instead of calling supabase directly in hooks:
 *   const { data } = await supabase.from('sessions')...
 * 
 * Use the service:
 *   const sessions = await sessionService.getHistory(userId);
 */

import { getSupabaseClient } from '@/lib/supabaseClient';
import logger from '../lib/logger';
import { readLastSessionFix } from '@/components/practice/lastSessionFix';
import { coachingIneligibilityReason } from '@/utils/sessionEligibility';
import { loadSavedSessionReview } from '@/services/review/savedSessionReview';
import { savedNextActionCopy } from '@/services/review/savedNextAction';
import { verifiedAiActionTitle } from '@/services/review/verifiedAiAction';
import type { PracticeSession } from '@/types/session';
import type { UserProfile } from '@/types/user';
import { UserGoals } from '@/types/goals';

// Lazy getter to avoid module-load-time errors in tests
const getClient = () => getSupabaseClient();

// ============================================================================
// Session Service
// ============================================================================

export const sessionService = {
    /**
     * Get practice session history for a user
     */
    async getHistory(userId: string, limit = 50): Promise<PracticeSession[]> {
        const supabase = getClient();
        const { data, error } = await supabase
            .from('sessions')
            .select('*')
            .eq('user_id', userId)
            .order('created_at', { ascending: false })
            .limit(limit);

        if (error) {
            logger.error({ error }, '[sessionService.getHistory]');
            throw error;
        }

        return data as PracticeSession[];
    },

    /**
     * #1042 PR4: NARROW read for the Practice Home continuity card. Selects ONLY the fields that card
     * renders (id, created_at, duration, status), restricted to the newest REVIEWABLE row (legacy `null`
     * status or `completed`) for this user. It never fetches transcript, AI suggestions, scores, WPM,
     * engine data, or full history — the card must not pull a large transcript to render four lines.
     */
    async getRecentReviewable(
        userId: string,
    ): Promise<Array<Pick<PracticeSession, 'id' | 'created_at' | 'duration' | 'status'> & { fix: string | null }>> {
        const supabase = getClient();
        // Brief H-4: `ai_suggestions` is read for ONE purpose — whether this take has a review to take a lesson from. It
        // is the review `get-ai-suggestions` already cached on this row; nothing here writes it, and the
        // prose is reduced to a plain string (or null) before it leaves this method, so the typed session
        // model and the #1306 client-persistence rule are untouched.
        //
        // Eligibility is NOT re-derived here. That cached review is not self-qualifying — the Edge function
        // does not apply the PROGRESS_AND_NEXT_ACTION §4 gates before persisting — so the decision comes
        // from the authoritative persisted verdict written by `record_progress_evaluation`
        // (`session_progress_evaluations.eligible`), which judges status, duration, words, transcript, the
        // server-owned attribution authority, clarity evidence and engine identity together. Enumerating
        // those conditions in the client is what drifted three times.
        const { data, error } = await supabase
            .from('sessions')
            .select('id, created_at, duration, status, ai_suggestions')
            .eq('user_id', userId)
            .or('status.is.null,status.eq.completed')
            .order('created_at', { ascending: false })
            .limit(1);

        if (error) {
            logger.error({ error }, '[sessionService.getRecentReviewable]');
            throw error;
        }

        const rows = (data ?? []).map((row) => {
            const { ai_suggestions, ...session } = row as Pick<
                PracticeSession, 'id' | 'created_at' | 'duration' | 'status'
            > & { ai_suggestions?: unknown };
            return { session, ai_suggestions };
        });

        return Promise.all(rows.map(async ({ session, ai_suggestions }) => {
            const fixCandidate = readLastSessionFix(ai_suggestions);
            // No candidate lesson ⇒ nothing to qualify, so the verdict is never queried.
            if (!fixCandidate) return { ...session, fix: null };

            // Owner-scoped by RLS (`spe_select_own`). A missing row means the session has not been judged,
            // and an error means we cannot read the judgement — both are unproven, so both fail closed.
            const { data: verdict, error: verdictError } = await supabase
                .from('session_progress_evaluations')
                .select('eligible, exclusion_reasons')
                .eq('session_id', session.id)
                .order('evaluated_at', { ascending: false })
                .limit(1)
                .maybeSingle();
            if (verdictError) {
                logger.warn({ error: verdictError }, '[sessionService.getRecentReviewable] eligibility verdict unreadable');
                return { ...session, fix: null };
            }
            const ineligible = coachingIneligibilityReason(verdict);
            // An ineligible session still opens — it is the user's run — but it lends no lesson. Home's
            // band falls back to the run's own earned facts.
            if (ineligible) return { ...session, fix: null };
            // PO 2026-12-23 (#40): the band names the SAME one saved, measurable action the review names, from the same
            // resolver, never the AI's unverified tip. No action, or a read that cannot prove it is this take: no lesson.
            try {
                const { nextAction } = await loadSavedSessionReview(session.id);
                return { ...session, fix: nextAction
                    ? verifiedAiActionTitle(fixCandidate, nextAction) ?? savedNextActionCopy(nextAction).title
                    : null };
            } catch (reviewError) {
                logger.warn({ error: reviewError }, '[sessionService.getRecentReviewable] saved action unreadable');
                return { ...session, fix: null };
            }
        }));
    },

    /**
     * Get a single session by ID
     */
    async getById(sessionId: string): Promise<PracticeSession | null> {
        const supabase = getClient();
        const { data, error } = await supabase
            .from('sessions')
            .select('*')
            .eq('id', sessionId)
            .single();

        if (error) {
            if (error.code === 'PGRST116') {
                logger.debug({ sessionId }, '[sessionService.getById] Session not found');
                return null;
            }
            logger.error({ error, sessionId }, '[sessionService.getById]');
            throw error;
        }

        return data as PracticeSession;
    },

    /**
     * Create a new session
     */
    async create(session: Partial<PracticeSession> & { user_id: string }, idempotencyKey?: string): Promise<PracticeSession> {
        const { saveSession } = await import('@/lib/storage');
        const result = await saveSession(
            session,
            { subscription_status: 'free' } as UserProfile, // Mock profile for now
            session.engine || 'native',
            idempotencyKey
        );

        if (result.status === 'usage_exceeded') {
            throw new Error('Usage limit exceeded');
        }

        if (result.status === 'failed') {
            throw new Error('Failed to create session');
        }

        return result.session;
    },

    /**
     * Update session
     */
    async update(sessionId: string, updates: Partial<PracticeSession>): Promise<PracticeSession> {
        const supabase = getClient();
        const { data, error } = await supabase
            .from('sessions')
            .update(updates)
            .eq('id', sessionId)
            .select()
            .single();

        if (error) {
            logger.error({ error }, '[sessionService.update]');
            throw error;
        }

        return data as PracticeSession;
    },

    /**
     * Delete session
     */
    async delete(sessionId: string): Promise<void> {
        const supabase = getClient();
        const { error } = await supabase
            .from('sessions')
            .delete()
            .eq('id', sessionId);

        if (error) {
            logger.error({ error }, '[sessionService.delete]');
            throw error;
        }
    },
};

// ============================================================================
// Profile Service
// ============================================================================

export const profileService = {
    /**
     * Get user profile by ID
     */
    async getById(userId: string): Promise<UserProfile | null> {
        const supabase = getClient();
        const { data, error } = await supabase
            .from('user_profiles')
            .select('*')
            .eq('id', userId)
            .single();

        if (error) {
            if (error.code === 'PGRST116') {
                logger.debug({ userId }, '[profileService.getById] Profile not found');
                return null;
            }
            logger.error({ error, userId }, '[profileService.getById]');
            throw error;
        }

        return data as UserProfile;
    },

    /**
     * Update user profile
     */
    async update(userId: string, updates: Partial<UserProfile>): Promise<UserProfile> {
        const supabase = getClient();
        const { data, error } = await supabase
            .from('user_profiles')
            .update(updates)
            .eq('id', userId)
            .select()
            .single();

        if (error) {
            logger.error({ error }, '[profileService.update]');
            throw error;
        }

        return data as UserProfile;
    },
};

// ============================================================================
// User Words Service
// ============================================================================

export interface CustomWord {
    id: string;
    word: string;
    user_id: string;
    created_at: string;
}

export const vocabularyService = {
    /**
     * Get user's filler words
     */
    async getWords(userId: string): Promise<CustomWord[]> {
        const supabase = getClient();
        const { data, error } = await supabase
            .from('user_filler_words')
            .select('*')
            .eq('user_id', userId)
            .order('created_at', { ascending: false });

        if (error) {
            logger.error({ error }, '[vocabularyService.getWords]');
            throw error;
        }

        return data as CustomWord[];
    },

    /**
     * Add a word to vocabulary
     */
    async addWord(userId: string, word: string): Promise<CustomWord> {
        const supabase = getClient();
        const { data, error } = await supabase
            .from('user_filler_words')
            .insert({ user_id: userId, word: word.toLowerCase().trim() })
            .select()
            .single();

        if (error) {
            logger.error({ error }, '[vocabularyService.addWord]');
            throw error;
        }

        return data as CustomWord;
    },

    /**
     * Remove a word
     */
    async removeWord(wordId: string): Promise<void> {
        const supabase = getClient();
        const { error } = await supabase
            .from('user_filler_words')
            .delete()
            .eq('id', wordId);

        if (error) {
            logger.error({ error }, '[vocabularyService.removeWord]');
            throw error;
        }
    },
};

// ============================================================================
// Goals Service
// ============================================================================

export interface UserGoal {
    id: string;
    user_id: string;
    weekly_goal: number;  // DB column is weekly_goal, not weekly_session_goal
    clarity_goal: number;
    created_at: string;
    updated_at: string;
}

const toUserGoals = (row: UserGoal): UserGoals => ({ weeklyGoal: row.weekly_goal, clarityGoal: row.clarity_goal, version: row.updated_at });

export const goalsService = {
    /**
     * Get user goals
     */
    async get(userId: string): Promise<UserGoals | null> {
        const supabase = getClient();
        const { data, error } = await supabase
            .from('user_goals')
            .select('*')
            .eq('user_id', userId)
            .single();

        if (error) {
            if (error.code === 'PGRST116') {
                logger.debug({ userId }, '[goalsService.get] Goals not found');
                return null;
            }
            logger.info({ error, userId }, '[goalsService.get] Goals unavailable; falling back to local defaults');
            throw error;
        }

        if (!data) return null;

        return toUserGoals(data as UserGoal);
    },

    /**
     * Automatic retry of a weekly goal whose own save never reached the account (never used for an explicit Save).
     * One conditional write, so another device can't be overwritten even if it saves at the same moment: with `version`
     * the account row must still be exactly the one the user chose from; without it the goal is only created, never
     * replaced. `written` says whether this write landed; when it didn't, the account's own goal is returned, even if another device
     * saved the same number.
     */
    async saveUnsaved(userId: string, weeklyGoal: number, version?: string): Promise<{ goals: UserGoals; written: boolean }> {
        const table = getClient().from('user_goals');
        const { data, error } = version === undefined
            ? await table.upsert({ user_id: userId, weekly_goal: weeklyGoal }, { onConflict: 'user_id', ignoreDuplicates: true }).select()
            : await table.update({ weekly_goal: weeklyGoal }).eq('user_id', userId).eq('updated_at', version).select();
        if (error) {
            logger.info({ error }, '[goalsService.saveUnsaved] Retry not accepted');
            throw error;
        }
        const saved = (data as UserGoal[] | null)?.[0];
        if (saved) return { goals: toUserGoals(saved), written: true };
        const current = await goalsService.get(userId);
        if (!current) throw new Error('goal_retry_unresolved');
        return { goals: current, written: false };
    },

    /**
     * Upsert user goals
     */
    async upsert(userId: string, goals: Partial<UserGoals>): Promise<UserGoals> {
        const supabase = getClient();

        // Map domain model to DB model
        const dbGoals: Partial<UserGoal> = {};
        if (goals.weeklyGoal !== undefined) dbGoals.weekly_goal = goals.weeklyGoal;
        if (goals.clarityGoal !== undefined) dbGoals.clarity_goal = goals.clarityGoal;

        const { data, error } = await supabase
            .from('user_goals')
            .upsert({ user_id: userId, ...dbGoals }, { onConflict: 'user_id' })
            .select()
            .single();

        if (error) {
            logger.error({ error }, '[goalsService.upsert]');
            throw error;
        }

        return toUserGoals(data as UserGoal);
    },
};
