import React, { useRef, useState, FormEvent, ChangeEvent } from 'react';
import { APP_TAGLINE } from '@/config';
import { getSupabaseClient } from '@/lib/supabaseClient';
import { useAuthProvider } from '@/contexts/AuthProvider';
import { Link, useLocation } from 'react-router-dom';
import { PostAuthRedirect } from '@/components/practice/practiceRouting';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { arePaymentsEnabled } from '@/config/appRuntimeConfig';
import logger from '../lib/logger';
import { AuthProblem, AuthSuccess } from '@/components/auth/AuthProblem';
import { ACCOUNT_SERVICE_DOWN, AUTH_NO_CONNECTION, authOutage, EMAIL_NOT_CONFIRMED } from '@/lib/authOutage';
import { forgetAcquisition, signupMetadata } from '@/services/acquisition';
import { isNewPasswordTooShort, isWeakPasswordError, MIN_NEW_PASSWORD_LENGTH, PASSWORD_TOO_SHORT } from '@/lib/passwordPolicy';

// --- Types ---
type AuthView = 'sign_in' | 'sign_up' | 'forgot_password';
type SignupField = 'email' | 'password';
type FieldErrors = Partial<Record<SignupField, string>>;

const friendlyErrors: Record<string, string> = {
  'Invalid login credentials': 'The email or password you entered is incorrect.',
  'User already registered': 'An account with this email already exists. Please sign in.',
  'Email not confirmed': EMAIL_NOT_CONFIRMED,
  'email rate limit exceeded': 'Too many emails were requested. Wait a few minutes, then try again.',
  'Request rate limit reached': 'Too many attempts. Wait a few minutes, then try again.',
};

const mapError = (message: string, err?: unknown) => {
  const outage = authOutage(err);
  if (outage === 'no_connection') return AUTH_NO_CONNECTION;
  if (outage === 'service_down') return ACCOUNT_SERVICE_DOWN;
  try {
    // Handle JSON-formatted Supabase errors
    const parsed = JSON.parse(message);
    if (Object.prototype.hasOwnProperty.call(friendlyErrors, parsed.message)) return friendlyErrors[parsed.message];
  } catch (err) {
    // Not a JSON string, fall through to direct mapping.
    logger.debug({ err, message }, '[AuthPage] Supabase error message not JSON');
  }
  return Object.prototype.hasOwnProperty.call(friendlyErrors, message) ? friendlyErrors[message] : 'An unexpected error occurred.';
};

const isEmailFormatValid = (value: string): boolean => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());

/** What sign-up must refuse before sending anything. A blank field says what to enter, not that it is "not valid". */
function signupProblems(email: string, password: string): FieldErrors {
  const problems: FieldErrors = {};
  if (!email) problems.email = 'Enter your email';
  else if (!isEmailFormatValid(email)) problems.email = 'Email not valid';
  if (!password) problems.password = 'Enter a password';
  else if (isNewPasswordTooShort(password)) problems.password = PASSWORD_TOO_SHORT;
  return problems;
}

export default function AuthPage() {
  const { session, loading, setSession } = useAuthProvider();
  const location = useLocation();
  const fromLocation = (location.state as { from?: { pathname?: string; search?: string } } | null)?.from;
  // The post-auth destination is resolved by <PostAuthRedirect>: a safe deep-link wins, otherwise every
  // authenticated user lands on /practice. Routing never consults PostHog.

  // Determine initial view from URL path
  const getInitialView = (): AuthView => {
    if (location.pathname.includes('signup')) return 'sign_up';
    return 'sign_in';
  };

  const [view, setView] = useState<AuthView>(getInitialView());
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [inlineError, setInlineError] = useState<string | null>(null);
  // U04: each sign-up field carries its own problem, so a blank form names both at once.
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const paymentsEnabled = arePaymentsEnabled();

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setIsSubmitting(true);
    setError(null);
    setMessage(null);
    setInlineError(null);
    setFieldErrors({});
    logger.info({ view }, '[AuthPage] handleSubmit called');

    try {
      const supabase = getSupabaseClient();
      const normalizedEmail = email.trim();
      if (!supabase) {
        logger.error('[AuthPage CRITICAL] Supabase client is null/undefined!');
        throw new Error("Supabase client not available");
      }

      if (view === 'sign_up') {
        const problems = signupProblems(normalizedEmail, password);
        if (problems.email || problems.password) {
          setFieldErrors(problems);
          setIsSubmitting(false);
          // The first field to fix, so a keyboard or screen-reader user lands on it and hears why.
          (problems.email ? emailRef : passwordRef).current?.focus();
          return;
        }
      }

      let authResult;
      if (view === 'sign_in') {
        // Non-PII structured log only: never log the email address.
        logger.info({ event: 'sign_in', phase: 'attempt' }, '[AuthPage] sign-in attempt');
        authResult = await supabase.auth.signInWithPassword({ email, password });
      } else if (view === 'sign_up') {
        logger.info({ event: 'sign_up', phase: 'attempt' }, '[AuthPage] sign-up attempt');
        
        // The closed channel name travels with the account they are agreeing to create (Privacy Policy, How Data Is Used).
        const origin = signupMetadata();
        const { data: signUpData, error: signUpError } = await supabase.auth.signUp({
          email: normalizedEmail,
          password,
          ...(origin ? { options: { data: origin } } : {}),
        });

        if (signUpError) {
          logger.error({ err: signUpError }, '[AuthPage] Sign-up error');
          // Credentials failed — stay on page, show inline error (red bold)
          const weak = isWeakPasswordError(signUpError);
          if (weak) setFieldErrors({ password: 'Choose a stronger password. A longer one works best.' });
          else setInlineError(mapError(signUpError.message, signUpError));
          setIsSubmitting(false);
          return;
        }

        // Credentials succeeded. The backend provisions the free controlled-beta profile.
        setInlineError(null);
        forgetAcquisition();

        // Auto-confirmed sign-up already owns a session. When confirmation is required,
        // a successful sign-up has no session yet: use the confirmation message below.
        // Never start a second login in either case.
        authResult = { data: signUpData, error: null };
      } else { // forgot_password
        // Anti-enumeration: never reveal whether the account exists. The provider only emails a
        // registered, verified address; we ALWAYS show the same neutral response on success AND on
        // error, and never log the email or the reset token. The link lands on the in-app completion
        // route (/auth/reset) where the user sets a new password.
        logger.info('[AuthPage] Password reset requested');
        const { error: resetError } = await supabase.auth.resetPasswordForEmail(email, {
          redirectTo: `${window.location.origin}/auth/reset`,
        });
        if (resetError) {
          // Log the error class only (no email, no token); the UI response stays neutral regardless.
          logger.warn({ name: resetError.name }, '[AuthPage] Password reset request error (suppressed from UI)');
        }
        // A request that never left says nothing about the account, so it can be reported.
        if (authOutage(resetError) === 'no_connection') setError(AUTH_NO_CONNECTION);
        else setMessage("If an account exists for this email, we'll send reset instructions.");
        return;
      }

      if (authResult.error) {
        logger.error({ err: authResult.error }, '[AuthPage] Auth error returned by Supabase');
        throw authResult.error;
      }

      if (authResult.data.session) {
        logger.info({ userId: authResult.data.session.user?.id }, '[AuthPage] Session received');
        setSession(authResult.data.session);
      } else if (view === 'sign_up') {
        logger.info('[AuthPage] Sign-up successful, awaiting email confirmation');
        setMessage('Success! Please check your email for a confirmation link.');
      } else {
        // Non-PII structured log only: log the phase, not the auth payload (which can carry the user/email).
        logger.error({ event: 'sign_in', phase: 'no_session' }, '[AuthPage CRITICAL] No session returned from Supabase for sign-in!');
        throw new Error('No session returned from Supabase for sign-in.');
      }
    } catch (err: unknown) {
      logger.error({ err }, '[AuthPage] Fatal error during auth');
      let errorMessage = 'Unknown error';
      if (err instanceof Error) {
        errorMessage = err.message;
        logger.error({ err }, '[AuthPage] Error details');
      } else if (typeof err === 'object' && err !== null && 'message' in err) {
        errorMessage = (err as { message: string }).message;
      }
      setError(mapError(errorMessage, err));
    } finally {
      setIsSubmitting(false);
    }
  };

  if (loading) {
    return null;
  }

  if (session && !isSubmitting) {
    return <PostAuthRedirect from={fromLocation} />;
  }


  const handleViewChange = (newView: AuthView) => {
    setView(newView);
    setError(null);
    setMessage(null);
    setPassword('');
    setInlineError(null);
    setFieldErrors({});
  };

  const clearFieldError = (field: SignupField) => {
    if (fieldErrors[field]) setFieldErrors((current) => ({ ...current, [field]: undefined }));
  };
  const emailError = view === 'sign_up' ? fieldErrors.email : undefined;
  const passwordError = view === 'sign_up' ? fieldErrors.password : undefined;
  const signupError = (message: string | null | undefined, id: string) => view === 'sign_up' && message ? (
    <p id={id} data-testid="signup-inline-error" role="alert" className="text-destructive font-semibold text-sm">
      <AuthProblem message={message} />
    </p>
  ) : null;

  return (
    <div className="min-h-screen bg-background px-4 pb-16 pt-28">
      <div className="mx-auto flex w-full max-w-md flex-col items-center space-y-6">
        <h2 className="text-center text-2xl font-semibold text-foreground">{APP_TAGLINE}</h2>

        <Card className="w-full">
          <CardHeader className="space-y-1 text-center pb-8">
            <CardTitle className="text-2xl font-bold tracking-tight">
              {view === 'sign_in' && 'Welcome back'}
              {view === 'sign_up' && 'Create Account'}
              {view === 'forgot_password' && 'Reset password'}
            </CardTitle>
            <CardDescription className="text-base">
              {view === 'sign_in' && 'Enter your credentials to access your account'}
              {view === 'sign_up' && 'Practice with on-device transcription, get focused feedback, and improve one take at a time.'}
              {view === 'forgot_password' && "Enter your email address and we'll send you a reset link"}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={(e) => { void handleSubmit(e); }} data-testid={view === 'forgot_password' ? 'reset-password-form' : 'auth-form'} noValidate={view === 'sign_up'} className="space-y-4">
              <div className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="email">Email</Label>
                  <Input
                    ref={emailRef}
                    data-testid="email-input"
                    id="email"
                    type="email"
                    autoComplete="email"
                    placeholder="name@example.com"
                    value={email}
                    aria-invalid={Boolean(emailError)}
                    aria-describedby={emailError ? 'signup-email-error' : undefined}
                    onChange={(e: ChangeEvent<HTMLInputElement>) => { setEmail(e.target.value); clearFieldError('email'); }}
                    className="h-11"
                  />
                  {signupError(emailError, 'signup-email-error')}
                </div>
                {view !== 'forgot_password' && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <Label htmlFor="password">Password</Label>
                      {view === 'sign_in' && (
                        <Button
                          variant="link"
                          type="button"
                          onClick={() => handleViewChange('forgot_password')}
                          className="px-0 font-normal text-xs text-muted-foreground hover:text-signature-text h-auto"
                          data-testid="forgot-password-button"
                        >
                          Forgot Password? Reset
                        </Button>
                      )}
                    </div>
                    <Input
                      ref={passwordRef}
                      data-testid="password-input"
                      id="password"
                      type="password"
                      autoComplete={view === 'sign_up' ? 'new-password' : 'current-password'}
                      value={password}
                      aria-invalid={Boolean(passwordError)}
                      aria-describedby={view === 'sign_up' ? `signup-password-guidance${passwordError ? ' signup-password-error' : ''}` : undefined}
                      onChange={(e: ChangeEvent<HTMLInputElement>) => { setPassword(e.target.value); clearFieldError('password'); }}
                      className="h-11"
                    />
                    {view === 'sign_up' && <p id="signup-password-guidance" className="text-sm text-muted-foreground">Use at least {MIN_NEW_PASSWORD_LENGTH} characters. A few unrelated words work well.</p>}
                    {signupError(passwordError, 'signup-password-error')}
                  </div>
                )}

                {view === 'sign_up' && (
                  <div className="space-y-2 rounded-lg border border-primary/20 bg-primary/5 p-3">
                    <p className="text-sm font-semibold text-foreground">Free for 30 days — no card required</p>
                    <p className="text-xs font-medium leading-relaxed text-foreground/70">
                      {paymentsEnabled
                        ? 'The complete product is free for your first 30 days; continue for $10/month after that. Every session uses on-device Private transcription — no card required to start.'
                        : 'The complete product is free for your first 30 days — no card required. Every session uses on-device Private transcription; paid continuation ($10/month) opens when paid memberships are enabled.'}
                    </p>
                  </div>
                )}
                {signupError(inlineError, 'signup-form-error')}

                {error && (
                  <div role="alert" className="p-3 rounded-md bg-destructive/10 text-destructive text-sm font-medium animate-in fade-in-50" data-testid="auth-error-message">
                    <AuthProblem message={error} />
                  </div>
                )}

                {message && (
                  <div role="status" className="p-3 rounded-md bg-success/12 text-success border border-success/30 text-sm font-medium animate-in fade-in-50">
                    <AuthSuccess message={message} />
                  </div>
                )}

                <Button
                  data-testid={view === 'sign_up' ? 'sign-up-submit' : 'sign-in-submit'}
                  type="submit"
                  className="w-full h-11 text-base font-semibold"
                  disabled={isSubmitting}
                >
                  {isSubmitting ? (
                    <span className="flex items-center gap-2">
                      <span className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
                      {view === 'sign_in' ? 'Signing in...' : view === 'sign_up' ? 'Creating account...' : 'Sending link...'}
                    </span>
                  ) : (
                    view === 'sign_in' ? 'Sign In' : view === 'sign_up' ? 'Create Account' : 'Send Reset Link'
                  )}
                </Button>
              </div>
            </form>

            <div className="relative my-8">
              <div className="absolute inset-0 flex items-center">
                <span className="w-full border-t" />
              </div>
              <div className="relative flex justify-center text-xs uppercase">
                <span className="bg-card px-2 text-muted-foreground">Or</span>
              </div>
            </div>

            <div className="text-center space-y-4">
              {view === 'sign_in' ? (
                <div className="space-y-2">
                  <p className="text-sm text-muted-foreground">Don't have an account?</p>
                  <Button
                    variant="outline"
                    type="button"
                    onClick={() => handleViewChange('sign_up')}
                    className="w-full h-11 font-semibold border-primary/20 hover:bg-primary/5 hover:text-signature-text hover:border-primary/50 transition-colors"
                    data-testid="mode-toggle"
                  >
                    Create an account
                  </Button>
                </div>
              ) : (
                <div className="space-y-2">
                  <p className="text-sm text-muted-foreground">Already have an account?</p>
                  <Button
                    variant="ghost"
                    type="button"
                    onClick={() => handleViewChange('sign_in')}
                    className="w-full h-11 font-semibold hover:bg-secondary transition-colors"
                    data-testid="mode-toggle"
                  >
                    Sign in to your account
                  </Button>
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        <p className="text-center text-sm"><Link to="/help" className="font-semibold underline underline-offset-4">Need help creating an account?</Link></p>
        <p className="text-center text-sm text-muted-foreground px-8">
          {view === 'sign_up' ? 'By clicking “Create Account”' : view === 'sign_in' ? 'By clicking “Sign In”' : 'By continuing'}, you agree to our <Link to="/terms" className="underline underline-offset-4 hover:text-signature-text">Terms of Service</Link> and <Link to="/privacy" className="underline underline-offset-4 hover:text-signature-text">Privacy Policy</Link>.
        </p>
      </div>
    </div>
  );
}
