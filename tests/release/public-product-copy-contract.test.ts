import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');

const surfaces = {
  signup: read('frontend/src/pages/AuthPage.tsx'),
  // #1475: the signed-out homepage composes its product entries from ProductsSection, so the approved Focus
  // Points detection language is checked across both files.
  practice: read('frontend/src/pages/PracticePage.tsx') + read('frontend/src/components/landing/ProductsSection.tsx'),
  // #1475: the Pricing page renders its tier, heading and intro copy from the shared pricingTiers module.
  pricing: read('frontend/src/pages/PricingPage.tsx') + read('frontend/src/components/pricing/pricingTiers.ts'),
  analytics: read('frontend/src/pages/AnalyticsPage.tsx'),
  legal: read('frontend/src/pages/LegalPage.tsx'),
  testerGuide: read('product_release/TESTER_GUIDE.md'),
  browserWarning: read('frontend/src/components/BrowserWarning.tsx'),
  session: read('frontend/src/pages/SessionPage.tsx'),
  browserSupport: read('frontend/src/hooks/useBrowserSupport.ts'),
  sessionLifecycle: read('frontend/src/hooks/useSessionLifecycle.ts'),
  speechRecognition: read('frontend/src/hooks/useSpeechRecognition/useSpeechRecognition_prod.ts'),
  finalizedAnalysis: read('frontend/src/utils/finalizedSessionAnalysis.ts'),
  statusNotification: read('frontend/src/components/session/StatusNotificationBar.tsx'),
  transcriptPanel: read('frontend/src/components/session/LiveTranscriptPanel.tsx'),
  faq: read('frontend/src/content/faqSections.ts'),
  // The signed-out homepage is PracticePage → LandingHero / LandingPricingSection / ClosingCTASection, whose copy lives in landingOffer.ts.
  landingOffer: read('frontend/src/components/landing/landingOffer.ts'),
  landingClosing: read('frontend/src/components/landing/ClosingCTASection.tsx'),
};

const stringLiterals = (source: string) =>
  [...source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '')
    .matchAll(/'([^'\\]*(?:\\.[^'\\]*)*)'|"([^"\\]*(?:\\.[^"\\]*)*)"|`([^`\\]*(?:\\.[^`\\]*)*)`/g)]
    .map((match) => match[1] ?? match[2] ?? match[3] ?? '');

const customerSourceFiles = [
  'frontend/src/pages',
  'frontend/src/components',
  'frontend/src/content',
].flatMap((directory) => readdirSync(resolve(process.cwd(), directory), { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && /\.(?:ts|tsx)$/.test(entry.name) && !entry.parentPath.includes('__tests__'))
  .map((entry) => resolve(entry.parentPath, entry.name)));

const customerCopy = customerSourceFiles
  .flatMap((path) => stringLiterals(readFileSync(path, 'utf8')))
  .join('\n');

describe('Private-only public product copy contract (#1254)', () => {
  it('uses the actual public origin and matching image format for share previews', () => {
    const html = read('frontend/index.html');
    expect(html).toContain('property="og:url" content="https://speaksharp-public.vercel.app"');
    expect(html).toContain('property="og:image" content="https://speaksharp-public.vercel.app/og-image.png"');
    expect(html).toContain('property="og:image:type" content="image/png"');
    const png = readFileSync(resolve(process.cwd(), 'frontend/public/og-image.png'));
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(png.readUInt32BE(16)).toBe(640);
    expect(png.readUInt32BE(20)).toBe(640);
  });

  it('locks the exact product truth on every customer surface', () => {
    // #1266 commercial model: ONE product, free for 30 days, then $10/month Pro. No permanent Free tier,
    // no $9.99, no feature-tiered Private, no invented fair-use numbers.
    expect(surfaces.signup).toContain('Free for 30 days — no card required');
    expect(surfaces.signup).toContain('continue for $10/month');
    expect(surfaces.signup).toContain('paid continuation ($10/month) opens when paid memberships are enabled');
    expect(surfaces.practice).toContain('See which points were detected — and what to retry');
    expect(surfaces.pricing).toContain('One product. Free for 30 days.');
    expect(surfaces.pricing).toContain('The complete Private Practice product is free for your first 30 days');
    expect(surfaces.pricing).toContain('$10');
    expect(surfaces.analytics).toContain('is free for 30 days, then $10/month to continue');
    expect(surfaces.legal).toContain('Every customer recording uses Private on-device transcription');
    // #1404: the control these sentences send users to is now named "Share Feedback". The copy is
    // locked to the CONTROL'S REAL NAME — telling a user to use a button that no longer exists is the
    // failure this contract exists to prevent, so the lock moves with the rename rather than pinning
    // a stale name.
    expect(surfaces.legal).toContain('After a newer transcript is successfully saved, the current retention process clears older transcript text and its recovery copy from the app database.');
    expect(surfaces.legal).toContain('Deleting your account also removes its restricted recovery copies from the app database.');
    expect(surfaces.legal).toContain('A fixed retention and deletion timeline for other retained records has not been published; use Share Feedback for a data-retention request.');
    expect(surfaces.legal).toContain('use Share Feedback for account, privacy, retention, or data questions');
    expect(surfaces.legal).toContain('Use Account to request account deletion.');
    expect(surfaces.legal).toContain('continued access is $10/month');
    expect(surfaces.legal).toContain('Paid continuation is $10/month, but checkout is not yet enabled');
    expect(surfaces.testerGuide).toContain('Every customer practice session uses Private transcription on your device');
    expect(surfaces.testerGuide).toContain('free for 30 days');
    expect(surfaces.testerGuide).toContain('$10/month');
  });

  // Privacy copy must match the code: audio is transcribed on-device and never uploaded, but a saved transcript is
  // stored in the user's account (Supabase) only with opt-in; separate coaching consent allows the configured AI service
  // to receive the saved transcript (get-ai-suggestions, MAX_TRANSCRIPT_CHARS = 8000). Product copy says "an AI service" so it survives
  // a provider change (2026-11-11); PO 2026-12-11 extended this to the Privacy Policy: it says "a third-party AI service"
  // and names no model or AI company.
  it('states where a saved transcript goes instead of implying it never leaves the device', () => {
    expect(surfaces.legal).toContain('The audio is never uploaded or saved.');
    expect(surfaces.legal).toContain('its measurements are stored with the session in your account');
    expect(surfaces.legal).toContain('Transcript text is saved only if you opt in to transcript saving.');
    expect(surfaces.legal).toContain('AI coaching is a separate opt-in and requires transcript saving');
    expect(surfaces.legal).toContain('Only the most recent saved transcript remains available in your session history.');
    expect(surfaces.legal).toContain('restricted recovery copy, not accessible in the app');
    expect(surfaces.legal).toContain('Sentry, and a third-party AI service for');
    expect(surfaces.legal).toContain('to the AI service to generate your review');
    expect(surfaces.legal).toContain('up to 8,000 characters');
    expect(surfaces.legal).toContain('For Focus Points sessions, this also includes your topic, points, and results.');
    expect(surfaces.legal).toContain('Your speech audio is never sent to the AI service.');
    expect(surfaces.legal).not.toMatch(/Gemini|Claude|Anthropic|Google/);
    expect(surfaces.faq).toContain('sent to an AI service to write your review');
    const landingPrivate = read('frontend/src/components/landing/PrivateRepeatSection.tsx');
    // Coaching is a choice, so the landing page never says every saved transcript is sent.
    expect(landingPrivate).toContain('Saved transcripts are stored in your account. If you turn on AI coaching, they are sent to an AI service.');
    expect(landingPrivate).not.toContain('sent to an AI service for coaching');
    // Only the exact protected Ops Health page names the provider; the Privacy Policy is checked above.
    // All other customer copy assertions still scan the Ops Health page.
    const opsHealthPage = resolve(process.cwd(), 'frontend/src/pages/OpsStatusPage.tsx');
    const productCopyOutsidePolicy = customerSourceFiles
      .filter((path) => !path.endsWith('LegalPage.tsx') && path !== opsHealthPage)
      .flatMap((path) => stringLiterals(readFileSync(path, 'utf8')))
      .join('\n');
    expect(productCopyOutsidePolicy).not.toMatch(/Gemini/);
    expect(landingPrivate).not.toMatch(/Gemini/);
    expect(landingPrivate).not.toMatch(/>\s*Never uploaded\s*</);
    expect(customerCopy).not.toMatch(/minimum text required|may be stored with saved session|no recording to leak|stays? Private on this device|private transcript on this device/i);
    expect(customerCopy).not.toMatch(/practice privately/i);
  });

  // #1470, in the shape PO + PM accepted for G17 (2026-09-19): the live hero pairs "Free for 30 days" with
  // "$10/month", and the closing band makes neither a trial claim nor a price claim — so no free-trial claim on the
  // homepage ships without its post-trial price. G17 supersedes #1470's closing-band copy requirement.
  it('#1470 / G17: the hero pairs the trial with its price; the closing band states neither', async () => {
    const { HERO_TERMS, CLOSING_VALUE } = await import('../../frontend/src/components/landing/landingOffer');
    const heroTerms = `${HERO_TERMS.lead}${HERO_TERMS.price}${HERO_TERMS.tail}`;
    expect(heroTerms).toBe('1st 30 days free, $10/month after.');
    expect(surfaces.landingOffer).toContain("lead: '1st 30 days free, '");
    expect(surfaces.landingOffer).toContain("price: '$10/month'");
    const closingCopy = [CLOSING_VALUE, ...stringLiterals(surfaces.landingClosing)].join('\n');
    expect(closingCopy).not.toMatch(/30[ -]day/i);
    expect(closingCopy).not.toContain('$10');
    expect(closingCopy).not.toMatch(/\bfree\b|\btrial\b/i);
  });

  it('forbids the retired customer propositions', () => {
    expect(customerCopy).not.toMatch(/Browser transcription|Cloud transcription|Private sample|Cloud · external server|Browser · on this device/i);
    expect(customerCopy).not.toMatch(/(?:choose|select|switch(?:es|ed|ing)? to|available (?:as|through)|offered (?:as|through))\s+(?:the\s+)?Cloud|Cloud\s+(?:choice|option|mode|offer|plan|availability)/i);
    expect(customerCopy).not.toMatch(/Pro adds private|upgrade (?:to Pro )?(?:for|when you want|to get) Private|Private (?:is|as) (?:a )?(?:Pro|paid)|Private transcription (?:is )?(?:a )?paid/i);
    expect(surfaces.legal).not.toMatch(/delete your account|account deletion (?:is|can|will)|newest[- ]two/i);
    // #1266 — the retired commercial framing must not reappear on any customer surface:
    expect(customerCopy).not.toMatch(/\$9\.99/); // the offer is $10/month, not $9.99
    expect(customerCopy).not.toMatch(/permanently free|free forever|permanent(?:ly)? free tier/i); // no permanent Free tier
    expect(customerCopy).not.toMatch(/Pro adds|adds deeper history|for every plan/i); // Pro is continuation, not extra features
    expect(customerCopy).not.toMatch(/2 hours\/day|50 hours\/month|1-hour Free|2-hour Pro|50-hour Pro|25-hour Free/i); // no invented fair-use numbers
  });

  it('keeps free-beta and paid-enrollment claims under the same runtime condition as checkout', () => {
    expect(surfaces.signup).toContain("const paymentsEnabled = arePaymentsEnabled()");
    expect(surfaces.pricing).toContain('const paymentsEnabled = arePaymentsEnabled()');
    expect(surfaces.legal).toContain('const paymentsEnabled = arePaymentsEnabled()');
    expect(surfaces.analytics).toContain('arePaymentsEnabled()');
  });
});
