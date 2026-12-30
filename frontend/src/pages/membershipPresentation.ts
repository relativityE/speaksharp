import { hasPaidProEntitlement } from '@/constants/subscriptionTiers';
import type { UserProfile } from '@/types/user';

export type TrialPresentationState = 'active' | 'inactive' | 'checking' | 'unavailable';

export function trialPresentationState(usage: {
  data?: { trial_active?: unknown };
  isError?: boolean;
  isLoading?: boolean;
  isPending?: boolean;
}): TrialPresentationState {
  if (usage.isError) return 'unavailable';
  if (usage.isLoading || usage.isPending) return 'checking';
  if (usage.data?.trial_active === true) return 'active';
  if (usage.data?.trial_active === false) return 'inactive';
  return 'unavailable';
}

// The countdown is advisory only, based on the server's explicit trial expiry. It never grants or revokes access.
const DAY_MS = 24 * 60 * 60 * 1000;
function futureTrialEnd(expiry: unknown, now = Date.now()): Date | null {
  if (typeof expiry !== 'string') return null;
  const end = new Date(expiry);
  return Number.isFinite(end.getTime()) && end.getTime() > now ? end : null;
}
export function trialDaysRemaining(expiry: unknown, now = Date.now()): number | null {
  const end = futureTrialEnd(expiry, now);
  return end ? Math.ceil((end.getTime() - now) / DAY_MS) : null;
}

export function membershipPresentation(profile: UserProfile | null | undefined, trialState: TrialPresentationState = 'unavailable', trialExpiry?: unknown) {
  if (!hasPaidProEntitlement(profile)) {
    if (trialState === 'active') {
      const end = futureTrialEnd(trialExpiry);
      const date = end?.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
      return { status: 'Trial' as const, detail: date ? `Your trial ends on ${date}.` : 'Your trial is active.' };
    }
    if (trialState === 'inactive') return { status: 'Free' as const, detail: 'Your saved work remains in your account.' };
    if (trialState === 'checking') return { status: 'Checking' as const, detail: 'Checking your membership status…' };
    return { status: 'Unavailable' as const, detail: 'Membership status is temporarily unavailable. Please try again.' };
  }
  const date = profile?.stripe_current_period_end;
  const parsed = date ? new Date(date) : null;
  const endDate = parsed && Number.isFinite(parsed.getTime()) ? parsed.toLocaleDateString(undefined, {
    year: 'numeric', month: 'long', day: 'numeric',
  }) : null;
  if (profile?.stripe_cancel_at_period_end === true) return {
    status: 'Ending' as const,
    detail: endDate ? `Membership access is scheduled to end on ${endDate}.` : 'Cancellation is scheduled. Membership access remains active for now.',
  };
  return { status: 'Active' as const,
    detail: endDate ? `Your current billing period ends on ${endDate}.` : 'Your membership is active.' };
}
