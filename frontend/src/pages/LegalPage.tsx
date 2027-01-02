import { Link } from 'react-router-dom';
import { arePaymentsEnabled } from '@/config/appRuntimeConfig';
import { legalSectionId } from './legalSectionId';

type LegalPageProps = {
  title: string;
  updated: string;
  sections: Array<{
    heading: string;
    body: string;
  }>;
};

const LegalPage = ({ title, updated, sections }: LegalPageProps) => {
  return (
    <div className="min-h-screen bg-background px-4 pb-16 pt-28">
      <article className="mx-auto max-w-3xl space-y-8">
        <header className="space-y-3">
          <Link to="/" className="text-sm font-semibold text-foreground hover:underline">
            SpeakSharp
          </Link>
          <div className="space-y-2">
            <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">{title}</h1>
            <p className="text-sm text-muted-foreground">Last updated: {updated}</p>
          </div>
          <Link to="/help" className="text-sm font-semibold underline underline-offset-4">Help with your account</Link>
        </header>
        <div className="space-y-7 text-sm leading-7 text-foreground/90">
          {sections.map((section) => (
            <section key={section.heading} id={legalSectionId(section.heading)} className="space-y-2 scroll-mt-28">
              <h2 className="text-lg font-semibold text-foreground">{section.heading}</h2>
              <p>{section.body}</p>
            </section>
          ))}
        </div>
      </article>
    </div>
  );
};

export const TermsPage = () => {
  const paymentsEnabled = arePaymentsEnabled();

  return (
    <LegalPage
    title="Terms of Service"
    updated="August 11, 2026"
    sections={[
      {
        heading: 'Use of SpeakSharp',
        body: 'SpeakSharp is a practice tool for speech transcription, coaching, analytics, and habit building. You are responsible for the content you record and for using the feedback as practice guidance rather than professional advice.',
      },
      {
        heading: 'Accounts and Access',
        body: paymentsEnabled
          ? 'SpeakSharp is one product: the complete Private Practice experience is free for your first 30 days, then $10/month to continue. Every customer recording uses Private on-device transcription; Private is never a paid add-on and there is no feature-limited tier.'
          : 'SpeakSharp is one product: the complete Private Practice experience is free for your first 30 days — no card required. Paid continuation is $10/month and opens when paid memberships are enabled. Every customer recording uses Private on-device transcription; Private is never a paid add-on and there is no feature-limited tier.',
      },
      {
        heading: 'Payments',
        body: paymentsEnabled
          ? 'The complete product is free for the first 30 days with no card required; after that, continued access is $10/month. The price and terms are shown before checkout, and cancellation, billing-management, and refund support are available through the paths described in the product. No card is collected until you explicitly upgrade.'
          : 'The complete product is free for the first 30 days with no card required. Paid continuation is $10/month, but checkout is not yet enabled; when it opens, the price, cancellation, and refund terms will be shown before any charge. No card is collected until you explicitly upgrade.',
      },
      {
        heading: 'Acceptable Use',
        body: 'Do not use SpeakSharp to record people without permission, upload unlawful content, interfere with the service, or bypass access controls, quotas, or entitlement checks.',
      },
      {
        heading: 'Changes',
        body: 'These terms may be updated as SpeakSharp moves through launch testing. Continued use after an update means you accept the revised terms.',
      },
    ]}
    />
  );
};

export const PrivacyPage = () => (
  <LegalPage
    title="Privacy Policy"
    updated="January 1, 2027"
    sections={[
      {
        heading: 'What We Process',
        body: 'SpeakSharp processes account details, usage limits, transcripts, session metrics, coaching results, and product analytics needed to run and improve the app.',
      },
      {
        heading: 'Transcription Modes',
        body: 'SpeakSharp uses Private on-device transcription for every customer practice session. After a one-time model setup, your speech audio is processed in memory on your device. The audio is never uploaded or saved. Transcription happens on your device, but the transcript it produces is not kept only on your device: see below.',
      },
      {
        heading: 'How Data Is Used',
        body: 'Session data is used to provide transcripts, coaching, progress, reports, reliability monitoring, and support. When you visit, we record the general kind of place you came from, such as search, LinkedIn, or email, and keep it with your account if you sign up, so we can see how people find SpeakSharp. We do not keep the page address or search words. When a session is saved, its measurements are stored with the session in your account. Transcript text is saved only if you opt in to transcript saving. AI coaching is a separate opt-in and requires transcript saving; coaching results are stored when produced. Only the most recent saved transcript remains available in your session history. After a newer transcript is successfully saved, the current retention process clears older transcript text and its recovery copy from the app database. Text from before this rule may remain in a restricted recovery copy, not accessible in the app, until processed or your account is deleted. Deleting your account also removes its restricted recovery copies from the app database. A fixed retention and deletion timeline for other retained records has not been published; use Share Feedback for a data-retention request. Non-content session metrics may remain for progress after a transcript and its coaching are removed. For Open Mic sessions with AI coaching, these include whether your main idea, support, and ending were rated clear, partly clear, or missing. They are deleted with the session.',
      },
      {
        heading: 'Service Providers',
        body: 'SpeakSharp uses providers such as Supabase, Stripe, PostHog, Sentry, and a third-party AI service for authentication and data storage, billing infrastructure, analytics, monitoring, and AI coaching. Speech audio is never sent to any of them. Saved transcripts are stored with Supabase. If you enable AI coaching, SpeakSharp sends up to 8,000 characters of your saved session’s transcript and your speaking measurements to the AI service to generate your review. For Open Mic sessions, the same request also rates how clearly your main idea, support, and ending come across, which counts toward your score. For Focus Points sessions, this also includes your topic, points, and results. Your speech audio is never sent to the AI service.',
      },
      {
        heading: 'Control',
        body: 'You can choose whether to practice and use Share Feedback for account, privacy, retention, or data questions. Use Account to request account deletion. If you add an email address for follow-up, it is stored with your message and removed if your account is deleted. There is no customer-facing transcription-mode selector; every customer practice session uses Private transcription.',
      },
    ]}
  />
);
