BEGIN;
ALTER TABLE public.ai_assist_runs DROP CONSTRAINT ai_assist_runs_kind_check;
ALTER TABLE public.ai_assist_runs ADD CONSTRAINT ai_assist_runs_kind_check
 CHECK(kind IN ('explain_matches','level_of_care','read_card','conferences','documentation'));
CREATE OR REPLACE FUNCTION public.ai_assist_daily_limit(p_kind text) RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT CASE p_kind WHEN 'explain_matches' THEN 100 WHEN 'level_of_care' THEN 60
 WHEN 'read_card' THEN 30 WHEN 'conferences' THEN 12 WHEN 'documentation' THEN 30 ELSE 0 END
$$;

-- Store only decisions. Recompute the work list from the underlying records.
CREATE TABLE public.readiness_reviews (
 case_id uuid NOT NULL REFERENCES public.cases ON DELETE CASCADE,
 issue text NOT NULL, assignee uuid REFERENCES auth.users ON DELETE SET NULL,
 due date NOT NULL, review_until date, resolution text NOT NULL DEFAULT '',
 version integer NOT NULL DEFAULT 1, PRIMARY KEY(case_id,issue)
);
ALTER TABLE public.readiness_reviews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.readiness_reviews FROM PUBLIC,anon,authenticated;

-- Keep linked expenses visible even if a colleague tries to remove an otherwise empty event.
CREATE FUNCTION public.keep_costed_event() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF OLD.kind='conference' AND EXISTS(SELECT FROM public.orgs WHERE id=OLD.org_id)
 AND EXISTS(SELECT FROM public.practice_items WHERE org_id=OLD.org_id AND kind='expense' AND details->>'conference'=OLD.id::text)
 THEN RAISE EXCEPTION 'Review conference expenses before deleting this event'; END IF;
 RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION public.keep_costed_event() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER keep_costed_event BEFORE DELETE ON public.practice_items FOR EACH ROW EXECUTE FUNCTION public.keep_costed_event();

CREATE FUNCTION public.practice_readiness(p_day date)
RETURNS TABLE(case_id uuid, issue text, title text, action text, assignee uuid, due date,
 review_until date, resolution text, version int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 WITH active AS (
 SELECT c.id,c.org_id,c.status,c.created_at::date started,coalesce(a.user_id,o.user_id) responsible
 FROM public.cases c
 JOIN public.org_members o ON o.org_id=c.org_id AND o.role='owner'
 LEFT JOIN public.org_members a ON a.org_id=c.org_id AND a.user_id=c.assigned_to
 WHERE c.org_id=public.current_org_id() AND NOT c.is_sample AND c.status NOT IN ('closed','lost')
 ), sent AS (
 SELECT r.*,p.global_partner_id,coalesce(nullif(p.organization,''),p.name) destination
 FROM public.referrals r JOIN active c ON c.id=r.case_id AND c.org_id=r.org_id
 JOIN public.partners p ON p.id=r.partner_id AND p.org_id=c.org_id
 WHERE r.direction='outbound' AND NOT r.is_sample AND NOT p.is_sample
 ), releases AS (
 SELECT r.* FROM public.case_releases r JOIN active c ON c.id=r.case_id
 WHERE r.client_signed AND r.revoked_at IS NULL AND r.signed_on<=p_day AND (r.expires_on IS NULL OR r.expires_on>=p_day)
 ), checks(cid,k,label,instruction,deadline) AS (
 SELECT c.id,'agreement','Service agreement','Check for a signed service agreement in Documents.',coalesce((SELECT min(h.entered_at::date) FROM public.case_stage_history h WHERE h.case_id=c.id AND h.status IN ('engaged','intervention','placed','aftercare')),c.started)
 FROM active c WHERE c.status IN ('engaged','intervention','placed','aftercare')
 AND NOT EXISTS(SELECT FROM public.case_documents d WHERE d.case_id=c.id AND d.label ~* '(service|client|engagement|fee).*agreement|signed agreement' AND d.label !~* 'unsigned|draft|pending')
 UNION ALL
 SELECT r.case_id,'release:'||r.id,'Check release · '||r.destination,
 'Verify a client-signed release for this recipient before sharing.',r.referred_on
 FROM sent r WHERE NOT EXISTS(SELECT FROM releases x WHERE x.case_id=r.case_id AND
 (x.recipient_partner_id=r.partner_id OR x.recipient_listing_id=r.global_partner_id))
 UNION ALL
 SELECT x.case_id,'expiry:'||x.id||':'||x.expires_on,'Release expires '||x.expires_on||' · '||x.recipient_name,
 'Review renewal or stop sharing before expiry.',x.expires_on-14 FROM releases x WHERE x.expires_on<=p_day+30
 UNION ALL
 SELECT r.case_id,'receipt:'||h.id,'Receipt unconfirmed · '||r.destination,
 'Check the handoff in Referrals and contact the program.',h.created_at::date+1
 FROM sent r JOIN public.referral_handoffs h ON h.referral_id=r.id AND h.org_id=r.org_id
 WHERE h.revoked_at IS NULL AND h.status='sent'
 UNION ALL
 SELECT r.case_id,'admit:'||r.id,'Admission unconfirmed · '||r.destination,
 'Contact admissions and record the outcome under Referral partners.',r.referred_on+1
 FROM sent r WHERE r.admitted IS NULL AND r.outcome<>'Placed'
 UNION ALL
 SELECT c.id,'placement','Confirm admission','Record the admitting program and outcome.',c.started
 FROM active c WHERE c.status='placed' AND NOT EXISTS(SELECT FROM sent r WHERE r.case_id=c.id)
 UNION ALL
 SELECT f.case_id,'update:'||f.id||':'||f.due_on,'Family follow-up · '||f.title,
 'Check the contact instructions and complete or reschedule the follow-up.',f.due_on
 FROM public.follow_ups f JOIN active c ON c.id=f.case_id AND c.org_id=f.org_id
 WHERE f.status='open' AND f.due_on<p_day AND f.partner_id IS NULL AND NOT f.is_sample AND (f.snoozed_until IS NULL OR f.snoozed_until<=p_day)
 AND (f.contact_id IS NOT NULL OR f.kind IN ('promised_call','first_call','check_in','consult') OR f.title ~* 'family|caregiver')
 UNION ALL
 SELECT c.id,'aftercare','Aftercare plan','Review discharge instructions and confirm continuing care.',c.started
 FROM active c WHERE c.status='aftercare' AND NOT EXISTS(SELECT FROM sent r JOIN public.discharge_handoffs h ON h.referral_id=r.id WHERE r.case_id=c.id)
 AND NOT EXISTS(SELECT FROM public.case_documents d WHERE d.case_id=c.id AND d.label ~* 'aftercare plan|discharge plan')
 UNION ALL
 SELECT r.case_id,'handoff:'||r.id,'Discharge · '||r.destination,
 'Review the discharge handoff and acknowledge receipt.',coalesce(h.discharged_on,d.planned_on)
 FROM sent r LEFT JOIN public.discharge_handoffs h ON h.referral_id=r.id LEFT JOIN public.discharge_plans d ON d.referral_id=r.id
 WHERE h.received_at IS NULL AND (h.id IS NOT NULL OR d.planned_on<=p_day)
 UNION ALL
 SELECT i.case_id,'milestone:'||i.id,'Milestone · '||i.title,
 'Review progress in Case management.',i.day FROM public.practice_items i JOIN public.practice_items a ON i.parent_id=a.id
 WHERE a.org_id=public.current_org_id() AND a.kind='care' AND NOT a.done AND i.kind IN ('goal','checkin') AND NOT i.done AND i.day<=p_day
 UNION ALL
 SELECT a.case_id,'check:'||a.id||':'||d,'Day '||d||' check-in','Log the check-in under Case management.',a.day+d::integer
 FROM public.practice_items a CROSS JOIN LATERAL unnest(string_to_array(a.details->>'days',',')) d
 WHERE a.org_id=public.current_org_id() AND a.kind='care' AND NOT a.done AND coalesce(a.details->>('check'||d),'')='' AND a.day+d::integer<=p_day
 )
 SELECT c.id,k,label,instruction,coalesce(m.user_id,c.responsible),coalesce(x.due,deadline),x.review_until,
 coalesce(x.resolution,''),coalesce(x.version,0)
 FROM checks JOIN active c ON c.id=cid LEFT JOIN public.readiness_reviews x ON x.case_id=cid AND x.issue=k
 LEFT JOIN public.org_members m ON m.user_id=x.assignee AND m.org_id=c.org_id
$$;
CREATE FUNCTION public.review_readiness(p_org uuid,p_actor uuid,p_case uuid,p_issue text,p_day date,
 p_assignee uuid,p_due date,p_until date,p_note text,p_version int)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE label text;
BEGIN
 IF auth.uid() IS NULL OR p_actor IS DISTINCT FROM auth.uid() OR p_org IS DISTINCT FROM public.current_org_id()
 OR NOT EXISTS(SELECT FROM public.org_members WHERE org_id=p_org AND user_id=p_assignee)
 OR abs(p_day-current_date)>1 OR p_due IS NULL OR length(p_note)>500
 OR (p_until IS NOT NULL AND (p_until<=p_day OR p_until>p_day+365 OR coalesce(trim(p_note),'')=''))
 THEN RAISE EXCEPTION 'Check the member, review dates and resolution'; END IF;
 PERFORM 1 FROM public.cases WHERE id=p_case AND org_id=p_org FOR UPDATE;
 SELECT title INTO label FROM public.practice_readiness(p_day) WHERE case_id=p_case AND issue=p_issue AND version=p_version;
 IF NOT FOUND THEN RAISE EXCEPTION 'Refresh case readiness'; END IF;
 INSERT INTO public.readiness_reviews VALUES(p_case,p_issue,p_assignee,p_due,p_until,trim(p_note),1)
 ON CONFLICT(case_id,issue) DO UPDATE SET assignee=p_assignee,due=p_due,review_until=p_until,resolution=trim(p_note),version=p_version+1;
 INSERT INTO public.case_events(org_id,owner_id,case_id,kind,body)
 VALUES(p_org,p_actor,p_case,'system','Case review · '||label||' · due '||p_due||coalesce(' · reviewed until '||p_until,'')||' '||trim(p_note));
END $$;
REVOKE ALL ON FUNCTION public.practice_readiness(date),public.review_readiness(uuid,uuid,uuid,text,date,uuid,date,date,text,int) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.practice_readiness(date),public.review_readiness(uuid,uuid,uuid,text,date,uuid,date,date,text,int) TO authenticated;

-- Aggregate associations only. Count each inbound case once after the first completed meeting.
CREATE FUNCTION public.conference_results(p_event uuid,p_months int,p_day date)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 WITH event AS (SELECT * FROM public.practice_items WHERE id=p_event AND kind='conference'
 AND org_id=public.current_org_id() AND p_months IN (3,6,12)),
 contacts AS (
 SELECT i.partner_id,min(i.day) met,least(p_day,((e.details->>'end')::date+make_interval(months=>p_months))::date) cutoff
 FROM event e JOIN public.practice_items i ON i.parent_id=e.id AND i.org_id=e.org_id
 WHERE i.done AND i.details->>'type'='Meeting' AND i.day<=p_day AND i.partner_id IS NOT NULL
 GROUP BY i.partner_id,e.details
 ), inbound AS (
 SELECT c.id,min(r.referred_on) referred,max(t.cutoff) cutoff
 FROM contacts t JOIN public.referrals r ON r.partner_id=t.partner_id
 JOIN public.cases c ON c.id=r.case_id AND c.org_id=r.org_id
 WHERE r.org_id=public.current_org_id() AND r.direction='inbound' AND NOT r.is_sample AND NOT c.is_sample
 AND r.referred_on BETWEEN t.met AND t.cutoff GROUP BY c.id
 ), firsts AS (
 SELECT i.id,i.referred,i.cutoff,
 min(h.entered_at::date) FILTER(WHERE h.status='consult') consult,
 min(h.entered_at::date) FILTER(WHERE h.status IN ('engaged','intervention')) engaged
 FROM inbound i JOIN public.case_stage_history h ON h.case_id=i.id GROUP BY i.id,i.referred,i.cutoff
 )
 SELECT jsonb_build_object('cases',(SELECT count(*) FROM inbound),
 'consults',count(*) FILTER(WHERE consult BETWEEN referred AND cutoff),
 'engagements',count(*) FILTER(WHERE engaged BETWEEN referred AND cutoff)) FROM firsts
$$;
REVOKE ALL ON FUNCTION public.conference_results(uuid,int,date) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.conference_results(uuid,int,date) TO authenticated;

-- Approval writes an ordinary case note. A retry of the same approval cannot duplicate it.
CREATE FUNCTION public.approve_case_draft(p_org uuid,p_actor uuid,p_case uuid,p_id uuid,p_kind text,p_text text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF auth.uid() IS NULL OR p_actor IS DISTINCT FROM auth.uid() OR p_org IS DISTINCT FROM public.current_org_id()
 OR NOT EXISTS(SELECT FROM public.cases WHERE id=p_case AND org_id=p_org AND NOT is_sample)
 OR p_kind NOT IN ('Case note','Family summary','Progress report','Goals and milestones','Partner follow-up','Commitments')
 OR length(trim(p_text)) NOT BETWEEN 1 AND 4000 THEN RAISE EXCEPTION 'Check the case and draft'; END IF;
 INSERT INTO public.case_events(id,owner_id,org_id,case_id,kind,body)
 VALUES(p_id,p_actor,p_org,p_case,'note',p_kind||' · reviewed'||chr(10)||trim(p_text))
 ON CONFLICT(id) DO NOTHING;
 IF NOT FOUND AND NOT EXISTS(SELECT FROM public.case_events WHERE id=p_id AND case_id=p_case
 AND owner_id=p_actor AND body=p_kind||' · reviewed'||chr(10)||trim(p_text)) THEN RAISE EXCEPTION 'Refresh before saving'; END IF;
END $$;
REVOKE ALL ON FUNCTION public.approve_case_draft(uuid,uuid,uuid,uuid,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.approve_case_draft(uuid,uuid,uuid,uuid,text,text) TO authenticated;

-- Only an approved program onboarding process can bind a Kipu episode. No lookup by name.
-- The original practice id deliberately stays pinned if a case moves.
CREATE TABLE public.kipu_links (
 referral_id uuid PRIMARY KEY REFERENCES public.referrals ON DELETE CASCADE,
 practice_id uuid NOT NULL REFERENCES public.orgs ON DELETE CASCADE,
 case_id uuid NOT NULL REFERENCES public.cases ON DELETE CASCADE,
 partner_id uuid NOT NULL REFERENCES public.partners ON DELETE CASCADE,
 location_id integer NOT NULL CHECK(location_id>0),
 episode_id integer NOT NULL CHECK(episode_id>0), master_id uuid NOT NULL,
 approved_through date NOT NULL, disabled_at timestamptz, last_import text,
 UNIQUE(practice_id,partner_id,episode_id,master_id)
);
ALTER TABLE public.kipu_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.kipu_links FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.kipu_access(p_actor uuid,p_org uuid,p_case uuid,p_ref uuid,p_expected jsonb DEFAULT NULL,
 p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE link jsonb; prior text;
BEGIN
 SELECT jsonb_build_object('partner',k.partner_id,'episode',k.episode_id,'master',k.master_id,'location',k.location_id,'release',x.id,'assessment',x.share_assessment),k.last_import
 INTO link,prior FROM public.kipu_links k
 JOIN public.org_members m ON m.org_id=k.practice_id AND m.user_id=p_actor
 JOIN public.cases c ON c.id=k.case_id AND c.org_id=k.practice_id AND NOT c.is_sample
 JOIN public.referrals r ON r.id=k.referral_id AND r.case_id=c.id AND r.org_id=c.org_id AND r.direction='outbound' AND NOT r.is_sample
 JOIN public.partners p ON p.id=k.partner_id AND p.org_id=c.org_id AND r.partner_id=p.id AND NOT p.is_sample
 JOIN public.case_releases x ON x.case_id=c.id AND x.org_id=c.org_id
 WHERE k.referral_id=p_ref AND k.practice_id=p_org AND k.case_id=p_case AND k.disabled_at IS NULL
 AND k.approved_through>=current_date AND (m.role IN ('owner','admin') OR m.user_id=c.assigned_to)
 AND (x.recipient_partner_id=p.id OR (x.recipient_partner_id IS NULL AND x.recipient_listing_id=p.global_partner_id))
 AND x.share_attendance AND x.share_discharge AND x.share_treatment_plan AND x.client_signed
 AND x.revoked_at IS NULL AND x.signed_on<=current_date AND x.expires_on>=current_date
 ORDER BY x.expires_on DESC,x.id LIMIT 1 FOR UPDATE OF k FOR SHARE OF x,m,r,c,p;
 IF link IS NULL OR (p_expected IS NOT NULL AND link<>p_expected) THEN RETURN NULL; END IF;
 IF p_note IS NOT NULL THEN
   IF p_expected IS NULL OR length(p_note) NOT BETWEEN 1 AND 1500 THEN RAISE EXCEPTION 'Review again'; END IF;
   IF prior IS DISTINCT FROM p_note THEN
     INSERT INTO public.case_events(org_id,owner_id,case_id,referral_id,kind,body)
     VALUES(p_org,p_actor,p_case,p_ref,'note','Kipu · reviewed program update'||chr(10)||p_note);
     UPDATE public.kipu_links SET last_import=p_note WHERE referral_id=p_ref;
   END IF;
 END IF;
 RETURN link;
END $$;
REVOKE ALL ON FUNCTION public.kipu_access(uuid,uuid,uuid,uuid,jsonb,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.kipu_access(uuid,uuid,uuid,uuid,jsonb,text) TO service_role;
CREATE OR REPLACE FUNCTION public.org_move_workspace_rows(p_from uuid, p_to uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- The program authorized the original practice only. Re-link after a new authorization.
  DELETE FROM public.kipu_links WHERE practice_id = p_from;
  DELETE FROM public.visit_access a USING public.practice_visits v WHERE a.visit_id=v.id AND v.org_id=p_from;
  UPDATE public.practice_visits SET state='Cancelled',version=version+1,changed=now()
    WHERE org_id=p_from AND state='Offered';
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
NOTIFY pgrst,'reload schema';
COMMIT;
