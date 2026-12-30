import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ChevronDown, LogOut, Mic, Target, UserRound, Zap } from "lucide-react";
import { useEffect, useState } from "react";
import { TEST_IDS } from '@/constants/testIds';
import { trackProductsMenuOpened } from '@/services/reviewSurfaceTelemetry';
import { NAV_SECTIONS, navItemClassName, normalizeNavPath, resolveNavSectionId, type NavSectionId } from "@/config/navSections";
import { useLocation, Link, useNavigate } from "react-router-dom";
import { useAuthProvider } from "@/contexts/AuthProvider";
import { useUserProfile } from "@/hooks/useUserProfile";
import { useUsageLimit } from "@/hooks/useUsageLimit";
import { getEffectiveSubscriptionStatus, isPro, hasPaidProEntitlement } from "@/constants/subscriptionTiers";
import { arePaymentsEnabled } from "@/config/appRuntimeConfig";
import { membershipPresentation, trialPresentationState, trialDaysRemaining } from '@/pages/membershipPresentation';
import logger from "@/lib/logger";
import {
  buildCheckoutBody,
  trackCheckoutStarted,
  trackConversionCtaClicked,
  trackConversionCtaViewed,
} from "@/services/conversionFunnel";
import { IssueReportDialog } from "@/components/IssueReportDialog";
import { FaqMenu } from "@/components/faq/FaqMenu";
import { toast } from '@/lib/toast';
import { useSessionStore } from "@/stores/useSessionStore";
import { chooseOpenMic, applyPendingProductSelection, isTakeInFlight } from "@/services/practiceProductSelection";
import { usePracticeSurface } from "@/components/practice/PracticeSurfaceContext";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

const Navigation = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const { session, signOut } = useAuthProvider();
  const profileQuery = useUserProfile();
  const profile = profileQuery.data;
  const usage = useUsageLimit();
  const usageLimit = usage.data;
  // Feedback carries an opaque account reference for support follow-up and never carries transcript
  // or audio. Product analytics receives only content-free feedback state through the governed boundary.
  const reportSttMode = useSessionStore(state => state.sttMode);
  const reportRuntimeState = useSessionStore(state => state.runtimeState);
  // #1416 — WHICH PRODUCT IS OPEN IS NOT THE SAME QUESTION AS WHICH ROUTE IS OPEN.
  //
  // Open Mic and Focus Points share `/session`; `SessionPage` tells them apart by
  // `Boolean(activeObjectiveBrief)`, and `/practice` runs Focus Points setup in a modal after
  // stripping its own `?product=` parameter. So route alone answers neither "is a product current"
  // (Products stayed unhighlighted through the whole Focus Points flow, with Home lit instead) nor
  // "did selecting Open Mic change anything" (it navigated to the route the user was already on).
  const activeObjectiveBrief = useSessionStore(state => state.activeObjectiveBrief);
  const isListening = useSessionStore(state => state.isListening);
  const engineSelectionLocked = useSessionStore(state => state.engineSelectionLocked);
  const { surface: practiceSurface } = usePracticeSurface();
  const [isUpgrading, setIsUpgrading] = useState(false);
  const effectiveSubscriptionStatus = getEffectiveSubscriptionStatus(usageLimit?.subscription_status, profile);
  // A confirmed paid member (profile says 'pro' AND carries Stripe/subscription evidence) must never be
  // treated as Free for the nav CTA — even if check_usage_limit transiently reports a non-'pro' tier
  // (load race, or a usage-limit quirk). getEffectiveSubscriptionStatus prefers usageLimit over the
  // profile, so gating the upgrade button on it alone flashed "Subscribe" at paid members.
  // hasPaidProEntitlement is the canonical paid signal and is unaffected by that override.
  const hasActiveProductAccess = isPro(effectiveSubscriptionStatus) || hasPaidProEntitlement(profile);
  const isConfirmedPaidUser = hasPaidProEntitlement(profile);
  const membershipStatus = membershipPresentation(profile, trialPresentationState(usage)).status;
  // The effective access tier also represents a trial: never use it as evidence of payment.
  // Wait for a readable profile and an explicit trial-active flag before showing TRIAL.
  const profileKnown = Boolean(profile) && !profileQuery.isLoading && !profileQuery.isPending && !profileQuery.isError;
  const membershipBadge = !profileKnown ? null : isConfirmedPaidUser ? 'ACTIVE'
    : membershipStatus === 'Trial' &&
      (profile?.subscription_status === 'free' || profile?.subscription_status === 'pro') ? 'TRIAL' : null;
  const trialDays = membershipBadge === 'TRIAL' ? trialDaysRemaining(usageLimit?.trial_expires_at) : null;
  const showTrialNudge = trialDays !== null && trialDays <= 14;
  const trialDaysLabel = showTrialNudge ? `${trialDays} ${trialDays === 1 ? 'day' : 'days'} left` : '';
  const accountMembershipLabel = isConfirmedPaidUser ? 'Active'
    : membershipStatus === 'Trial' ? 'Trial' : membershipStatus === 'Free' ? 'No active membership'
      : membershipStatus === 'Checking' ? 'Checking membership…' : 'Membership status unavailable';

  const handleSignOut = async () => {
    await signOut();
    void navigate("/", { replace: true });
  };

  const handleUpgrade = async () => {
    if (!session) return;
    if (!arePaymentsEnabled()) return; // payments not configured — entry points are hidden, no broken checkout
    setIsUpgrading(true);
    try {
      trackConversionCtaClicked({ source: 'nav_upgrade', plan: 'pro', tier: effectiveSubscriptionStatus });
      trackCheckoutStarted({ source: 'nav_upgrade', plan: 'pro', tier: effectiveSubscriptionStatus });
      const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/stripe-checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session.access_token}`,
        },
        body: JSON.stringify(buildCheckoutBody('pro', 'nav_upgrade')),
      });
      const data = await response.json();
      if (data.checkoutUrl) {
        window.location.href = data.checkoutUrl;
      } else {
        throw new Error('No checkout URL');
      }
    } catch (err) {
      logger.error({ err }, 'Upgrade failed');
      toast.error('Unable to start checkout. Please try again or use Share Feedback if it continues.');
      setIsUpgrading(false);
    }
  };

  // Route -> active nav section is resolved centrally (see @/config/navSections) so no page
  // file ever carries its own active styling, and so the match respects a segment boundary
  // (/session and /session/abc are Session; /session-other is not).
  const activeSectionId = resolveNavSectionId(location.pathname);

  // D2 (#1258): Home · Products · Progress. Each link is the same <Link> the section map used to render, so test ids,
  // aria-current and geometry are unchanged; only the order around the Products menu moves.
  const renderDesktopNavLink = (id: NavSectionId) => {
    const item = NAV_SECTIONS.find((section) => section.id === id);
    if (!item) return null;
    const isActive = activeSectionId === item.id && !isFocusPointsActive;
    return (
      <Link
        key={item.id}
        to={item.path}
        data-testid={item.testId}
        // Colour alone is not an accessible indicator; aria-current is the
        // programmatic signal for the current page.
        aria-current={isActive ? "page" : undefined}
        // Active adds ONE extra class that changes only background + text colour.
        // Geometry lives in .nav-item, so the bar cannot reflow on navigation.
        className={navItemClassName(isActive)}
      >
        <item.icon className="h-4 w-4" aria-hidden="true" />
        <span>{item.label}</span>
      </Link>
    );
  };

  // D2 (#1258): the mobile bar reads Home · Open Mic · Focus Points · Progress.
  const renderMobileNavLink = (id: NavSectionId) => {
    const item = NAV_SECTIONS.find((section) => section.id === id);
    if (!item) return null;
    const isActive = activeSectionId === item.id && !isFocusPointsActive;
    return (
      <Button
        key={item.id}
        variant={isActive ? "secondary" : "ghost"}
        size="sm"
        asChild
        className="flex flex-col h-16"
      >
        {/* Colour alone is not an accessible current-page indicator on mobile either. */}
        <Link to={item.path} aria-current={isActive ? "page" : undefined}>
          <item.icon className="h-5 w-5 mb-1" aria-hidden="true" />
          <span className="text-xs">{item.label}</span>
        </Link>
      </Button>
    );
  };

  // Each bar is its own navigation landmark and each owns its own aria-current. Only one of
  // the two is ever displayed (the desktop bar is `hidden lg:flex`, i.e. display:none below
  // lg, which removes it from the accessibility tree entirely), so a screen reader never sees
  // two current pages — while the bar the user can actually see always announces one.
  const MobileNav = () => (
    <nav
      aria-label="Primary mobile"
      className="fixed bottom-0 left-0 right-0 z-40 border-t border-border bg-background/95 p-2 backdrop-blur-xl surface-shadow lg:hidden"
    >
      <div className="flex justify-around items-center">
        {renderMobileNavLink('home')}
        <Button variant="ghost" size="sm" asChild className="flex h-16 flex-col">
          <Link to="/session" data-testid="nav-mobile-open-mic-link" onClick={selectOpenMic} aria-current={isOpenMicActive ? 'page' : undefined}>
            <Mic className="mb-1 h-5 w-5" aria-hidden="true" />
            <span className="text-xs">Open Mic</span>
          </Link>
        </Button>
        <Button variant="ghost" size="sm" asChild className="flex h-16 flex-col">
          <Link to="/practice?product=focus-points" data-testid="nav-mobile-focus-points-link" aria-current={isFocusPointsActive ? 'page' : undefined}>
            <Target className="mb-1 h-5 w-5" aria-hidden="true" />
            <span className="text-xs">Focus Points</span>
          </Link>
        </Button>
        {renderMobileNavLink('analytics')}
      </div>
    </nav>
  );


  const isOnSessionRoute = activeSectionId === 'session';
  const isFocusPointsActive = practiceSurface === 'objective_setup'
    || (isOnSessionRoute && Boolean(activeObjectiveBrief));
  const isOpenMicActive = isOnSessionRoute && !activeObjectiveBrief;
  const isProductActive = isFocusPointsActive || isOpenMicActive;

  // Choosing Open Mic must actually leave Focus Points. The brief outlives both same-route
  // navigation and remounts, so without retiring it the user lands back in the product they just
  // asked to leave — and nothing on screen explains why.
  //
  // #1416 — BUT NOT IN THE MIDDLE OF A TAKE.
  //
  // Retiring the brief while Focus Points is recording relabels the take that is already running:
  // the heading, the points rail and the coverage card all switch to Open Mic while the microphone
  // keeps capturing a session that was started as Focus Points, and will be saved and evaluated as
  // one. The user would be told they are in a product they are not in, and the recording's own
  // start-boundary attribution would disagree with what they can see.
  //
  // So the switch DEFERS. The take stays coherently Focus Points to its end, and the stop seam —
  // which already retires the brief once coverage is finalized — is where the change lands. The
  // pending switch is announced rather than left silent, because a control that appears to do
  // nothing is its own defect.
  // The controller's published lock is the recording-attempt authority. In particular, it remains
  // held while a cold Start is parked in DOWNLOAD_REQUIRED, through the intermediate READY transition
  // that resumes that same click, and through unresolved save/retry work. A runtime-state whitelist
  // cannot distinguish that READY from a genuinely settled READY and applied Open Mic too early.
  // Keep the explicit lifecycle states as a defensive presentation guard while the store projection
  // catches up; neither is allowed to shorten the controller-owned lock.
  const takeInFlight = isTakeInFlight({ engineSelectionLocked, isListening, runtimeState: reportRuntimeState });
  // PO 2026-11-30 — Open Mic and Focus Points are mutually exclusive. Every product choice goes through
  // `practiceProductSelection`, which defers a mid-take change to the next take (in the store, so the choice
  // survives this header remounting or the user leaving the page that made it).
  const pendingProductSelection = useSessionStore(state => state.pendingProductSelection);
  const openMicPending = pendingProductSelection?.product === 'open_mic';
  const focusPointsPending = pendingProductSelection?.product === 'focus_points';
  const selectOpenMic = () => { chooseOpenMic(); };
  // #1416 P2-1 — APPLY the deferred switch when the take ends; do not just forget it.
  //
  // This used to clear the pending flag on \`!isListening\` and nothing else, which was only correct
  // because the stop seam happens to retire the brief on the CLEAN path. A take that ends any other
  // way — failed finalization, an unresolved recording, a cancelled attempt — leaves the brief bound,
  // so the confirmation the user was given ("Open Mic starts after this take") vanished and Focus
  // Points silently continued. The user asked once, was told it would happen, and it did not.
  //
  // The switch is now applied here, at terminal settlement, whatever ended the take. `isListening`
  // falls false as soon as STOPPING begins, before the controller publishes the completed brief; using
  // that flag alone briefly relabelled the still-finalizing Focus Points take as Open Mic and hid its
  // points. Runtime lifecycle ownership keeps the brief intact through the whole STOPPING window.
  // The store watcher in `practiceProductSelection` is the primary applier; this effect is a belt-and-braces
  // re-check at the same settlement edge.
  useEffect(() => {
    if (takeInFlight) return;
    applyPendingProductSelection();
  }, [takeInFlight, pendingProductSelection]);

  const isFreeUser = Boolean(session && !hasActiveProductAccess);
  // These route checks used raw pathname comparisons, which disagreed with the router:
  // react-router matches `/session/` and `/Session` to the `/session` route, so the CTA
  // rendered (and the bottom bar covered the recording UI) on URLs that ARE the session
  // page. They now go through the one shared resolver.
  const showNavUpgrade = Boolean(
    arePaymentsEnabled() &&
    profile &&
    isFreeUser &&
    activeSectionId !== 'session' &&
    activeSectionId !== 'analytics' &&
    normalizeNavPath(location.pathname) !== '/pricing'
  );

  useEffect(() => {
    if (showNavUpgrade) {
      trackConversionCtaViewed({ source: 'nav_upgrade', plan: 'pro', tier: effectiveSubscriptionStatus });
    }
  }, [showNavUpgrade, effectiveSubscriptionStatus]);

  return (
    <>
      {/* The bar itself is the page header (banner landmark); the nav landmarks are the
          labelled <nav> elements inside it. */}
      <header className="fixed top-0 left-0 right-0 z-40 bg-white border-b border-neutral-border">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex justify-between items-center h-16">
            {/* Logo → authenticated home is /practice; anonymous logo stays the public Index. */}
            <Link to={session ? "/practice" : "/"} className="flex items-center space-x-2" aria-label="SpeakSharp Home">
              {/* Brand mark: four ascending orange bars (not a mic glyph). */}
              <span aria-hidden="true" className="flex items-end" style={{ height: 19, gap: 2 }}>
                {[7, 14, 19, 11].map((h, i) => (
                  <span key={i} style={{ width: 3, height: h, background: 'var(--brand-signature)', borderRadius: 1 }} />
                ))}
              </span>
              {/* #1475: the site uses the device's system font, so below 360px the wordmark text cannot be guaranteed to fit
                  beside Sign In + Get Started; the brand mark and the link's accessible name remain. Signed in, the actions
                  and the TRIAL / ACTIVE badge need that room on every phone width (measured to 390px), so it returns at `sm`. */}
              <span className={session ? "hidden sm:inline text-lg font-bold text-foreground tracking-tight" : "hidden min-[360px]:inline text-base sm:text-lg font-bold text-foreground tracking-tight"}>SpeakSharp</span>
            </Link>

            {/* Navigation Items */}
            {session && (
              <nav aria-label="Primary" className="hidden items-center space-x-1 lg:flex">
                {renderDesktopNavLink('home')}
                <DropdownMenu onOpenChange={(open) => { if (open) trackProductsMenuOpened('desktop'); }}>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      className={navItemClassName(isProductActive)}
                      data-testid="nav-products-button"
                      aria-label="Products"
                      aria-current={isProductActive ? 'page' : undefined}
                    >
                      <Mic className="h-4 w-4" aria-hidden="true" />
                      <span>Products</span>
                      <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="center" className="min-w-48" opaque>
                    <DropdownMenuItem asChild>
                      <Link to="/session" data-testid="nav-products-open-mic" onClick={selectOpenMic}>
                        <Mic className="mr-2 h-4 w-4" aria-hidden="true" />
                        Open Mic
                      </Link>
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild>
                      <Link to="/practice?product=focus-points" data-testid="nav-products-focus-points">
                        <Target className="mr-2 h-4 w-4" aria-hidden="true" />
                        Focus Points
                      </Link>
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                {renderDesktopNavLink('analytics')}
              </nav>
            )}

            {/* User Actions */}
            {/* Below 360px the actions sit edge to edge: the trial countdown is text, and a wider system font needs that room. */}
            <div className="flex min-w-0 items-center gap-0 min-[360px]:gap-1 sm:gap-4">
              {session ? (
                <>
                  {/* Header-actions order (PO 2026-08-09): Report issue · FAQ · subscription badge · avatar.
                      FAQ sits BETWEEN Report issue and the subscription designation; the membership/subscribe badge
                      sits next to the account identity (avatar) below. */}
                  <IssueReportDialog
                    userId={session.user?.id ?? null}
                    plan={effectiveSubscriptionStatus}
                    sttMode={reportSttMode}
                    runtimeState={reportRuntimeState}
                  />
                  {openMicPending && (
                    <span
                      role="status"
                      data-testid="nav-open-mic-pending"
                      /*
                        #1416 — VISIBLE ON THE PHONE, WHICH IS WHERE THE SWITCH IS HARDEST TO READ.
                        This carried `hidden sm:inline`, so below 640px the deferred switch was
                        announced to nobody: the mobile user tapped Open Mic, the take correctly
                        stayed Focus Points, and the control appeared to do nothing — the exact
                        confusion deferring was meant to prevent, now silent on the surface with the
                        least room for the user to work it out.
                        It sits in the header actions row, which is the one strip that is always
                        present on a session route and never overlaps the mic card, transcript or
                        Stop control below it. It shrinks rather than hides, and `max-w` keeps it
                        from crowding the actions beside it at 320px.
                      */
                      className="inline max-w-[9.5rem] truncate text-[11px] font-semibold leading-tight text-neutral-secondary sm:max-w-none sm:text-xs"
                    >
                      Open Mic starts after this take
                    </span>
                  )}
                  {focusPointsPending && (
                    <span
                      role="status"
                      data-testid="nav-focus-points-pending"
                      className="inline max-w-[9.5rem] truncate text-[11px] font-semibold leading-tight text-neutral-secondary sm:max-w-none sm:text-xs"
                    >
                      Focus Points starts after this take
                    </span>
                  )}
                  {/* #1416 — the product switch must survive the session route on a phone.
                      The bottom bar is removed on /session so it cannot cover the recording UI, and
                      the desktop Products menu is `hidden lg:flex`. That left a phone user who
                      entered Open Mic with no way to reach Focus Points except by going back
                      through Home. This control lives in the always-visible header actions, so it
                      overlaps neither the recording surface nor the bottom bar, and it appears only
                      where the bottom bar is absent. */}
                  {isOnSessionRoute && (
                    <DropdownMenu onOpenChange={(open) => { if (open) trackProductsMenuOpened('mobile'); }}>
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          className="inline-flex min-h-11 items-center gap-1 rounded-md px-1 text-sm font-semibold text-foreground sm:px-2 lg:hidden"
                          data-testid="nav-mobile-products-button"
                          aria-label="Products"
                          aria-current={isProductActive ? 'page' : undefined}
                        >
                          <Mic className="h-4 w-4" aria-hidden="true" />
                          <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="center" className="min-w-48" opaque>
                        <DropdownMenuItem asChild>
                          <Link to="/session" data-testid="nav-mobile-products-open-mic" onClick={selectOpenMic}>
                            <Mic className="mr-2 h-4 w-4" aria-hidden="true" />
                            Open Mic
                          </Link>
                        </DropdownMenuItem>
                        <DropdownMenuItem asChild>
                          <Link to="/practice?product=focus-points" data-testid="nav-mobile-products-focus-points">
                            <Target className="mr-2 h-4 w-4" aria-hidden="true" />
                            Focus Points
                          </Link>
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                  {/* FAQ is an INLINE dropdown, not a page — it opens on whatever page the user is on
                      (including /session) and never navigates away. It lives in the always-visible
                      header actions so it is reachable on every viewport, unlike the desktop-only
                      primary nav and the session-suppressed mobile bar. */}
                  <FaqMenu />
                  {showNavUpgrade && (
                    <Button
                      onClick={() => { void handleUpgrade(); }}
                      disabled={isUpgrading}
                      size="sm"
                      className="bg-primary hover:bg-primary/90 text-primary-foreground font-semibold cta-shadow"
                      data-testid="nav-upgrade-button"
                    >
                      {isUpgrading ? (
                        <span className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
                      ) : (
                        <>
                          <Zap className="h-4 w-4 mr-2" />
                          Subscribe
                        </>
                      )}
                    </Button>
                  )}
                  {session && membershipBadge && (
                    <Badge
                      variant="secondary"
                      className={`shrink-0 px-1.5 py-1 sm:px-2 ${membershipBadge === 'ACTIVE' || showTrialNudge ? 'bg-signature-ground text-signature-text border border-signature-border shadow-none' : 'border border-border text-muted-foreground'}`}
                      data-testid={TEST_IDS.PRO_BADGE}
                    >
                      <Link to="/account" aria-label={showTrialNudge ? `Trial · ${trialDaysLabel} · Account` : `${membershipBadge === 'ACTIVE' ? 'Active membership' : 'Trial'} · Account`}>
                        {membershipBadge}
                        {showTrialNudge && <>
                          <span className="hidden sm:inline"> · {trialDaysLabel}</span>
                          <span className="sm:hidden" aria-hidden="true"> · {trialDays}d</span>
                        </>}
                      </Link>
                    </Badge>
                  )}
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button type="button" aria-label={`Account · signed in as ${session.user?.email ?? 'your account'}`}
                        data-testid="nav-account-avatar"
                        className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-[hsl(var(--nav-avatar-bg))] text-[hsl(var(--nav-avatar-fg))] text-sm font-bold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
                        <span aria-hidden="true">{(session.user?.email ?? '?').trim().charAt(0).toUpperCase() || '?'}</span>
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="max-w-[calc(100vw-2rem)] min-w-48" opaque>
                      <div className="max-w-64 truncate border-b border-border px-2 py-2 text-xs text-muted-foreground" title={session.user?.email}>
                        {session.user?.email ?? 'Your account'} · {accountMembershipLabel}
                      </div>
                      <DropdownMenuItem asChild><Link to="/account" data-testid="nav-account-link"><UserRound className="mr-2 h-4 w-4" />Account</Link></DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => { void handleSignOut(); }} data-testid={TEST_IDS.NAV_SIGN_OUT_BUTTON}>
                        <LogOut className="mr-2 h-4 w-4" />Sign Out
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </>
              ) : (
                // Signed-out visitors have no primary nav; these are their only nav links, so
                // they get their own landmark rather than sitting loose in the header.
                // #1475: below `sm` the tighter gap/padding (with the smaller signed-out wordmark) keeps
                // Get Started fully on-screen at 320px; the fixed header cannot scroll it into view.
                <nav aria-label="Account" className="flex items-center gap-1 sm:gap-4">
                  <Button variant="ghost" size="sm" asChild className="px-2 sm:px-3 text-muted-foreground hover:text-foreground transition-colors">
                    <Link to="/auth">Sign In</Link>
                  </Button>
                  <Button size="sm" className="font-semibold px-3 sm:px-5 h-9 rounded-xl cta-shadow bg-signature text-ink hover:bg-signature hover:brightness-95" asChild>
                    <Link to="/auth/signup">Get Started</Link>
                  </Button>
                </nav>
              )}
            </div>
          </div>
        </div>
      </header>

      {/* Mobile Navigation */}
      {/* The fixed bottom bar must never cover the live recording UI — including on /session/
          and /Session, which the router resolves to the very same session page. */}
      {session && activeSectionId !== 'session' && <MobileNav />}
    </>
  );
};

export default Navigation;
