BEGIN;

-- Team settings and immutable quarter actions follow their parent records.
CREATE TABLE public.partner_contact_preferences (
 partner_id uuid PRIMARY KEY REFERENCES public.partners ON DELETE CASCADE,
 channel text NOT NULL CHECK(channel IN ('call','email','text','ask')),
 hours text NOT NULL CHECK(length(hours)<=100)
);
CREATE TABLE public.partner_reviews (
 partner_id uuid REFERENCES public.partners ON DELETE CASCADE,
 quarter date NOT NULL, action text NOT NULL, due_on date NOT NULL,
 follow_up_id uuid UNIQUE, PRIMARY KEY(partner_id,quarter)
);
CREATE TABLE public.partner_updates (
 referral_id uuid REFERENCES public.referrals ON DELETE CASCADE,
 partner_id uuid REFERENCES public.partners ON DELETE CASCADE,
 case_id uuid REFERENCES public.cases ON DELETE CASCADE,
 milestone text NOT NULL, state text NOT NULL CHECK(state IN ('review','sent','skipped')),
 actor uuid REFERENCES auth.users ON DELETE SET NULL,
 changed_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(referral_id,partner_id,case_id,milestone)
);
ALTER TABLE public.partner_contact_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.partner_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.partner_updates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.partner_contact_preferences, public.partner_reviews, public.partner_updates FROM PUBLIC,anon,authenticated;

-- Only the current milestone is actionable. Program-originated cases use their
-- existing portal permission controls, never a parallel email path.
CREATE FUNCTION public.partner_update_candidates(p_org uuid, p_only uuid DEFAULT NULL)
RETURNS TABLE(ref_id uuid, case_id uuid, partner_id uuid, milestone text, email text,
 release_id uuid, version timestamptz, purpose text, expires_on date, expires_event text, portal boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT r.id,c.id,p.id,m.step,p.email,l.id,l.updated_at,l.purpose,l.expires_on,l.expires_event,c.lead_channel IS NOT DISTINCT FROM 'program_referral'
 FROM public.referrals r JOIN public.cases c ON c.id=r.case_id AND c.org_id=r.org_id
 JOIN public.partners p ON p.id=r.partner_id AND p.org_id=r.org_id
 CROSS JOIN LATERAL (SELECT CASE
  WHEN c.status IN ('closed','lost') THEN 'closed'
  WHEN c.status='aftercare' THEN 'aftercare'
  WHEN c.status='placed' THEN 'admitted'
  WHEN c.status IN ('engaged','intervention') THEN 'engaged'
  WHEN c.status='deciding' AND EXISTS(SELECT FROM public.case_stage_history h
    WHERE h.case_id=c.id AND h.status='consult' AND h.exited_at IS NOT NULL) THEN 'consult'
  WHEN c.status='deciding' THEN 'deciding'
  WHEN c.first_reached_at IS NOT NULL THEN 'reached'
  ELSE 'received' END AS step) m
 LEFT JOIN LATERAL (
   SELECT x.* FROM public.case_releases x
   WHERE x.org_id=r.org_id AND x.case_id=c.id AND x.client_signed AND x.revoked_at IS NULL
    AND x.signed_on<=current_date AND (x.expires_on IS NULL OR x.expires_on>=current_date)
    AND ((x.recipient_kind='partner' AND x.recipient_partner_id=p.id)
      OR (x.recipient_kind='listing' AND x.recipient_listing_id=p.global_partner_id))
    AND CASE WHEN m.step='aftercare' THEN x.share_discharge
             WHEN m.step IN ('reached','consult','admitted') THEN x.share_attendance
             ELSE x.share_progress END
    AND c.lead_channel IS DISTINCT FROM 'program_referral'
   ORDER BY x.updated_at DESC,x.id LIMIT 1
 ) l ON true
 WHERE r.org_id=p_org AND (p_only IS NULL OR r.id=p_only) AND r.direction='inbound'
 AND NOT r.is_sample AND NOT p.is_sample AND NOT c.is_sample
$$;
REVOKE ALL ON FUNCTION public.partner_update_candidates(uuid,uuid) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.referral_workspace(p_org uuid, p_quarter date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE result jsonb; q_end date := (p_quarter + interval '3 months')::date;
BEGIN
 IF auth.uid() IS NULL OR p_org IS NULL OR p_org IS DISTINCT FROM public.current_org_id()
    OR p_quarter IS NULL OR p_quarter<>date_trunc('quarter',p_quarter::timestamp)::date THEN
   RAISE EXCEPTION 'Check workspace and quarter'; END IF;
 SELECT jsonb_build_object(
 -- Keep the original author's outstanding receipt visible after a stage change.
 -- Never attach the new milestone's release or address to an old draft.
 'updates', coalesce((WITH candidates AS (SELECT * FROM public.partner_update_candidates(p_org))
   SELECT jsonb_agg(item) FROM (
     SELECT to_jsonb(c) || jsonb_build_object('state',u.state,'at',u.changed_at,'mine',u.actor=auth.uid()) AS item
     FROM candidates c LEFT JOIN public.partner_updates u
       ON (u.referral_id,u.case_id,u.partner_id,u.milestone)=(c.ref_id,c.case_id,c.partner_id,c.milestone)
     UNION ALL
     SELECT jsonb_build_object('ref_id',c.ref_id,'case_id',c.case_id,'partner_id',c.partner_id,
       'milestone',u.milestone,'state',u.state,'at',u.changed_at,'mine',true,
       'email','','release_id',NULL,'version',NULL,'portal',false)
     FROM candidates c JOIN public.partner_updates u
       ON (u.referral_id,u.case_id,u.partner_id)=(c.ref_id,c.case_id,c.partner_id)
     WHERE u.milestone<>c.milestone AND u.actor=auth.uid() AND u.state='review'
   ) entries), '[]'),
 'plans', coalesce((SELECT jsonb_object_agg(a.case_id,jsonb_build_object('arrival',a.arrival_by,'hold',a.hold_until,'program',a.program))
   FROM public.case_admission_plans a WHERE a.org_id=p_org),'{}'),
 'events', coalesce((SELECT jsonb_object_agg(case_id,at) FROM (
   SELECT case_id,max(occurred_at) at FROM public.case_events WHERE org_id=p_org AND kind IN ('call','text','email','meeting','referral','status_change') GROUP BY case_id) e),'{}'),
 'handoffs', coalesce((SELECT jsonb_object_agg(referral_id,jsonb_build_object('status',status,'at',updated_at))
   FROM public.referral_handoffs WHERE org_id=p_org AND revoked_at IS NULL AND status<>'closed'),'{}'),
 'preferences', coalesce((SELECT jsonb_object_agg(p.id,to_jsonb(f)) FROM public.partner_contact_preferences f JOIN public.partners p ON p.id=f.partner_id WHERE p.org_id=p_org AND NOT p.is_sample),'{}'),
 'reviews', coalesce((SELECT jsonb_object_agg(p.id,to_jsonb(v)) FROM public.partner_reviews v JOIN public.partners p ON p.id=v.partner_id WHERE p.org_id=p_org AND NOT p.is_sample AND v.quarter=p_quarter),'{}'),
 'commitments', coalesce((SELECT jsonb_object_agg(partner_id,to_jsonb(b)) FROM (
   SELECT partner_id,count(*) due,count(*) FILTER(WHERE status='done') done,
   count(*) FILTER(WHERE status='open' AND coalesce(snoozed_until,due_on)<current_date) overdue
   FROM public.follow_ups WHERE org_id=p_org AND kind='partner_promise' AND NOT is_sample
    AND due_on>=p_quarter AND due_on<q_end GROUP BY partner_id) b),'{}'),
 'answers', coalesce((SELECT jsonb_object_agg(partner_id,to_jsonb(b)) FROM (
   SELECT a.partner_id,count(*) asked,count(a.responded_at) answered,
    CASE WHEN count(a.responded_at)>=5 THEN round(avg(extract(epoch FROM (a.responded_at-a.created_at))/3600),1) END hours,
    CASE WHEN count(*) FILTER(WHERE a.bed_available IN ('no','waitlist'))>=5 THEN count(*) FILTER(WHERE a.bed_available IN ('no','waitlist')) END beds,
    CASE WHEN count(*) FILTER(WHERE a.likely_accept='no' OR a.status='declined')>=5 THEN count(*) FILTER(WHERE a.likely_accept='no' OR a.status='declined') END declines
   FROM public.placement_request_recipients a JOIN public.placement_requests q ON q.id=a.request_id AND q.org_id=a.org_id
   JOIN public.partners p ON p.id=a.partner_id AND p.org_id=a.org_id
   WHERE a.org_id=p_org AND NOT p.is_sample AND q.status<>'cancelled' AND a.created_at>=p_quarter AND a.created_at<q_end
   GROUP BY a.partner_id HAVING count(*)>=5) b),'{}')
 ) INTO result;
 RETURN result;
END $$;

CREATE FUNCTION public.save_partner_work(p_org uuid,p_partner uuid,p_kind text,p_value text,p_hours text DEFAULT '',p_quarter date DEFAULT NULL,p_due date DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE step uuid:=gen_random_uuid();
BEGIN
 IF auth.uid() IS NULL OR p_org IS DISTINCT FROM public.current_org_id() OR NOT EXISTS(
   SELECT FROM public.partners WHERE id=p_partner AND org_id=p_org AND NOT is_sample
 ) THEN RAISE EXCEPTION 'Refresh your workspace'; END IF;
 IF p_kind='preference' THEN
   INSERT INTO public.partner_contact_preferences VALUES(p_partner,p_value,trim(p_hours))
   ON CONFLICT(partner_id) DO UPDATE SET channel=excluded.channel,hours=excluded.hours;
 ELSIF p_kind='review' AND p_due>=current_date-1 AND p_quarter=date_trunc('quarter',p_quarter::timestamp)::date THEN
   INSERT INTO public.partner_reviews VALUES(p_partner,p_quarter,trim(p_value),p_due,step);
   INSERT INTO public.follow_ups(id,org_id,owner_id,assigned_to,kind,partner_id,title,due_on,status)
    VALUES(step,p_org,auth.uid(),auth.uid(),'partner_promise',p_partner,trim(p_value),p_due,'open');
 ELSE RAISE EXCEPTION 'Check the review period and due date'; END IF;
END $$;

-- Reserve the reviewed milestone before opening Mail. A handoff to an
-- external composer is never itself a receipt. Recording a send only
-- acknowledges work already done, even if the case moved meanwhile.
CREATE FUNCTION public.partner_update_action(p_org uuid,p_ref uuid,p_case uuid,p_partner uuid,p_step text,p_release uuid,p_email text,p_action text,p_version timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE u public.partner_updates; c record;
BEGIN
 IF auth.uid() IS NULL OR p_org IS NULL OR p_org IS DISTINCT FROM public.current_org_id() THEN RAISE EXCEPTION 'Workspace changed'; END IF;
 PERFORM 1 FROM public.referrals WHERE id=p_ref AND org_id=p_org AND partner_id=p_partner AND case_id=p_case
   AND direction='inbound' AND NOT is_sample FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Referral changed'; END IF;
 SELECT * INTO u FROM public.partner_updates WHERE referral_id=p_ref AND case_id=p_case AND partner_id=p_partner AND milestone=p_step FOR UPDATE;
 IF p_action='sent' AND u.state='sent' AND u.actor=auth.uid() THEN RETURN; END IF;
 IF p_action IN ('cancel','sent') THEN
   IF u.actor IS DISTINCT FROM auth.uid() OR u.state<>'review' THEN RAISE EXCEPTION 'Refresh this update'; END IF;
   IF p_action='cancel' THEN
    DELETE FROM public.partner_updates WHERE referral_id=p_ref AND case_id=p_case AND partner_id=p_partner AND milestone=p_step;
   ELSE
    UPDATE public.partner_updates SET state='sent',changed_at=now() WHERE referral_id=p_ref AND case_id=p_case AND partner_id=p_partner AND milestone=p_step;
    INSERT INTO public.touches(org_id,owner_id,partner_id,kind,note,occurred_at)
     VALUES(p_org,auth.uid(),p_partner,'email','Referral update sent',now());
   END IF;
   RETURN;
 END IF;
 SELECT * INTO c FROM public.partner_update_candidates(p_org,p_ref);
 IF NOT FOUND OR c.milestone IS DISTINCT FROM p_step OR c.portal OR p_action IS NULL OR p_action NOT IN ('skip','review') THEN RAISE EXCEPTION 'Refresh this referral'; END IF;
 IF p_action='review' AND (c.release_id IS NULL OR c.version IS DISTINCT FROM p_version OR c.release_id IS DISTINCT FROM p_release OR c.email IS DISTINCT FROM p_email
    OR coalesce(c.email,'') !~ '^[A-Za-z0-9_.+%-]+@[A-Za-z0-9.-]+[.][A-Za-z]{2,}$') THEN RAISE EXCEPTION 'Check recipient and release'; END IF;
 IF u.state IS NOT NULL AND (u.state<>'review' OR u.changed_at>now()-interval '30 minutes') THEN RAISE EXCEPTION 'Already handled or in review'; END IF;
 INSERT INTO public.partner_updates VALUES(p_ref,p_partner,p_case,p_step,CASE WHEN p_action='skip' THEN 'skipped' ELSE 'review' END,auth.uid(),now())
 ON CONFLICT(referral_id,partner_id,case_id,milestone) DO UPDATE SET actor=excluded.actor,state=excluded.state,changed_at=now();
END $$;
REVOKE ALL ON FUNCTION public.referral_workspace(uuid,date),public.save_partner_work(uuid,uuid,text,text,text,date,date),public.partner_update_action(uuid,uuid,uuid,uuid,text,uuid,text,text,timestamptz) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.referral_workspace(uuid,date),public.save_partner_work(uuid,uuid,text,text,text,date,date),public.partner_update_action(uuid,uuid,uuid,uuid,text,uuid,text,text,timestamptz) TO authenticated;
COMMIT;
