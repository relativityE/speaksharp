-- One admitted app instance per account, independently of the recording lease.
-- Install default OFF before deploying the matching client and Edge code.
-- Activation is a separately authorized, database-operator-only action.
BEGIN;

CREATE TABLE public.app_instance_rollout (
    singleton boolean PRIMARY KEY CHECK (singleton),
    enforced boolean NOT NULL
);
INSERT INTO public.app_instance_rollout VALUES (true, false);
ALTER TABLE public.app_instance_rollout ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.app_instance_rollout FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public._ss_app_instance_enforced()
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
    SELECT coalesce((SELECT enforced FROM public.app_instance_rollout WHERE singleton), true);
$$;

-- Share the transition lock with authenticated acquire. This closes the gap between
-- checking for a running legacy take and preventing a new legacy take from starting.
CREATE FUNCTION public.set_app_instance_enforcement(p_enforced boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    IF p_enforced IS NULL THEN RAISE EXCEPTION 'explicit enforcement state required'; END IF;
    PERFORM pg_catalog.pg_advisory_xact_lock(80341595, 2055);
    IF p_enforced AND NOT public._ss_app_instance_enforced() AND EXISTS (
        SELECT 1 FROM public.active_recording_lease
        WHERE state = 'recording' AND heartbeat_at > clock_timestamp() - interval '15 seconds'
    ) THEN
        RAISE EXCEPTION 'app_instance_rollout_recording_active' USING ERRCODE = '55000';
    END IF;
    UPDATE public.app_instance_rollout SET enforced = p_enforced WHERE singleton;
    IF NOT FOUND THEN
        -- Missing still enforces. An operator can explicitly restore the OFF row,
        -- but must not use a missing row to enable or skip the activation checks.
        IF p_enforced THEN RAISE EXCEPTION 'app_instance_rollout_missing'; END IF;
        INSERT INTO public.app_instance_rollout (singleton, enforced)
        VALUES (true, false)
        ON CONFLICT (singleton) DO UPDATE SET enforced = false;
    END IF;
END;
$$;

CREATE TABLE public.active_app_instance (
    user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    auth_session_id uuid NOT NULL,
    instance_id uuid NOT NULL,
    deadline timestamptz NOT NULL
);
ALTER TABLE public.active_app_instance ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.active_app_instance FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public._ss_app_auth_session()
RETURNS uuid LANGUAGE sql STABLE SET search_path = '' AS $$
    SELECT CASE WHEN (auth.jwt()->>'session_id') ~*
        '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN (auth.jwt()->>'session_id')::uuid END;
$$;

-- ON CONFLICT serializes two first opens, including when no lease existed yet.
-- A short connectivity loss does not reuse the recording lease's 15-second window.
-- A still-heartbeating recording also prevents an expired app lease from being replaced.
CREATE FUNCTION public.open_app_instance(p_instance_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    owner_id uuid := auth.uid();
    auth_id uuid := public._ss_app_auth_session();
    acquired uuid;
BEGIN
    IF p_instance_id IS NULL OR owner_id IS NULL OR auth_id IS NULL OR NOT EXISTS (
        SELECT 1 FROM auth.sessions WHERE id = auth_id AND user_id = owner_id
    ) THEN RETURN false; END IF;

    -- A NULL answer is the explicit compatibility phase, never a lease grant.
    IF NOT public._ss_app_instance_enforced() THEN RETURN NULL; END IF;

    INSERT INTO public.active_app_instance AS active (user_id, auth_session_id, instance_id, deadline)
    VALUES (owner_id, auth_id, p_instance_id, clock_timestamp() + interval '90 seconds')
    ON CONFLICT (user_id) DO UPDATE
    SET auth_session_id = EXCLUDED.auth_session_id, instance_id = EXCLUDED.instance_id,
        deadline = clock_timestamp() + interval '90 seconds'
    WHERE (active.instance_id = EXCLUDED.instance_id AND active.auth_session_id = EXCLUDED.auth_session_id)
       OR (active.deadline <= clock_timestamp() AND NOT EXISTS (
           SELECT 1 FROM public.active_recording_lease AS r
           WHERE r.user_id = owner_id AND r.state = 'recording'
             AND r.heartbeat_at > clock_timestamp() - interval '15 seconds'
       ))
    RETURNING instance_id INTO acquired;
    RETURN acquired IS NOT NULL;
END;
$$;

-- A background heartbeat can renew the same generation, never acquire its successor.
CREATE FUNCTION public.renew_app_instance(p_instance_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    IF NOT public._ss_app_instance_enforced() THEN RETURN NULL; END IF;
    UPDATE public.active_app_instance AS a SET deadline = clock_timestamp() + interval '90 seconds'
    WHERE a.user_id = auth.uid() AND a.auth_session_id = public._ss_app_auth_session()
      AND a.instance_id = p_instance_id
      AND EXISTS (SELECT 1 FROM auth.sessions AS s WHERE s.id = a.auth_session_id AND s.user_id = a.user_id);
    RETURN FOUND;
END;
$$;

CREATE FUNCTION public.close_app_instance(p_instance_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    DELETE FROM public.active_app_instance AS a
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

CREATE FUNCTION public._ss_app_instance_holds(p_instance_id uuid, p_lock boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE owner_id uuid := auth.uid(); auth_id uuid := public._ss_app_auth_session();
BEGIN
    IF auth_id IS NULL OR owner_id IS NULL OR p_instance_id IS NULL THEN RETURN false; END IF;
    IF p_lock THEN
        -- Keep admission stable until the product write commits.
        PERFORM 1 FROM public.active_app_instance AS a
        WHERE a.user_id = owner_id AND a.auth_session_id = auth_id AND a.instance_id = p_instance_id
        FOR SHARE;
        IF NOT FOUND THEN RETURN false; END IF;
    END IF;
    RETURN EXISTS (
        SELECT 1 FROM public.active_app_instance AS a JOIN auth.sessions AS s
          ON s.id = a.auth_session_id AND s.user_id = a.user_id
        WHERE a.user_id = owner_id AND a.auth_session_id = auth_id AND a.instance_id = p_instance_id
          AND a.deadline > clock_timestamp()
    );
END;
$$;

CREATE FUNCTION public.check_app_instance(p_instance_id uuid)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
    SELECT CASE WHEN public._ss_app_instance_enforced()
        THEN public._ss_app_instance_holds(p_instance_id, false) ELSE true END;
$$;

CREATE FUNCTION public._ss_app_instance_request_id()
RETURNS uuid LANGUAGE sql STABLE SET search_path = '' AS $$
    SELECT CASE WHEN v ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN v::uuid END
    FROM (SELECT nullif(current_setting('request.headers', true), '')::jsonb->>'x-speaksharp-app-instance' AS v) AS h;
$$;

-- Guard table writes also, so direct REST, alternate RPCs and old clients cannot
-- bypass the recording or save boundary. Existing RLS and definer checks remain in place.
-- Internal workers without a user JWT and service-role maintenance are unchanged.
CREATE FUNCTION public._ss_admitted_app_write()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    IF auth.role() = 'authenticated' THEN
        -- Legacy save/start RPCs may insert a recording lease directly instead of using the wrapped RPC.
        -- Take the shared transition lock even while OFF, before deciding whether this write may proceed.
        PERFORM pg_catalog.pg_advisory_xact_lock_shared(80341595, 2055);
        IF public._ss_app_instance_enforced() AND NOT public._ss_app_instance_holds(
            public._ss_app_instance_request_id(), true
        ) THEN
            RAISE EXCEPTION 'app_instance_not_admitted' USING ERRCODE = '42501';
        END IF;
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER ss_admitted_app_write BEFORE INSERT OR UPDATE OR DELETE ON public.sessions
    FOR EACH ROW EXECUTE FUNCTION public._ss_admitted_app_write();
CREATE TRIGGER ss_admitted_app_recording_write BEFORE INSERT OR UPDATE OR DELETE ON public.active_recording_lease
    FOR EACH ROW EXECUTE FUNCTION public._ss_admitted_app_write();

-- Keep the existing profile/billing/recording checks; refuse here before the engine
-- starts and never allow the old second-press takeover argument to displace a take.
ALTER FUNCTION public.acquire_recording_lease(uuid, text, boolean) RENAME TO _ss_acquire_recording_lease_before_app_instance;
REVOKE ALL ON FUNCTION public._ss_acquire_recording_lease_before_app_instance(uuid, text, boolean)
    FROM PUBLIC, anon, authenticated, service_role;
CREATE FUNCTION public.acquire_recording_lease(p_lease_id uuid, p_holder_label text DEFAULT NULL, p_force boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    PERFORM pg_catalog.pg_advisory_xact_lock_shared(80341595, 2055);
    IF NOT public._ss_app_instance_enforced() THEN
        RETURN public._ss_acquire_recording_lease_before_app_instance(p_lease_id, p_holder_label, p_force);
    END IF;
    IF NOT public._ss_app_instance_holds(public._ss_app_instance_request_id(), true) THEN
        RETURN jsonb_build_object('acquired', false, 'reason', 'app_instance_not_admitted');
    END IF;
    RETURN public._ss_acquire_recording_lease_before_app_instance(p_lease_id, p_holder_label, false);
END;
$$;

REVOKE ALL ON FUNCTION public.set_app_instance_enforcement(boolean), public._ss_app_instance_enforced()
    FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._ss_app_auth_session(), public._ss_app_instance_request_id(),
    public._ss_app_instance_holds(uuid, boolean), public._ss_admitted_app_write()
    FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.open_app_instance(uuid), public.close_app_instance(uuid),
    public.check_app_instance(uuid), public.renew_app_instance(uuid), public.acquire_recording_lease(uuid, text, boolean)
    FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.open_app_instance(uuid), public.close_app_instance(uuid),
    public.check_app_instance(uuid), public.renew_app_instance(uuid), public.acquire_recording_lease(uuid, text, boolean) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
