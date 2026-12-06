-- 20261206100000_stay_length_price.sql: a program's price for its usual stay
-- (1 week, 2 weeks, 30, 60 or 90 days), with monthly_cost kept as the 30-day
-- equivalent everything else reads.
BEGIN;
SELECT plan(30);

INSERT INTO auth.users (id, email)
VALUES ('e1000000-0000-0000-0000-0000000000e1', 'stay-practice@example.test'),
       ('e2000000-0000-0000-0000-0000000000e2', 'stay-owner@example.test');

-- ─── 1. The 30-day equivalent ───────────────────────────────────────────────
INSERT INTO public.global_partners (id, name, organization, types, phone, website, status, stay_cost, stay_days, monthly_cost)
VALUES ('e3000000-0000-0000-0000-0000000000e3', 'Admissions', 'Ninety Day Ranch', ARRAY['Inpatient'], '(541) 555-0901', 'https://ninety.example', 'active', 45000, 90, 1),
       ('e4000000-0000-0000-0000-0000000000e4', 'House manager', 'Oak Street Sober Living', ARRAY['Sober Living'], '(541) 555-0902', 'https://oak.example', 'active', 1500, 7, 0),
       ('e5000000-0000-0000-0000-0000000000e5', 'Intake', 'Two Week Detox', ARRAY['Detox'], '(541) 555-0903', 'https://twoweek.example', 'active', 20000, 14, 0),
       ('e6000000-0000-0000-0000-0000000000e6', 'Intake', 'Plain Monthly', ARRAY['IOP / PHP'], '(541) 555-0904', 'https://plain.example', 'active', NULL, NULL, 9000);

SELECT is((SELECT monthly_cost FROM public.global_partners WHERE id = 'e3000000-0000-0000-0000-0000000000e3'), 15000,
  '$45,000 for 90 days is $15,000 per 30 days (what ranking and budgets read)');
SELECT is((SELECT monthly_cost FROM public.global_partners WHERE id = 'e4000000-0000-0000-0000-0000000000e4'), 6429,
  'weekly sober living rent of $1,500 is about $6,429 per 30 days');
SELECT is((SELECT monthly_cost FROM public.global_partners WHERE id = 'e5000000-0000-0000-0000-0000000000e5'), 42857,
  'a two-week $20,000 stay is about $42,857 per 30 days');
SELECT is((SELECT (monthly_cost, stay_cost, stay_days)::text FROM public.global_partners WHERE id = 'e6000000-0000-0000-0000-0000000000e6'),
  (9000, NULL::integer, NULL::smallint)::text, 'a monthly cost with no stay is a 30-day price, as before');

SELECT throws_ok(
  $$ UPDATE public.global_partners SET stay_cost = 30000, stay_days = 45 WHERE id = 'e3000000-0000-0000-0000-0000000000e3' $$,
  '23514', NULL, 'only 1 week, 2 weeks, 30, 60 or 90 days');

UPDATE public.global_partners SET stay_cost = 30000 WHERE id = 'e6000000-0000-0000-0000-0000000000e6';
SELECT is((SELECT (monthly_cost, stay_cost, stay_days)::text FROM public.global_partners WHERE id = 'e6000000-0000-0000-0000-0000000000e6'),
  (9000, NULL::integer, NULL::smallint)::text, 'a price with no stay is dropped, never half-saved');

-- ─── 2. A workspace's copy follows the listing ──────────────────────────────
INSERT INTO public.partners (id, owner_id, name, organization, types, phone, monthly_cost, global_partner_id)
VALUES ('e7000000-0000-0000-0000-0000000000e7', 'e1000000-0000-0000-0000-0000000000e1', 'Admissions', 'Ninety Day Ranch',
        ARRAY['Inpatient'], '(541) 555-0901', 15000, 'e3000000-0000-0000-0000-0000000000e3');
SELECT is((SELECT (stay_cost, stay_days, monthly_cost)::text FROM public.partners WHERE id = 'e7000000-0000-0000-0000-0000000000e7'),
  (45000, 90::smallint, 15000)::text, 'a copy made with the listing''s monthly cost takes its stay');

SELECT lives_ok($$ SELECT public.import_global_partner('e5000000-0000-0000-0000-0000000000e5', 'e8000000-0000-0000-0000-0000000000e8') $$,
  'import still works') FROM (SELECT set_config('request.jwt.claim.sub', 'e1000000-0000-0000-0000-0000000000e1', true)) s;
SELECT is((SELECT (stay_cost, stay_days, monthly_cost)::text FROM public.partners WHERE global_partner_id = 'e5000000-0000-0000-0000-0000000000e5'),
  (20000, 14::smallint, 42857)::text, 'importing a listing keeps its two-week price');

UPDATE public.global_partners SET stay_cost = 30000, stay_days = 60 WHERE id = 'e3000000-0000-0000-0000-0000000000e3';
SELECT is((SELECT (stay_cost, stay_days, monthly_cost)::text FROM public.partners WHERE id = 'e7000000-0000-0000-0000-0000000000e7'),
  (30000, 60::smallint, 15000)::text, 'a stay change that keeps the 30-day price still reaches the copy');

UPDATE public.global_partners SET stay_cost = 36000, stay_days = 90 WHERE id = 'e3000000-0000-0000-0000-0000000000e3';
SELECT is((SELECT (stay_cost, stay_days, monthly_cost)::text FROM public.partners WHERE id = 'e7000000-0000-0000-0000-0000000000e7'),
  (36000, 90::smallint, 12000)::text, 'a price change reaches the copy with its stay');

-- An older app writes a monthly cost by itself: a 30-day price.
UPDATE public.global_partners SET monthly_cost = 14000 WHERE id = 'e3000000-0000-0000-0000-0000000000e3';
SELECT is((SELECT (monthly_cost, stay_cost, stay_days)::text FROM public.global_partners WHERE id = 'e3000000-0000-0000-0000-0000000000e3'),
  (14000, NULL::integer, NULL::smallint)::text, 'a monthly cost written alone clears the stay on the listing');
SELECT is((SELECT (monthly_cost, stay_cost, stay_days)::text FROM public.partners WHERE id = 'e7000000-0000-0000-0000-0000000000e7'),
  (14000, NULL::integer, NULL::smallint)::text, '... and on its copies');

-- ─── 3. A workspace's own stay is an override ───────────────────────────────
UPDATE public.global_partners SET stay_cost = 45000, stay_days = 90 WHERE id = 'e3000000-0000-0000-0000-0000000000e3';
SET LOCAL ROLE authenticated;
-- Same 30-day figure ($15,000), another stay: only the stay trigger sees it.
UPDATE public.partners SET stay_cost = 30000, stay_days = 60 WHERE id = 'e7000000-0000-0000-0000-0000000000e7';
RESET ROLE;
SELECT ok((SELECT 'monthly_cost' = ANY (local_overrides) FROM public.partners WHERE id = 'e7000000-0000-0000-0000-0000000000e7'),
  'changing a copy''s stay (even keeping its 30-day figure) marks its cost as the workspace''s own');
UPDATE public.global_partners SET stay_cost = 50000, stay_days = 90 WHERE id = 'e3000000-0000-0000-0000-0000000000e3';
SELECT is((SELECT (stay_cost, stay_days)::text FROM public.partners WHERE id = 'e7000000-0000-0000-0000-0000000000e7'),
  (30000, 60::smallint)::text, 'and the listing no longer overwrites it');

-- Back to the listing when its 30-day figure equals the copy's: the stay
-- must still come back.
UPDATE public.global_partners SET stay_cost = 45000, stay_days = 90 WHERE id = 'e3000000-0000-0000-0000-0000000000e3';
SET LOCAL ROLE authenticated;
SELECT public.clear_partner_override('e7000000-0000-0000-0000-0000000000e7', 'monthly_cost');
RESET ROLE;
SELECT is((SELECT (stay_cost, stay_days, monthly_cost)::text FROM public.partners WHERE id = 'e7000000-0000-0000-0000-0000000000e7'),
  (45000, 90::smallint, 15000)::text, 'going back to the listing''s cost takes its stay');

-- A person's own monthly cost is a 30-day price, even when it equals the
-- listing's 30-day figure.
SET LOCAL ROLE authenticated;
UPDATE public.partners SET monthly_cost = 14000 WHERE id = 'e7000000-0000-0000-0000-0000000000e7';
UPDATE public.partners SET monthly_cost = 15000 WHERE id = 'e7000000-0000-0000-0000-0000000000e7';
RESET ROLE;
SELECT is((SELECT (monthly_cost, stay_cost, stay_days)::text FROM public.partners WHERE id = 'e7000000-0000-0000-0000-0000000000e7'),
  (15000, NULL::integer, NULL::smallint)::text, 'a 30-day price typed in is never swapped for the listing''s 90-day stay');

-- The legacy cash range written alone leaves a stay's monthly cost alone.
UPDATE public.partners SET cash_min = 9000, cash_max = 9000 WHERE global_partner_id = 'e5000000-0000-0000-0000-0000000000e5';
SELECT is((SELECT (stay_cost, stay_days, monthly_cost)::text FROM public.partners WHERE global_partner_id = 'e5000000-0000-0000-0000-0000000000e5'),
  (20000, 14::smallint, 42857)::text, 'a cash range does not rewrite a stay''s 30-day figure');

-- A 30-day price is stored as the monthly cost with no stay; bad values get
-- the constraint error, not arithmetic errors.
UPDATE public.global_partners SET stay_cost = 12000, stay_days = 30 WHERE id = 'e6000000-0000-0000-0000-0000000000e6';
SELECT is((SELECT (monthly_cost, stay_cost, stay_days)::text FROM public.global_partners WHERE id = 'e6000000-0000-0000-0000-0000000000e6'),
  (12000, NULL::integer, NULL::smallint)::text, 'a 30-day stay price is the monthly cost');
SELECT throws_ok(
  $$ UPDATE public.global_partners SET stay_cost = 30000, stay_days = 0 WHERE id = 'e6000000-0000-0000-0000-0000000000e6' $$,
  '23514', NULL, 'a 0-day stay is refused by the constraint');
SELECT throws_ok(
  $$ UPDATE public.global_partners SET stay_cost = 2000000000, stay_days = 7 WHERE id = 'e6000000-0000-0000-0000-0000000000e6' $$,
  '23514', NULL, 'a price over $10,000,000 is refused by the constraint');

-- ─── 4. The owner's directory profile ───────────────────────────────────────
SELECT is(
  (SELECT (r.stay_cost, r.stay_days, r.monthly_cost)::text FROM public.org_directory_profile_row(
     '{"name":"Intake","organization":"Hard Ninety","types":["Inpatient"],"monthly_cost":"1","stay_cost":"45000","stay_days":"90"}'::jsonb) r),
  (45000, 90::smallint, 15000)::text, 'the profile takes the stay price and works out the 30-day equivalent');
SELECT throws_ok(
  $$ SELECT public.org_directory_profile_row('{"name":"Intake","organization":"Hard Ninety","types":["Inpatient"],"stay_cost":"45000","stay_days":"45"}'::jsonb) $$,
  '22023', 'Choose a stay of 1 week, 2 weeks, 30, 60 or 90 days', 'the profile refuses another stay');
SELECT is(
  (SELECT (r.stay_cost, r.stay_days, r.monthly_cost)::text FROM public.org_directory_profile_row(
     '{"name":"Intake","organization":"Old Build","types":["Inpatient"],"monthly_cost":"12000"}'::jsonb) r),
  (NULL::integer, NULL::smallint, 12000)::text, 'an older build''s profile (no stay) is a 30-day price');

-- An older build's profile save (no stay keys) keeps the stay when it leaves
-- the monthly cost as it was, and a new monthly cost is a 30-day price.
SELECT set_config('request.jwt.claim.sub', 'e2000000-0000-0000-0000-0000000000e2', true);
SET LOCAL ROLE authenticated;
SELECT is(
  public.upsert_org_directory_profile('{"name":"Intake","organization":"Owner Ninety Ranch","types":["Inpatient"],"phone":"(541) 555-0950","website":"https://ownerninety.example","monthly_cost":"1","stay_cost":"45000","stay_days":"90"}'::jsonb) ->> 'status',
  'created', 'the owner lists a 90-day price');
SELECT lives_ok(
  $$ SELECT public.upsert_org_directory_profile('{"name":"Intake","organization":"Owner Ninety Ranch","types":["Inpatient"],"phone":"(541) 555-0951","website":"https://ownerninety.example","monthly_cost":"15000"}'::jsonb) $$,
  'an older build saves the profile');
RESET ROLE;
SELECT is((SELECT (stay_cost, stay_days, monthly_cost, phone)::text FROM public.global_partners WHERE organization = 'Owner Ninety Ranch'),
  (45000, 90::smallint, 15000, '(541) 555-0951')::text, 'its unchanged monthly cost keeps the 90-day stay');
SET LOCAL ROLE authenticated;
SELECT lives_ok(
  $$ SELECT public.upsert_org_directory_profile('{"name":"Intake","organization":"Owner Ninety Ranch","types":["Inpatient"],"phone":"(541) 555-0951","website":"https://ownerninety.example","monthly_cost":"16000"}'::jsonb) $$,
  'an older build changes the price');
RESET ROLE;
SELECT is((SELECT (stay_cost, stay_days, monthly_cost)::text FROM public.global_partners WHERE organization = 'Owner Ninety Ranch'),
  (NULL::integer, NULL::smallint, 16000)::text, 'a new monthly cost from an older build is a 30-day price');

-- ─── 5. Readers ─────────────────────────────────────────────────────────────
SET LOCAL ROLE authenticated;
SELECT is(
  (SELECT (s.stay_cost, s.stay_days, s.monthly_cost)::text FROM public.search_global_partners('Oak Street') s LIMIT 1),
  (1500, 7::smallint, 6429)::text, 'the directory search returns the stay');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
