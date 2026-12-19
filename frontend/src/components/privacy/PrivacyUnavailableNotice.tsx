/**
 * Shown wherever the signed-in owner's privacy choices matter and could not be read, after the automatic retries. It
 * says what is off, never that the person chose it, and "Try again" only re-reads: it records nothing.
 */
import React, { useState } from 'react';
import { Button } from '@/components/ui/button';
import { loadPracticePrivacy, usePracticePrivacyStore } from '@/services/practicePrivacy';
import { PRIVACY_UNAVAILABLE_COPY } from './privacyCopy';

export const PrivacyUnavailableNotice: React.FC<{ className?: string }> = ({ className = '' }) => {
  const ownerId = usePracticePrivacyStore((state) => state.ownerId);
  const unavailable = usePracticePrivacyStore((state) => state.status === 'unavailable');
  const [retrying, setRetrying] = useState(false);

  // Kept mounted through the retry, so the person sees it working and a keyboard user keeps their place.
  if (!ownerId || (!unavailable && !retrying)) return null;

  const retry = async () => {
    if (retrying) return;
    setRetrying(true);
    await loadPracticePrivacy(ownerId);
    setRetrying(false);
  };

  return (
    <div
      role="alert"
      data-testid="privacy-unavailable"
      className={`flex flex-col gap-3 rounded-md border border-neutral-border bg-neutral-band p-3 text-sm sm:flex-row sm:items-center sm:justify-between ${className}`}
    >
      <p className="font-medium text-foreground/80">{PRIVACY_UNAVAILABLE_COPY.notice}</p>
      <Button type="button" variant="outline" size="sm" className="shrink-0" aria-disabled={retrying || undefined}
        onClick={() => { void retry(); }} data-testid="privacy-unavailable-retry">
        {retrying ? PRIVACY_UNAVAILABLE_COPY.retrying : PRIVACY_UNAVAILABLE_COPY.retry}
      </Button>
    </div>
  );
};

export default PrivacyUnavailableNotice;
