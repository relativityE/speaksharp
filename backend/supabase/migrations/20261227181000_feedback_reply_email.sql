-- Share Feedback: an optional address the sender asks us to reply to. NULL means they left the box empty.
-- The report outlives its account with the user link cleared, so the address is cleared by that same update: a retained
-- report never keeps a deleted person's email. The existing ownership trigger already runs on every user_id change.
ALTER TABLE public.user_issue_reports ADD COLUMN reply_email text
  CONSTRAINT user_issue_reports_reply_email_safe
  CHECK (reply_email IS NULL OR (length(reply_email) <= 254 AND reply_email ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$'));
COMMENT ON COLUMN public.user_issue_reports.reply_email IS
  'Optional reply address typed by the sender. Cleared when the account link is cleared. Never sent to analytics.';

CREATE OR REPLACE FUNCTION public.enforce_report_session_ownership()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.user_id IS NULL THEN
    NEW.reply_email := NULL;
  END IF;
  IF NEW.session_id IS NOT NULL THEN
    -- Coerce to NULL unless the session exists AND is owned by the same account as the report.
    IF NEW.user_id IS NULL
       OR NOT EXISTS (
         SELECT 1
         FROM public.sessions s
         WHERE s.id = NEW.session_id
           AND s.user_id = NEW.user_id
       )
    THEN
      NEW.session_id := NULL;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
