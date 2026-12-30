import { CircleAlert, CircleCheck, CloudOff, MailCheck, WifiOff, type LucideIcon } from 'lucide-react';
import { ACCOUNT_SERVICE_DOWN, AUTH_NO_CONNECTION, EMAIL_NOT_CONFIRMED, SIGN_IN_DOWN } from '@/lib/authOutage';

const ICONS = new Map<string, LucideIcon>([
  [AUTH_NO_CONNECTION, WifiOff],
  [SIGN_IN_DOWN, CloudOff],
  [ACCOUNT_SERVICE_DOWN, CloudOff],
  [EMAIL_NOT_CONFIRMED, MailCheck],
]);

/** Status is an icon, a color and a short label together; never color alone. */
export function AuthSuccess({ message }: { message: string }) {
  return (
    <span className="flex items-center gap-2.5 text-left">
      <CircleCheck className="h-5 w-5 shrink-0" aria-hidden="true" />
      <span>{message}</span>
    </span>
  );
}

/** PO 2026-12-30: a picture before the words, so what went wrong is clear at a glance. The words still say it to a screen reader. */
export function AuthProblem({ message }: { message: string }) {
  const Icon = ICONS.get(message) ?? CircleAlert;
  return (
    <span className="flex items-center gap-2.5">
      <Icon className="h-5 w-5 shrink-0" aria-hidden="true" />
      <span>{message}</span>
    </span>
  );
}
