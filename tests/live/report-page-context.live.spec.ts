import { type Page } from '@playwright/test';
import { test, expect } from './helpers/deployedLiveTest';
import { goToPublicRoute, navigateToRoute } from '../e2e/helpers';
import { ROUTES, TEST_IDS } from '../constants';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

// LIVE production proof for #1018 (page-aware Issue Report) against the DEPLOYED build. Content-free,
// assertion-only: signs in as the free fixture, submits four uniquely-marked synthetic reports from four
// pages, verifies the stored page-context server-side, and deletes ONLY this run's fixtures.
//
// Proves, in production:
//  - correct canonical page-context per page (pageKey/pageLabel/canonicalRoute) stored in metadata;
//  - the sanitized route TEMPLATE is stored in page_url + metadata.route (never a full URL/query);
//  - a session page's route alone attaches no session (nothing was saved in this login), and its UUID is stored nowhere;
//  - an unregistered route FAILS CLOSED to `/other` with no path content retained;
//  - reports persist independently of telemetry.
// Runs the same maintained test account as the attribution live spec; read-only report access is sufficient.

const SUPABASE_URL = process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY ?? process.env.VITE_SUPABASE_ANON_KEY;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const FREE_EMAIL = (process.env.FREE_TEST_EMAIL ?? '').trim();
const FREE_PASSWORD = (process.env.FREE_TEST_PASSWORD ?? '').trim();
const RUN_ID = process.env.GITHUB_RUN_ID ?? `local-${Date.now()}`;
const MARK = `rpc-smoke-${RUN_ID}`; // unique current-run marker embedded in each report title

// Expected VISIBLE page label + page-specific issue-area options per page (mirrors services/pageContext).
// The live spec asserts these render, not merely that a banner exists.
const EXPECTED = {
  session: { label: 'Session · Speaking', areas: ['session_mode', 'mic_start', 'recording', 'transcription', 'feedback', 'save', 'other'] },
  analytics: { label: 'Past Progress', areas: ['session_list', 'comparison', 'evidence', 'navigation', 'other'] },
  owned: { label: 'Session Analytics', areas: ['comparison', 'evidence', 'navigation', 'other'] },
  other: { label: 'Other page', areas: ['navigation', 'visual_layout', 'other'] },
} as const;

// The two closed /practice surfaces (one route, distinguished by the active UI state) — #1042 PR3 removed
// the overview surface.
const PRACTICE_EXPECTED = {
  practice_home: { surface: 'practice_home', label: 'SpeakSharp Practice', journeyStep: 'chooser', areas: ['understanding_choices', 'navigation', 'visual_layout', 'other'] },
  guided_rehearsal_unavailable: { surface: 'guided_rehearsal_unavailable', label: 'Guided Rehearsal', journeyStep: 'guided_unavailable', areas: ['availability', 'product_clarity', 'navigation', 'visual_layout', 'other'] },
} as const;
const SESSION_AREAS = EXPECTED.session.areas;

test.use({ screenshot: 'off', video: 'off', trace: 'off' });

interface StoredReport {
  title: string;
  session_id: string | null;
  page_url: string;
  metadata: Record<string, unknown>;
}

test.describe('Live page-aware Issue Report context (#1018, free account)', () => {
  let admin: SupabaseClient;
  let freeUserId = '';
  let ownedSessionId = '';
  let createdSessionId: string | null = null;

  test.beforeAll(async () => {
    test.skip(process.env.VITE_USE_LIVE_DB !== 'true', 'Live DB run only.');
    test.skip(
      !SUPABASE_URL || !SUPABASE_ANON_KEY || !SUPABASE_SERVICE_ROLE_KEY || !FREE_EMAIL || !FREE_PASSWORD,
      'Requires SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, FREE_TEST_EMAIL, FREE_TEST_PASSWORD.',
    );

    // Resolve the free user id through the NORMAL authenticated path (anon sign-in) — NOT admin.listUsers
    // (that Auth-admin enumeration is the exact operation the canary incident showed to be fragile, and a
    // per-account lookup does not need to scan every user). The id comes straight from the returned session.
    const anon = createClient(SUPABASE_URL!, SUPABASE_ANON_KEY!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: signInData, error: signInErr } = await anon.auth.signInWithPassword({ email: FREE_EMAIL, password: FREE_PASSWORD });
    expect(signInErr, 'free sign-in must succeed via the normal auth path').toBeFalsy();
    freeUserId = signInData.user?.id ?? '';
    expect(freeUserId, 'free authenticated session yields a user id').toBeTruthy();
    await anon.auth.signOut();

    // Service-role is used ONLY for narrowly-scoped, owner-filtered fixture setup + cleanup below.
    admin = createClient(SUPABASE_URL!, SUPABASE_SERVICE_ROLE_KEY!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const { data: sess } = await admin.from('sessions').select('id').eq('user_id', freeUserId).limit(1);
    if (sess && sess.length > 0) {
      ownedSessionId = sess[0].id;
    } else {
      const { data: created, error: cErr } = await admin
        .from('sessions').insert({ user_id: freeUserId, title: `${MARK} synthetic session` }).select('id').single();
      expect(cErr, 'synthetic session insert must succeed').toBeFalsy();
      ownedSessionId = created!.id;
      createdSessionId = created!.id;
    }
    expect(ownedSessionId, 'an owned session id is available').toBeTruthy();
  });

  test.afterAll(async () => {
    if (!admin || !freeUserId) return;
    await admin.from('user_issue_reports').delete().eq('user_id', freeUserId).ilike('title', `${MARK}%`);
    const { data: left } = await admin
      .from('user_issue_reports').select('id').eq('user_id', freeUserId).ilike('title', `${MARK}%`);
    expect(left?.length ?? 0, 'zero current-run reports remain after cleanup').toBe(0);
    if (createdSessionId) {
      await admin.from('sessions').delete().eq('id', createdSessionId).eq('user_id', freeUserId);
    }
  });

  async function signIn(page: Page) {
    await goToPublicRoute(page, ROUTES.SIGN_IN);
    await page.getByTestId(TEST_IDS.EMAIL_INPUT).fill(FREE_EMAIL);
    await page.getByTestId(TEST_IDS.PASSWORD_INPUT).fill(FREE_PASSWORD);
    await page.getByTestId(TEST_IDS.SIGN_IN_SUBMIT).click();
    await expect(page.getByTestId('nav-account-avatar')).toBeVisible({ timeout: 20000 });
  }

  // Open Report Issue on the current page and submit a marked, content-free report. Also verifies the
  // VISIBLE page label and the page-specific issue-area options (not merely that the banner exists).
  // #1416 — REWRITTEN FOR THE REDESIGNED FORM.
  //
  // The redesigned Share Feedback has no Title field and no issue-area dropdown, so this spec was
  // clicking controls that no longer render. The page-context assertion survives because that IS the
  // page-awareness this spec exists to prove; the area assertion does not, because the product no
  // longer asks the user to classify where they are — it derives it.
  //
  // The run marker moves into the first sentence of the body, because `deriveTitle` builds the title
  // from that first sentence, capped at 80 characters. That keeps `afterAll` cleanup, which matches on
  // `title`, working exactly as before.
  async function submitReport(page: Page, marker: string, expected: { label: string }) {
    await page.getByTestId('nav-report-issue-button').click();
    const body = page.getByTestId('issue-report-description');
    await expect(body).toBeVisible({ timeout: 10000 });
    // The page-aware provenance line shows the EXPECTED visible label for this page.
    await expect(page.getByTestId('issue-report-page-context')).toContainText(expected.label);
    // A feedback type is required before Send enables.
    await page.getByTestId('feedback-type-broke').click();
    await body.fill(`${marker} content-free page-context smoke.`);
    await page.getByTestId('issue-report-submit').click();
    await expect(body).toBeHidden({ timeout: 15000 });
  }

  test('stores correct canonical page-context per page; a session route alone attaches no session; unknown fails closed', async ({ page }) => {
    await signIn(page);

    await navigateToRoute(page, ROUTES.SESSION);
    await submitReport(page, `${MARK} session`, EXPECTED.session);

    await navigateToRoute(page, ROUTES.ANALYTICS);
    await submitReport(page, `${MARK} analytics`, EXPECTED.analytics);

    await navigateToRoute(page, ROUTES.analyticsWithSession(ownedSessionId));
    await submitReport(page, `${MARK} owned`, EXPECTED.owned);

    // Deliberately unknown/unregistered authenticated route → must fail closed to /other.
    await goToPublicRoute(page, '/terms');
    await submitReport(page, `${MARK} other`, EXPECTED.other);

    // All four persisted.
    await expect.poll(async () => {
      const { data } = await admin.from('user_issue_reports').select('id').eq('user_id', freeUserId).ilike('title', `${MARK}%`);
      return data?.length ?? 0;
    }, { timeout: 20000, message: 'all four current-run reports persisted' }).toBe(4);

    const { data } = await admin
      .from('user_issue_reports').select('title, session_id, page_url, metadata')
      .eq('user_id', freeUserId).ilike('title', `${MARK}%`);
    const rows = (data ?? []) as StoredReport[];
    const by = (suffix: string) => rows.find((r) => r.title === `${MARK} ${suffix}`)!;

    const session = by('session');
    expect(session.metadata.pageKey).toBe('session');
    expect(session.metadata.canonicalRoute).toBe('/session');
    expect(session.page_url).toBe('/session');
    expect(session.session_id).toBeNull();

    const analytics = by('analytics');
    expect(analytics.metadata.pageKey).toBe('analytics');
    // #1548: these pages are reached by the canonical /progress routes (ROUTES.ANALYTICS / analyticsWithSession).
    expect(analytics.metadata.canonicalRoute).toBe('/progress');
    expect(analytics.session_id).toBeNull();

    const owned = by('owned');
    expect(owned.metadata.pageKey).toBe('analytics_session');
    expect(owned.metadata.canonicalRoute).toBe('/progress/:sessionId');
    expect(owned.page_url).toBe('/progress/:sessionId');
    // Nothing was saved in this login, so the route alone attaches no session, and its UUID is not kept anywhere else.
    expect(owned.session_id, 'the route alone attaches no session').toBeNull();
    expect(owned.page_url).not.toContain(ownedSessionId);
    expect(JSON.stringify(owned.metadata)).not.toContain(ownedSessionId);

    const other = by('other');
    expect(other.metadata.pageKey).toBe('other');
    expect(other.metadata.canonicalRoute).toBe('/other');
    expect(other.page_url).toBe('/other');
    expect(JSON.stringify(other.metadata)).not.toContain('terms');

    // issueArea is always an allowlisted slug (or null) for the page it came from.
    expect([...SESSION_AREAS, null]).toContain(session.metadata.issueArea ?? null);
    for (const r of rows) {
      const area = r.metadata.issueArea;
      expect(area === null || typeof area === 'string').toBe(true);
    }
  });

  // Production RELEASE proof: /practice is the DEFAULT authenticated landing for every authenticated user.
  // Sign-in naturally lands on /practice — absence of /practice is a release failure, never a skip. Then the
  // full journey: Freestyle card → DIRECT /session (#1042 PR3, no overview); Guided → the exact unavailable
  // toast; surface-aware Report Issue on the three journey surfaces (home, session, guided), verified server-side.
  test('default landing + full production journey (Quick → /session, Guided unavailable, report attribution)', async ({ page }) => {
    // ── A. AUTHENTICATION → natural landing on /practice (no manual navigation) ──
    await signIn(page);
    await expect(page.getByTestId('practice-root'), 'sign-in must land on the /practice default').toBeVisible({ timeout: 20000 });
    expect(new URL(page.url()).pathname, '/practice is the default authenticated entry').toBe('/practice');
    await expect(page.getByRole('heading', { name: /private practice\. public impact/i })).toBeVisible();
    await expect(page.getByRole('heading', { name: /^Freestyle Practice$/i })).toBeVisible();
    await expect(page.getByRole('heading', { name: /^Guided Rehearsal$/i })).toBeVisible();
    await submitReport(page, `${MARK} j-home`, PRACTICE_EXPECTED.practice_home);

    // ── B. FREESTYLE PRACTICE → DIRECT /session (#1042 PR3: no intermediate overview) ──
    await page.getByTestId('practice-card-freeform').click();
    await expect(page).toHaveURL(/\/session(\?|$)/, { timeout: 30000 });
    // Recording does NOT auto-start: the start/stop control is present and not recording.
    const startStop = page.getByTestId(TEST_IDS.SESSION_START_STOP_BUTTON);
    await expect(startStop).toBeVisible({ timeout: 20000 });
    await expect(startStop).toHaveAttribute('data-recording', 'false');
    await submitReport(page, `${MARK} j-session`, EXPECTED.session);

    // ── C. GUIDED REHEARSAL → return to /practice via normal nav → unavailable toast, no preview ──
    await navigateToRoute(page, '/practice');
    await expect(page.getByTestId('practice-root')).toBeVisible();
    const guidedCta = page.getByTestId('practice-card-objective');
    await expect(guidedCta).toBeEnabled();
    await guidedCta.click();
    // Contextual notice anchored to the Guided card (role=status), not a global toast.
    const guidedArticle = page.locator('article', { has: page.getByTestId('practice-card-objective') });
    await expect(guidedArticle.getByTestId('guided-unavailable-notice')).toHaveText('Product not available at this time');
    expect(new URL(page.url()).pathname).toBe('/practice');
    await expect(page.getByText(/preview · coming soon/i)).toHaveCount(0);
    await expect(page.getByText(/the correction loop/i)).toHaveCount(0);
    // The Guided card alone becomes disabled: CTA → "Unavailable", natively disabled.
    await expect(guidedCta).toHaveText(/unavailable/i);
    await expect(guidedCta).toBeDisabled();
    // Attribution PERSISTS after the notice auto-hides (until Quick is selected or the user leaves /practice).
    await expect(page.getByTestId('guided-unavailable-notice')).toBeHidden({ timeout: 15000 });
    await page.getByTestId('nav-report-issue-button').click();
    const gBody = page.getByTestId('issue-report-description');
    await expect(gBody).toBeVisible({ timeout: 10000 });
    // The attribution this block exists to prove is UNCHANGED: the provenance line still names the
    // surface, and still does not leak the unavailable state into it.
    await expect(page.getByTestId('issue-report-page-context')).toContainText('Guided Rehearsal');
    await expect(page.getByTestId('issue-report-page-context')).not.toContainText(/unavailable/i);
    await page.getByTestId('feedback-type-broke').click();
    // Marker first, so the derived title still carries it for the server-side assertions below.
    await gBody.fill(`${MARK} j-guided content-free.`);
    await page.getByTestId('issue-report-submit').click();
    await expect(gBody).toBeHidden({ timeout: 15000 });

    // ── D. REPORT PERSISTENCE — verify stored context server-side for all four journey surfaces ──
    await expect.poll(async () => {
      const { data } = await admin.from('user_issue_reports').select('id').eq('user_id', freeUserId).ilike('title', `${MARK} j-%`);
      return data?.length ?? 0;
    }, { timeout: 20000, message: 'all three journey reports persisted' }).toBe(3);

    const { data } = await admin
      .from('user_issue_reports').select('title, session_id, page_url, metadata')
      .eq('user_id', freeUserId).ilike('title', `${MARK} j-%`);
    const rows = (data ?? []) as StoredReport[];
    const bySuffix = (suffix: string) => rows.find((r) => r.title === `${MARK} ${suffix}`)!;

    // The two /practice surfaces: one canonical route, distinguished by the surface token; no session id.
    for (const [suffix, exp] of [['j-home', PRACTICE_EXPECTED.practice_home], ['j-guided', PRACTICE_EXPECTED.guided_rehearsal_unavailable]] as const) {
      const row = bySuffix(suffix);
      expect(row, `stored report ${suffix}`).toBeTruthy();
      expect(row.page_url).toBe('/practice');
      expect(row.metadata.canonicalRoute).toBe('/practice');
      expect(row.metadata.pageKey).toBe('practice');
      expect(row.metadata.practiceSurface).toBe(exp.surface);
      expect(row.metadata.journeyStep).toBe(exp.journeyStep);
      const area = row.metadata.issueArea;
      expect(area === null || (exp.areas as readonly string[]).includes(area as string)).toBe(true);
      expect(row.session_id).toBeNull();
    }
    // Session behavior unchanged: the /session report keeps the existing Session · Speaking context.
    const jSession = bySuffix('j-session');
    expect(jSession.metadata.pageKey).toBe('session');
    expect(jSession.metadata.canonicalRoute).toBe('/session');
    expect(jSession.page_url).toBe('/session');
    // afterAll deletes ALL current-run (`${MARK}%`) rows and asserts zero remain.
  });
});
