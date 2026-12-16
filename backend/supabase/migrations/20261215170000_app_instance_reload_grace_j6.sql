-- J6 (nightly 49570277411, served 2db1d175): a full load of the admitted tab (reload, typed URL) sent its pagehide
-- close_app_instance, which DELETES the slot. A device that was refused and is waiting (#2119) re-asks every 15 s; when
-- that ask landed between the old document's close and the same tab's new document's open, the device was admitted and
-- the tab the person is using was refused. #2207's same-tab note could not recover it: its close and open were two RPCs.
--
-- 1. release_app_instance (pagehide): keeps the slot, marks exactly this instance released, and shortens its deadline to
--    at most 10 s. Other login sessions get in only once that deadline passes (open_app_instance's existing rule), so a
--    real tab close still frees the account within about 10 s.
-- 2. handoff_app_instance (the same tab's successor, from #2207's departure note): ONE statement moves the slot from the
--    exact released predecessor to the successor, for the same user and the same login session only. There is no moment
--    in which the slot is free, so a waiting device cannot be admitted in between.
-- A live recording keeps its full slot and cannot be released or handed off, exactly as close_app_instance refuses it.
-- Explicit sign-out keeps the immediate close. Open and close are unchanged. Renew still applies only to its
-- exact, live login session and generation, and cannot extend a generation marked released by pagehide.
BEGIN;

ALTER TABLE public.active_app_instance ADD COLUMN released_instance_id uuid;

CREATE FUNCTION public.release_app_instance(p_instance_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    UPDATE public.active_app_instance AS a
    SET deadline = LEAST(a.deadline, clock_timestamp() + interval '10 seconds'),
        released_instance_id = a.instance_id
    WHERE a.user_id = auth.uid() AND a.auth_session_id = public._ss_app_auth_session()
      AND a.instance_id = p_instance_id
      AND NOT EXISTS (
          SELECT 1 FROM public.active_recording_lease AS r
          WHERE r.user_id = a.user_id AND r.state = 'recording'
            AND r.heartbeat_at > clock_timestamp() - interval '15 seconds'
      );
    RETURN FOUND;
END;
$$;

CREATE FUNCTION public.handoff_app_instance(p_from_instance_id uuid, p_to_instance_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    owner_id uuid := auth.uid();
    auth_id uuid := public._ss_app_auth_session();
BEGIN
    IF p_from_instance_id IS NULL OR p_to_instance_id IS NULL OR p_from_instance_id = p_to_instance_id
        OR owner_id IS NULL OR auth_id IS NULL
        OR NOT EXISTS (SELECT 1 FROM auth.sessions WHERE id = auth_id AND user_id = owner_id) THEN
        RETURN false;
    END IF;
    UPDATE public.active_app_instance AS a
    SET instance_id = p_to_instance_id, deadline = clock_timestamp() + interval '90 seconds', released_instance_id = NULL
    WHERE a.user_id = owner_id AND a.auth_session_id = auth_id
      AND a.instance_id = p_from_instance_id AND a.released_instance_id = p_from_instance_id
      AND NOT EXISTS (
          SELECT 1 FROM public.active_recording_lease AS r
          WHERE r.user_id = a.user_id AND r.state = 'recording'
            AND r.heartbeat_at > clock_timestamp() - interval '15 seconds'
      );
    RETURN FOUND;
END;
$$;

-- Row-level serialization makes this check authoritative even for a heartbeat already in flight at release.
CREATE OR REPLACE FUNCTION public.renew_app_instance(p_instance_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    IF NOT public._ss_app_instance_enforced() THEN RETURN NULL; END IF;
    UPDATE public.active_app_instance AS a SET deadline = clock_timestamp() + interval '90 seconds'
    WHERE a.user_id = auth.uid() AND a.auth_session_id = public._ss_app_auth_session()
      AND a.instance_id = p_instance_id
      AND a.released_instance_id IS DISTINCT FROM a.instance_id
      AND EXISTS (SELECT 1 FROM auth.sessions AS s WHERE s.id = a.auth_session_id AND s.user_id = a.user_id);
    RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.release_app_instance(uuid), public.handoff_app_instance(uuid, uuid)
    FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.release_app_instance(uuid), public.handoff_app_instance(uuid, uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
