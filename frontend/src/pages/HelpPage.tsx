import { Link } from 'react-router-dom';
import { SPEECH_MODEL_DOWNLOAD_MB, FOCUS_MEANING_DOWNLOAD_MB } from '@/lib/localModelDownloadSize';

/** Public recovery guidance, independent of a signed-in account. The inline FAQ remains available in the header. */
export default function HelpPage() {
    return (
        <div className="mx-auto max-w-3xl space-y-8 px-5 pb-16 pt-28" data-testid="public-help-page">
            <header className="space-y-2">
                <h1 className="text-3xl font-bold tracking-tight text-foreground">Help with SpeakSharp</h1>
                <p>SpeakSharp helps you refine your message, measure your progress from session to session, and speak with confidence.</p>
                <p className="text-neutral-secondary">You can read this page without signing in.</p>
            </header>
            <section className="space-y-2" aria-labelledby="help-sign-in">
                <h2 id="help-sign-in" className="text-xl font-bold text-foreground">Can't sign in?</h2>
                <p>Enter the email you used to create your account on the sign-in page. Choose Forgot Password? Reset, or Send sign-in link. Check your inbox and spam folder for the message, then follow its link.</p>
                <p>If you just created an account and were asked to confirm your email, open that confirmation message before signing in.</p>
                <Link className="inline-block font-semibold underline underline-offset-4" to="/auth/signin">Go to sign in</Link>
                <p>New to SpeakSharp? <Link className="font-semibold underline underline-offset-4" to="/auth/signup">Create an account</Link>.</p>
            </section>
            <section className="space-y-2" aria-labelledby="help-recording">
                <h2 id="help-recording" className="text-xl font-bold text-foreground">Recording and setup</h2>
                <p>Allow microphone access in your browser. Your first recording needs a one-time local speech-model download (about {SPEECH_MODEL_DOWNLOAD_MB} MB of model files). Focus Points also downloads a local meaning model (about {FOCUS_MEANING_DOWNLOAD_MB} MB). Supporting runtime files and browser caching affect the actual download. If setup is interrupted, retry with a stable connection and enough device storage.</p>
                <p>The FAQ in the header explains practice, feedback and saved results.</p>
            </section>
            <section className="space-y-2" aria-labelledby="help-account">
                <h2 id="help-account" className="text-xl font-bold text-foreground">Account, billing and privacy</h2>
                <p>When signed in, use Account to manage your membership or request account deletion. Use Share Feedback for questions about the app or your account.</p>
                <div className="flex flex-wrap gap-4">
                    <Link className="font-semibold underline underline-offset-4" to="/account/delete">Account deletion</Link>
                    <Link className="font-semibold underline underline-offset-4" to="/privacy">Privacy Policy</Link>
                    <Link className="font-semibold underline underline-offset-4" to="/terms">Terms of Service</Link>
                </div>
            </section>
        </div>
    );
}
