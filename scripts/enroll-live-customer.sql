-- Lets ONE invited person pay with LIVE Stripe. The Product Owner runs it in the Supabase SQL editor, one person at a time.
-- Sign-up does not prove who owns an address, so run it only after that person wrote back FROM that address to say they
-- created the account. Replace the address below. It changes nothing unless every check passes.
DO $enroll$
DECLARE
  wanted text := 'REPLACE_WITH_THEIR_ADDRESS';
  person auth.users;
BEGIN
  IF (SELECT count(*) FROM auth.users WHERE lower(email)=lower(btrim(wanted)))<>1 THEN
    RAISE EXCEPTION 'not enrolled: no single account has that address'; END IF;
  SELECT * INTO person FROM auth.users WHERE lower(email)=lower(btrim(wanted)) FOR UPDATE;
  IF person.email_confirmed_at IS NULL THEN RAISE EXCEPTION 'not enrolled: the address is not confirmed'; END IF;
  -- The same test accounts that functions/_shared/billingAccount.ts refuses.
  IF EXISTS(SELECT 1 FROM jsonb_each(coalesce(person.raw_app_meta_data,'{}'::jsonb)) claim
      WHERE claim.key IN ('test_account','internal_tester','canary','canary_run','ct_run','rwt_evidence_run')
        AND claim.value NOT IN ('null'::jsonb,'false'::jsonb))
    OR btrim(person.email) ~* '^rwt-journey-|^soak-test[0-9]+@test[.]com$|@([^@]+[.])?(example[.](com|net|org)|example|test|invalid|localhost)$'
    THEN RAISE EXCEPTION 'not enrolled: this is a test account'; END IF;
  -- An older Stripe link may belong to TEST mode, so it is settled first.
  IF NOT EXISTS(SELECT 1 FROM public.user_profiles WHERE id=person.id AND stripe_customer_id IS NULL
      AND stripe_subscription_id IS NULL AND subscription_id IS NULL)
    THEN RAISE EXCEPTION 'not enrolled: the account has no profile, or already has a Stripe link'; END IF;
  UPDATE auth.users SET raw_app_meta_data=coalesce(raw_app_meta_data,'{}'::jsonb)||'{"live_customer":true}'::jsonb WHERE id=person.id;
END $enroll$;
