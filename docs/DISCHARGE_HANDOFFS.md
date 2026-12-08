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

`discharge_placements(listing, org)` is that one definition; every program
read and write goes through it. The practice side (`list_case_discharges`,
`acknowledge_discharge_handoff`) reads by the referral's workspace and case,
not through this anchor, so a sent handoff stays readable after the partner
is unlinked or the referral changes (audit round 2, D-2).

A referral with discharge details (a handoff or a planned date) cannot be
removed from the case, and its direction, outcome and admit answer are locked
(see docs/CASE_REFERRALS.md). It cannot be deleted either, directly or by
deleting its partner; only the sole owner's account deletion (the whole
workspace) takes the plan, the handoff and its notes away (audit round 3,
A-5). `discharge_placements` keeps a referral with discharge details even if
its admit answer or outcome no longer qualifies (A-4); the 365-day windows
still apply.

The program sees the practice's name, the client's initials (made on the
server from the practice's label: up to three words before the first dash,
comma or bracket, small words left out, "M.F."), the referral and admit
dates. It never sees the practice's label, the case id or anything else on
the case (audit round 2, D-1).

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
   type (successful completion / stepped down to another level of care /
   transferred / left against medical advice (AMA) / administrative
   discharge, Matt 2026-12-08), aftercare plan (required), next level of care and where
   (optional; an optional active Directory listing), up to 6 follow-up
   appointments (date and who), recommendations for the family, a contact name
   and phone.
3. On the practice's case:
   - a timeline entry: "Discharge handoff from Cedar House: successful
     completion, Dec 8, 2026. The aftercare plan is on the case file."
   - if the case is `placed` and the client left care (successful
     completion, AMA, administrative), it moves to `aftercare` with a
     status-change entry ("placed -> aftercare (discharged from Cedar
     House)"). Not for a step-down or transfer (still in care), and not while
     another placement on the case, admitted on or after this one, has no
     handoff yet (D-3). Another referral on the case to the same listing
     admitted on or before this one (a twin) does not count (A-3); one there
     admitted strictly later (a readmission) does (D4-2). Any other status
     is left alone.
   - when the client left care (successful completion, AMA, administrative)
     the placement's open 7, 30 and 90 day check-ins on that referral are
     marked `skipped` (B-4). Every build loads open follow-ups only, so they
     simply disappear; an old build that still has one and answers it marks
     it done without an error. Check-ins continue after a step-down or
     transfer (still in care), so the practice can record the eventual
     completion. After a handoff where the client left care, a later admit
     answer "admitted" creates no new check-ins either (D4-1:
     `schedule_placement_check_ins` returns 0, checked through the
     owner-rights helper `referral_left_care`); `record_placement_outcome`
     still saves the answer and returns 0, on every build.
   - the referral's own outcome is filled in (Matt 2026-12-08: yes), only
     when `completed` is still empty (a final answer is never overwritten; a
     "still enrolled" answer is replaced), never the outcome or direction:
     successful completion: `completed` true, `completed_on` the discharge
     date, `still_enrolled` false; AMA or administrative: `completed` false,
     `still_enrolled` false; stepped down or transferred: `still_enrolled`
     true. No extra timeline line. The app should reload the case's
     referrals (and status) when a handoff arrives. Once a handoff exists, a
     later write that clears `completed` (the "Still enrolled" check-in
     answer sends `completed: null`) keeps `completed`, `completed_on` and
     `still_enrolled` as they were, silently (trigger
     `referrals_keep_discharge_outcome`); the rest of that write (note,
     stars, check-in time) is saved. A yes can still change to a no. After
     a handoff where the client left care, a write that keeps `completed` as
     it is (a stale "Completed" answer with its own date, or a write of
     `completed_on` alone) keeps `completed_on` too (D4-3; the trigger also
     runs on `UPDATE OF completed_on`). After a step-down or transfer the
     practice entered the completion date itself, so it can still correct it.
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
cascade when the sole owner deletes the account and its workspace (the
referral itself cannot be deleted otherwise, 20261208190000).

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
| `placement_discharge_outcomes()` (service role only since audit round 2, D-4) | practice_org_id, practice_name, global_partner_id, program_name, referral_id, case_id, referred_on, admitted_on, planned_discharge_on, discharged_on, discharge_type, next_level_of_care, handoff_sent_at, received_at |

The service role sees everything. It is no longer granted to signed-in users
(nothing called it, and it reached every placement ever made with a
listing). Later outcome reports should read this instead of
the tables.

`discharge_type_label(text)` gives the plain label for a type: completed
"successful completion", stepped_down "stepped down to another level of
care", transferred "transferred", ama "left against medical advice (AMA)",
administrative "administrative discharge". The portal and app use
"Successful completion", "Stepped down to another level of care",
"Transferred", "AMA (left against medical advice)", "Administrative
discharge".

`send_discharge_handoff` and the program's other calls use the same 365-day
window as the list (D-4): a placement admitted more than a year ago with no
handoff is "not on your list" (P0002).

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

- `supabase/tests/discharge_handoffs_test.sql` (pgTAP, 73): grants, the kind,
  Marketing and other programs and practices refused, only the placed-with
  program can send, validation, delivery (status move, timeline, follow-up,
  push to the assignee only, generic copy), replay and second send, append-only
  (update and delete), acknowledgement, notes, an unassigned closed case, the
  outcome read, a referral delete refused, the cascade when the workspace goes.
- `supabase/tests/audit_round2_fixes_test.sql` (pgTAP, 124 in all): initials
  for programs, each discharge type's outcome fill and the no-overwrite
  rule, the 365-day window, the aftercare move (D-3), the referral locks and
  removals, a handoff still readable after the partner is unlinked, and the
  rest of audit round 2.
- `supabase/tests/audit_round3_fixes_test.sql` (pgTAP, 65): check-ins
  skipped by a completed discharge and kept open after a step-down, a "Still enrolled" answer keeping the discharge's
  completed answer, a stale "Completed" answer keeping the discharge date
  (D4-3), no new check-ins from an admit answer after the client left care
  (D4-1), twins and a readmission at the same program (D4-2), the admitted lock, the list keeping referrals with
  discharge details, delete refusals and the workspace deletion, the
  remove_case_referral HINT, one email per removed manager.
- `scripts/discharge-test.mjs` (in `npm test`): the app and portal rules, the
  wiring, the migration's paste rules and grants.

## Decisions

- Matt 2026-12-08: yes, a discharge fills in the practice's completed /
  still-enrolled outcome (never over a final answer).
- Discharge type labels in Matt's words (2026-12-08).
- Programs see initials only (audit round 2, D-1).
- Check-ins continue after a step-down or transfer; a completed, AMA or
  administrative discharge skips the open ones (audit round 3, B-4) and a
  later admit answer creates none (audit round 4, D4-1).

## Open questions for Matt

- The 365-day windows on the program's list.
- A placement needs "admitted" recorded and the partner linked to the listing.
  Placements recorded without either never show to the program.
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

## Audit round 3: the database side (20261208190000)

- B-4: a handoff where the client left care skips the placement's open
  check-ins (check-ins continue after a step-down or transfer); once a handoff exists
  a check-in answer never empties `completed` (see "What happens when a
  handoff is sent").
- A-3: twins to the same listing do not keep the case in placed.
- A-4: `referrals_placement_lock` now runs on `UPDATE OF direction, outcome,
  admitted` and refuses admitted to no or unknown on a referral with
  discharge details: "A program sent discharge details for this referral, so
  it stays recorded as admitted." (22023, HINT `discharge`). Old builds only
  hit it with the admit answer "not admitted" after a program set a planned
  date or sent the handoff.
- A-5: trigger `referrals_keep_discharge_on_delete` (BEFORE DELETE on
  `referrals`) refuses: "A program sent discharge details for this referral,
  so it stays on the case." (22023, HINT `discharge`), unless
  `referralfit.workspace_delete` is `on` for the transaction (set only by
  `delete_own_account` for a sole owner). Other paths that delete referrals:
  `remove_case_referral` already refuses these; `sample_delete_rows` only
  deletes sample rows, which never have discharge details;
  `org_merge_linked_partner_copies` moves referrals before deleting a partner
  copy; deleting a case or an account never deletes a referral (the links are
  set to null). No build deletes a referral or a partner directly.
- Deploy: the migration applies on merge; nothing else to deploy.

## Audit round 4: the database side (same file, 20261208190000)

The migration had not shipped, so the fixes went into the same file.

- D4-1: after a handoff where the client left care, the admit answer
  "admitted" creates no 7 / 30 / 90 day check-ins. The guard is in
  `schedule_placement_check_ins` (so a direct call is covered too), through
  `referral_left_care(uuid)`: SECURITY DEFINER, true only for a referral of
  the caller's workspace (`current_org_id()`, signed in) with a handoff of
  type completed, AMA or administrative; EXECUTE revoked from PUBLIC and
  anon, granted to authenticated. `record_placement_outcome` is unchanged:
  same signature and return, no new error; it returns 0 here.
- D4-2: `discharge_deliver`'s twin rule. Another placement to the same
  listing admitted on or before the discharged one is ignored (a twin); one
  admitted strictly later (a readmission) keeps the case in placed.
  Placements at other listings keep the "admitted on or after" rule.
- D4-3: `referrals_keep_discharge_outcome` keeps `completed_on` when a
  handoff where the client left care exists and the write leaves `completed`
  as it was. Scoped to left-care handoffs (the audit's fix named any
  handoff): after a step-down or transfer the date is the practice's own
  entry, not the program's, and stays correctable. The trigger now runs on
  `UPDATE OF completed, completed_on`.

## Audit round 3: the app side (2026-12-08)

- **Label hints (B-1).** Programs do see the label in packets the practice
  sends (packet.ts puts it in the header and the message), so the hints say
  "Programs see this label in packets you send. In ReferralFit they see
  initials only." (Match, Add referral, Day review).
- **A handoff arrives (B-4).** A `discharge_handoff` push tap reads
  everything again (`remotePushTarget(...).refresh`), even for a case already
  on the phone. The Discharge card asks once for the same refresh
  (`onUnreceivedHandoff`) when it shows a handoff not yet marked received, so
  the case status, the referral's outcome and the new "Call the family"
  step appear.
- **Check-ins after a handoff (B-4).** The card reports the referrals with
  a handoff (`onHandoffs`, kept per account in `handoffReferralIds`); their
  open 7 / 30 / 90 day check-ins are not offered on Today or the case file
  (`withoutCheckInsAfterHandoff`), and a Done card already up says no
  check-in is needed. On a referral with such a handoff, a check-in
  answered "Still enrolled" never sends completed: null over the final
  answer the handoff filled in (only a new final answer replaces it).
  Without a handoff a check-in answer may change the final answer either
  way, so "Still enrolled" can correct a mistaken "Completed"
  (`checkInKeepsFinalAnswer`, audit round 4, A4-2).
- **Server side.** The database guards (20261208190000) close the rest: open
  check-ins are skipped when a handoff where the client left care is delivered,
  and a check-in answer never clears a completed value a handoff set.
