-- A recommendation shared with the family does not contact the program.
-- Keep referral, assignment, reminder and timeline writes atomic for both audiences.
CREATE OR REPLACE FUNCTION public.finalize_match_packet(p_expected_owner_id uuid,p_referral jsonb,p_match jsonb,p_touch jsonb,p_follow_up jsonb,p_event jsonb DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  v_owner_id uuid := auth.uid();
  v_org_id uuid := public.current_org_id();
  v_updated integer;
BEGIN
  IF v_owner_id IS NULL OR v_owner_id<>p_expected_owner_id THEN RAISE EXCEPTION 'Authenticated account changed' USING ERRCODE='42501'; END IF;
  IF v_org_id IS NULL THEN RAISE EXCEPTION 'Workspace membership required' USING ERRCODE='42501'; END IF;
  IF p_match IS NOT NULL AND p_match<>'null'::jsonb THEN
    PERFORM public.upsert_match_profile_from_json(p_match, 'Referred');
  END IF;
  INSERT INTO public.referrals (id,owner_id,partner_id,direction,referred_on,client_label,outcome,note,packet_sent_at,match_profile_id,case_id,admitted,admitted_on,family_experience,outcome_note)
  VALUES ((p_referral->>'id')::uuid,v_owner_id,(p_referral->>'partner_id')::uuid,p_referral->>'direction',(p_referral->>'referred_on')::date,p_referral->>'client_label',p_referral->>'outcome',coalesce(p_referral->>'note',''),nullif(p_referral->>'packet_sent_at','')::timestamptz,nullif(p_referral->>'match_profile_id','')::uuid,nullif(p_referral->>'case_id','')::uuid,nullif(p_referral->>'admitted','')::boolean,nullif(p_referral->>'admitted_on','')::date,nullif(p_referral->>'family_experience','')::smallint,coalesce(p_referral->>'outcome_note',''))
  ON CONFLICT (id) DO UPDATE SET packet_sent_at=EXCLUDED.packet_sent_at,match_profile_id=EXCLUDED.match_profile_id,case_id=EXCLUDED.case_id WHERE referrals.org_id=v_org_id;
  IF p_match IS NOT NULL AND p_match<>'null'::jsonb THEN
    UPDATE public.match_profiles SET status=p_match->>'status',assigned_partner_id=nullif(p_match->>'assigned_partner_id','')::uuid,referral_id=(p_referral->>'id')::uuid,updated_at=now() WHERE id=(p_match->>'id')::uuid AND org_id=v_org_id;
    GET DIAGNOSTICS v_updated=ROW_COUNT; IF v_updated<>1 THEN RAISE EXCEPTION 'Owned match was not found'; END IF;
  END IF;
  IF p_touch IS NOT NULL AND p_touch <> 'null'::jsonb THEN
    INSERT INTO public.touches (id,owner_id,partner_id,kind,note,occurred_at) VALUES ((p_touch->>'id')::uuid,v_owner_id,(p_touch->>'partner_id')::uuid,p_touch->>'kind',coalesce(p_touch->>'note',''),(p_touch->>'occurred_at')::timestamptz) ON CONFLICT (id) DO NOTHING;
  END IF;
  INSERT INTO public.follow_ups (id,owner_id,partner_id,referral_id,case_id,title,due_on,status,completed_at,note,kind,due_time,waiting_on,snoozed_until)
  VALUES ((p_follow_up->>'id')::uuid,v_owner_id,nullif(p_follow_up->>'partner_id','')::uuid,(p_referral->>'id')::uuid,nullif(p_follow_up->>'case_id','')::uuid,p_follow_up->>'title',(p_follow_up->>'due_on')::date,coalesce(p_follow_up->>'status','open'),nullif(p_follow_up->>'completed_at','')::timestamptz,coalesce(p_follow_up->>'note',''),coalesce(p_follow_up->>'kind','follow_up'),nullif(p_follow_up->>'due_time','')::time,coalesce(p_follow_up->>'waiting_on',''),nullif(p_follow_up->>'snoozed_until','')::date) ON CONFLICT (id) DO NOTHING;
  IF p_event IS NOT NULL AND p_event<>'null'::jsonb THEN
    INSERT INTO public.case_events (id,owner_id,case_id,kind,body,contact_id,referral_id,document_id,occurred_at) VALUES ((p_event->>'id')::uuid,v_owner_id,(p_event->>'case_id')::uuid,p_event->>'kind',p_event->>'body',nullif(p_event->>'contact_id','')::uuid,(p_referral->>'id')::uuid,nullif(p_event->>'document_id','')::uuid,coalesce(nullif(p_event->>'occurred_at','')::timestamptz,now())) ON CONFLICT (id) DO NOTHING;
  END IF;
END $$;
