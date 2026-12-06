-- A program's cash price for its usual stay: 1 week, 2 weeks, 30, 60 or 90
-- days (Matt, 2026-12-06). A hard 90-day program lists "$45,000 for 90 days"
-- instead of looking three times dearer than a 30-day one; sober living rent
-- and IOP fees can be listed by the week.
--
-- stay_cost is the price as entered and stay_days the stay it covers. Both or
-- neither. monthly_cost stays what everything else already reads (ranking,
-- budgets, family cost estimates, older app builds): the 30-day equivalent,
-- kept in step by trigger. A monthly_cost written by itself (an older app,
-- or a copy by field name) is a 30-day price and clears the stay; a new
-- workspace copy, or the listing's own sync, writing the linked listing's
-- monthly cost takes the listing's stay with it.
BEGIN;

ALTER TABLE public.global_partners
  ADD COLUMN stay_cost integer CHECK (stay_cost IS NULL OR stay_cost BETWEEN 1 AND 10000000),
  ADD COLUMN stay_days smallint CHECK (stay_days IS NULL OR stay_days IN (7, 14, 30, 60, 90)),
  ADD CONSTRAINT global_partners_stay_price_pair CHECK ((stay_cost IS NULL) = (stay_days IS NULL));
ALTER TABLE public.partners
  ADD COLUMN stay_cost integer CHECK (stay_cost IS NULL OR stay_cost BETWEEN 1 AND 10000000),
  ADD COLUMN stay_days smallint CHECK (stay_days IS NULL OR stay_days IN (7, 14, 30, 60, 90)),
  ADD CONSTRAINT partners_stay_price_pair CHECK ((stay_cost IS NULL) = (stay_days IS NULL));

-- Programs edit their own listing from the portal (column grants).
GRANT UPDATE (stay_cost, stay_days) ON public.global_partners TO authenticated;

-- ─── 1. The 30-day equivalent follows the stay price ─────────────────────────
CREATE OR REPLACE FUNCTION public.stay_price_monthly(p_cost integer, p_days integer)
RETURNS integer
LANGUAGE sql IMMUTABLE
AS $$ SELECT round(p_cost::numeric * 30 / p_days)::integer $$;

CREATE OR REPLACE FUNCTION public.global_partners_stay_price()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.monthly_cost IS DISTINCT FROM OLD.monthly_cost
     AND NEW.stay_cost IS NOT DISTINCT FROM OLD.stay_cost AND NEW.stay_days IS NOT DISTINCT FROM OLD.stay_days THEN
    NEW.stay_cost := NULL;
    NEW.stay_days := NULL;
  END IF;
  IF NEW.stay_cost IS NOT NULL AND NEW.stay_days IS NOT NULL THEN
    -- Values the CHECKs refuse are left for them to refuse (23514).
    IF NEW.stay_days IN (7, 14, 30, 60, 90) AND NEW.stay_cost BETWEEN 1 AND 10000000 THEN
      IF NEW.stay_days = 30 THEN
        -- A 30-day price is the monthly cost, with no stay.
        NEW.monthly_cost := NEW.stay_cost;
        NEW.stay_cost := NULL;
        NEW.stay_days := NULL;
      ELSE
        NEW.monthly_cost := public.stay_price_monthly(NEW.stay_cost, NEW.stay_days);
      END IF;
    END IF;
  ELSE
    NEW.stay_cost := NULL;
    NEW.stay_days := NULL;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public.global_partners_stay_price() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER global_partners_stay_price BEFORE INSERT OR UPDATE ON public.global_partners
  FOR EACH ROW EXECUTE FUNCTION public.global_partners_stay_price();

-- SECURITY DEFINER only to read the linked listing's stay (it may be pending).
CREATE OR REPLACE FUNCTION public.partners_stay_price()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cost integer;
  v_days smallint;
BEGIN
  IF (TG_OP = 'UPDATE' AND NEW.monthly_cost IS DISTINCT FROM OLD.monthly_cost
      AND NEW.stay_cost IS NOT DISTINCT FROM OLD.stay_cost AND NEW.stay_days IS NOT DISTINCT FROM OLD.stay_days)
     OR (TG_OP = 'INSERT' AND (NEW.stay_cost IS NULL OR NEW.stay_days IS NULL)) THEN
    -- Only a new copy, or the listing's own sync, takes the listing's stay.
    IF NEW.global_partner_id IS NOT NULL AND NEW.monthly_cost > 0
       AND (TG_OP = 'INSERT' OR current_setting('referralfit.syncing', true) = 'on') THEN
      SELECT g.stay_cost, g.stay_days INTO v_cost, v_days
        FROM public.global_partners g
       WHERE g.id = NEW.global_partner_id AND g.monthly_cost = NEW.monthly_cost;
    END IF;
    NEW.stay_cost := v_cost;
    NEW.stay_days := v_days;
  END IF;
  IF NEW.stay_cost IS NOT NULL AND NEW.stay_days IS NOT NULL THEN
    -- Values the CHECKs refuse are left for them to refuse (23514).
    IF NEW.stay_days IN (7, 14, 30, 60, 90) AND NEW.stay_cost BETWEEN 1 AND 10000000 THEN
      IF NEW.stay_days = 30 THEN
        -- A 30-day price is the monthly cost, with no stay.
        NEW.monthly_cost := NEW.stay_cost;
        NEW.stay_cost := NULL;
        NEW.stay_days := NULL;
      ELSE
        NEW.monthly_cost := public.stay_price_monthly(NEW.stay_cost, NEW.stay_days);
      END IF;
    END IF;
  ELSE
    NEW.stay_cost := NULL;
    NEW.stay_days := NULL;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public.partners_stay_price() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER partners_stay_price BEFORE INSERT OR UPDATE ON public.partners
  FOR EACH ROW EXECUTE FUNCTION public.partners_stay_price();

-- ─── 2. Sync between a listing and the workspaces' copies ────────────────────
-- The stay rides with monthly_cost: one field for overrides, sync and seeds.

-- A listing's stay reaches every copy that has not overridden its cost
-- (propagate_global_partner_changes carries monthly_cost; a stay change can
-- leave monthly_cost as it was).
CREATE OR REPLACE FUNCTION public.propagate_global_partner_stay()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_prev text := coalesce(current_setting('referralfit.syncing', true), '');
BEGIN
  IF NEW.stay_cost IS NOT DISTINCT FROM OLD.stay_cost AND NEW.stay_days IS NOT DISTINCT FROM OLD.stay_days THEN
    RETURN NEW;
  END IF;
  PERFORM set_config('referralfit.syncing', 'on', true);
  UPDATE public.partners
     SET stay_cost = NEW.stay_cost, stay_days = NEW.stay_days, monthly_cost = NEW.monthly_cost,
         global_synced_at = now()
   WHERE global_partner_id = NEW.id
     AND NOT ('monthly_cost' = ANY (local_overrides))
     AND (stay_cost IS DISTINCT FROM NEW.stay_cost OR stay_days IS DISTINCT FROM NEW.stay_days);
  PERFORM set_config('referralfit.syncing', v_prev, true);
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public.propagate_global_partner_stay() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER global_partners_propagate_stay AFTER UPDATE OF stay_cost, stay_days ON public.global_partners
  FOR EACH ROW EXECUTE FUNCTION public.propagate_global_partner_stay();

-- A workspace that changes a linked copy's stay has overridden its cost
-- (as track_partner_local_overrides does for monthly_cost).
CREATE OR REPLACE FUNCTION public.track_partner_stay_override()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  IF NEW.global_partner_id IS NULL
     OR current_setting('referralfit.syncing', true) = 'on'
     OR (public.org_is_platform_seed(NEW.org_id) AND NOT public.global_listing_is_claimed(NEW.global_partner_id))
     OR (NEW.stay_cost IS NOT DISTINCT FROM OLD.stay_cost AND NEW.stay_days IS NOT DISTINCT FROM OLD.stay_days)
     OR 'monthly_cost' = ANY (NEW.local_overrides) THEN
    RETURN NEW;
  END IF;
  NEW.local_overrides := array_append(NEW.local_overrides, 'monthly_cost');
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public.track_partner_stay_override() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER partners_track_stay_override BEFORE UPDATE OF stay_cost, stay_days ON public.partners
  FOR EACH ROW EXECUTE FUNCTION public.track_partner_stay_override();

-- The platform seed's partners publish their stay too (partners_seed_publish
-- watches the synced fields, and a stay change can leave monthly_cost alone).
CREATE OR REPLACE FUNCTION public.partners_seed_publish_stay()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- A new monthly_cost is pushed by partners_seed_publish, stay and all.
  IF NOT public.org_is_platform_seed(NEW.org_id)
     OR (NEW.stay_cost IS NOT DISTINCT FROM OLD.stay_cost AND NEW.stay_days IS NOT DISTINCT FROM OLD.stay_days)
     OR NEW.monthly_cost IS DISTINCT FROM OLD.monthly_cost THEN
    RETURN NULL;
  END IF;
  BEGIN
    IF NEW.global_partner_id IS NULL THEN
      PERFORM public.publish_partner_to_global(NEW.id);
      RETURN NULL;
    END IF;
    PERFORM public.push_seed_partner_fields(NEW, ARRAY['monthly_cost']);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'seed directory stay publish skipped for partner % (%): %', NEW.id, SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION public.partners_seed_publish_stay() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER partners_seed_publish_stay AFTER UPDATE OF stay_cost, stay_days ON public.partners
  FOR EACH ROW
  WHEN (current_setting('referralfit.syncing', true) IS DISTINCT FROM 'on')
  EXECUTE FUNCTION public.partners_seed_publish_stay();


-- The seed's cost push carries its stay.
CREATE OR REPLACE FUNCTION public.push_seed_partner_fields(p_partner public.partners, p_fields text[])
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_field text;
  v_sets text[] := '{}';
  v_prev text := coalesce(current_setting('referralfit.syncing', true), '');
  v_prev_pub text := coalesce(current_setting('referralfit.seed_publish', true), '');
BEGIN
  IF p_partner.global_partner_id IS NULL
     OR public.global_listing_is_claimed(p_partner.global_partner_id) THEN
    RETURN;
  END IF;
  FOREACH v_field IN ARRAY p_fields LOOP
    IF NOT (v_field = ANY (public.seed_partner_pushed_fields())) THEN
      CONTINUE;
    END IF;
    v_sets := array_append(v_sets, CASE v_field
      WHEN 'name'         THEN 'name = left(($1).name, 200)'
      WHEN 'organization' THEN 'organization = left(($1).organization, 200)'
      WHEN 'monthly_cost' THEN 'monthly_cost = ($1).monthly_cost, stay_cost = ($1).stay_cost, stay_days = ($1).stay_days'
      ELSE format('%I = ($1).%I', v_field, v_field)
    END);
  END LOOP;
  IF array_length(v_sets, 1) IS NULL THEN
    RETURN;
  END IF;

  PERFORM set_config('referralfit.syncing', 'on', true);
  PERFORM set_config('referralfit.seed_publish', 'on', true);
  EXECUTE format('UPDATE public.global_partners SET %s WHERE id = $2', array_to_string(v_sets, ', '))
    USING p_partner, p_partner.global_partner_id;
  PERFORM set_config('referralfit.seed_publish', v_prev_pub, true);
  PERFORM set_config('referralfit.syncing', v_prev, true);
END
$$;

-- Re-adopting the listing's cost takes its stay too.
CREATE OR REPLACE FUNCTION public.clear_partner_override(p_partner_id uuid, p_field text)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_partner public.partners%ROWTYPE;
  v_listing public.global_partners%ROWTYPE;
  v_prev text := coalesce(current_setting('referralfit.syncing', true), '');
BEGIN
  IF NOT (p_field = ANY (public.global_partner_synced_fields())) THEN
    RAISE EXCEPTION 'Unknown synced field' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_partner FROM public.partners WHERE id = p_partner_id AND org_id = public.current_org_id();
  IF NOT FOUND OR v_partner.global_partner_id IS NULL THEN
    RAISE EXCEPTION 'Linked partner not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO v_listing FROM public.global_partners WHERE id = v_partner.global_partner_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Directory listing not found' USING ERRCODE = 'P0002';
  END IF;

  PERFORM set_config('referralfit.syncing', 'on', true);
  EXECUTE format(
    'UPDATE public.partners SET %I = ($1).%I, local_overrides = array_remove(local_overrides, $2), global_synced_at = now() WHERE id = $3',
    p_field, CASE WHEN p_field = 'note' THEN 'description' ELSE p_field END
  ) USING v_listing, p_field, p_partner_id;
  IF p_field = 'monthly_cost' THEN
    UPDATE public.partners
       SET stay_cost = v_listing.stay_cost, stay_days = v_listing.stay_days, monthly_cost = v_listing.monthly_cost
     WHERE id = p_partner_id;
  END IF;
  PERFORM set_config('referralfit.syncing', v_prev, true);
END
$$;

-- A new listing from a partner keeps its stay.
CREATE OR REPLACE FUNCTION public.publish_partner_to_global(p_partner_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_partner public.partners%ROWTYPE;
  v_phone text;
  v_domain text;
  v_existing uuid;
  v_new uuid;
  v_prev text := coalesce(current_setting('referralfit.syncing', true), '');
BEGIN
  SELECT * INTO v_partner FROM public.partners WHERE id = p_partner_id;
  IF NOT FOUND
     OR NOT public.org_is_platform_seed(v_partner.org_id)
     OR NOT public.partner_is_directory_program(v_partner.types)
     OR length(btrim(coalesce(v_partner.name, ''))) = 0 THEN
    RETURN NULL;
  END IF;

  IF v_partner.global_partner_id IS NOT NULL THEN
    PERFORM public.activate_global_listing(v_partner.global_partner_id);
    RETURN v_partner.global_partner_id;
  END IF;

  v_phone := public.directory_phone_digits(v_partner.phone);
  v_domain := public.directory_website_domain(v_partner.website);

  SELECT id INTO v_existing FROM public.global_partners
   WHERE status <> 'archived'
     AND ((v_domain <> '' AND website_domain = v_domain) OR (v_phone <> '' AND phone_digits = v_phone))
   ORDER BY (status = 'active') DESC, created_at
   LIMIT 1;

  IF v_existing IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM public.partners
       WHERE org_id = v_partner.org_id AND global_partner_id = v_existing AND id <> p_partner_id
    ) THEN
      RETURN NULL;
    END IF;

    PERFORM public.activate_global_listing(v_existing);
    PERFORM set_config('referralfit.syncing', 'on', true);
    UPDATE public.partners p
       SET global_partner_id = v_existing,
           global_listing_status = g.status,
           global_synced_at = now(),
           local_overrides = ARRAY['note']
      FROM public.global_partners g
     WHERE p.id = p_partner_id AND g.id = v_existing;
    PERFORM set_config('referralfit.syncing', v_prev, true);

    IF NOT public.global_listing_is_claimed(v_existing) THEN
      SELECT * INTO v_partner FROM public.partners WHERE id = p_partner_id;
      PERFORM public.push_seed_partner_fields(v_partner, public.seed_partner_pushed_fields());
    END IF;
    RETURN v_existing;
  END IF;

  INSERT INTO public.global_partners (
    name, organization, types, city, state, regions, phone, email, website, monthly_cost, stay_cost, stay_days,
    insurance, insurance_networks, therapies, populations, levels, description,
    status, verified_at, created_by, suggested_by_org_id
  ) VALUES (
    left(v_partner.name, 200), left(v_partner.organization, 200), v_partner.types, v_partner.city, v_partner.state, v_partner.regions,
    v_partner.phone, v_partner.email, v_partner.website, v_partner.monthly_cost, v_partner.stay_cost, v_partner.stay_days,
    v_partner.insurance, v_partner.insurance_networks, v_partner.therapies, v_partner.populations, v_partner.levels,
    '',
    'active', now(), coalesce(v_partner.owner_id, auth.uid()), v_partner.org_id
  ) RETURNING id INTO v_new;

  PERFORM set_config('referralfit.syncing', 'on', true);
  UPDATE public.partners
     SET global_partner_id = v_new,
         global_listing_status = 'active',
         global_synced_at = now(),
         local_overrides = ARRAY['note']
   WHERE id = p_partner_id;
  PERFORM set_config('referralfit.syncing', v_prev, true);
  RETURN v_new;
END
$$;

-- A new listing from a partner keeps its stay.
CREATE OR REPLACE FUNCTION public.suggest_global_listing(p_partner_id uuid)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_org uuid := public.current_org_id();
  v_partner public.partners%ROWTYPE;
  v_missing text[];
  v_existing uuid;
  v_new uuid;
  v_prev text := coalesce(current_setting('referralfit.syncing', true), '');
BEGIN
  IF v_user IS NULL OR v_org IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000';
  END IF;
  SELECT * INTO v_partner FROM public.partners WHERE id = p_partner_id AND org_id = v_org;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Partner not found in this workspace' USING ERRCODE = 'P0002';
  END IF;
  IF v_partner.global_partner_id IS NOT NULL THEN
    RETURN v_partner.global_partner_id;
  END IF;
  v_missing := public.partner_directory_missing_fields(v_partner);
  IF cardinality(v_missing) > 0 THEN
    RAISE EXCEPTION '%', public.directory_missing_fields_message(v_missing)
      USING ERRCODE = '22023', DETAIL = 'missing: ' || array_to_string(v_missing, ','),
            HINT = 'The partner stays saved to your own list.';
  END IF;

  v_existing := public.directory_listing_match_for_partner(v_partner);
  IF v_existing IS NOT NULL THEN
    -- One linked copy per workspace (partners_org_global_partner_unique).
    IF EXISTS (SELECT 1 FROM public.partners
                WHERE org_id = v_org AND global_partner_id = v_existing AND id <> p_partner_id) THEN
      RETURN v_existing;
    END IF;
    PERFORM set_config('referralfit.syncing', 'on', true);
    UPDATE public.partners p
       SET global_partner_id = v_existing, global_listing_status = g.status, global_synced_at = now(),
           local_overrides = CASE WHEN 'note' = ANY (p.local_overrides) THEN p.local_overrides
                                  ELSE array_append(p.local_overrides, 'note') END,
           directory_rejected_at = NULL, directory_review_note = ''
      FROM public.global_partners g
     WHERE p.id = p_partner_id AND g.id = v_existing;
    PERFORM set_config('referralfit.syncing', v_prev, true);
    RETURN v_existing;
  END IF;

  INSERT INTO public.global_partners (
    name, organization, types, city, state, regions, phone, email, website, monthly_cost, stay_cost, stay_days,
    insurance, insurance_networks, therapies, populations, levels, description,
    status, created_by, suggested_by_org_id
  ) VALUES (
    v_partner.name, v_partner.organization, v_partner.types, v_partner.city, v_partner.state, v_partner.regions,
    v_partner.phone, v_partner.email, v_partner.website, v_partner.monthly_cost, v_partner.stay_cost, v_partner.stay_days,
    v_partner.insurance, v_partner.insurance_networks, v_partner.therapies, v_partner.populations, v_partner.levels,
    '', 'pending', v_user, v_org
  ) RETURNING id INTO v_new;

  PERFORM set_config('referralfit.syncing', 'on', true);
  UPDATE public.partners
     SET global_partner_id = v_new, global_listing_status = 'pending', global_synced_at = now(),
         local_overrides = CASE WHEN 'note' = ANY (local_overrides) THEN local_overrides
                                ELSE array_append(local_overrides, 'note') END,
         directory_rejected_at = NULL, directory_review_note = ''
   WHERE id = p_partner_id;
  PERFORM set_config('referralfit.syncing', v_prev, true);
  RETURN v_new;
END
$$;

-- A workspace's copy of a listing keeps its stay.
CREATE OR REPLACE FUNCTION public.import_global_partner(p_global_id uuid, p_partner_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
DECLARE
  v_owner_id uuid := auth.uid();
  v_org_id uuid := public.current_org_id();
  v_partner_id uuid;
  v_listing public.global_partners%ROWTYPE;
BEGIN
  IF v_owner_id IS NULL OR v_org_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000';
  END IF;

  SELECT * INTO v_listing FROM public.global_partners
   WHERE id = p_global_id AND status = 'active';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Directory listing not found' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.partners (
    id, owner_id, org_id, name, organization, types, city, state, regions,
    phone, email, website, monthly_cost, stay_cost, stay_days, insurance, insurance_networks,
    therapies, populations, levels, note, global_partner_id
  ) VALUES (
    p_partner_id, v_owner_id, v_org_id, v_listing.name, v_listing.organization,
    v_listing.types, v_listing.city, v_listing.state, v_listing.regions,
    v_listing.phone, v_listing.email, v_listing.website, v_listing.monthly_cost, v_listing.stay_cost, v_listing.stay_days,
    v_listing.insurance, v_listing.insurance_networks, v_listing.therapies,
    v_listing.populations, v_listing.levels, v_listing.description, p_global_id
  )
  ON CONFLICT (org_id, global_partner_id) WHERE global_partner_id IS NOT NULL
  DO UPDATE SET global_partner_id = EXCLUDED.global_partner_id
  RETURNING id INTO v_partner_id;

  RETURN v_partner_id;
END
$$;

-- The owner's directory profile takes the stay (older builds send neither:
-- their monthly cost is a 30-day price).
CREATE OR REPLACE FUNCTION public.org_directory_profile_fields()
RETURNS text[]
LANGUAGE sql IMMUTABLE
AS $$
  SELECT ARRAY['name','organization','types','city','state','regions','phone','email','website',
               'monthly_cost','stay_cost','stay_days','insurance','insurance_networks','therapies','populations','levels','description']
$$;

CREATE OR REPLACE FUNCTION public.org_directory_profile_row(p_payload jsonb)
RETURNS public.global_partners
LANGUAGE plpgsql STABLE
SET search_path = public
AS $$
DECLARE
  v_key text;
  v_row public.global_partners;
BEGIN
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'Profile payload must be an object' USING ERRCODE = '22023';
  END IF;
  FOR v_key IN SELECT jsonb_object_keys(p_payload) LOOP
    IF NOT (v_key = ANY (public.org_directory_profile_fields())) THEN
      RAISE EXCEPTION 'Field "%" is not part of a directory profile', v_key USING ERRCODE = '22023';
    END IF;
  END LOOP;

  v_row.name := left(btrim(coalesce(p_payload ->> 'name', '')), 200);
  v_row.organization := left(btrim(coalesce(p_payload ->> 'organization', '')), 200);
  v_row.types := public.directory_payload_text_array(p_payload -> 'types');
  v_row.city := btrim(coalesce(p_payload ->> 'city', ''));
  v_row.state := upper(btrim(coalesce(p_payload ->> 'state', '')));
  v_row.regions := public.directory_payload_text_array(p_payload -> 'regions');
  v_row.phone := btrim(coalesce(p_payload ->> 'phone', ''));
  v_row.email := btrim(coalesce(p_payload ->> 'email', ''));
  v_row.website := nullif(btrim(coalesce(p_payload ->> 'website', '')), '');
  v_row.monthly_cost := coalesce(nullif(btrim(coalesce(p_payload ->> 'monthly_cost', '')), '')::integer, 0);
  v_row.stay_cost := nullif(nullif(btrim(coalesce(p_payload ->> 'stay_cost', '')), '')::integer, 0);
  v_row.stay_days := nullif(btrim(coalesce(p_payload ->> 'stay_days', '')), '')::smallint;
  IF v_row.stay_days IS NOT NULL AND v_row.stay_days NOT IN (7, 14, 30, 60, 90) THEN
    RAISE EXCEPTION 'Choose a stay of 1 week, 2 weeks, 30, 60 or 90 days' USING ERRCODE = '22023';
  END IF;
  IF v_row.stay_cost < 0 OR v_row.stay_cost > 10000000 THEN
    RAISE EXCEPTION 'The price must be a whole dollar amount up to $10,000,000' USING ERRCODE = '22023';
  END IF;
  IF v_row.stay_cost IS NULL OR v_row.stay_days IS NULL THEN
    v_row.stay_cost := NULL;
    v_row.stay_days := NULL;
  ELSIF v_row.stay_days = 30 THEN
    v_row.monthly_cost := v_row.stay_cost;
    v_row.stay_cost := NULL;
    v_row.stay_days := NULL;
  ELSE
    v_row.monthly_cost := public.stay_price_monthly(v_row.stay_cost, v_row.stay_days);
  END IF;
  v_row.insurance := public.directory_payload_text_array(p_payload -> 'insurance');
  v_row.insurance_networks := CASE WHEN jsonb_typeof(p_payload -> 'insurance_networks') = 'object'
                                   THEN p_payload -> 'insurance_networks' ELSE '{}'::jsonb END;
  v_row.therapies := public.directory_payload_text_array(p_payload -> 'therapies');
  v_row.populations := public.directory_payload_text_array(p_payload -> 'populations');
  v_row.levels := public.directory_payload_text_array(p_payload -> 'levels');
  v_row.description := left(btrim(coalesce(p_payload ->> 'description', '')), 4000);

  IF v_row.name = '' THEN
    RAISE EXCEPTION 'A contact name is required' USING ERRCODE = '22023';
  END IF;
  IF v_row.organization = '' THEN
    RAISE EXCEPTION 'An organization or practice name is required' USING ERRCODE = '22023';
  END IF;
  IF cardinality(v_row.types) = 0 THEN
    RAISE EXCEPTION 'Choose at least one listing type' USING ERRCODE = '22023';
  END IF;
  IF NOT (v_row.types <@ ARRAY['Inpatient', 'IOP / PHP', 'Interventionist', 'Therapist', 'Sober Living', 'Detox']::text[]) THEN
    RAISE EXCEPTION 'Unknown listing type' USING ERRCODE = '22023';
  END IF;
  IF length(v_row.state) > 2 THEN
    RAISE EXCEPTION 'Use the two-letter state code' USING ERRCODE = '22023';
  END IF;
  IF v_row.monthly_cost < 0 THEN
    RAISE EXCEPTION 'Monthly cost cannot be negative' USING ERRCODE = '22023';
  END IF;
  IF NOT public.is_valid_insurance_networks(v_row.insurance_networks) THEN
    RAISE EXCEPTION 'Insurance network statuses are invalid' USING ERRCODE = '22023';
  END IF;
  RETURN v_row;
END
$$;

CREATE OR REPLACE FUNCTION public.org_directory_profile_save(p_listing uuid, p_row public.global_partners, p_org uuid, p_user uuid, p_live boolean)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id uuid := p_listing;
  v_prev_pub text := coalesce(current_setting('referralfit.seed_publish', true), '');
BEGIN
  IF v_id IS NOT NULL THEN
    -- Not flagged as a seed publish: the claimant guards (verification and
    -- the identity-collision hold) apply to the owner's own edits.
    UPDATE public.global_partners
       SET name = p_row.name, organization = p_row.organization, types = p_row.types, city = p_row.city,
           state = p_row.state, regions = p_row.regions, phone = p_row.phone, email = p_row.email,
           website = p_row.website, monthly_cost = p_row.monthly_cost, stay_cost = p_row.stay_cost,
           stay_days = p_row.stay_days, insurance = p_row.insurance,
           insurance_networks = p_row.insurance_networks, therapies = p_row.therapies,
           populations = p_row.populations, levels = p_row.levels, description = p_row.description,
           verified_at = now()
     WHERE id = v_id;
  ELSE
    PERFORM set_config('referralfit.seed_publish', 'on', true);
    INSERT INTO public.global_partners (
      name, organization, types, city, state, regions, phone, email, website, monthly_cost, stay_cost, stay_days,
      insurance, insurance_networks, therapies, populations, levels, description,
      status, verified_at, created_by, owner_org_id
    ) VALUES (
      p_row.name, p_row.organization, p_row.types, p_row.city, p_row.state, p_row.regions, p_row.phone,
      p_row.email, p_row.website, p_row.monthly_cost, p_row.stay_cost, p_row.stay_days, p_row.insurance, p_row.insurance_networks,
      p_row.therapies, p_row.populations, p_row.levels, p_row.description,
      CASE WHEN p_live THEN 'active' ELSE 'pending' END, CASE WHEN p_live THEN now() END, p_user, p_org
    ) RETURNING id INTO v_id;
    PERFORM set_config('referralfit.seed_publish', v_prev_pub, true);
  END IF;
  RETURN v_id;
END
$$;

-- ─── 3. The legacy cash range never rewrites a stay's monthly cost ──────────
-- (20260729215857, unchanged but for the stay test: a cash range written
-- alone made monthly_cost its top, which would no longer match the stay.)
CREATE OR REPLACE FUNCTION public.sync_partner_payment_compatibility()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF (TG_OP = 'INSERT' AND NEW.monthly_cost = 0)
     OR (TG_OP = 'UPDATE'
         AND NEW.stay_cost IS NULL
         AND NEW.monthly_cost IS NOT DISTINCT FROM OLD.monthly_cost
         AND (NEW.cash_min IS DISTINCT FROM OLD.cash_min OR NEW.cash_max IS DISTINCT FROM OLD.cash_max)) THEN
    NEW.monthly_cost := CASE
      WHEN NEW.cash_max > 0 THEN NEW.cash_max
      WHEN NEW.cash_min > 0 THEN NEW.cash_min
      ELSE 0
    END;
  END IF;

  IF (TG_OP = 'INSERT' AND NEW.insurance_networks = '{}'::jsonb)
     OR (TG_OP = 'UPDATE'
         AND NEW.insurance_networks IS NOT DISTINCT FROM OLD.insurance_networks
         AND NEW.insurance IS DISTINCT FROM OLD.insurance) THEN
    SELECT COALESCE(
      jsonb_object_agg(
        plan,
        CASE
          WHEN TG_OP = 'UPDATE'
               AND OLD.insurance_networks ? plan
               AND public.is_valid_insurance_networks(jsonb_build_object(plan, OLD.insurance_networks -> plan))
            THEN OLD.insurance_networks -> plan
          ELSE jsonb_build_array('In-network')
        END
      ),
      '{}'::jsonb
    )
    INTO NEW.insurance_networks
    FROM unnest(NEW.insurance) AS plan
    WHERE plan <> 'Cash pay';
  END IF;

  RETURN NEW;
END;
$$;

-- ─── 4. An older build's profile save keeps the stay ───────────────────────
-- (20261024120000, unchanged but for the block after org_directory_profile_row.)
CREATE OR REPLACE FUNCTION public.upsert_org_directory_profile(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_org uuid := public.current_org_id();
  v_row public.global_partners;
  v_own uuid;
  v_own_status text;
  v_match public.global_partners%ROWTYPE;
  v_domain text;
  v_digits text;
  v_keep_cost integer;
  v_keep_days smallint;
BEGIN
  IF v_user IS NULL OR v_org IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000';
  END IF;
  IF public.current_org_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'Only the workspace owner can manage the directory profile' USING ERRCODE = '42501';
  END IF;
  v_row := public.org_directory_profile_row(p_payload);
  -- An older build sends no stay. Leaving the monthly cost as it was keeps
  -- the listing's stay (as on the table); a new monthly cost is a 30-day price.
  IF NOT (p_payload ? 'stay_cost' OR p_payload ? 'stay_days')
     AND NOT (v_row.types <@ ARRAY['Interventionist', 'Therapist']::text[]) THEN
    SELECT g.stay_cost, g.stay_days INTO v_keep_cost, v_keep_days
      FROM public.global_partners g
     WHERE g.owner_org_id = v_org AND g.monthly_cost = v_row.monthly_cost;
    v_row.stay_cost := v_keep_cost;
    v_row.stay_days := v_keep_days;
  END IF;

  SELECT id, status INTO v_own, v_own_status FROM public.global_partners WHERE owner_org_id = v_org;
  IF v_own IS NOT NULL THEN
    IF v_own_status = 'archived' AND EXISTS (SELECT 1 FROM public.global_partners WHERE id = v_own AND merged_into IS NOT NULL) THEN
      RETURN public.org_directory_profile_resubmit(v_own, v_org, v_user);
    END IF;
    PERFORM public.org_directory_profile_save(v_own, v_row, v_org, v_user, true);
    IF v_own_status = 'archived' THEN
      RETURN public.org_directory_profile_resubmit(v_own, v_org, v_user);
    END IF;
    RETURN public.org_directory_profile_update_result(v_own);
  END IF;

  v_digits := public.directory_phone_digits(v_row.phone);
  v_domain := public.directory_website_domain(v_row.website);
  SELECT * INTO v_match FROM public.global_partners g
   WHERE g.status <> 'archived'
     AND ((v_domain <> '' AND g.website_domain = v_domain) OR (v_digits <> '' AND g.phone_digits = v_digits))
   ORDER BY (g.owner_org_id IS NOT NULL OR EXISTS (SELECT 1 FROM public.center_members c WHERE c.global_partner_id = g.id)) DESC,
            (g.status = 'active') DESC, g.created_at
   LIMIT 1;

  IF v_match.id IS NULL THEN
    -- Same name as an existing listing (but no shared phone or website):
    -- review before it can appear as a second verified program.
    v_match := public.directory_listing_named(v_row.organization);
    IF v_match.id IS NOT NULL THEN
      RETURN public.org_directory_profile_conflict(v_match, v_row, v_org, v_user, 'name');
    END IF;
    v_own := public.org_directory_profile_save(NULL, v_row, v_org, v_user, true);
    RETURN jsonb_build_object('status', 'created', 'listing_id', v_own);
  END IF;
  IF v_match.owner_org_id IS NOT NULL THEN
    RETURN public.org_directory_profile_conflict(v_match, v_row, v_org, v_user, 'contact');
  END IF;

  -- listing_id only when the caller may see that listing anyway.
  RETURN jsonb_build_object('status', 'claim_requested',
    'listing_id', CASE WHEN v_match.status = 'active' OR v_match.suggested_by_org_id = v_org OR v_match.created_by = v_user
                       THEN v_match.id END,
    'request_id', public.org_directory_claim_request(v_match, v_org, v_user, p_payload, v_row.organization),
    'message', 'A directory listing with this phone number or website already exists. ReferralFit will review your request to manage it; nothing changes until then.');
END
$$;

-- The directory search and the review queue return the stay (new columns at
-- the end; older builds ignore them).
DROP FUNCTION IF EXISTS public.search_global_partners(text, text, text[], text[], text[], integer, integer, text[], text);
CREATE OR REPLACE FUNCTION public.search_global_partners(
  p_query text DEFAULT NULL,
  p_state text DEFAULT NULL,
  p_levels text[] DEFAULT NULL,
  p_insurance text[] DEFAULT NULL,
  p_populations text[] DEFAULT NULL,
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0,
  p_types text[] DEFAULT NULL,
  p_bed_for text DEFAULT NULL
)
RETURNS TABLE (
  id uuid, name text, organization text, types text[], city text, state text, regions text[],
  phone text, email text, website text, monthly_cost integer, insurance text[],
  insurance_networks jsonb, therapies text[], populations text[], levels text[],
  description text, verified_at timestamptz, verification_expires_at timestamptz,
  verified_current boolean, updated_at timestamptz, rank real, claimed boolean,
  beds_male integer, beds_female integer, beds_updated_at timestamptz, beds_stale boolean,
  beds_cadence_days integer, admissions_contact_name text, admissions_contact_phone text,
  stay_cost integer, stay_days smallint
)
LANGUAGE sql STABLE
SECURITY INVOKER
SET search_path = public, extensions
AS $$
  WITH q AS (
    SELECT nullif(btrim(coalesce(p_query, '')), '') AS text
  )
  SELECT g.id, g.name, g.organization, g.types, g.city, g.state, g.regions,
         g.phone, g.email, g.website, g.monthly_cost, g.insurance,
         g.insurance_networks, g.therapies, g.populations, g.levels,
         g.description, g.verified_at,
         (g.verified_at + INTERVAL '12 months') AS verification_expires_at,
         (g.verified_at IS NOT NULL AND g.verified_at + INTERVAL '12 months' > now()) AS verified_current,
         g.updated_at,
         CASE WHEN q.text IS NULL THEN 0::real
              ELSE greatest(similarity(g.organization, q.text), similarity(g.name, q.text),
                            ts_rank(g.search_tsv, plainto_tsquery('simple', q.text)))::real
         END AS rank,
         public.global_listing_is_claimed(g.id) AS claimed,
         g.beds_male, g.beds_female, g.beds_updated_at,
         public.listing_beds_stale(g.beds_updated_at) AS beds_stale,
         public.listing_bed_cadence_days(g.id) AS beds_cadence_days,
         g.admissions_contact_name, g.admissions_contact_phone,
         g.stay_cost, g.stay_days
    FROM public.global_partners g, q
   WHERE g.status = 'active'
     AND (p_state IS NULL OR p_state = '' OR g.state = p_state)
     AND (p_levels IS NULL OR g.levels && p_levels)
     AND (p_insurance IS NULL OR g.insurance && p_insurance)
     AND (p_populations IS NULL OR g.populations && p_populations)
     AND (p_types IS NULL OR cardinality(p_types) = 0 OR g.types && p_types)
     AND (p_bed_for IS NULL OR p_bed_for NOT IN ('men', 'women')
          OR NOT public.listing_bed_excluded(g.beds_male, g.beds_female, g.beds_updated_at, p_bed_for))
     AND (q.text IS NULL
          OR g.search_tsv @@ plainto_tsquery('simple', q.text)
          OR g.organization % q.text
          OR g.name % q.text
          OR g.organization ILIKE '%' || q.text || '%')
   ORDER BY rank DESC, g.state, g.organization, g.name, g.id
   LIMIT least(greatest(coalesce(p_limit, 50), 1), 200)
  OFFSET greatest(coalesce(p_offset, 0), 0)
$$;
REVOKE ALL ON FUNCTION public.search_global_partners(text, text, text[], text[], text[], integer, integer, text[], text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_global_partners(text, text, text[], text[], text[], integer, integer, text[], text) TO authenticated;

DROP FUNCTION IF EXISTS public.list_pending_global_listings();
CREATE OR REPLACE FUNCTION public.list_pending_global_listings()
RETURNS TABLE (
  id uuid,
  name text,
  organization text,
  types text[],
  city text,
  state text,
  phone text,
  email text,
  website text,
  monthly_cost integer,
  insurance text[],
  insurance_networks jsonb,
  therapies text[],
  description text,
  submitted_at timestamptz,
  submitted_by_org_id uuid,
  submitted_by_practice text,
  submitted_by_member text,
  missing_fields text[],
  stay_cost integer,
  stay_days smallint
)
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_platform_admin() THEN
    RAISE EXCEPTION 'Platform admin required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT g.id, g.name, g.organization, g.types, g.city, g.state, g.phone, g.email, g.website,
         g.monthly_cost, g.insurance, g.insurance_networks, g.therapies, g.description,
         g.created_at,
         g.suggested_by_org_id,
         coalesce(o.name, ''),
         coalesce(m.display_name, ''),
         public.directory_missing_fields(
           g.organization, g.name, g.types, g.city, g.state, g.phone, g.email, g.website,
           g.monthly_cost, g.insurance, g.insurance_networks),
         g.stay_cost, g.stay_days
    FROM public.global_partners g
    LEFT JOIN public.orgs o ON o.id = g.suggested_by_org_id
    LEFT JOIN public.org_members m ON m.user_id = g.created_by
   WHERE g.status = 'pending'
   ORDER BY g.created_at, g.id;
END
$$;
REVOKE ALL ON FUNCTION public.list_pending_global_listings() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_pending_global_listings() TO authenticated;

COMMIT;
