# Placement outcome reports

Approved by Matt on 2026-12-08 for build 1.7. Branch `feat/1.7-outcomes`.

For a practice (interventionist, family coach, therapist): for each program
it refers to, how its referrals turned out over a period. Referrals sent,
admitted, still in care, successful completion, stepped down or
transferred, left early, not known. An honest picture of which programs
place well, from the practice's own records and the programs' discharge
handoffs.

**No money.** Nothing here reads or shows a fee, a payment, a quote or a
price, and nothing ties a referral to a payment. Referral fees and
commissions are not part of ReferralFit (federal and state anti-kickback
law); this report must never grow a money column.

| | |
| --- | --- |
| Migration | `supabase/migrations/20261208170000_placement_outcome_reports.sql` |
| Database tests | `supabase/tests/placement_outcome_reports_test.sql` (22 checks) |
| Rules (app, plain logic) | `src/lib/outcome-reports-rules.ts` |
| Read (app) | `src/lib/outcome-reports.ts` (`fetchOutcomeReport`) |
| Screens | `src/lib/OutcomesByProgramSheet.tsx`, `src/lib/PlacementOutcomesCard.tsx`, `src/app/components/OutcomesByProgramButton.tsx` |
| App tests | `scripts/outcome-reports-test.mjs` (in `npm test`, 71 checks) |

## The read

`placement_outcome_report(p_since date DEFAULT NULL, p_partner_id uuid DEFAULT NULL)`

SECURITY DEFINER, `authenticated` only (never anon). Scoped to the caller's
workspace (`current_org_id()`); no signed-in user returns nothing. Every
member may call it, Staff included (docs/PRACTICE_ROLES.md: it is not
money). One row per partner of the practice with at least one outbound
referral in the period, most sent first:

| Column | Meaning |
| --- | --- |
| `partner_id`, `partner_name` | the practice's own partner (organization, else contact name) |
| `global_partner_id` | the Directory listing it is linked to, or null |
| `practice_name` | the practice's name (for the share text) |
| `sent` | outbound referrals with a referral date on or after `p_since` (all time when null) |
| `admitted` | of those, recorded as admitted (`admitted = true`, or the older `outcome = 'Placed'` with admitted not answered: the same rule as the discharge anchor) |
| `still_in_care`, `completed`, `stepped_down`, `left_early`, `unknown_outcome` | each admitted referral in exactly one of these (they add up to `admitted`) |
| `program_reported` | admitted referrals whose bucket came from the program's discharge handoff |
| `last_referred_on` | the latest referral date in the period |
| `program_sends_discharges` | (audit round 2, last column) true when the linked listing has a Director or Admissions account in ReferralFit, so the program can send discharges |

It returns no client label, case id or referral id. Sample partners,
referrals and cases are left out (as on the Business dashboard). Inbound
referrals are not counted.

`p_partner_id` narrows it to one partner (the partner profile). A partner of
another workspace returns nothing.

### Where each admitted client lands

First match wins:

1. **The program's discharge handoff** (docs/DISCHARGE_HANDOFFS.md):
   `completed` is **completed**; `stepped_down` and `transferred` are
   **stepped down or transferred**; `ama` (AMA, left against medical advice) and
   `administrative` are **left early**.
2. **The practice's own check-in** (docs/OUTCOMES.md): completed = yes is
   **completed**; completed = no ("left before completing") is **left
   early**; still enrolled with a check-in in the last 120 days is **still
   in care**.
3. **A Directory-linked program that can send discharges** (its listing
   has a Director or Admissions account in ReferralFit), **a referral made
   from a case** (the program's list is built from case referrals),
   **admitted on or after 2026-12-08** (when programs could first send
   discharges) **and in the last 120 days**, with nothing recorded: **still
   in care** (the program has not sent the discharge yet). Before audit
   round 2 (D-5) this assumed any linked program could send.
4. Otherwise **not known**: admitted before programs could send discharges
   with no check-in answer, no handoff 120 days after admission, a stale
   still-enrolled check-in, a program not linked to a listing, or a linked
   program with nobody in ReferralFit who can send a discharge, with no
   check-in answer.

The admission day is `admitted_on`, else the referral date.

A partner not linked to a listing never gets a handoff, so its breakdown
comes from check-ins only; with none it shows as not known (never assumed
in care). The screen says which source a program's figures come from.

### Why the handoff table is read directly

The discharge doc points later reports at `placement_discharge_outcomes()`.
That function builds every workspace's placements before filtering, so this
report joins `discharge_handoffs` by referral id instead, over the caller's
own outbound referrals only. Same rows for the practice, far less work. It
also keeps a handoff the program sent even if the practice later unlinked
the partner from the listing.

## The app (1.7)

* **Referrals > Outcomes by program** (a banner under Handoffs): the period
  picker (30D, 90D, 1Y, ALL by referral date, the Business dashboard's
  choices and its "today is day one" rule; default 90D), an "All programs"
  summary, then one card per program with Share. Sort: Most sent (default),
  Fewest sent, A to Z. On the web the page is the centered column; from 700
  points wide (iPad, desktop browsers) the program cards sit two to a row.
* **Partner profile > Placement outcomes**: the same figures for that one
  program, with the period picker (default all time) and Share. Hidden for a
  sample program, for a partner with no outbound referrals ever, offline,
  and on a server without the migration.
* **Percentages** show only when there are five or more to count from:
  admitted as a share of sent (sent >= 5), each bucket as a share of admitted
  (admitted >= 5). Below that, counts alone and one line says why: "Percentages
  show once there are 5 or more to count from. Below that, one family moves
  the number too much."
* **Share** (`outcomeShareText`): plain text through the platform share
  sheet (on the web, the browser's share sheet or a copy). The program's name,
  the period, the practice's name, then sent, admitted and the five counts.
  Counts only: no client names or labels, no dates of a single placement, no
  percentages, nothing about money.

  ```
  Placement outcomes: Cedar House
  Referrals sent Sep 10, 2026 to Dec 8, 2026, from Rivera Interventions.

  Referrals sent: 11
  Admitted: 10
  Still in care: 1
  Successful completion: 3
  Stepped down or transferred: 2
  Left early (AMA or administrative discharge): 2
  Not known: 2

  Counts only. No client names or details are included.
  ```

Online only, never cached. A server without the migration (PGRST202 and
friends) hides the banner's sheet contents ("not on this server yet") and the
profile card.

The existing partner "Track record" card and the Business "Referral
outcomes" row stay as they are (all-time scorecard and the client-side
summary); this report adds the discharge side they cannot see.

## Old builds

New function only. No table, column or existing function changes. App 1.5.0
and 1.6.0 and the current portal never call it and see nothing new.

Audit round 2 dropped and recreated it with the new last column
`program_sends_discharges` (1.7 only, never shipped). A discharge handoff now
also fills in the referral's completed / still-enrolled outcome
(docs/DISCHARGE_HANDOFFS.md); the handoff already wins in rule 1, so nothing
counts twice.

The app's source line should follow the new column: when the program is
linked but `program_sends_discharges` is false, say the figures come from
the practice's own check-ins only (for example "This program does not send
discharges in ReferralFit yet: from your check-ins only.").

## Deploy order

1. Merge (the migration applies on merge).
2. Ship the app build (1.7).

No portal or Edge Function changes.

## Verify after the migration

```sql
SELECT has_function_privilege('authenticated', 'public.placement_outcome_report(date, uuid)', 'EXECUTE') AS members_ok,
       has_function_privilege('anon', 'public.placement_outcome_report(date, uuid)', 'EXECUTE') AS anon_ok;
```

Expected: `members_ok = true`, `anon_ok = false`.

## Tests

* `supabase/tests/audit_round2_fixes_test.sql` section 5: no account at
  the program means not known, a Director makes the case referral still in
  care (the one without a case stays not known), every placement counted
  once.
* `supabase/tests/placement_outcome_reports_test.sql` (22): grants; every
  bucket including each discharge type (completed, stepped down,
  transferred, AMA, administrative); check-in completion and
  "left before completing"; the handoff winning over a check-in; still in
  care from a recent check-in and from a linked program awaiting the
  discharge; not known for an admission before 2026-12-08, a legacy
  "Placed" row, a stale check-in, and an unlinked program with nothing
  recorded; inbound and sample rows left out; the period filter; the
  partner filter; Staff see the owner's report; another practice sees only
  its own referrals to the same program and nothing by asking for the
  other practice's partner id; no signed-in user, no rows.
* `scripts/outcome-reports-test.mjs` (71): the percentage floor, rows,
  totals, sorting, periods, the share text (exact text; client labels, case
  and referral ids, notes and single-placement dates never appear; no money
  words; no percentages), the wiring, and the migration's paste rules and
  grants.

## Decisions (confirmed by Matt on 2026-12-08)

Matt confirmed the 120 days, the check-in fallback, check-in "left before
completing" counting as left early, and the share text with the practice's
name and period. The percentage floor is as built.

* **120 days** is the "reasonable time": after that, an admission with no
  handoff and no check-in answer reads as not known rather than still in
  care. Residential stays are usually shorter; long-term programs exist.
* **Check-ins count**: a practice's own check-in ("completed" or "left
  before completing") fills in when there is no handoff, including for
  partners not linked to a listing. Otherwise the same profile would show
  "3 completed" in Track record and "3 not known" here. A handoff always wins
  over a check-in.
* **"Left before completing" from a check-in counts as left early.** A
  check-in cannot tell a step-down from leaving, so a step-down recorded that
  way by the practice reads as left early until the program sends the
  discharge.
* **The percentage floor applies to the denominator**: bucket percentages
  need five admitted, not only five sent, so "1 of 1 completed" never reads
  as 100%.
* **Share includes the practice's name** (from the workspace) and the
  period, and no percentages. The program sees only its own counts.

## Audit round 2 (2026-12-08): app side

- **Source line (D-5).** `outcomeSourceLine(row)` says where the counts come
  from and is true in every case: not linked to the directory; linked with
  nothing reported yet ("From your check-ins. Nothing reported by the
  program's discharge handoff yet."); linked with N reported. The footnote
  says rule 3 only applies to programs that can send discharges in
  ReferralFit, for a client on one of your cases admitted in the last 120
  days (the server side of D-5 is in 20261208180000).
- **Period (D-6).** Both the sheet and the card keep rows with the period
  they were loaded for (`rowsForPeriod`); while a new period loads they show
  Loading and Share is hidden, so old counts never go out under a new label.
- **Labels.** "Successful completion" and "Left early (AMA or administrative
  discharge)" (see docs/DISCHARGE_HANDOFFS.md, Labels).

## Audit round 3 (2026-12-08): app side

- **Programs that cannot send discharges (B-6).** `program_sends_discharges`
  maps to `ProgramOutcomeRow.sendsDischarges`. When false and nothing was
  reported by a handoff, the source line says "This program does not send
  discharges in ReferralFit yet: from your check-ins only." On a server
  without the column it is null (unknown) and the line stays as before.
