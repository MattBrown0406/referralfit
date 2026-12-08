# Referral partners on the case file (1.7)

Matt asked for an easier way to attach a referral partner to a lead or case by
hand, and to say whether the partner referred the family to the practice or
the practice referred the family to the partner.

## What the user sees

- **Referral partners card** on the case file (just above Attribution). It
  lists every referral whose `case_id` is this case, newest first: an arrow,
  "Referred by" (inbound) or "Referred to" (outbound), the partner name, the
  date and the outcome. Referrals made elsewhere (packet sends, program
  referrals, the Referrals screen with a case picked) show here too.
- **Add** opens a sheet in place of the case file (same native sheet, like
  every case form):
  - Partner search and pick list (30 shown, search reaches all). A sample
    case lists sample partners only, a real case real ones.
  - **New partner** opens the usual add-partner form; after Save the new
    partner comes back picked in this sheet (no partner profile opens). Hidden
    on sample cases (a new partner is always real).
  - "Referred by this partner" / "Referred to this partner".
  - Date (default today; pills for Today and the case's opened date).
  - Outcome: Introduced, Consulted, Placed, Pending. "Referred by" starts at
    Introduced (the Referrals form's own inbound default), "Referred to" at
    Pending. Switching the direction moves the default only until the user
    picks an outcome by hand.
  - Optional note, with the de-identification hint.
- **Tap a row** to edit it: direction, date, outcome, note. **Remove from this
  case** asks first, then deletes it.

Every role has it, Staff included (no money on it). Access is enforced in the
database (org scoping), not by the UI.

## Rules

- **Client label.** The new referral's `client_label` is the case match's
  label when it carries no case name, else initials from the case title
  (`matchLabelFromCaseTitle`), else "Client". Never the case title itself.
- **Lead source.** A "Referred by" partner sets `cases.lead_source` to
  `Professional referral` only when the source is `Unspecified` (or blank),
  and sets `lead_source_detail` to the partner name only when the detail is
  empty. A source the user chose is never overwritten. Done in the same
  transaction as the insert. Editing a link's direction later does not apply
  this rule.
- **Timeline.** Adding writes a `referral` case event: "Referred by X" /
  "Referred to X", plus "(lead source set to Professional referral)" when it
  set the source. Removing writes "Removed: Referred by/to X"; the earlier
  entry stays (its `referral_id` goes to null by the existing FK).
- **Removal is only for links attached by hand.** A referral that is part of
  the placement record is locked: it has a match (`match_profile_id`), a sent
  packet (`packet_sent_at`), an admit answer (`admitted`), a follow-up, or a
  match profile pointing at it. A locked link can have its note edited only;
  the sheet shows why, and the server refuses its removal. I did not offer
  "unlink from case" (set `case_id` null) for those: the match, admit check
  and check-ins would still tie them to the case, so the record would split.
- **Offline.** Adding goes through the offline-safe queue (`runOrQueue`) as
  the op `referral.attach_case` with client-made ids, replayed idempotently
  (`ON CONFLICT (id) DO NOTHING`; a replay changes nothing else). Editing uses
  the existing `referral.update` op with only the changed columns. Removing is
  online only (a delete that cascades follow-ups should not run late).
- **Partner counts** are adjusted on the device at once; the server's
  `partner_balances` view stays the source of truth on the next sync.
- **Usage.** A saved add counts `referral_logged` (docs/USAGE_COUNTS.md). An
  edit or a removal counts nothing.

## Audit round 2 (migration 20261208180000_audit_round2_fixes.sql)

- **More removals are refused** (`remove_case_referral`, 22023, `HINT` in
  brackets):
  - a program sent discharge details (a handoff or a planned discharge date):
    "A program sent discharge details for this referral, so it stays on the
    case." (`discharge`). Removing it would have cascaded the handoff away.
  - an outbound Placed referral to a partner linked to a Directory listing
    (the program can see it as its client): "The program sees this placement
    in ReferralFit, so it stays on the case. Change its outcome first if it
    was not a placement." (`placed`).
  - the existing placement-record message is unchanged; since
    20261208190000 it carries HINT `placement_record`, as the trigger's does.
- **Direction and outcome are locked on the server** (trigger
  `referrals_placement_lock`, BEFORE UPDATE OF direction, outcome on
  `referrals`; the app writes referrals straight through PostgREST, so a
  trigger covers every path, old builds included). 22023:
  - discharge rows exist: "A program sent discharge details for this
    referral, so its direction and outcome stay as they are." (`discharge`)
  - placement record (match, packet, admit answer, any follow-up, a match
    profile): "This referral is part of the placement record (a packet, an
    assignment or an admit check), so its direction and outcome stay as they
    are." (`placement_record`)
  - Referred by to Referred to on any row: "Referred by cannot be changed to
    Referred to. Remove the link and add the partner again as Referred to."
    (`direction`). Inbound rows carry the case title from older writers.
  - Setting the outcome to Placed is always allowed (the admit answer, as on
    1.5 and 1.6). Notes and other columns change freely.
  - `referral_has_discharge(uuid) RETURNS boolean` (authenticated) lets the
    app show the lock before the user tries.
- **Lead source on removal (R4).** Removing a Referred by link that set the
  lead source puts it back to Unspecified (and clears the detail it filled)
  when the case still holds exactly what the link set and no other Referred by
  link remains. The timeline line then ends "(lead source set back to
  Unspecified)". A source someone chose is never changed. The RPC still
  returns `'removed'` / `'missing'`; the app should reload the case after a
  removal.
- **Client label.** Both inbound writers (`program_referrals_log_inbound`,
  `log_program_referral`) now store initials, not the case title, on new
  rows. See docs/DISCHARGE_HANDOFFS.md for what programs read.

## Database

Migration `supabase/migrations/20261208150000_case_referral_links.sql`. No
table or column changes. Two new RPCs, both `SECURITY INVOKER` (RLS applies),
`SET search_path = public`, `REVOKE ALL FROM PUBLIC, anon`, `GRANT EXECUTE TO
authenticated`:

- `attach_case_referral(p_expected_owner_id uuid, p_referral jsonb, p_event
  jsonb) RETURNS void`: checks the signed-in user and practice, the
  direction, that the partner and case are in the practice; inserts the
  referral, applies the lead-source rule, writes the timeline event.
- `remove_case_referral(p_referral_id uuid, p_case_id uuid, p_event_id uuid)
  RETURNS text`: `'missing'` when there is no such referral on that case in
  the practice; refuses (22023) a locked referral; else writes the timeline
  event, deletes the referral and returns `'removed'`. Follow-ups cascade by
  the existing FK (there are none, or it would be locked).

The existing sample-data triggers still refuse mixing a sample case with a
real partner.

## Old builds (1.5.0, 1.6.0)

The table shapes are unchanged, so old builds read and write referrals as
before, and see these referrals on their Referrals screen. They do not call
the new RPCs. If a device queues the new op and is then downgraded, the old
build treats the op as unreadable and does not send it.

## Deploy

Migration first (it auto-applies on merge to main), then the app build. An
app build without the migration fails to add (the RPC is missing) and rolls
the card back with the usual error.

## Tests

- `scripts/case-referrals-test.mjs` (in `npm test`): the pure rules in
  `src/lib/case-referrals.ts`, the queue op wiring in `src/lib/store.ts`, the
  sheet and card wiring, and the migration's shape.
- `supabase/tests/case_referral_links_test.sql` (pgTAP, 40 checks): grants,
  inbound attach with the source set, replay, Staff outbound, a chosen source
  kept, a filled detail kept, partner with no organization, refusals, remove,
  the placement locks, and cross-practice isolation.

## Files

- `src/lib/case-referrals.ts` (pure logic), `src/lib/store.ts`
  (`attachCaseReferral`, `updateCaseReferral`, queue op), `src/lib/cases.ts`
  (`removeCaseReferral`).
- `src/app/model/caseReferrals.ts` (state and actions),
  `src/app/model/directory.ts` (the add-partner form can hand the new partner
  back to a caller).
- `src/app/sheets/CaseReferralPartnersCard.tsx`,
  `src/app/sheets/CaseReferralSheet.tsx`, two small insertions in
  `src/app/sheets/CaseDetailModal.tsx`, one in `App.tsx`.

## Open for Matt

- Done in audit round 2: `program_referrals_log_inbound` and
  `log_program_referral` store initials, not the case title, on new rows.
  Old rows keep the title; programs only ever read initials.
- That trigger logs inbound referrals as Pending; this sheet starts
  "Referred by" at Introduced. Pick one if they should match.
- Whether locked (placement) referrals should be unlinkable from a case
  (still no; audit round 2 widened the lock).

## Audit round 2 (2026-12-08): app side

- **Locks (R1, D-2, R5).** `caseReferralLock` (src/lib/case-referrals.ts)
  returns a reason, shown on the row, for: a placement (outcome Placed or any
  admit answer, which covers every referral with a discharge handoff or
  plan); a packet or match tied to it; any follow-up of any status naming it.
  The last one is new: `fetchSnapshot` reads `follow_ups.referral_id` (one
  extra paged read per refresh) and sets `Referral.hasFollowUps` (read only,
  never written).
- **Direction.** `caseReferralDirectionLock`: an inbound ("Referred by") row
  keeps its direction; the sheet shows it as text with a hint to add the
  outbound link as its own row. Matches the server refusing inbound to
  outbound.
- **Remove vs the offline queue (R3).** Before the confirm,
  `confirmRemoveCaseReferral` flushes the write queue, then refuses with
  "Still syncing, try again in a moment" while any queued or set-aside op
  writes or creates that referral (`pendingWritesForReferral` in store.ts).
  The server cannot tell a replayed attach from a new one, so this stays in
  the app.
- **Lead source (R4).** Removing an inbound row says: "If this partner set
  the case's lead source, check it afterwards." The server sets it back to
  Unspecified only when that link set it, the case still says Professional
  referral and no other inbound link is left (migration 20261208180000).
- **Older server.** The app's locks are the same or stricter than the old
  server's, so nothing new is refused there. On the fixed server any new
  refusal shows as the normal error.

## Audit round 3 (2026-12-08): app side

- **Placed alone no longer locks (B-5).** `caseReferralLock` locks on an
  admit answer, a packet or match, or any follow-up; the inbound direction
  lock stays. A mistaken Placed can be changed; the server refuses only when
  a program sent discharge details ("A program sent discharge details for
  this referral ..."), shown as the normal error (`describeError` no longer
  appends a one-word machine hint such as "Hint: discharge"). An inbound row
  is never locked for being Placed.
- **Remove (B-5).** `caseReferralRemoveLock` adds the server's "placed"
  rule: an outbound Placed referral to a partner linked to a Directory
  listing stays ("The program sees this placement in ReferralFit ... Change
  its outcome first if it was not a placement."). The sheet shows that text
  instead of the Remove button.
- **Lead source after a removal (B-3).** After removing a Referred by link
  the app reads the case's lead source and the case timeline back
  (`readBackCaseAfterServerChange`), so the "(lead source set back to
  Unspecified)" entry and the new lead source show. Business details now
  send only the fields changed in the form (compared with the values it
  opened with, `CaseBusinessFormState.opened`), so a form opened before the
  removal cannot write the old lead source back.
- **Sheet lifetime (C-4).** The referral sheet closes when its case file
  closes, another opens, or the account changes.
- **Server errors by HINT.** The app shows the server's message text and
  maps nothing by HINT here, so remove_case_referral's placement-record
  refusal (no HINT yet) and the trigger's (HINT placement_record) both read
  the same.
