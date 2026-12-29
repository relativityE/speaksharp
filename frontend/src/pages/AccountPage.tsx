import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { arePaymentsEnabled } from '@/config/appRuntimeConfig';
import { hasPaidProEntitlement } from '@/constants/subscriptionTiers';
import { useUserProfile } from '@/hooks/useUserProfile';
import { useUsageLimit } from '@/hooks/useUsageLimit';
import { getSupabaseClient } from '@/lib/supabaseClient';
import logger from '@/lib/logger';
import { profileService } from '@/services/domainServices';
import { membershipPresentation, trialPresentationState } from './membershipPresentation';
import { PrivacySettingsCard } from '@/components/privacy/PrivacySettingsCard';

export default function AccountPage() {
  const location = useLocation();
  const { data: profile, isLoading, isError } = useUserProfile();
  const usage = useUsageLimit();
  const queryClient = useQueryClient();
  const profileId = profile?.id;
  const [opening, setOpening] = useState<'manage' | 'cancel' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const returned = new URLSearchParams(location.search).get('billing') === 'returned';
  const membership = membershipPresentation(profile, trialPresentationState(usage), usage.data?.trial_expires_at);
  const membershipLabel = membership.status === 'Active' || membership.status === 'Ending'
    ? 'Membership · Active' : membership.status === 'Free' ? 'No active membership'
      : membership.status === 'Checking' ? 'Checking membership…'
        : membership.status === 'Unavailable' ? 'Membership status unavailable' : 'Trial';
  const hasPaidAccount = hasPaidProEntitlement(profile);
  // A recoverable payment lapse removes product entitlement, not the ability to
  // repair billing for an already linked Stripe customer.
  const canManage = arePaymentsEnabled() && Boolean(profile?.stripe_customer_id);
  const canCancel = canManage && hasPaidAccount && Boolean(profile?.stripe_subscription_id) && membership.status === 'Active';

  // The return URL is not proof that a cancellation occurred. Read the webhook-backed profile now,
  // then retry briefly while Stripe's real webhook may still be in flight. Keep the last confirmed
  // membership visible throughout and stop after a bounded window if nothing changed.
  useEffect(() => {
    if (!returned || !profileId) return;
    let active = true;
    let retry: number | undefined;
    setRefreshing(true);
    // A failed refetch on the shared userProfile query poisons ProfileGuard even
    // when its confirmed data remains cached. Poll independently; publish only
    // a successful owner-matching snapshot, never an error or optimistic state.
    const poll = async () => {
      try {
        const snapshot = await profileService.getById(profileId);
        if (active && snapshot?.id === profileId) {
          queryClient.setQueryData(['userProfile', profileId], snapshot);
        }
      } catch {
        // Retain the last confirmed profile and the bounded delay message.
      }
      if (active) retry = window.setTimeout(() => { void poll(); }, 2000);
    };
    const timeout = window.setTimeout(() => {
      active = false;
      window.clearTimeout(retry);
      setRefreshing(false);
    }, 12000);
    void poll();
    return () => { active = false; window.clearTimeout(retry); window.clearTimeout(timeout); };
  }, [returned, profileId, queryClient]);

  const openPortal = async (flow: 'manage' | 'cancel') => {
    if ((flow === 'cancel' ? !canCancel : !canManage) || opening) return;
    setOpening(flow);
    setError(null);
    try {
      const client = getSupabaseClient();
      if (!client) throw new Error('Billing unavailable');
      const { data, error: portalError } = await client.functions.invoke('stripe-billing-portal', {
        body: { flow },
      });
      if (portalError || typeof data?.portalUrl !== 'string' || !data.portalUrl.startsWith('https://billing.stripe.com/')) {
        throw new Error('Billing portal unavailable');
      }
      window.location.assign(data.portalUrl);
    } catch (cause) {
      logger.error({ cause, flow }, 'Unable to open billing portal');
      setError('Unable to open billing management. Please try again or use Share Feedback.');
      setOpening(null);
    }
  };

  return (
    <div className="min-h-screen bg-background px-4 pb-24 pt-28" data-testid="account-page">
      <div className="mx-auto max-w-3xl space-y-6">
        <div>
          <p className="text-sm font-semibold uppercase tracking-wider text-signature-text">Your account</p>
          <h1 className="mt-2 text-3xl font-bold text-foreground">Account</h1>
        </div>
        <Card>
          <CardHeader>
            <CardTitle>Membership</CardTitle>
            <CardDescription className="text-foreground">View your membership and manage your billing in one place.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            {isLoading ? <p role="status">Loading membership…</p> : isError || !profile ? (
              <p role="alert">We couldn’t load your membership. Try again before making a billing change.</p>
            ) : (
              <>
                <div className="rounded-xl border border-border bg-muted/30 p-4" data-testid="membership-status">
                  <p className="font-semibold">{membershipLabel}</p>
                  <p className="mt-1 text-sm text-foreground">{membership.detail}</p>
                  {membership.status === 'Trial' && <p className="mt-1 text-sm text-foreground">
                    Continue for $10/month after your trial.{!arePaymentsEnabled() && ' Paid membership is not available yet.'}
                  </p>}
                  {membership.status === 'Free' && !canManage && arePaymentsEnabled() && <Link to="/pricing"
                    className="mt-2 inline-block text-sm font-medium underline underline-offset-4">Subscribe for $10/month</Link>}
                </div>
                {returned && <p className="text-sm text-foreground" role="status">
                  {refreshing ? 'Checking for billing changes…' : 'Changes can take a minute to appear. This is your latest confirmed membership status.'}
                </p>}
                {canManage ? (
                  <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
                    <Button type="button" variant="outline" onClick={() => { void openPortal('manage'); }} disabled={opening !== null}>
                      {opening === 'manage' ? 'Opening billing…' : 'Manage billing'}
                    </Button>
                    {canCancel && <button type="button" className="text-sm font-medium underline underline-offset-4 hover:text-foreground/70 disabled:opacity-50"
                      onClick={() => { void openPortal('cancel'); }} disabled={opening !== null}>
                      {opening === 'cancel' ? 'Opening cancellation…' : 'Cancel membership'}
                    </button>}
                  </div>
                ) : hasPaidAccount ? <p className="text-sm text-foreground">Billing management is temporarily unavailable. Please use Share Feedback.</p> : null}
                {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
              </>
            )}
          </CardContent>
        </Card>
        {/* #1835: Privacy & data sits between Membership and Delete account (design spec S6). */}
        <PrivacySettingsCard />
        {/* #1643: plain text in normal ink, below membership. Not the signature colour (reserved for practice) and not a
            destructive button; the deletion page holds the consequences and the deliberate confirmation. */}
        <p>
          <Link to="/account/delete" data-testid="account-delete-link"
            className="text-sm font-medium text-foreground underline underline-offset-4 hover:text-foreground/70">Delete account</Link>
        </p>
      </div>
    </div>
  );
}
