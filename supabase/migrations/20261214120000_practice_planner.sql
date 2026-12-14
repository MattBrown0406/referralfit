BEGIN;
-- Conference discovery consumes its own allowance, independent of clinical tools.
ALTER TABLE public.ai_assist_runs DROP CONSTRAINT ai_assist_runs_kind_check;
ALTER TABLE public.ai_assist_runs ADD CONSTRAINT ai_assist_runs_kind_check CHECK(kind IN ('explain_matches','level_of_care','read_card','conferences'));
CREATE OR REPLACE FUNCTION public.ai_assist_daily_limit(p_kind text) RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT CASE p_kind WHEN 'explain_matches' THEN 100 WHEN 'level_of_care' THEN 60
 WHEN 'read_card' THEN 30 WHEN 'conferences' THEN 12 ELSE 0 END
$$;

-- One version per independently edited item. Membership and parent checks happen
-- at write time. Calendar subscribers never have access to this table.
CREATE TABLE public.practice_items (
 id uuid PRIMARY KEY, org_id uuid NOT NULL REFERENCES public.orgs ON DELETE CASCADE,
 created_at timestamptz NOT NULL DEFAULT now(), author uuid REFERENCES auth.users ON DELETE SET NULL,
 kind text NOT NULL CHECK(kind IN ('conference','agenda','relationship','care','goal','checkin','progress','expense','time')),
 case_id uuid, partner_id uuid REFERENCES public.partners ON DELETE SET NULL,
 parent_id uuid REFERENCES public.practice_items ON DELETE CASCADE,
 day date NOT NULL, title text NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 240),
 details jsonb NOT NULL CHECK(jsonb_typeof(details)='object' AND octet_length(details::text)<=12000),
 done boolean NOT NULL DEFAULT false, version int NOT NULL DEFAULT 1,
 FOREIGN KEY(case_id,org_id) REFERENCES public.cases(id,org_id) ON UPDATE CASCADE ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE
);
CREATE INDEX practice_items_list ON public.practice_items(org_id,kind,day);
CREATE INDEX practice_items_parent ON public.practice_items(parent_id);
CREATE UNIQUE INDEX practice_care_once ON public.practice_items(case_id) WHERE kind='care';
CREATE UNIQUE INDEX practice_interest_once ON public.practice_items(partner_id) WHERE kind='relationship';
ALTER TABLE public.practice_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.practice_items FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.practice_items TO authenticated;
CREATE POLICY planner_read ON public.practice_items FOR SELECT TO authenticated USING(
 org_id=public.current_org_id() AND (kind<>'expense' OR public.current_org_is_manager()));

CREATE FUNCTION public.save_practice_item(p_org uuid,p_actor uuid,p_item jsonb,p_remove boolean DEFAULT false)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r public.practice_items; old public.practice_items; parent public.practice_items;
BEGIN
 IF auth.uid() IS NULL OR auth.uid() IS DISTINCT FROM p_actor OR p_org IS NULL OR p_org IS DISTINCT FROM public.current_org_id()
 THEN RAISE EXCEPTION 'Workspace changed'; END IF;
 r:=jsonb_populate_record(NULL::public.practice_items,p_item);
 r.org_id:=p_org; r.author:=auth.uid(); r.done:=coalesce(r.done,false); r.details:=coalesce(r.details,'{}');
 IF EXISTS (SELECT FROM jsonb_each(r.details) e WHERE jsonb_typeof(e.value)<>'string')
    OR r.day NOT BETWEEN '1900-01-01' AND '9900-12-31'
    OR (r.kind='care' AND coalesce(r.details->>'days','') !~ '^((7|14|30|60|90|180|365)(,(7|14|30|60|90|180|365))*)?$')
    OR (r.kind='agenda' AND coalesce(r.details->>'next','')<>'' AND (r.details->>'due')::date IS NULL)
    THEN RAISE EXCEPTION 'Check planner details'; END IF;
 IF r.kind='expense' AND NOT public.current_org_is_manager() THEN RAISE EXCEPTION 'Manager only'; END IF;
 SELECT * INTO old FROM public.practice_items WHERE id=r.id AND org_id=p_org FOR UPDATE;
 IF coalesce(old.version,0)<>coalesce(r.version,0) OR (old.id IS NOT NULL AND
  (old.kind,old.case_id,old.partner_id,old.parent_id) IS DISTINCT FROM (r.kind,r.case_id,r.partner_id,r.parent_id))
 THEN RAISE EXCEPTION 'Refresh before saving'; END IF;
 IF p_remove THEN
   IF (r.kind='conference' AND (old.author IS DISTINCT FROM auth.uid() AND NOT public.current_org_is_manager()
      OR EXISTS(SELECT FROM public.conference_attendance WHERE conference_id=r.id)))
     OR r.kind NOT IN ('expense','time','agenda','conference','goal','checkin','progress','relationship') OR old.id IS NULL
     OR EXISTS(SELECT FROM public.practice_items WHERE parent_id=r.id) THEN RAISE EXCEPTION 'Keep linked history'; END IF;
   DELETE FROM public.practice_items WHERE id=old.id; RETURN old.id;
 END IF;
 IF (r.kind IN ('care','checkin','goal','progress','time')) IS DISTINCT FROM (r.case_id IS NOT NULL)
 OR (r.case_id IS NOT NULL AND NOT EXISTS(SELECT FROM public.cases WHERE id=r.case_id AND org_id=p_org AND NOT is_sample))
 OR (r.kind='relationship' AND r.partner_id IS NULL)
 OR (r.partner_id IS NOT NULL AND (r.kind NOT IN ('relationship','agenda') OR NOT EXISTS(
    SELECT FROM public.partners WHERE id=r.partner_id AND org_id=p_org AND NOT is_sample)))
 THEN RAISE EXCEPTION 'Check linked record'; END IF;
 IF r.kind IN ('agenda','goal','progress','checkin') THEN
   SELECT * INTO parent FROM public.practice_items WHERE id=r.parent_id AND org_id=p_org FOR SHARE;
   IF parent.id IS NULL OR parent.case_id IS DISTINCT FROM r.case_id OR parent.kind<>
      (CASE WHEN r.kind='agenda' THEN 'conference' WHEN r.kind='progress' THEN 'goal' ELSE 'care' END)
      OR (parent.kind='care' AND parent.done) OR (parent.kind='goal' AND NOT EXISTS(
        SELECT FROM public.practice_items WHERE id=parent.parent_id AND NOT done))
   THEN RAISE EXCEPTION 'Refresh the plan'; END IF;
 ELSIF r.parent_id IS NOT NULL THEN RAISE EXCEPTION 'Link not allowed'; END IF;
 IF (r.kind='conference' AND (r.details->>'end' IS NULL OR (r.details->>'end')::date<r.day OR
     EXISTS(SELECT FROM public.practice_items WHERE parent_id=r.id AND day NOT BETWEEN r.day AND (r.details->>'end')::date)))
 OR (r.kind='agenda' AND r.day NOT BETWEEN parent.day AND (parent.details->>'end')::date)
 OR (r.kind IN ('time','expense') AND coalesce((r.details->>'amount')::int,0) NOT BETWEEN 1 AND
    (CASE WHEN r.kind='time' THEN 1440 ELSE 100000000 END))
 OR (r.kind='goal' AND (coalesce(r.details->>'track','') NOT IN ('Individual','Family') OR
    coalesce((r.details->>'target')::int,0) NOT BETWEEN 1 AND 1000000))
 OR (r.kind IN ('checkin','goal') AND r.day<parent.day)
 OR (r.kind='progress' AND (parent.done OR r.day<(SELECT day FROM public.practice_items WHERE id=parent.parent_id)
   OR coalesce((r.details->>'value')::int,-1) NOT BETWEEN 0 AND 1000000))
 THEN RAISE EXCEPTION 'Check dates and amounts'; END IF;
 IF old.id IS NULL THEN
   r.version:=1; r.created_at:=clock_timestamp();
   INSERT INTO public.practice_items SELECT r.*;
 ELSE
   UPDATE public.practice_items SET day=r.day,title=r.title,details=r.details,done=r.done,version=old.version+1 WHERE id=r.id;
 END IF;
 RETURN r.id;
END $$;
REVOKE ALL ON FUNCTION public.save_practice_item(uuid,uuid,jsonb,boolean) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.save_practice_item(uuid,uuid,jsonb,boolean) TO authenticated;

-- The shared agenda and each member's annual shortlist have separate lifetimes.
CREATE TABLE public.conference_attendance(
 conference_id uuid REFERENCES public.practice_items ON DELETE CASCADE,
 member_id uuid REFERENCES auth.users ON DELETE CASCADE,
 PRIMARY KEY(member_id,conference_id)
);
ALTER TABLE public.conference_attendance ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.conference_attendance FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.conference_attendance TO authenticated;
CREATE POLICY personal_shortlist ON public.conference_attendance FOR SELECT TO authenticated
 USING(member_id=auth.uid() AND EXISTS(SELECT FROM public.practice_items i WHERE i.id=conference_id AND i.org_id=public.current_org_id()));
CREATE UNIQUE INDEX practice_conference_source ON public.practice_items(org_id,day,(details->>'url'))
 WHERE kind='conference' AND coalesce(details->>'url','')<>'';
CREATE FUNCTION public.conference_choice(p_org uuid,p_actor uuid,p_event jsonb,p_attend boolean)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE event_id uuid:=(p_event->>'id')::uuid;
BEGIN
 IF auth.uid() IS NULL OR auth.uid() IS DISTINCT FROM p_actor OR p_org IS NULL OR p_org IS DISTINCT FROM public.current_org_id()
 THEN RAISE EXCEPTION 'Workspace changed'; END IF;
 IF event_id IS NULL AND p_attend AND p_event->>'kind'='conference' THEN
   PERFORM pg_advisory_xact_lock(hashtext('conference'),hashtext(p_org::text));
   SELECT id INTO event_id FROM public.practice_items
    WHERE org_id=p_org AND kind='conference' AND day=(p_event->>'day')::date AND details->>'url'=p_event#>>'{details,url}';
   IF NOT FOUND THEN
     event_id:=public.save_practice_item(p_org,p_actor,p_event||jsonb_build_object('id',gen_random_uuid()));
   END IF;
 END IF;
 IF NOT EXISTS(SELECT FROM public.practice_items WHERE id=event_id AND org_id=p_org AND kind='conference')
 THEN RAISE EXCEPTION 'Select a current conference'; END IF;
 IF p_attend THEN
   INSERT INTO public.conference_attendance VALUES(event_id,p_actor) ON CONFLICT DO NOTHING;
 ELSE
   DELETE FROM public.conference_attendance WHERE member_id=p_actor AND conference_id=event_id;
 END IF;
 RETURN event_id;
END $$;
REVOKE ALL ON FUNCTION public.conference_choice(uuid,uuid,jsonb,boolean) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.conference_choice(uuid,uuid,jsonb,boolean) TO authenticated;

-- Availability is specific to a practitioner. Travel time blocks the calendar.
CREATE TABLE public.practice_visits(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES public.orgs ON DELETE CASCADE,
 practitioner uuid NOT NULL REFERENCES auth.users ON DELETE CASCADE,
 case_id uuid NOT NULL, engagement_id uuid, starts timestamptz NOT NULL,
 minutes int NOT NULL CHECK(minutes BETWEEN 5 AND 720), travel int NOT NULL CHECK(travel BETWEEN 0 AND 720),
 miles numeric(8,1) NOT NULL CHECK(miles>=0 AND miles<=5000),
 service text NOT NULL CHECK(service IN ('Consultation','Coaching','Intervention','Case management','Counseling','Other')),
 state text NOT NULL CHECK(state IN ('Offered','Scheduled','Confirmed','Completed','Cancelled','No-show')),
 version int NOT NULL DEFAULT 1, changed timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(case_id,org_id) REFERENCES public.cases(id,org_id) ON UPDATE CASCADE ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE,
 FOREIGN KEY(engagement_id,case_id) REFERENCES public.case_engagements(id,case_id) ON DELETE CASCADE
);
CREATE INDEX visit_schedule ON public.practice_visits(org_id,practitioner,starts);
CREATE TABLE public.visit_access(
 visit_id uuid PRIMARY KEY REFERENCES public.practice_visits ON DELETE CASCADE,
 token text UNIQUE NOT NULL DEFAULT replace(gen_random_uuid()::text||gen_random_uuid()::text,'-',''),
 contact_id uuid REFERENCES public.case_contacts ON DELETE SET NULL, email text,
 confirmed_at timestamptz, reminded_at timestamptz
);
CREATE TABLE public.practice_calendars(
 org_id uuid REFERENCES public.orgs ON DELETE CASCADE, practitioner uuid REFERENCES auth.users ON DELETE CASCADE,
 token text UNIQUE NOT NULL DEFAULT replace(gen_random_uuid()::text||gen_random_uuid()::text,'-',''),
 PRIMARY KEY(org_id,practitioner)
);
ALTER TABLE public.practice_visits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.practice_calendars ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.visit_access ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.practice_visits,public.practice_calendars,public.visit_access FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.practice_visits TO authenticated;
CREATE POLICY visit_read ON public.practice_visits FOR SELECT TO authenticated USING(org_id=public.current_org_id());

-- A visit occupies a package seat until completion, cancellation or expiry.
-- Keep a manual package edit from stranding its existing appointments.
CREATE FUNCTION public.guard_visit_package() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE reserved int;
BEGIN
 SELECT count(*) INTO reserved FROM public.practice_visits WHERE engagement_id=OLD.id
 AND (state IN ('Scheduled','Confirmed') OR (state='Offered' AND starts>now()));
 IF reserved>0 AND (NEW.kind IS DISTINCT FROM OLD.kind OR NEW.finished OR
    (NEW.purchased>0 AND NEW.purchased-NEW.used<reserved))
 THEN RAISE EXCEPTION 'This package has booked sessions. Complete or cancel those appointments first.'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_visit_package() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER guard_visit_package BEFORE UPDATE OF kind,purchased,used,finished ON public.case_engagements
 FOR EACH ROW EXECUTE FUNCTION public.guard_visit_package();
CREATE INDEX visit_package ON public.practice_visits(engagement_id) WHERE engagement_id IS NOT NULL;

-- Disable old external links when membership ends, even if the user later returns.
CREATE FUNCTION public.end_visit_access() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF TG_OP='UPDATE' AND NEW.org_id=OLD.org_id THEN RETURN NEW; END IF;
 DELETE FROM public.practice_calendars WHERE org_id=OLD.org_id AND practitioner=OLD.user_id;
 DELETE FROM public.visit_access a USING public.practice_visits v
 WHERE v.id=a.visit_id AND v.org_id=OLD.org_id AND v.practitioner=OLD.user_id;
 UPDATE public.practice_visits SET state='Cancelled',version=version+1,changed=now()
 WHERE org_id=OLD.org_id AND practitioner=OLD.user_id AND state='Offered';
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.end_visit_access() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER end_visit_access AFTER UPDATE OF org_id OR DELETE ON public.org_members
 FOR EACH ROW EXECUTE FUNCTION public.end_visit_access();

CREATE FUNCTION public.plan_visits(p_org uuid,p_actor uuid,p_case uuid,p_times timestamptz[],p_service text,
 p_minutes int,p_travel int,p_miles numeric,p_offer boolean,p_package uuid DEFAULT NULL,p_contact uuid DEFAULT NULL,p_email text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t timestamptz; visit uuid;
BEGIN
 IF auth.uid() IS NULL OR auth.uid() IS DISTINCT FROM p_actor OR p_org IS DISTINCT FROM public.current_org_id()
 OR NOT EXISTS(SELECT FROM public.cases WHERE id=p_case AND org_id=p_org AND NOT is_sample)
 OR coalesce(cardinality(p_times),0) NOT BETWEEN 1 AND 26
 OR (p_package IS NOT NULL AND NOT EXISTS(SELECT FROM public.case_engagements WHERE id=p_package AND case_id=p_case AND NOT finished AND kind=p_service))
 THEN RAISE EXCEPTION 'Check case or package'; END IF;
 IF p_contact IS NOT NULL AND NOT EXISTS(SELECT FROM auth.users WHERE id=p_actor AND email_confirmed_at IS NOT NULL)
 THEN RAISE EXCEPTION 'Verify your own email before scheduling notices'; END IF;
 IF p_contact IS NOT NULL AND NOT EXISTS(SELECT FROM public.case_contacts WHERE id=p_contact AND case_id=p_case
    AND org_id=p_org AND email=p_email AND email ~ '^[^[:space:],;@]+@[^[:space:],;@]+[.][^[:space:],;@]+$')
 THEN RAISE EXCEPTION 'Refresh the contact address'; END IF;
 IF p_package IS NOT NULL THEN
   PERFORM 1 FROM public.case_engagements WHERE id=p_package AND org_id=p_org
     AND case_id=p_case AND NOT finished AND kind=p_service FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'Refresh the service package'; END IF;
 END IF;
 PERFORM pg_advisory_xact_lock(hashtext('planner'),hashtext(p_actor::text));
 FOREACH t IN ARRAY p_times LOOP
   IF p_package IS NOT NULL AND (SELECT purchased-used FROM public.case_engagements WHERE id=p_package AND purchased>0)
      <=(SELECT count(*) FROM public.practice_visits WHERE engagement_id=p_package AND (state IN ('Scheduled','Confirmed') OR (state='Offered' AND starts>now())))
   THEN RAISE EXCEPTION 'Not enough sessions left in this package'; END IF;
   IF t<=now() OR t>now()+interval '5 years' THEN RAISE EXCEPTION 'Choose a future time'; END IF;
   IF EXISTS(SELECT FROM public.practice_visits v WHERE practitioner=p_actor AND org_id=p_org AND state<>'Cancelled' AND (state<>'Offered' OR starts>now())
     AND tstzrange(v.starts-make_interval(mins=>v.travel),v.starts+make_interval(mins=>v.minutes)) &&
       tstzrange(t-make_interval(mins=>p_travel),t+make_interval(mins=>p_minutes)))
   THEN RAISE EXCEPTION 'Appointment or travel overlaps'; END IF;
   INSERT INTO public.practice_visits(org_id,practitioner,case_id,starts,minutes,travel,miles,service,state,engagement_id)
    VALUES(p_org,p_actor,p_case,t,p_minutes,p_travel,p_miles,p_service,CASE WHEN p_offer THEN 'Offered' ELSE 'Scheduled' END,p_package)
    RETURNING id INTO visit;
   INSERT INTO public.visit_access(visit_id,contact_id,email) VALUES(visit,p_contact,CASE WHEN p_contact IS NOT NULL THEN p_email END);
 END LOOP;
END $$;

CREATE FUNCTION public.change_visit(p_org uuid,p_actor uuid,p_id uuid,p_version int,p_state text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v public.practice_visits; code text;
BEGIN
 SELECT * INTO v FROM public.practice_visits WHERE id=p_id AND org_id=p_org FOR UPDATE;
 IF v.id IS NULL OR auth.uid() IS NULL OR auth.uid() IS DISTINCT FROM p_actor OR p_org IS DISTINCT FROM public.current_org_id()
 OR v.version IS DISTINCT FROM p_version THEN RAISE EXCEPTION 'Refresh appointments'; END IF;
 IF p_state='Link' AND v.state='Offered' AND v.starts>now() THEN
   SELECT token INTO code FROM public.visit_access WHERE visit_id=v.id; RETURN code;
 ELSIF p_state='Stop email' THEN
   UPDATE public.visit_access SET email=NULL,contact_id=NULL WHERE visit_id=v.id;
   RETURN 'stopped';
 ELSIF v.state NOT IN ('Scheduled','Confirmed','Offered')
 OR NOT (p_state='Cancelled' OR (p_state='Confirmed' AND v.state<>'Confirmed' AND v.starts>now())
      OR (p_state IN ('Completed','No-show') AND v.starts<=now() AND v.state<>'Offered'))
 THEN RAISE EXCEPTION 'Check appointment status'; END IF;
 UPDATE public.practice_visits SET state=p_state,version=version+1,changed=now() WHERE id=p_id;
 IF p_state='Completed' AND v.engagement_id IS NOT NULL THEN
   UPDATE public.case_engagements SET used=used+1 WHERE id=v.engagement_id AND (purchased=0 OR used<purchased) AND NOT finished;
   IF NOT FOUND THEN RAISE EXCEPTION 'Renew package before completing'; END IF;
 END IF;

 RETURN 'saved';
END $$;

CREATE FUNCTION public.visit_offer(p_token text,p_book boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v public.practice_visits;
BEGIN
 SELECT a.* INTO v FROM public.practice_visits a JOIN public.visit_access l ON a.id=l.visit_id
 JOIN public.org_members m ON m.org_id=a.org_id AND m.user_id=a.practitioner
 WHERE l.token=p_token AND a.starts>now() AND a.state='Offered' FOR UPDATE OF a;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF p_book THEN
   UPDATE public.practice_visits SET state='Confirmed',version=version+1,changed=now() WHERE id=v.id;
 END IF;
 RETURN jsonb_build_object('starts',v.starts,'minutes',v.minutes);
END $$;
REVOKE ALL ON FUNCTION public.visit_offer(text,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.visit_offer(text,boolean) TO anon,authenticated;
CREATE FUNCTION public.calendar_access(p_org uuid,p_actor uuid,p_enable boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE code text;
BEGIN
 IF p_org IS NULL OR auth.uid() IS NULL OR auth.uid() IS DISTINCT FROM p_actor OR p_org IS DISTINCT FROM public.current_org_id()
 THEN RAISE EXCEPTION 'Workspace changed'; END IF;
 IF p_enable THEN
   INSERT INTO public.practice_calendars(org_id,practitioner) VALUES(p_org,p_actor)
    ON CONFLICT(org_id,practitioner) DO UPDATE SET practitioner=excluded.practitioner RETURNING token INTO code;
 ELSE DELETE FROM public.practice_calendars WHERE org_id=p_org AND practitioner=p_actor; END IF;
 RETURN code;
END $$;
CREATE FUNCTION public.calendar_slots(p_token text)
RETURNS TABLE(id uuid,starts timestamptz,minutes int,travel int,version int,changed timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT v.id,v.starts,v.minutes,v.travel,v.version,v.changed FROM public.practice_visits v
 JOIN public.practice_calendars c USING(org_id,practitioner)
 JOIN public.org_members m ON m.org_id=c.org_id AND m.user_id=c.practitioner
 WHERE c.token=p_token AND v.state IN ('Scheduled','Confirmed','Offered') AND v.starts>now()-interval '1 day' AND (v.state<>'Offered' OR v.starts>now())
 ORDER BY v.starts
$$;
REVOKE ALL ON FUNCTION public.calendar_slots(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.calendar_slots(text) TO service_role;
REVOKE ALL ON FUNCTION public.calendar_access(uuid,uuid,boolean),public.plan_visits(uuid,uuid,uuid,timestamptz[],text,int,int,numeric,boolean,uuid,uuid,text),public.change_visit(uuid,uuid,uuid,int,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.calendar_access(uuid,uuid,boolean),public.plan_visits(uuid,uuid,uuid,timestamptz[],text,int,int,numeric,boolean,uuid,uuid,text),public.change_visit(uuid,uuid,uuid,int,text) TO authenticated;

-- The minute dispatcher reads at most five due notices. Recheck the exact
-- address, author membership and current visit state on each claim.
ALTER TABLE public.visit_access ADD COLUMN retry_at timestamptz, ADD COLUMN attempts int NOT NULL DEFAULT 0;
CREATE FUNCTION public.claim_visit_mail() RETURNS TABLE(id uuid,address text,starts timestamptz,reminder boolean,reply_to text)
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 WITH due AS (
   SELECT a.visit_id,c.email,v.starts,a.confirmed_at IS NOT NULL AS reminder,u.email AS sender
   FROM public.visit_access a JOIN public.practice_visits v ON v.id=a.visit_id
   JOIN public.case_contacts c ON c.case_id=v.case_id AND c.id=a.contact_id AND c.email=a.email
   JOIN public.org_members m ON m.user_id=v.practitioner AND m.org_id=v.org_id
   JOIN auth.users u ON u.id=m.user_id AND u.email_confirmed_at IS NOT NULL
   WHERE v.state IN ('Scheduled','Confirmed') AND v.starts>now()
     AND (a.confirmed_at IS NULL OR (a.reminded_at IS NULL AND v.starts<=now()+interval '24 hours'
       AND a.confirmed_at<=v.starts-interval '25 hours'))
     AND (a.retry_at IS NULL OR a.retry_at<=now()) AND a.attempts<5
   ORDER BY v.starts LIMIT 5 FOR UPDATE OF a SKIP LOCKED
 )
 UPDATE public.visit_access a SET retry_at=now()+interval '10 minutes',attempts=attempts+1 FROM due d
 WHERE a.visit_id=d.visit_id RETURNING d.visit_id,d.email,d.starts,d.reminder,d.sender
$$;
CREATE FUNCTION public.visit_mail_sent(p_id uuid,p_reminder boolean) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 UPDATE public.visit_access SET attempts=0,retry_at=NULL,
 confirmed_at=CASE WHEN p_reminder THEN confirmed_at ELSE now() END,
 reminded_at=CASE WHEN p_reminder THEN now() ELSE reminded_at END WHERE visit_id=p_id
$$;
REVOKE ALL ON FUNCTION public.claim_visit_mail(),public.visit_mail_sent(uuid,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.claim_visit_mail(),public.visit_mail_sent(uuid,boolean) TO service_role;
CREATE OR REPLACE FUNCTION public.org_move_workspace_rows(p_from uuid, p_to uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.sample_delete_rows(p_from);
  UPDATE public.partners              SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.touches               SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.referrals             SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.match_profiles        SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.follow_ups            SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.cases                 SET org_id = p_to WHERE org_id = p_from;
  -- Case-linked plans and visits follow cases via the composite foreign keys.
  -- Do not reuse old external calendar access across practices.
  DELETE FROM public.practice_calendars WHERE org_id=p_from;
  -- Preserve both agendas when the practices chose the same event.
  UPDATE public.practice_items src SET details=src.details-'url'||jsonb_build_object('source',src.details->>'url')
    WHERE src.org_id=p_from AND src.kind='conference' AND EXISTS(
      SELECT FROM public.practice_items dst WHERE dst.org_id=p_to AND dst.kind='conference'
      AND dst.day=src.day AND dst.details->>'url'=src.details->>'url');
  UPDATE public.practice_items SET org_id=p_to WHERE org_id=p_from;
  UPDATE public.practice_visits SET org_id=p_to WHERE org_id=p_from;
  UPDATE public.case_payments         SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.case_contacts         SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.case_events           SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.case_documents        SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.case_stage_history    SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.case_integrations     SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.case_benefits         SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.vob_requests          SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.placement_decisions   SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.placement_requests    SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.placement_request_recipients SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.case_assessments      SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.referral_handoffs     SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.referral_handoff_events SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.program_referrals     SET to_org_id = p_to WHERE to_org_id = p_from;
  UPDATE public.user_favorites        SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.outreach_drafts       SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.org_revenuecat_grants SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.program_invites       SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.lead_first_call_nudges SET org_id = p_to WHERE org_id = p_from;
  INSERT INTO public.usage_counts AS u (org_id, day, feature, count)
  SELECT p_to, s.day, s.feature, s.count FROM public.usage_counts s WHERE s.org_id = p_from
  ON CONFLICT (org_id, day, feature) DO UPDATE
    SET count = least(u.count + EXCLUDED.count, 5000), updated_at = now();
  DELETE FROM public.usage_counts WHERE org_id = p_from;
  PERFORM public.case_payments_refresh(p_to);
END
$$;
REVOKE ALL ON FUNCTION public.org_move_workspace_rows(uuid, uuid) FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE FUNCTION public.practice_coaching_due() RETURNS TABLE(id uuid,case_id uuid,goal text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT e.id,e.case_id,e.goal FROM public.case_engagements e
 WHERE e.org_id=public.current_org_id()
 AND e.kind='Coaching' AND NOT e.finished AND (e.purchased=0 OR e.used<e.purchased) AND (e.next_session IS NULL OR e.next_session<=now())
 AND NOT EXISTS(SELECT FROM public.practice_visits v WHERE v.engagement_id=e.id AND v.starts>now()
                AND v.state IN ('Scheduled','Confirmed'))
 AND EXISTS (SELECT FROM public.practice_receipts_in(public.current_org_id()) r WHERE r.engagement_id=e.id AND r.cash_state='counted' GROUP BY r.currency HAVING sum(r.cents)>0)
$$;
REVOKE ALL ON FUNCTION public.practice_coaching_due() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.practice_coaching_due() TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
