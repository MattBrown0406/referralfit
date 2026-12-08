-- Placement outcome reports (docs/OUTCOME_REPORTS.md).
--
-- For a practice: per program partner it refers to, over a period chosen by
-- referral date, how its outbound referrals turned out. Referrals sent,
-- admitted, and for each admitted client exactly one of: still in care,
-- completed the program, stepped down or transferred, left early (against
-- advice or administrative discharge), or not known.
--
-- One read: placement_outcome_report(p_since, p_partner_id). Every member
-- of the practice (Owner, Admin, Staff) may call it: counts only, no money,
-- no client labels, no case ids. Workspace-scoped through current_org_id().
--
-- Where each admitted client lands, first match wins:
--   1. the program's discharge handoff (20261208140000): completed;
--      stepped_down or transferred; ama or administrative (left early).
--   2. the practice's own check-in (20261001160000): completed = true is
--      completed, completed = false ("left before completing") is left
--      early, still_enrolled = true with a check-in in the last 120 days is
--      still in care.
--   3. a partner linked to a Directory listing, admitted on or after
--      2026-12-08 (when programs could first send handoffs) and in the last
--      120 days: still in care (the program has not sent the discharge yet).
--   4. otherwise not known.
--
-- No money of any kind. Nothing here reads or writes a fee, a payment or a
-- quote, and nothing ties a referral to a payment.
--
-- New function only. Nothing an older build (1.5.0, 1.6.0) or the portal
-- calls changes.
--
-- Transit-safe: ASCII only, no backslashes.

BEGIN;

CREATE OR REPLACE FUNCTION public.placement_outcome_report(p_since date DEFAULT NULL, p_partner_id uuid DEFAULT NULL)
RETURNS TABLE (partner_id uuid, partner_name text, global_partner_id uuid, practice_name text,
               sent integer, admitted integer, still_in_care integer, completed integer,
               stepped_down integer, left_early integer, unknown_outcome integer,
               program_reported integer, last_referred_on date)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  WITH me AS (
    SELECT public.current_org_id() AS org_id
     WHERE auth.uid() IS NOT NULL
  ),
  refs AS (
    SELECT r.id AS referral_id, r.org_id, p.id AS partner_id,
           coalesce(nullif(btrim(p.organization), ''), nullif(btrim(p.name), ''), 'Program') AS partner_name,
           p.global_partner_id, r.referred_on,
           (r.admitted IS TRUE OR (r.admitted IS NULL AND r.outcome = 'Placed')) AS is_admitted,
           coalesce(r.admitted_on, r.referred_on) AS admit_day,
           r.completed AS done, r.still_enrolled AS enrolled, r.last_check_in_at AS checked_at
      FROM me
      JOIN public.referrals r ON r.org_id = me.org_id
      JOIN public.partners p ON p.id = r.partner_id AND p.org_id = r.org_id
      LEFT JOIN public.cases c ON c.id = r.case_id AND c.org_id = r.org_id
     WHERE r.direction = 'outbound'
       AND NOT r.is_sample AND NOT p.is_sample AND NOT coalesce(c.is_sample, false)
       AND (p_since IS NULL OR r.referred_on >= p_since)
       AND (p_partner_id IS NULL OR r.partner_id = p_partner_id)
  ),
  classed AS (
    SELECT f.*, h.discharge_type IS NOT NULL AND f.is_admitted AS reported,
           CASE
             WHEN NOT f.is_admitted THEN 'not_admitted'
             WHEN h.discharge_type = 'completed' THEN 'completed'
             WHEN h.discharge_type IN ('stepped_down', 'transferred') THEN 'stepped_down'
             WHEN h.discharge_type IN ('ama', 'administrative') THEN 'left_early'
             WHEN f.done IS TRUE THEN 'completed'
             WHEN f.done IS FALSE THEN 'left_early'
             WHEN f.enrolled IS TRUE AND f.checked_at >= now() - interval '120 days' THEN 'still_in_care'
             WHEN f.global_partner_id IS NOT NULL AND f.admit_day >= DATE '2026-12-08'
                  AND f.admit_day >= current_date - 120 THEN 'still_in_care'
             ELSE 'unknown'
           END AS bucket
      FROM refs f
      LEFT JOIN public.discharge_handoffs h ON h.referral_id = f.referral_id
  )
  SELECT x.partner_id, x.partner_name, x.global_partner_id, public.placement_practice_name(x.org_id),
         count(*)::int,
         count(*) FILTER (WHERE x.is_admitted)::int,
         count(*) FILTER (WHERE x.bucket = 'still_in_care')::int,
         count(*) FILTER (WHERE x.bucket = 'completed')::int,
         count(*) FILTER (WHERE x.bucket = 'stepped_down')::int,
         count(*) FILTER (WHERE x.bucket = 'left_early')::int,
         count(*) FILTER (WHERE x.bucket = 'unknown')::int,
         count(*) FILTER (WHERE x.reported)::int,
         max(x.referred_on)
    FROM classed x
   GROUP BY x.partner_id, x.partner_name, x.global_partner_id, x.org_id
   ORDER BY count(*) DESC, x.partner_name, x.partner_id
$$;
REVOKE ALL ON FUNCTION public.placement_outcome_report(date, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.placement_outcome_report(date, uuid) TO authenticated;

COMMIT;
