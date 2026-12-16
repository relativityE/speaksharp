-- Feedback-fence open: lock the exact Auth owner row before inserting.
-- Before: the run-owned check was a plain read with no lock, and rwt_feedback_fences has no FK to auth.users. An open that
-- raced an in-flight account delete read the pre-delete row version and committed a fence whose owner no longer exists.
-- Now: FOR KEY SHARE on the owner row. An open that arrives during a delete waits, then re-reads; the row is gone, so it is
-- refused. A delete that arrives after the open waits for the open to commit, then sees the fence. Opens for other owners
-- take a different row lock and do not wait. Body, signature, errors and grants are otherwise unchanged
-- (CREATE OR REPLACE keeps the existing EXECUTE grants).
CREATE OR REPLACE FUNCTION public.open_rwt_feedback_fence_v1(p_owner uuid, p_binding jsonb, p_case text, p_key_cap integer)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_run_key text;
BEGIN
  IF p_owner IS NULL OR p_binding IS NULL OR jsonb_typeof(p_binding) <> 'object'
     OR p_binding->>'role' IS DISTINCT FROM 'rwt-journey'
     OR (p_binding->>'runId') !~ '^[1-9][0-9]{0,19}$' OR (p_binding->>'runAttempt') !~ '^[1-9][0-9]{0,3}$' THEN
    RAISE EXCEPTION 'rwt feedback fence: invalid binding' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM auth.users u WHERE u.id = p_owner AND u.raw_app_meta_data->'ct_run' = p_binding FOR KEY SHARE OF u;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'rwt feedback fence: account is not run-owned by this binding' USING ERRCODE = '42501';
  END IF;
  v_run_key := (p_binding->>'runId') || '-' || (p_binding->>'runAttempt') || '-' || p_case;
  INSERT INTO public.rwt_feedback_fences(run_key, owner_uid, case_id, run_binding, key_cap)
  VALUES (v_run_key, p_owner, p_case, p_binding, p_key_cap);
  RETURN v_run_key;
END $$;
