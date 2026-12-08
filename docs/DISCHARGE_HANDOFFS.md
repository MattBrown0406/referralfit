# Discharge and aftercare handoffs

Migration `supabase/migrations/20261208140000_discharge_handoffs.sql`. Builds on
program staff roles (20261208110000) and releases (20261208120000).

When a treatment program discharges a client that a ReferralFit practice placed
there, the program sends the discharge and aftercare plan back to that practice.
The practice sees it on the case, the case moves into aftercare, and someone is
asked to call the family.

## The anchor: only placements the practice recorded

Nothing is matched by name. A client shows on the program's list only when the
practice has, on its own case:

- an outbound referral (`referrals.direction = 'outbound'`, not a sample),
- to a partner that is linked to the program's Directory listing
  (`partners.global_partner_id`), and
- marked admitted (`referrals.admitted IS TRUE`, or older rows with
  `admitted IS NULL AND outcome = 'Placed'`).

`discharge_placements(listing, org)` is that one definition; every read and
write goes through it. If the practice deletes the referral, the plan, the
handoff and its notes go with it (cascade).

The program sees the practice's name and the case's client label, the referral
and admit dates. It never sees the case id or anything else on the case.

## Who can do what

| Who | Can |
| --- | --- |
| Program Director, Admissions (`clients` capability) | See their listing's placed clients; set or clear a planned discharge date; send the handoff once; add notes; see "Received by <practice>" |
| Program Marketing | Nothing here (refused in the database, hidden in the portal) |
| Another program | Nothing (each placement is tied to one listing) |
| Every member of the practice, Staff included | Read the Discharge card; mark a handoff received |
| Another practice | Nothing |

All of it is enforced in the database (SECURITY DEFINER RPCs; the three tables
have RLS on and no client grants at all).

## What happens when a handoff is sent

`send_discharge_handoff(referral, payload)`, in one transaction:

1. Checks the caller is a Director or Admissions of the listing the client was
   placed with, and the release attestation is true (stores who and when).
2. Validates: discharge date (no later than tomorrow, no more than a year ago),
   type (completed / stepped down / transferred / AMA /
   administrative), aftercare plan (required), next level of care and where
   (optional; an optional active Directory listing), up to 6 follow-up
   appointments (date and who), recommendations for the family, a contact name
   and phone.
3. On the practice's case:
   - a timeline entry: "Discharge handoff from Cedar House: completed the
     program, Dec 8, 2026. The aftercare plan is on the case file."
   - if the case is `placed`, it moves to `aftercare` with a status-change
     entry ("placed -> aftercare (discharged from Cedar House)"). Any other
     status is left alone.
   - a follow-up "Call the family about the aftercare plan", due the practice
     owner's next local day, unassigned, so it belongs to the case's assignee
     under the Today "Mine" rule (and the existing assigned-to-me push does not
     fire a second time).
4. A push (kind `discharge_handoff`, its own preference switch, on by default)
   to the case's assignee, or every member if nobody is assigned. Generic
   copy, ids only: "Discharge handoff / A program sent a discharge and
   aftercare update. Open ReferralFit to read it." Data: `case_id`,
   `discharge_handoff_id`, `kind`, `user_id`.

The portal makes the handoff id, so a retry with the same id returns the same
handoff. Any other second send is refused.

### Append-only

A sent handoff cannot be changed or deleted (triggers refuse it, 42501). The
only update allowed is the receipt (set once) and links being cleared when a
user or listing is deleted. Corrections are notes
(`add_discharge_handoff_note`), which add a timeline entry and push with the
same kind. Notes cannot be changed either. The only delete allowed is the
cascade when the practice deletes the referral.

### Planned discharge date

`set_planned_discharge(referral, date)`: today (one day of slack) to a year
out, or null to remove. Refused after the handoff is sent. Each change writes a
timeline entry on the case; no push. The practice sees it on the Discharge card
and, within 7 days, in a "Planned discharges" section on Today.

### Acknowledgement

`acknowledge_discharge_handoff(handoff)`: any member of the practice. Set once;
a second call returns the first time. The program sees "Received by <practice>
on <date>" (it never sees which member).

## RPCs

Program side (portal):

| RPC | Returns |
| --- | --- |
| `list_program_placements()` | referral_id, practice_name, client_label, referred_on, admitted_on, planned_discharge_on, handoff jsonb. Clients admitted in the last 365 days with no handoff, plus handoffs sent in the last 365 days. 300 rows max. |
| `set_planned_discharge(p_referral_id uuid, p_planned_on date)` | date |
| `send_discharge_handoff(p_referral_id uuid, p_handoff jsonb)` | uuid |
| `add_discharge_handoff_note(p_handoff_id uuid, p_body text, p_id uuid default null)` | uuid |

Practice side (app):

| RPC | Returns |
| --- | --- |
| `list_case_discharges(p_case_id uuid)` | referral_id, global_partner_id, program_name, planned_discharge_on, planned_set_at, handoff jsonb, received_by |
| `upcoming_planned_discharges()` | case_id, referral_id, program_name, planned_on, assigned_to (no handoff yet, open cases, yesterday to 8 days out) |
| `acknowledge_discharge_handoff(p_handoff_id uuid)` | timestamptz |

Outcome reports:

| RPC | Returns |
| --- | --- |
| `placement_discharge_outcomes()` | practice_org_id, practice_name, global_partner_id, program_name, referral_id, case_id, referred_on, admitted_on, planned_discharge_on, discharged_on, discharge_type, next_level_of_care, handoff_sent_at, received_at |

A practice member sees its own placements (with case_id). Program `clients`
staff see their listing's placements from every practice (case_id null). The
service role sees everything. Later outcome reports should read this instead of
the tables.

`discharge_type_label(text)` gives the plain label for a type.

## Old builds and the old portal

- App 1.5.0 and 1.6.0: nothing they call changed. They see the new timeline
  entries, the `aftercare` status (an existing status) and the follow-up (an
  ordinary follow-up). A `discharge_handoff` push shows its generic text; a tap
  on an unknown kind is ignored by `remotePushTarget`. The preference switch is
  not in their Notify me card (it defaults to on).
- The 1.7 app reads `notification_preferences.discharge_handoff` as an optional
  column, so it still loads and saves the other switches against a server
  without the migration.
- The app card, the Today section and the portal page all hide on a server
  without the migration (PGRST202 and friends).
- The old portal does not show discharges; nothing it calls changed.

## Why no email

The existing email machinery is the `email-dispatch` Edge Function with a fixed
set of kinds. Adding one means changing and redeploying that function and the
shared email-kind tables the case-team work is also touching. The push, the
case timeline, the follow-up on Today and the Discharge card already reach the
practice the same day. Email can be added later as its own kind without changing
anything here.

## Deploy order

1. Merge (the migration applies on merge).
2. Deploy the portal.
3. Ship the app build (1.7).

No Edge Function changes. `push-dispatch` sends the new kind like any other.

## Verify after the migration

```sql
SELECT to_regclass('public.discharge_handoffs') IS NOT NULL,
       to_regclass('public.discharge_plans') IS NOT NULL,
       to_regclass('public.discharge_handoff_notes') IS NOT NULL;
SELECT pg_get_constraintdef(oid) LIKE '%discharge_handoff%'
  FROM pg_constraint WHERE conname = 'notification_outbox_kind_check';
SELECT column_default FROM information_schema.columns
 WHERE table_name = 'notification_preferences' AND column_name = 'discharge_handoff';
SELECT relrowsecurity FROM pg_class
 WHERE relname IN ('discharge_plans', 'discharge_handoffs', 'discharge_handoff_notes');
```

## Tests

- `supabase/tests/discharge_handoffs_test.sql` (pgTAP, 72): grants, the kind,
  Marketing and other programs and practices refused, only the placed-with
  program can send, validation, delivery (status move, timeline, follow-up,
  push to the assignee only, generic copy), replay and second send, append-only
  (update and delete), acknowledgement, notes, an unassigned closed case, the
  outcome read, cascade on referral delete.
- `scripts/discharge-test.mjs` (in `npm test`): the app and portal rules, the
  wiring, the migration's paste rules and grants.

## Open questions for Matt

- The program sees the case's client label (the practice's own name for the
  case). Is that fine, or should it be initials only?
- The 365-day windows on the program's list.
- A placement needs "admitted" recorded and the partner linked to the listing.
  Placements recorded without either never show to the program.
- Discharge does not fill in the referral's completed / still-enrolled outcome
  fields. Should it?
- Deleting the referral deletes the handoff.
- No email (see above).

## Labels (Matt, 2026-12-08)

Stored values are unchanged; only the words shown change, in the app
(`DISCHARGE_TYPE_LABELS`, src/lib/discharge-rules.ts) and the portal
(`DISCHARGE_TYPE_CHOICES`, portal/src/discharge-rules.ts; the discharge test
keeps the two equal):

| stored | shown |
| --- | --- |
| completed | Successful completion |
| stepped_down | Stepped down to another level of care |
| transferred | Transferred |
| ama | AMA (left against medical advice) |
| administrative | Administrative discharge |

The outcome-report buckets and the practice's own check-in answer use the
same words ("Successful completion", "Left early (AMA or administrative
discharge)"). The server's `discharge_type_label` (notification text) is the
DB fixer's change in 20261208180000.

## Audit round 2: the app side (2026-12-08)

- A referral with a discharge handoff or plan cannot be removed or have its
  outcome or direction changed (server: 20261208180000). The app mirrors it
  without reading the discharge tables: every referral with discharge rows is
  an outbound Placed or admitted link, so `caseReferralLock` locks Placed and
  any admit answer and says why ("This is a placement ... the discharge plan
  is tied to it").
- Programs see initials only (server, D-1). The app's label hints now say so
  instead of "only you see this".
